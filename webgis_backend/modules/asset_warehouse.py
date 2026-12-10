# -*- coding: utf-8 -*-
"""主题成品库读取工具 —— basin / economy / expert 三模块共用。

## 设计

每个主题库一张 webgis_layer 表，存「后端返回给前端的那份数据」的 gzip BLOB。
本模块只做读取与解码，不重写任何加工逻辑（与灾害成品层 disaster.py 同口径）。

## 回退策略（用户 2026-12-10 拍板：库优先 + 保留文件回退）

read_asset(db_name, layer_id, fallback_fn)：
  1. 命中库 -> 直接返回解码后的 Python 对象（进程内缓存）
  2. 库缺失 / 无该层 / 解码失败 -> 调 fallback_fn() 读原文件
  3. 兜底异常一律吞掉并记 warning，行为与改造前完全一致

动态字段（如 basin/data 的 debug_info.timestamp）不在库里，由各路由自行拼装。
"""
import gzip
import json
import logging
import os
import sqlite3
from pathlib import Path

from modules.utils import get_project_root

logger = logging.getLogger(__name__)

DB_DIR = Path(get_project_root()) / 'data' / 'processed' / 'db'
_CACHE = {}          # (db_name, layer_id) -> python obj
_BYTE_CACHE = {}     # (db_name, layer_id) -> 已解压的 JSON 字节（大图层直出用）
_MISSING = set()     # (db_name, layer_id) -> 已确认无该层，避免每条请求都查库


def _open_ro(path):
    return sqlite3.connect('file:%s?mode=ro' % str(path).replace('\\', '/'), uri=True)


def read_asset(db_name, layer_id, fallback_fn=None, as_bytes=False):
    """从主题成品库读一个图层；未命中走 fallback_fn()。

    as_bytes=True 时返回已解压的 JSON 字节（不反序列化），供冰川等大图层
    直接作为响应体吐出，省掉 json.loads + jsonify 的往返。
    """
    key = (db_name, layer_id)
    if as_bytes:
        if key in _BYTE_CACHE:
            return _BYTE_CACHE[key]
    elif key in _CACHE:
        return _CACHE[key]

    db = DB_DIR / db_name
    if db.exists() and db.stat().st_size > 0 and key not in _MISSING:
        try:
            con = _open_ro(db)
            try:
                row = con.execute(
                    'SELECT payload, encoding, feature_count FROM webgis_layer '
                    'WHERE layer_id=?', (layer_id,)).fetchone()
            finally:
                con.close()
            if row:
                payload, encoding, expected = row
                body = bytes(payload) if encoding == 'plain' else gzip.decompress(payload)
                if as_bytes:
                    _BYTE_CACHE[key] = body
                    logger.info('成品层直出(字节) %s/%s：%s 条', db_name, layer_id, expected)
                    return body
                obj = json.loads(body.decode('utf-8'))
                _CACHE[key] = obj
                logger.info('成品层直出 %s/%s：%s 条', db_name, layer_id, expected)
                return obj
            _MISSING.add(key)
            logger.warning('成品层无该图层 %s/%s，回退文件', db_name, layer_id)
        except (sqlite3.Error, OSError, ValueError, TypeError, gzip.BadGzipFile) as e:
            logger.warning('读成品层失败 %s/%s（回退文件）：%s', db_name, layer_id, e)

    if fallback_fn is None:
        return None
    return fallback_fn()


def clear_cache():
    """仅用于测试 / 重建库后刷新。"""
    _CACHE.clear()
    _BYTE_CACHE.clear()
    _MISSING.clear()
