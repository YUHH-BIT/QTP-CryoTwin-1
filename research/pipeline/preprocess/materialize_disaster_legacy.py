# -*- coding: utf-8 -*-
"""P1b：把 8 个 legacy 灾害图层物化进 disaster_catalog.db（单一事实源）

背景
----
雪崩/风吹雪危害范围面只有 Id 一个字段，没有面积属性；旧数据里时间/成因/灾情
的字段名、类型、语义又五花八门。此前这些归一化和面积计算都发生在 API 请求时
（disaster.py 的 _normalize_legacy），每次启动后第一遍请求都要重算，且面积依赖
pyproj 在运行时算。

本脚本把这一层预处理前移到 ETL 阶段：
  1. 复用 disaster.py 里的归一化逻辑（import 同一份函数，不复制代码）
  2. 把每个 legacy 要素归一化成「点位属性 + events[]」结构
  3. 面要素的几何面积在此算好，作为 events[].details 的一条属性写死
  4. 整条要素（含几何）以 JSON 存进 disaster_legacy_feature 表

后端 load_disaster_data 优先读这张表；表不存在或损坏时回退旧路径。
前端契约（/api/disaster/<type> 返回 FeatureCollection）完全不变。

运行：.runtime/python/python.exe research/pipeline/preprocess/materialize_disaster_legacy.py
"""
import sys
from pathlib import Path

sys.path.insert(0, str(next(p for p in Path(__file__).resolve().parents if p.name == 'research')))
from _paths import project_root, data_dir  # noqa: E402

_LOG = data_dir('interim', 'materialize_legacy_run.log')
_LOG.parent.mkdir(parents=True, exist_ok=True)
_fh = open(_LOG, 'w', encoding='utf-8', buffering=1)
sys.stdout = _fh
sys.stderr = _fh

import json  # noqa: E402
import sqlite3  # noqa: E402

BE = project_root(__file__, 'webgis_backend')
sys.path.insert(0, str(BE))
from config import DISASTER_TYPES  # noqa: E402
from modules import disaster as dz  # noqa: E402

DB = data_dir('processed', 'db', 'disaster_catalog.db')
REPORT = data_dir('interim', 'materialize_legacy_report.txt')
RAW_GEO = data_dir('raw', 'geo', 'disaster')


def main():
    if not DB.exists():
        raise SystemExit('找不到数据库，请先运行 build_disaster_catalog.py：%s' % DB)

    con = sqlite3.connect(str(DB))
    cur = con.cursor()
    cur.execute('''
        CREATE TABLE IF NOT EXISTS disaster_legacy_feature (
            fid          INTEGER PRIMARY KEY AUTOINCREMENT,
            type_code    TEXT NOT NULL,
            geometry_json TEXT NOT NULL,
            props_json   TEXT NOT NULL,
            area_km2     REAL,
            UNIQUE(type_code, fid)
        )
    ''')
    cur.execute('CREATE INDEX IF NOT EXISTS idx_legacy_type ON disaster_legacy_feature(type_code)')

    report = []
    report.append('=' * 66)
    report.append('Legacy 图层物化入库报告')
    report.append('DB: %s' % DB)
    report.append('=' * 66)

    # 每个类型：清掉旧行，重新归一化写入
    for type_code, filename, cn_name in DISASTER_TYPES:
        if not filename:  # 仅编目数据，没有 legacy 图层
            continue
        path = RAW_GEO / filename
        if not path.exists():
            report.append('%-22s 跳过（原始文件不存在 %s）' % (type_code, filename))
            continue

        with open(path, 'r', encoding='utf-8') as f:
            legacy = json.load(f)

        # 复用后端的同一份归一化逻辑；面积在 _normalize_legacy_feature 里已算好
        # 并作为 details 的一条写进事件，不再在运行时计算。
        norm = dz._normalize_legacy(legacy, type_code, str(path))
        feats = norm.get('features', []) if norm else []

        cur.execute('DELETE FROM disaster_legacy_feature WHERE type_code=?', (type_code,))
        n_area = 0
        for feat in feats:
            geom = feat.get('geometry') or {}
            props = feat.get('properties') or {}
            # 面积从 details 里读取（同一份计算结果，不重复算），统一换算成 km²
            # 存列里便于查询统计；details 里仍保留各数据集原本的单位（m² / km²）。
            area = None
            for ev in props.get('events') or []:
                for row in ev.get('details') or []:
                    if row.get('k') != '面积':
                        continue
                    v = str(row.get('v', '')).strip()
                    try:
                        if v.endswith('km²'):
                            area = float(v.replace('km²', '').strip())
                        elif v.endswith('m²'):
                            area = float(v.replace('m²', '').strip()) / 1e6
                    except ValueError:
                        pass
                    break
                if area is not None:
                    break
            if area is not None:
                n_area += 1
            cur.execute(
                'INSERT INTO disaster_legacy_feature '
                '(type_code, geometry_json, props_json, area_km2) VALUES (?,?,?,?)',
                (type_code,
                 json.dumps(geom, ensure_ascii=False),
                 json.dumps(props, ensure_ascii=False),
                 area))

        n_ev = sum(len(f['properties'].get('events') or []) for f in feats)
        report.append('%-22s %-14s 要素=%4d  事件=%4d  带面积=%4d'
                      % (type_code, cn_name, len(feats), n_ev, n_area))

    con.commit()
    total = cur.execute('SELECT COUNT(*) FROM disaster_legacy_feature').fetchone()[0]
    with_area = cur.execute('SELECT COUNT(*) FROM disaster_legacy_feature WHERE area_km2 IS NOT NULL').fetchone()[0]
    report.append('')
    report.append('合计：%d 个 legacy 要素入库，其中 %d 个带面积' % (total, with_area))
    report.append('说明：面积来自面要素几何（雪崩/风吹雪）或数据集自带属性（RTS area、跃动冰川 Area），')
    report.append('      area_km2 列统一为 km²；details 里保留原单位。纯点要素无面积。')
    con.close()

    REPORT.write_text('\n'.join(report), encoding='utf-8')
    print('\n'.join(report))
    print('\n报告 ->', REPORT)


if __name__ == '__main__':
    import traceback
    try:
        main()
    except BaseException:
        traceback.print_exc()
    finally:
        try:
            sys.stdout.flush()
            sys.stderr.flush()
        except Exception:
            pass
        _fh.close()
