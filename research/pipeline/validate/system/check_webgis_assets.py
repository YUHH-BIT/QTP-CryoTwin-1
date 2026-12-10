# -*- coding: utf-8 -*-
"""新旧口径对账：成品库 payload vs 原路径现算结果，逐字节 md5 比对。

用法：
    python research/pipeline/validate/system/check_webgis_assets.py
"""
import gzip
import hashlib
import json
import sqlite3
import sys
from pathlib import Path

HERE = Path(__file__).resolve()
RESEARCH = next(p for p in HERE.parents if p.name == 'research')
ROOT = RESEARCH.parent
DB_DIR = ROOT / 'data' / 'processed' / 'db'
sys.path.insert(0, str(RESEARCH))
sys.path.insert(0, str(ROOT / 'webgis_backend'))

from flask import Flask  # noqa: E402
from config import Config  # noqa: E402
from modules.utils import load_json_cached  # noqa: E402
from modules import economy, expert  # noqa: E402

APP = Flask(__name__)
APP.config['CONTENT_DIR'] = Config.CONTENT_DIR
APP.config['BASE_DIR'] = Config.BASE_DIR


def _geojson(rel):
    p = ROOT / rel
    d = load_json_cached(str(p))
    return d


def _expert():
    with APP.app_context():
        ps = expert.load_profiles()
    return {'success': True,
            'experts': [expert._summarize(e) for e in ps], 'count': len(ps)}


# (db, layer_id, 原口径函数)
CHECKS = [
    ('webgis_basin.db', 'basin_level1', lambda: _geojson('data/raw/geo/hydrology/TP_Basins_China.geojson')),
    ('webgis_basin.db', 'basin_level5', lambda: _geojson('data/raw/geo/hydrology/TP_China_lev05.geojson')),
    ('webgis_basin.db', 'river',        lambda: _geojson('data/raw/geo/hydrology/TP_rivers.geojson')),
    ('webgis_basin.db', 'lake',         lambda: _geojson('data/raw/geo/hydrology/TP_China_Lake.geojson')),
    ('webgis_boundary.db', 'capital_settlement', lambda: _geojson('data/raw/geo/settlement/res1_4m.geojson')),
    ('webgis_boundary.db', 'city_settlement',    lambda: _geojson('data/raw/geo/settlement/res2_4m.geojson')),
    ('webgis_boundary.db', 'settlement',         lambda: _geojson('data/raw/geo/settlement/XianCh_point.geojson')),
    ('webgis_boundary.db', 'boundary_country',   lambda: _geojson('data/raw/geo/boundary/bou1_4m.geojson')),
    ('webgis_boundary.db', 'boundary_province',  lambda: _geojson('data/raw/geo/boundary/bou2_4m.geojson')),
    ('webgis_boundary.db', 'boundary_city',      lambda: _geojson('data/raw/geo/boundary/bou3_4m.geojson')),
    ('webgis_boundary.db', 'boundary_county',    lambda: _geojson('data/raw/geo/boundary/bou4_4m.geojson')),
    ('webgis_station.db', 'hydrology_station',   lambda: _geojson('data/raw/geo/station/TP_Stations.geojson')),
    ('webgis_station.db', 'weather_station',     lambda: _geojson('data/raw/geo/station/weather_station.geojson')),
    ('webgis_cryosphere.db', 'glacier',    lambda: _geojson('data/raw/geo/cryosphere/TP_China_glaciers.geojson')),
    ('webgis_cryosphere.db', 'permafrost', lambda: _geojson('data/raw/geo/cryosphere/TP_China_permafrost.geojson')),
    ('webgis_socioeconomic.db', 'gdp',        lambda: json.loads(json.dumps(economy.load_gdp_data(), ensure_ascii=False, separators=(',', ':')))),
    ('webgis_socioeconomic.db', 'railway',     lambda: _geojson('data/raw/geo/infrastructure/rai_4m.geojson')),
    ('webgis_socioeconomic.db', 'road',        lambda: _geojson('data/raw/geo/infrastructure/roa_4m.geojson')),
    ('webgis_socioeconomic.db', 'powerplant',  lambda: json.loads(json.dumps(economy.load_powerplant_data(), ensure_ascii=False, separators=(',', ':')))),
    ('webgis_socioeconomic.db', 'dam',         lambda: json.loads(json.dumps(economy.load_dam_data(), ensure_ascii=False, separators=(',', ':')))),
    ('webgis_socioeconomic.db', 'reservoir',   lambda: json.loads(json.dumps(economy.load_reservoir_data(), ensure_ascii=False, separators=(',', ':')))),
    ('webgis_expert.db', 'expert_profiles', lambda: _expert()),
]


def main():
    fail = 0
    for db_name, layer_id, fn in CHECKS:
        db = DB_DIR / db_name
        con = sqlite3.connect('file:%s?mode=ro' % str(db).replace('\\', '/'), uri=True)
        row = con.execute(
            'SELECT payload, encoding, feature_count FROM webgis_layer WHERE layer_id=?',
            (layer_id,)).fetchone()
        con.close()
        if not row:
            print('  [FAIL] %-24s 库里无此层' % layer_id)
            fail += 1
            continue
        payload, enc, cnt = row
        wh = hashlib.md5(payload).hexdigest() if enc == 'plain' else hashlib.md5(gzip.decompress(payload)).hexdigest()

        # 原口径：不经过 read_asset（它会命中库），直接调底层函数
        obj = fn()
        raw = json.dumps(obj, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
        oh = hashlib.md5(raw).hexdigest()
        ok = (wh == oh)
        print('  [%s] %-24s 库=%s 原=%s 条=%d' %
              ('OK  ' if ok else 'FAIL', layer_id, wh[:8], oh[:8], cnt))
        if not ok:
            fail += 1
    print('---')
    print('合计 %d 层，失败 %d' % (len(CHECKS), fail))
    return 1 if fail else 0


if __name__ == '__main__':
    sys.exit(main())
