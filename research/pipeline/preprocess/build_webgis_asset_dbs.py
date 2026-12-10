# -*- coding: utf-8 -*-
"""把左侧栏图层管理的 22 个图层 + 专家名录物化进 6 个主题成品库。

## 为什么要有这批库

改造前，左侧栏除灾害外的所有图层都是后端现读 GeoJSON/CSV 文件：
basin.py / economy.py 每个请求 load_json_cached 读盘，economy 还要现场
裁剪字段（GDP / 能源 / 水坝 / 水库都只留部分属性）。本脚本把「后端返回
给前端的那份数据」一次算好落库，运行时一条 SELECT 直出，零读盘零加工。

## 口径保证（重要，勿回退）

不重写任何加工逻辑，直接调用后端现有 load_*() 函数：
  - 原始 GeoJSON 类：load_json_cached 读文件（与后端 get_* 路由同一函数）
  - 加工数组类：economy.load_gdp_data / load_powerplant_data /
    load_dam_data / load_reservoir_data，expert.load_profiles + _summarize
这样成品层与改造前线上返回逐字节同源，不会出现第二套口径。

## 分库（用户 2026-12-10 拍板）

  webgis_basin.db          基础地理 4
  webgis_boundary.db       行政区划 7
  webgis_station.db        气象水文站点 2
  webgis_cryosphere.db     冰冻圈 2
  webgis_socioeconomic.db  社会经济 6
  webgis_expert.db         专家名录 1

温度/降水栅格仍走 TibetanPlateau_index.db，本次不动。

用法：
    python research/pipeline/preprocess/build_webgis_asset_dbs.py
    python research/pipeline/preprocess/build_webgis_asset_dbs.py --plain
"""
import argparse
import gzip
import json
import sqlite3
import sys
import time
from datetime import datetime
from pathlib import Path

HERE = Path(__file__).resolve()
RESEARCH = next(p for p in HERE.parents if p.name == 'research')
ROOT = RESEARCH.parent
sys.path.insert(0, str(RESEARCH))
from _paths import data_dir  # noqa: E402

BACKEND = ROOT / 'webgis_backend'
sys.path.insert(0, str(BACKEND))
from flask import Flask  # noqa: E402
from config import Config  # noqa: E402
from modules.utils import get_project_root, load_json_cached  # noqa: E402
from modules import basin, economy, expert  # noqa: E402

# expert.load_profiles() 用 current_app.config 取 CONTENT_DIR，需最小 app context
_APP = Flask(__name__)
_APP.config['CONTENT_DIR'] = Config.CONTENT_DIR
_APP.config['BASE_DIR'] = Config.BASE_DIR

DB_DIR = data_dir('processed', 'db')
DDL = '''
CREATE TABLE IF NOT EXISTS webgis_layer (
    layer_id      TEXT PRIMARY KEY,
    feature_count INTEGER NOT NULL,
    encoding      TEXT NOT NULL,
    payload       BLOB NOT NULL,
    source_bytes  INTEGER NOT NULL,
    built_at      TEXT NOT NULL
)
'''


def _geojson(relpath):
    """读原始 GeoJSON（与 basin.py 的 get_* 路由同一口径）。"""
    p = Path(get_project_root()) / relpath
    if not p.exists() or p.stat().st_size == 0:
        raise FileNotFoundError(str(p))
    d = load_json_cached(str(p))
    if not isinstance(d, dict) or 'features' not in d:
        raise ValueError('不是有效 GeoJSON: %s' % p)
    return d


def _expert_profiles():
    """专家名录（需 Flask app context，口径与 /api/expert/profiles 一致）。"""
    with _APP.app_context():
        ps = expert.load_profiles()
    return {'success': True,
            'experts': [expert._summarize(e) for e in ps],
            'count': len(ps)}


def _count(obj):
    if isinstance(obj, dict):
        f = obj.get('features')
        if isinstance(f, list):
            return len(f)
        for k in ('experts',):
            if isinstance(obj.get(k), list):
                return len(obj[k])
    if isinstance(obj, list):
        return len(obj)
    return 0


# (layer_id, 取数函数) —— 函数返回「后端回给前端的那份数据」
LAYERS = {
    'webgis_basin.db': [
        ('basin_level1', lambda: _geojson('data/raw/geo/hydrology/TP_Basins_China.geojson')),
        ('basin_level5', lambda: _geojson('data/raw/geo/hydrology/TP_China_lev05.geojson')),
        ('river',        lambda: _geojson('data/raw/geo/hydrology/TP_rivers.geojson')),
        ('lake',         lambda: _geojson('data/raw/geo/hydrology/TP_China_Lake.geojson')),
    ],
    'webgis_boundary.db': [
        ('capital_settlement', lambda: _geojson('data/raw/geo/settlement/res1_4m.geojson')),
        ('city_settlement',    lambda: _geojson('data/raw/geo/settlement/res2_4m.geojson')),
        ('settlement',         lambda: _geojson('data/raw/geo/settlement/XianCh_point.geojson')),
        ('boundary_country',   lambda: _geojson('data/raw/geo/boundary/bou1_4m.geojson')),
        ('boundary_province',  lambda: _geojson('data/raw/geo/boundary/bou2_4m.geojson')),
        ('boundary_city',      lambda: _geojson('data/raw/geo/boundary/bou3_4m.geojson')),
        ('boundary_county',    lambda: _geojson('data/raw/geo/boundary/bou4_4m.geojson')),
    ],
    'webgis_station.db': [
        ('hydrology_station', lambda: _geojson('data/raw/geo/station/TP_Stations.geojson')),
        ('weather_station',   lambda: _geojson('data/raw/geo/station/weather_station.geojson')),
    ],
    'webgis_cryosphere.db': [
        ('glacier',    lambda: _geojson('data/raw/geo/cryosphere/TP_China_glaciers.geojson')),
        ('permafrost', lambda: _geojson('data/raw/geo/cryosphere/TP_China_permafrost.geojson')),
    ],
    'webgis_socioeconomic.db': [
        ('gdp',         economy.load_gdp_data),
        ('railway',     lambda: _geojson('data/raw/geo/infrastructure/rai_4m.geojson')),
        ('road',        lambda: _geojson('data/raw/geo/infrastructure/roa_4m.geojson')),
        ('powerplant',  economy.load_powerplant_data),
        ('dam',         economy.load_dam_data),
        ('reservoir',   economy.load_reservoir_data),
    ],
    'webgis_expert.db': [
        ('expert_profiles', lambda: _expert_profiles()),
    ],
}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--plain', action='store_true', help='不压缩，存明文 JSON')
    args = ap.parse_args()
    encoding = 'plain' if args.plain else 'gzip'

    built_at = datetime.now().strftime('%Y-%m-%d %H:%M:%S')
    t_all = time.time()
    grand_src = grand_out = 0
    grand_layers = 0

    for dbname, layers in LAYERS.items():
        db = DB_DIR / dbname
        con = sqlite3.connect(str(db))
        con.execute(DDL)
        rows = []
        t0 = time.time()
        src_total = out_total = 0
        for layer_id, fn in layers:
            t1 = time.time()
            obj = fn()
            raw = json.dumps(obj, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
            payload = raw if args.plain else gzip.compress(raw, 6)
            cnt = _count(obj)
            rows.append((layer_id, cnt, encoding, payload, len(raw), built_at))
            src_total += len(raw)
            out_total += len(payload)
            print('  %-22s %7d 条  明文 %7.2f MB  %s %7.2f MB  %.1fs'
                  % (layer_id, cnt, len(raw) / 1048576.0, encoding,
                     len(payload) / 1048576.0, time.time() - t1))
        with con:
            con.execute('DELETE FROM webgis_layer')
            con.executemany(
                'INSERT INTO webgis_layer '
                '(layer_id, feature_count, encoding, payload, source_bytes, built_at) '
                'VALUES (?, ?, ?, ?, ?, ?)', rows)
            con.execute('CREATE INDEX IF NOT EXISTS idx_wl_layer_id ON webgis_layer(layer_id)')
        con.close()
        grand_src += src_total
        grand_out += out_total
        grand_layers += len(rows)
        print('%s: %d 层, 明文 %.1f MB -> %.1f MB, %.1fs, 库 %.1f MB'
              % (dbname, len(rows), src_total / 1048576.0, out_total / 1048576.0,
                 time.time() - t0, db.stat().st_size / 1048576.0))

    print('---')
    print('合计 %d 层, 明文 %.1f MB -> %.1f MB, 用时 %.1f s'
          % (grand_layers, grand_src / 1048576.0, grand_out / 1048576.0,
             time.time() - t_all))


if __name__ == '__main__':
    main()
