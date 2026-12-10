# -*- coding: utf-8 -*-
"""从全量灾害成品库派生「青藏高原研究区版」新库，原库一字节不动。

口径（用户 2026-12-10 拍板）：
  - 研究区 = data/raw/geo/boundary/TP_China.geojson（青藏高原中国部分，单面 Polygon）
  - 周边缓冲 = 100 km（方位等距投影下量距，避免经纬度直接 buffer 的畸变）
  - 点层：坐标落在「边界 ∪ 100km 缓冲」内的要素保留，其余剔除
  - 面层（avalanche_hazard / blizzard_hazard / glacier_surging /
    rts_qtp_distribution）：payload 原样拷入，不筛不裁（用户明确要求）

输出：data/processed/db/disaster_catalog_qtp.db，表结构与原库 disaster_layer 一致，
另加 qtp_filter_meta 记录筛选口径与逐层统计，便于日后复跑与审计。

原库 disaster_catalog.db 只读打开，不做任何写入。

用法：
    python research/pipeline/preprocess/build_disaster_catalog_qtp.py
    python research/pipeline/preprocess/build_disaster_catalog_qtp.py --buffer-km 200
"""
import argparse
import gzip
import json
import sqlite3
import sys
import time
from datetime import datetime
from pathlib import Path

sys.path.insert(0, str(next(p for p in Path(__file__).resolve().parents if p.name == 'research')))
from _paths import data_dir, project_root  # noqa: E402

from shapely.geometry import Point, shape  # noqa: E402
from shapely.ops import transform as sh_transform  # noqa: E402
from pyproj import CRS, Transformer  # noqa: E402

SRC_DB = data_dir('processed', 'db', 'disaster_catalog.db')
OUT_DB = data_dir('processed', 'db', 'disaster_catalog_qtp.db')
BOUNDARY = data_dir('raw', 'geo', 'boundary', 'TP_China.geojson')

# 面层：原样保留，不筛不裁
POLYGON_LAYERS = {
    'avalanche_hazard', 'blizzard_hazard',
    'glacier_surging', 'rts_qtp_distribution',
}

DDL_LAYER = '''
CREATE TABLE disaster_layer (
  layer_id      TEXT PRIMARY KEY,
  feature_count INTEGER NOT NULL,
  encoding      TEXT NOT NULL,
  payload       BLOB NOT NULL,
  source_bytes  INTEGER NOT NULL,
  built_at      TEXT NOT NULL
)
'''

DDL_META = '''
CREATE TABLE qtp_filter_meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
)
'''


def build_region(buffer_km):
    """返回 (aeqd 投影下的研究区多边形, 说明信息)。"""
    with open(BOUNDARY, encoding='utf-8') as f:
        fc = json.load(f)
    feats = fc.get('features') or []
    if not feats:
        raise RuntimeError('研究区边界无 features: %s' % BOUNDARY)
    boundary = shape(feats[0]['geometry'])
    c = boundary.centroid
    # 以研究区中心为原点的方位等距投影：中心到各点距离精确，
    # 100 km 缓冲在这个尺度上足够准确（经纬度直接 buffer 会随纬度畸变）。
    aeqd = CRS.from_proj4(
        '+proj=aeqd +lat_0=%.8f +lon_0=%.8f +datum=WGS84 +units=m +no_defs'
        % (c.y, c.x))
    to_aeqd = Transformer.from_crs(CRS.from_epsg(4326), aeqd, always_xy=True).transform
    region = sh_transform(to_aeqd, boundary).buffer(buffer_km * 1000.0)
    info = {
        'boundary': str(BOUNDARY.relative_to(project_root(__file__))),
        'buffer_km': buffer_km,
        'center_lon': round(c.x, 6),
        'center_lat': round(c.y, 6),
        'boundary_bbox': json.dumps([round(v, 4) for v in boundary.bounds]),
        'aeqd_proj': aeqd.to_proj4(),
    }
    return region, to_aeqd, info


def feature_point(ft):
    """从 feature 取 (lon, lat)；geometry 优先，props 兜底。无效返回 None。"""
    g = ft.get('geometry') or {}
    coords = g.get('coordinates')
    if g.get('type') == 'Point' and isinstance(coords, (list, tuple)) and len(coords) >= 2:
        try:
            lon, lat = float(coords[0]), float(coords[1])
            if -180 <= lon <= 180 and -90 <= lat <= 90:
                return lon, lat
        except (TypeError, ValueError):
            pass
    p = ft.get('properties') or {}
    try:
        lon, lat = float(p.get('lon')), float(p.get('lat'))
        if -180 <= lon <= 180 and -90 <= lat <= 90:
            return lon, lat
    except (TypeError, ValueError):
        pass
    return None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--buffer-km', type=float, default=100.0)
    a = ap.parse_args()

    t0 = time.time()
    region, to_aeqd, info = build_region(a.buffer_km)
    built_at = datetime.now().strftime('%Y-%m-%d %H:%M:%S')

    src = sqlite3.connect('file:%s?mode=ro' % str(SRC_DB).replace('\\', '/'), uri=True)
    layers = src.execute(
        'SELECT layer_id,feature_count,encoding,payload,source_bytes '
        'FROM disaster_layer ORDER BY layer_id').fetchall()
    if not layers:
        src.close()
        raise RuntimeError('原库 disaster_layer 为空：%s' % SRC_DB)
    src.close()

    OUT_DB.parent.mkdir(parents=True, exist_ok=True)
    tmp_db = OUT_DB.with_suffix('.db.tmp')
    if tmp_db.exists():
        tmp_db.unlink()
    out = sqlite3.connect(str(tmp_db))
    out.execute('PRAGMA journal_mode=DELETE')
    out.execute(DDL_LAYER)
    out.execute(DDL_META)

    meta_rows = []
    rows = []
    for layer_id, expected, encoding, payload, source_bytes in layers:
        raw = gzip.decompress(payload) if encoding == 'gzip' else bytes(payload)
        obj = json.loads(raw.decode('utf-8'))
        feats = obj.get('features') or []

        if layer_id in POLYGON_LAYERS:
            kept, dropped, invalid, raw_out = len(feats), 0, 0, raw
        else:
            kept_feats = []
            dropped = invalid = 0
            for ft in feats:
                pt = feature_point(ft)
                if pt is None:
                    invalid += 1
                    continue
                x, y = to_aeqd(*pt)
                if region.contains(Point(x, y)):
                    kept_feats.append(ft)
                else:
                    dropped += 1
            obj['features'] = kept_feats
            kept = len(kept_feats)
            raw_out = json.dumps(obj, ensure_ascii=False,
                                 separators=(',', ':')).encode('utf-8')

        payload_out = raw_out if encoding == 'plain' else gzip.compress(raw_out, 6)
        rows.append((layer_id, kept, encoding, payload_out, len(raw_out), built_at))
        meta_rows.append((layer_id, '%d/%d (剔除 %d, 无效坐标 %d)'
                          % (kept, expected, dropped, invalid)))
        print('%-32s %6d -> %6d  剔除 %5d  无效 %3d  %.2f MB'
              % (layer_id, expected, kept, dropped, invalid,
                 len(payload_out) / 1048576.0))

    out.executemany(
        'INSERT INTO disaster_layer '
        '(layer_id,feature_count,encoding,payload,source_bytes,built_at) '
        'VALUES (?,?,?,?,?,?)', rows)
    meta = list(info.items()) + [
        ('source_db', str(SRC_DB.relative_to(project_root(__file__)))),
        ('polygon_layers_untouched', ','.join(sorted(POLYGON_LAYERS))),
        ('built_at', built_at),
        ('total_layers', str(len(rows))),
        ('total_features', str(sum(r[1] for r in rows))),
    ]
    out.executemany('INSERT INTO qtp_filter_meta (key,value) VALUES (?,?)',
                    [('layer_' + k, v) for k, v in meta_rows] + meta)
    out.commit()
    out.close()

    tmp_db.replace(OUT_DB)
    print('\n新库: %s' % OUT_DB)
    print('图层 %d，要素 %d，耗时 %.1fs'
          % (len(rows), sum(r[1] for r in rows), time.time() - t0))
    print('原库 %s 未改动' % SRC_DB)


if __name__ == '__main__':
    main()
