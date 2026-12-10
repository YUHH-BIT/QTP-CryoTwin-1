# -*- coding: utf-8 -*-
"""把 23 个灾害图层的「成品」物化进 disaster_catalog.db 的 disaster_layer 表。

## 为什么要有这张表

改造前，数据库是「半成品 + 分散」：

  - ``disaster_site`` / ``disaster_event``：编目点位与事件分表存放；
  - ``disaster_legacy_feature``：旧数据集每条存一整段 geometry_json + props_json；
  - 前端真正要的「一个点位 + 嵌套 events 数组」这个结构只存在于
    ``data/processed/geo/disaster/*.geojson`` 文件里，不在库里。

于是每次请求都要在 ``_merge_layers()`` 里现场合并新旧、按坐标 5 位小数去重，
还保留一条回退到 raw GeoJSON、现场跑 pyproj 算面积的路径；
``/api/disaster/types`` 更夸张——为统计数量对 23 个图层逐个完整加载。

本脚本把成品一次算好落库，运行时一条 SELECT 即可，零合并零计算。

## 口径保证（重要）

不重写合并逻辑，直接调用后端 ``load_disaster_data(..., prefer_warehouse=False)``，
保证成品层与改造前线上返回逐字节同源。否则会出现第二套合并口径
（与当年 ``POLYGON_TITLES`` 和右侧栏两份命名表同一类错误）。

``prefer_warehouse=False`` 是必须的：否则会读到本脚本正要写的那张表。

## 存储

payload 用 gzip 压缩后以 BLOB 存入。实测 23 层全量明文 34.9 MB → gzip 10.3 MB；
其中跃动冰川编目单层 21.5 MB（593 个冰川边界多边形，20.7 MB 全是几何顶点）
压到 7.97 MB，热融滑塌事件 4.8 MB 压到 0.13 MB。

用法：
    python research/pipeline/preprocess/build_disaster_layer_db.py
    python research/pipeline/preprocess/build_disaster_layer_db.py --plain   # 存明文，便于 SQL 里直接看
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

sys.path.insert(0, str(project_root(__file__, 'webgis_backend')))
from config import DISASTER_TYPES  # noqa: E402
from modules.disaster import load_disaster_data  # noqa: E402

DB = data_dir('processed', 'db', 'disaster_catalog.db')

DDL = '''
CREATE TABLE IF NOT EXISTS disaster_layer (
    layer_id      TEXT PRIMARY KEY,
    feature_count INTEGER NOT NULL,
    encoding      TEXT NOT NULL,      -- 'gzip' | 'plain'
    payload       BLOB NOT NULL,      -- 完整 FeatureCollection
    source_bytes  INTEGER NOT NULL,   -- 压缩前字节数，便于核对体积
    built_at      TEXT NOT NULL
)
'''


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--plain', action='store_true', help='不压缩，直接存明文 JSON')
    args = ap.parse_args()
    encoding = 'plain' if args.plain else 'gzip'

    if not DB.exists():
        print('数据库不存在：%s' % DB)
        return 1

    con = sqlite3.connect(str(DB))
    con.execute(DDL)

    built_at = datetime.now().strftime('%Y-%m-%d %H:%M:%S')
    rows = []
    total_src = total_out = 0
    t0 = time.time()

    for layer_id, _filename, name in DISASTER_TYPES:
        t1 = time.time()
        fc = load_disaster_data(layer_id, prefer_warehouse=False)
        if fc is None:
            print('  [跳过] %-24s 原始数据缺失' % layer_id)
            continue
        raw = json.dumps(fc, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
        payload = raw if args.plain else gzip.compress(raw, 6)
        count = len(fc.get('features') or [])
        rows.append((layer_id, count, encoding, payload, len(raw), built_at))
        total_src += len(raw)
        total_out += len(payload)
        print('  %-24s %6d 要素  明文 %7.2f MB  %s %6.2f MB  %.1fs'
              % (layer_id, count, len(raw) / 1048576.0, encoding,
                 len(payload) / 1048576.0, time.time() - t1))

    if not rows:
        print('没有可写入的图层')
        return 1

    # 全量重建：一次事务内清空重写，避免新旧混杂
    with con:
        con.execute('DELETE FROM disaster_layer')
        con.executemany(
            'INSERT INTO disaster_layer '
            '(layer_id, feature_count, encoding, payload, source_bytes, built_at) '
            'VALUES (?, ?, ?, ?, ?, ?)', rows)
        con.execute('CREATE INDEX IF NOT EXISTS idx_layer_id ON disaster_layer(layer_id)')
    con.close()

    print('---')
    print('写入 %d 层（%s），明文合计 %.1f MB → 落库 %.1f MB，用时 %.1f s'
          % (len(rows), encoding, total_src / 1048576.0, total_out / 1048576.0,
             time.time() - t0))
    print('库文件大小 %.1f MB' % (DB.stat().st_size / 1048576.0))
    return 0


if __name__ == '__main__':
    sys.exit(main())
