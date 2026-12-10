# -*- coding: utf-8 -*-
"""验收研究区筛选新库：判定正确性 + 面层字节一致 + 原库未改动。

用法：python research/pipeline/validate/system/check_disaster_catalog_qtp.py
"""
import gzip
import hashlib
import json
import sqlite3
import sys
from pathlib import Path

sys.path.insert(0, str(next(p for p in Path(__file__).resolve().parents if p.name == 'research')))
from _paths import data_dir, project_root  # noqa: E402

sys.path.insert(0, str(next(p for p in Path(__file__).resolve().parents
                            if p.name == 'research') / 'pipeline' / 'preprocess'))
from build_disaster_catalog_qtp import (  # noqa: E402
    SRC_DB, OUT_DB, POLYGON_LAYERS, build_region, feature_point,
)

from shapely.geometry import Point  # noqa: E402

lines = []
fails = []


def check(cond, msg):
    lines.append(('PASS ' if cond else 'FAIL ') + msg)
    if not cond:
        fails.append(msg)


def md5(path):
    h = hashlib.md5()
    with open(path, 'rb') as f:
        for chunk in iter(lambda: f.read(1 << 20), b''):
            h.update(chunk)
    return h.hexdigest()


def load(db_path):
    con = sqlite3.connect('file:%s?mode=ro' % str(db_path).replace('\\', '/'), uri=True)
    rows = con.execute(
        'SELECT layer_id,feature_count,encoding,payload FROM disaster_layer '
        'ORDER BY layer_id').fetchall()
    con.close()
    out = {}
    for layer_id, count, enc, payload in rows:
        raw = gzip.decompress(payload) if enc == 'gzip' else bytes(payload)
        out[layer_id] = (count, raw, json.loads(raw.decode('utf-8')))
    return out


src_md5 = md5(SRC_DB)
src = load(SRC_DB)
new = load(OUT_DB)
region, to_aeqd, info = build_region(100.0)

check(len(src) == len(new) == 23,
      '图层数 原=%d 新=%d' % (len(src), len(new)))

total_src = sum(v[0] for v in src.values())
total_new = sum(v[0] for v in new.values())
check(total_new <= total_src, '总要素 原=%d 新=%d' % (total_src, total_new))

# 逐层核验
for layer_id in sorted(src):
    old_count, old_raw, old_obj = src[layer_id]
    new_count, new_raw, new_obj = new[layer_id]
    old_feats = old_obj.get('features') or []
    new_feats = new_obj.get('features') or []

    check(new_count == len(new_feats),
          '%s feature_count 与 payload 一致 (%d)' % (layer_id, new_count))

    if layer_id in POLYGON_LAYERS:
        check(old_raw == new_raw, '%s 面层 payload 逐字节一致' % layer_id)
        continue

    # 点层：新库每个点必须在研究区内
    outside_kept = 0
    for ft in new_feats:
        pt = feature_point(ft)
        if pt is None:
            outside_kept += 1
            continue
        x, y = to_aeqd(*pt)
        if not region.contains(Point(x, y)):
            outside_kept += 1
    check(outside_kept == 0,
          '%s 保留点全部在研究区内（越界 %d）' % (layer_id, outside_kept))

    # 原库中不在新库的点，必须确实在研究区外（用原始 features 的序号+坐标做差集）
    new_keys = set()
    for ft in new_feats:
        pt = feature_point(ft)
        new_keys.add((round(pt[0], 6), round(pt[1], 6)) if pt else id(ft))
    inside_dropped = 0
    for ft in old_feats:
        pt = feature_point(ft)
        key = (round(pt[0], 6), round(pt[1], 6)) if pt else id(ft)
        if key in new_keys:
            continue
        if pt is not None:
            x, y = to_aeqd(*pt)
            if region.contains(Point(x, y)):
                inside_dropped += 1
    check(inside_dropped == 0,
          '%s 剔除点全部在研究区外（误删 %d）' % (layer_id, inside_dropped))

# 原库未改动
check(md5(SRC_DB) == src_md5, '原库 md5 前后一致 %s' % src_md5[:12])

# 元数据
con = sqlite3.connect('file:%s?mode=ro' % str(OUT_DB).replace('\\', '/'), uri=True)
meta = dict(con.execute('SELECT key,value FROM qtp_filter_meta').fetchall())
con.close()
check(meta.get('buffer_km') == '100.0', '元数据 buffer_km=100')
check(meta.get('total_layers') == '23', '元数据 total_layers=23')
check(meta.get('total_features') == str(total_new), '元数据 total_features 一致')

print('\n'.join(lines))
print('\nSUMMARY: %d passed, %d failed' % (len(lines) - len(fails), len(fails)))
print('BUFFER center=(%s,%s) bbox=%s' %
      (meta.get('center_lon'), meta.get('center_lat'), meta.get('boundary_bbox')))
if fails:
    sys.exit(1)
