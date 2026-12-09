# -*- coding: utf-8 -*-
"""冰冻圈灾害数据集 → disaster_catalog.db 的 ETL（P1）

输入
----
data/raw/disaster_catalog/冰冻圈灾害数据集.xlsx
    单表 10 列，含两套拼在一起的数据：
      - 事件编目段 R2-R1931（1930 条）：类型/国家/地名/规模/致灾因子齐全
      - 热融滑塌段 R1934-R8823（6890 条）：单一来源点位时序，后 5 列不适用

输出
----
data/interim/disaster_catalog_clean.csv   中间态，供人工核对
data/processed/db/disaster_catalog.db     事实层：disaster_site + disaster_event
data/interim/etl_report.txt               对账报告

已定口径（2026-12-08 与用户逐项确认）
------------------------------------
1  并存新增，不改现有 8 个 GeoJSON
2  按点位聚合（精确坐标），一个点位下挂多次事件
3  泥石流 → glacier_debris_flow（第 9 类）
4  冰川滑塌 → glacier_collapse（第 10 类）
5  旧数据后续以 dataset='legacy' 入库（本脚本不处理）
6  不可信坐标不上图：district_placeholder / missing
7  G13 完全重复行删除；G1/G4/G8 共 6 条 status='excluded'
8  3 位小数（≈100m）视为可用，仅标 approx_100m
9  点位粒度 = 精确坐标
10 2026-12-09：原始 Excel 的 18 种类型 1:1 建 type_code，不再合并成 7 类；
   雪崩 7 种、湖溃决 3 种、洪水 3 种、泥石流 2 种各自独立，新增 12 类
"""
import sys
from pathlib import Path

sys.path.insert(0, str(next(p for p in Path(__file__).resolve().parents if p.name == 'research')))
from _paths import data_dir  # noqa: E402

# 运行日志落到 data/interim/，不污染源码目录；行缓冲保证异常preceding内容也能落盘
_LOG_PATH = data_dir('interim', 'etl_run.log')
_LOG_PATH.parent.mkdir(parents=True, exist_ok=True)
_LOG = open(_LOG_PATH, 'w', encoding='utf-8', buffering=1)
sys.stdout = _LOG
sys.stderr = _LOG

import csv  # noqa: E402
import json  # noqa: E402
import re  # noqa: E402
import shutil  # noqa: E402
import sqlite3  # noqa: E402
from collections import Counter, defaultdict  # noqa: E402
from datetime import date, datetime  # noqa: E402

from openpyxl import load_workbook  # noqa: E402

sys.path.insert(0, str(next(p for p in Path(__file__).resolve().parents if p.name == 'research')))
from _paths import data_dir  # noqa: E402

from openpyxl import load_workbook  # noqa: E402

# ---------------------------------------------------------------- 路径
RAW_XLSX = data_dir('raw', 'disaster_catalog', '冰冻圈灾害数据集.xlsx')
DESKTOP_XLSX = Path(r'D:\桌面\冰冻圈灾害数据集.xlsx')
CSV_OUT = data_dir('interim', 'disaster_catalog_clean.csv')
DB_OUT = data_dir('processed', 'db', 'disaster_catalog.db')
REPORT = data_dir('interim', 'etl_report.txt')

# ---------------------------------------------------------------- 常量
HEADER_ROW = 1
CATALOG_RANGE = (2, 1931)      # 事件编目段
RTS_RANGE = (1934, 8823)       # 热融滑塌段

# G13 R1720 完全重复 → 删除；G1/G4/G8 → 保留记录但标 excluded
DROP_ROWS = {1720}
EXCLUDE_ROWS = {218, 219, 1086, 1087, 1590, 1591}

# 原始类型 → (type_code, subtype)。key 为去空白后的原文
#
# 2026-12-09 口径调整（用户拍板）：尊重原始 Excel 第 5 列已标注的 18 种类型，
# 不再把 7 种雪崩合并成 avalanche_hazard、3 种湖溃决合并成 glacial_lake_floods、
# 2 种泥石流合并成 glacier_debris_flow。原始类型缺什么类型码就新建什么。
# subtype 仍保留原文细分值，供事件详情展示；type_code 为弹窗/图层的一级分类。
TYPE_EXACT = {
    # 洪水类
    '冰湖溃决洪水': ('glacial_lake_floods', '冰湖'),
    '冰碛湖溃决洪水': ('moraine_lake_floods', '冰碛湖'),
    '冰坝湖溃决洪水': ('ice_dam_lake_floods', '冰坝湖'),
    '滑坡坝溃决洪水': ('landslide_dam_floods', '滑坡坝'),
    '融雪型洪水': ('snowmelt_floods', '融雪型'),
    '冰川混合型洪水': ('mixed_floods', '冰川混合型'),
    '冰川融水型洪水': ('glacier_melt_floods', '冰川融水型'),
    # 雪崩 / 崩塌类
    '板状雪崩': ('slab_avalanche', '板状'),
    '雪崩': ('snow_avalanche', None),
    '湿雪雪崩': ('wet_snow_avalanche', '湿雪'),
    '冰雪雪崩': ('ice_snow_avalanche', '冰雪'),
    '冰崩': ('ice_avalanche', '冰崩'),
    '冰岩崩': ('ice_rock_avalanche', '冰岩崩'),
    '岩崩': ('rock_avalanche', '岩崩'),
    # 泥石流 / 滑塌 / 冻土
    '冰川泥石流': ('glacier_debris_flow', '冰川泥石流'),
    '泥石流': ('debris_flow', '泥石流'),
    '冰川滑塌': ('glacier_collapse', '冰川滑塌'),
    '热融滑塌': ('rts_qtp', None),
}

TYPE_NAMES = {
    # legacy 数据集（与原始 Excel 无关，保留原类型码）
    'rainfall_floods': '降雨型洪水',
    'glacier_surging': '冰川跃动',
    'avalanche_hazard': '雪崩危害',
    'blizzard_hazard': '风吹雪危害',
    # 新编目：洪水
    'snowmelt_floods': '融雪型洪水',
    'glacial_lake_floods': '冰湖溃决型洪水',
    'moraine_lake_floods': '冰碛湖溃决型洪水',
    'ice_dam_lake_floods': '冰坝湖溃决型洪水',
    'landslide_dam_floods': '滑坡堰塞湖溃决型洪水',
    'mixed_floods': '混合型洪水',
    'glacier_melt_floods': '冰川融水型洪水',
    # 新编目：雪崩 / 崩塌
    'slab_avalanche': '板状雪崩',
    'snow_avalanche': '雪崩',
    'wet_snow_avalanche': '湿雪雪崩',
    'ice_snow_avalanche': '冰雪雪崩',
    'ice_avalanche': '冰崩',
    'ice_rock_avalanche': '冰岩崩',
    'rock_avalanche': '岩崩',
    # 新编目：泥石流 / 滑塌 / 冻土
    'glacier_debris_flow': '冰川泥石流',
    'debris_flow': '泥石流',
    'glacier_collapse': '冰川滑塌',
    'rts_qtp': '热融滑塌',
}

# 点位粒度阈值：事件数达到此值、或坐标小数位 ≤2 的，标为 area（河段/区级占位）
AREA_EVENT_THRESHOLD = 20


def dec_places(x):
    """坐标保留了几位小数（判断精度用）。"""
    s = repr(float(x))
    return len(s.split('.')[1].rstrip('0')) if '.' in s else 0


def _norm_key(s):
    """地名比较用的归一化：去空白、全角逗号转半角、小写。"""
    if not s:
        return None
    return re.sub(r'\s+', '', str(s).replace('，', ',').replace('、', ',')).lower()


def split_location(s):
    """把 'Arakht, Shighnan, Badakhshan' 拆成 (主名, 行政区域)。

    先剥掉 NA / Unnamed / Unknown 前缀，再按逗号分段；无地名时返回 (None, None)。
    """
    if not s:
        return (None, None)
    t = str(s).strip()
    prev = None
    while prev != t:
        prev = t
        t = RE_STOP_PREFIX.sub('', t).strip()
    if not t:
        return (None, None)
    parts = [p.strip() for p in RE_NAME_SPLIT.split(t) if p.strip()]
    if not parts:
        return (None, None)
    admin = ' / '.join(parts[1:]) if len(parts) > 1 else None
    return (parts[0], admin)


# ---------------------------------------------------------------- 时间解析
RE_YEAR_ONLY = re.compile(r'^(?:19|20)\d{2}$')
RE_YEAR_CN = re.compile(r'^((?:19|20)\d{2})\s*年$')
RE_RANGE_Y = re.compile(r'((?:19|20)\d{2})\s*(?:年)?\s*[-—–~至]\s*((?:19|20)\d{2})')
RE_RANGE_M = re.compile(
    r'((?:19|20)\d{2})\s*年\s*(\d{1,2})\s*月\s*[-—–~至]\s*(?:(\d{1,2})\s*月)?'
)
RE_FUZZY_CN = re.compile(r'((?:19|20)\d{2})\s*年?\s*(?:以前|之前|前)')
RE_FUZZY_EN = re.compile(r'(?:before|prior to)\s*((?:19|20)\d{2})', re.I)
RE_YMD = re.compile(r'((?:19|20)\d{2})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})')
RE_YM = re.compile(r'((?:19|20)\d{2})\s*[-/.年]\s*(\d{1,2})\s*月?')


def clean_type(s):
    """去掉全角/半角括号内的英文与尾部空白，便于查表。"""
    if not s:
        return ''
    t = str(s).strip()
    t = re.sub(r'[（(]\s*[A-Za-z ,.&\-]+\s*[)）]', '', t)
    return t.strip()


def map_type(raw):
    """原文 → (type_code, subtype)；查不到时按关键词兜底。

    兜底只做「明确无歧义」的匹配，绝不把含「洪水」二字的原文一律归成融雪型——
    那会把冰碛湖/冰坝湖/滑坡坝/混合型等不同成因的洪水错误合并到一起。
    """
    key = clean_type(raw)
    if key in TYPE_EXACT:
        return TYPE_EXACT[key]
    t = str(raw or '')
    # 顺序：长的、特定的先判，避免「冰岩崩」被「岩崩」截走
    if '热融滑塌' in t:
        return TYPE_EXACT['热融滑塌']
    if '冰川滑塌' in t:
        return TYPE_EXACT['冰川滑塌']
    if '冰川泥石流' in t:
        return TYPE_EXACT['冰川泥石流']
    if '泥石流' in t:
        return TYPE_EXACT['泥石流']
    if '冰碛湖' in t:
        return TYPE_EXACT['冰碛湖溃决洪水']
    if '冰坝湖' in t:
        return TYPE_EXACT['冰坝湖溃决洪水']
    if '冰湖' in t:
        return TYPE_EXACT['冰湖溃决洪水']
    if '滑坡坝' in t:
        return TYPE_EXACT['滑坡坝溃决洪水']
    if '冰川混合型洪水' in t:
        return TYPE_EXACT['冰川混合型洪水']
    if '冰川融水型洪水' in t:
        return TYPE_EXACT['冰川融水型洪水']
    if '融雪' in t:
        return TYPE_EXACT['融雪型洪水']
    if '板状雪崩' in t:
        return TYPE_EXACT['板状雪崩']
    if '湿雪雪崩' in t:
        return TYPE_EXACT['湿雪雪崩']
    if '冰雪雪崩' in t:
        return TYPE_EXACT['冰雪雪崩']
    if '冰岩崩' in t:
        return TYPE_EXACT['冰岩崩']
    if '岩崩' in t:
        return TYPE_EXACT['岩崩']
    if '冰崩' in t:
        return TYPE_EXACT['冰崩']
    if '雪崩' in t:
        return TYPE_EXACT['雪崩']
    return (None, None)


def fmt_precision(fmt):
    """由单元格数字格式判断日期精度。"""
    f = fmt or ''
    if '日' in f:
        return 'day'
    if '月' in f:
        return 'month'
    if 'y' in f.lower() or '年' in f:
        return 'day' if 'd' in f.lower() else ('month' if 'm' in f.lower() else 'year')
    return 'day'


def parse_time(value, fmt):
    """返回 (year_start, year_end, date_start, precision)。"""
    if value is None or (isinstance(value, str) and not value.strip()):
        return (None, None, None, 'unknown')

    if isinstance(value, (datetime, date)):
        prec = fmt_precision(fmt)
        y, m, d = value.year, value.month, value.day
        if prec == 'day':
            return (y, y, '%04d-%02d-%02d' % (y, m, d), 'day')
        if prec == 'month':
            return (y, y, '%04d-%02d' % (y, m), 'month')
        return (y, y, '%04d' % y, 'year')

    if isinstance(value, (int, float)):
        # 未转成 datetime 的日期序列值
        try:
            d0 = datetime(1899, 12, 30) + __import__('datetime').timedelta(days=float(value))
        except Exception:
            return (None, None, None, 'unknown')
        prec = fmt_precision(fmt)
        y, m, d = d0.year, d0.month, d0.day
        if prec == 'day':
            return (y, y, '%04d-%02d-%02d' % (y, m, d), 'day')
        if prec == 'month':
            return (y, y, '%04d-%02d' % (y, m), 'month')
        return (y, y, '%04d' % y, 'year')

    s = str(value).strip()
    if not s or s.upper() in ('NA', 'N/A', 'NONE', 'NULL', '-'):
        return (None, None, None, 'unknown')

    m = RE_YMD.search(s)
    if m:
        y, mo, d = int(m.group(1)), int(m.group(2)), int(m.group(3))
        return (y, y, '%04d-%02d-%02d' % (y, mo, d), 'day')

    if RE_FUZZY_CN.search(s) or RE_FUZZY_EN.search(s):
        mm = RE_FUZZY_CN.search(s) or RE_FUZZY_EN.search(s)
        y = int(mm.group(1))
        return (y, y, None, 'fuzzy')

    m = RE_RANGE_M.search(s)
    if m:
        y1, m1 = int(m.group(1)), int(m.group(2))
        if m.group(3):
            return (y1, y1, None, 'range')
        y2 = y1 + 1 if m1 >= 11 else y1
        return (y1, y2, None, 'range')

    m = RE_RANGE_Y.search(s)
    if m:
        return (int(m.group(1)), int(m.group(2)), None, 'range')

    m = RE_YM.search(s)
    if m:
        y, mo = int(m.group(1)), int(m.group(2))
        return (y, y, '%04d-%02d' % (y, mo), 'month')

    if RE_YEAR_CN.search(s):
        y = int(RE_YEAR_CN.search(s).group(1))
        return (y, y, '%04d' % y, 'year')

    if RE_YEAR_ONLY.search(s):
        y = int(s)
        return (y, y, '%04d' % y, 'year')

    m = re.search(r'((?:19|20)\d{2})', s)
    if m:
        y = int(m.group(1))
        return (y, y, None, 'fuzzy')

    return (None, None, None, 'unknown')


# ---------------------------------------------------------------- 规模解析
RE_DEATHS = [re.compile(r'死亡\s*(\d+)\s*人'), re.compile(r'(\d+)\s*人死亡')]
RE_INJURED = [re.compile(r'受伤\s*(\d+)\s*人'), re.compile(r'(\d+)\s*人受伤')]
RE_DISPLACED = re.compile(r'(?:转移安置|转移|疏散|撤离)\s*(\d+)\s*人')
RE_ITEMS = re.compile(r'([\u4e00-\u9fa5]{2,10}?)\s*([\d.]+)\s*(人|间|座|头|公顷|亩|公里|千米|万|亿|辆|处|个|村庄|户)')


# ---------------------------------------------------------------- 地名归一
RE_STOP_PREFIX = re.compile(r'^(?:n/?a|unnamed|unknown|未知)\b[\s,，、]*', re.I)
RE_NAME_SPLIT = re.compile(r'[,，、;；]')


def primary_name(s):
    """取地名的「主名」用于判定是否同一地点。

    'NA, Hushe' / 'Hushe'                 -> hushe
    'Unnamed，Aksay' / 'Aksay'            -> aksay
    'Ghulkin, Hunza' / 'Ghulkin，Ghulkin' -> ghulkin
    'Arakht, Shighnan, Badakhshan'        -> arakht
    """
    if not s:
        return None
    t = str(s).strip()
    prev = None
    while prev != t:
        prev = t
        t = RE_STOP_PREFIX.sub('', t).strip()
    if not t:
        return None
    head = RE_NAME_SPLIT.split(t)[0].strip()
    head = re.sub(r'\s+', '', head).lower()
    return head or None


def parse_scale(text):
    """从自由文本规模描述里抽出伤亡数与损失条目。"""
    if not text:
        return (None, None, None, None)
    s = str(text)
    deaths = injured = displaced = None
    for rx in RE_DEATHS:
        m = rx.search(s)
        if m:
            deaths = int(m.group(1))
            break
    for rx in RE_INJURED:
        m = rx.search(s)
        if m:
            injured = int(m.group(1))
            break
    m = RE_DISPLACED.search(s)
    if m:
        displaced = int(m.group(1))
    items = [{'item': a.strip(), 'value': float(b), 'unit': c} for a, b, c in RE_ITEMS.findall(s)]
    return (deaths, injured, displaced, items or None)


# ---------------------------------------------------------------- 读取
def load_rows():
    if not RAW_XLSX.exists():
        if not DESKTOP_XLSX.exists():
            raise SystemExit('找不到原始数据：%s' % DESKTOP_XLSX)
        RAW_XLSX.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(DESKTOP_XLSX, RAW_XLSX)

    wb = load_workbook(str(RAW_XLSX), data_only=True, read_only=False)
    ws = wb[wb.sheetnames[0]]
    out = []
    for row in ws.iter_rows(min_row=HEADER_ROW + 1, max_col=10):
        r = next(iter(row)).row
        vals = [c.value for c in row]
        fmts = [c.number_format for c in row]
        if all(v is None or (isinstance(v, str) and not v.strip()) for v in vals):
            continue
        out.append((r, vals, fmts))
    wb.close()
    return out


# ---------------------------------------------------------------- 主流程
def main():
    rows = load_rows()
    report = []
    report.append('=' * 66)
    report.append('冰冻圈灾害数据集 ETL 对账报告')
    report.append('源文件: %s' % RAW_XLSX)
    report.append('=' * 66)

    catalog_rows = [(r, v, f) for r, v, f in rows if CATALOG_RANGE[0] <= r <= CATALOG_RANGE[1]]
    rts_rows = [(r, v, f) for r, v, f in rows if RTS_RANGE[0] <= r <= RTS_RANGE[1]]
    report.append('读入有效行: 编目段 %d 条 / 热融滑塌段 %d 条 / 合计 %d 条'
                  % (len(catalog_rows), len(rts_rows), len(catalog_rows) + len(rts_rows)))

    records = []
    for r, v, f in catalog_rows:
        if r in DROP_ROWS:
            continue
        t_raw = '' if v[5] is None else str(v[5])
        code, subtype = map_type(t_raw)
        ys, ye, dstart, prec = parse_time(v[0], f[0])
        deaths, injured, displaced, items = parse_scale(v[6])
        rec = {
            'src_row': r,
            'segment': 'event_catalog',
            'dataset': 'catalog',
            'status': 'excluded' if r in EXCLUDE_ROWS else 'active',
            'type_raw': t_raw.strip(),
            'type_code': code,
            'subtype': subtype,
            'country': None if v[2] is None else str(v[2]).strip(),
            'location_raw': None if v[1] is None else str(v[1]).strip(),
            'lon': None,
            'lat': None,
            'coord_quality': None,
            'year_start': ys, 'year_end': ye,
            'date_start': dstart, 'time_precision': prec,
            'time_raw': None if v[0] is None else str(v[0]),
            'cause_raw': None if v[7] is None else str(v[7]).strip(),
            'deaths': deaths, 'injured': injured, 'displaced': displaced,
            'damage_json': json.dumps(items, ensure_ascii=False) if items else None,
            'scale_raw': None if v[6] is None else str(v[6]).strip(),
            'source_text': None if v[8] is None else str(v[8]).strip(),
            'remark': None if v[9] is None else str(v[9]).strip(),
        }
        try:
            rec['lon'] = float(str(v[3]).strip())
            rec['lat'] = float(str(v[4]).strip())
        except Exception:
            rec['lon'] = rec['lat'] = None
        records.append(rec)

    # 热融滑塌段：后 5 列不适用
    for r, v, f in rts_rows:
        t_raw = '' if v[5] is None else str(v[5])
        code, subtype = map_type(t_raw)
        ys, ye, dstart, prec = parse_time(v[0], f[0])
        rec = {
            'src_row': r, 'segment': 'rts_swath', 'dataset': 'catalog', 'status': 'active',
            'type_raw': t_raw.strip(), 'type_code': code, 'subtype': subtype,
            'country': None, 'location_raw': None,
            'lon': None, 'lat': None, 'coord_quality': None,
            'year_start': ys, 'year_end': ye,
            'date_start': dstart, 'time_precision': prec,
            'time_raw': None if v[0] is None else str(v[0]),
            'cause_raw': None, 'deaths': None, 'injured': None, 'displaced': None,
            'damage_json': None, 'scale_raw': None,
            'source_text': None if v[8] is None else str(v[8]).strip(),
            'remark': None,
        }
        try:
            rec['lon'] = float(str(v[3]).strip())
            rec['lat'] = float(str(v[4]).strip())
        except Exception:
            rec['lon'] = rec['lat'] = None
        records.append(rec)

    # ---- 坐标质量：先统计同一坐标下的地名种类
    #     地名须先归一，否则 'Aksay' 与 'Unnamed，Aksay'、'Ghulkin' 与 'Ghulkin, Hunza'
    #     会被当成两个地点，把真实点位误判成区级占位。
    pos_names = defaultdict(set)
    for rec in records:
        if rec['lon'] is None or rec['lat'] is None:
            continue
        key = (round(rec['lon'], 9), round(rec['lat'], 9))
        nm = primary_name(rec['location_raw'])
        if nm:
            pos_names[key].add(nm)

    # dec_places 已提到模块级
    for rec in records:
        if rec['lon'] is None or rec['lat'] is None:
            rec['coord_quality'] = 'missing'
            continue
        key = (round(rec['lon'], 9), round(rec['lat'], 9))
        if len(pos_names.get(key, ())) > 1:
            rec['coord_quality'] = 'district_placeholder'
        elif max(dec_places(rec['lon']), dec_places(rec['lat'])) <= 3:
            rec['coord_quality'] = 'approx_100m'
        else:
            rec['coord_quality'] = 'exact'

    # ---- 建库
    DB_OUT.parent.mkdir(parents=True, exist_ok=True)
    if DB_OUT.exists():
        DB_OUT.unlink()
    con = sqlite3.connect(str(DB_OUT))
    cur = con.cursor()
    cur.executescript('''
    CREATE TABLE disaster_site (
        site_id       INTEGER PRIMARY KEY AUTOINCREMENT,
        site_uid      TEXT UNIQUE,
        type_code     TEXT NOT NULL,
        type_name     TEXT,
        lon           REAL NOT NULL,
        lat           REAL NOT NULL,
        coord_quality TEXT,
        granularity   TEXT,
        location_name TEXT,
        location_raw  TEXT,
        admin_unit    TEXT,
        country       TEXT,
        event_count   INTEGER,
        first_year    INTEGER,
        last_year     INTEGER,
        dataset       TEXT,
        UNIQUE(type_code, lon, lat, dataset)
    );
    CREATE TABLE disaster_event (
        event_id       INTEGER PRIMARY KEY AUTOINCREMENT,
        site_id        INTEGER REFERENCES disaster_site(site_id),
        status         TEXT,
        dataset        TEXT,
        segment        TEXT,
        type_raw       TEXT,
        type_code      TEXT,
        subtype        TEXT,
        country        TEXT,
        location_override TEXT,
        lon            REAL,
        lat            REAL,
        coord_quality  TEXT,
        year_start     INTEGER,
        year_end       INTEGER,
        date_start     TEXT,
        time_precision TEXT,
        time_raw       TEXT,
        cause_raw      TEXT,
        deaths         INTEGER,
        injured        INTEGER,
        displaced      INTEGER,
        damage_json    TEXT,
        scale_raw      TEXT,
        source_text    TEXT,
        remark         TEXT,
        src_row        INTEGER
    );
    CREATE INDEX idx_ev_type   ON disaster_event(type_code);
    CREATE INDEX idx_ev_year   ON disaster_event(year_start);
    CREATE INDEX idx_ev_status ON disaster_event(status);
    CREATE INDEX idx_site_type ON disaster_site(type_code);
    ''')
    cur.execute('PRAGMA foreign_keys = ON')

    # 点位聚合：仅 active 且坐标可上图。
    # 地名/国家在点位层维护一次（取该点位出现次数最多的写法作主地址），
    # 事件只在「发生地与主地址不同」时才写 location_override。
    SITEABLE = ('exact', 'approx_100m')
    site_groups = defaultdict(list)
    for rec in records:
        if rec['status'] != 'active' or rec['coord_quality'] not in SITEABLE:
            continue
        rec['site_key'] = (rec['type_code'], round(rec['lon'], 9), round(rec['lat'], 9))
        site_groups[rec['site_key']].append(rec)

    site_key2id = {}
    site_main_name = {}
    site_main_admin = {}
    site_main_raw = {}
    for key, recs in site_groups.items():
        raw_names = [r['location_raw'] for r in recs if r['location_raw']]
        main_raw = Counter(raw_names).most_common(1)[0][0] if raw_names else None
        name, admin = split_location(main_raw)
        country = next((r['country'] for r in recs if r['country']), None)
        n_ev = len(recs)
        coarse = max(dec_places(key[1]), dec_places(key[2])) <= 2
        gran = 'area' if (coarse or n_ev >= AREA_EVENT_THRESHOLD) else 'point'

        uid = '%s|%.9f|%.9f' % key
        cur.execute(
            'INSERT INTO disaster_site (site_uid, type_code, type_name, lon, lat, '
            'coord_quality, granularity, location_name, location_raw, admin_unit, country, '
            'event_count, first_year, last_year, dataset) '
            'VALUES (?,?,?,?,?,?,?,?,?,?,?,0,NULL,NULL,?)',
            (uid, key[0], TYPE_NAMES.get(key[0]), key[1], key[2],
             recs[0]['coord_quality'], gran, name, main_raw, admin, country,
             recs[0]['dataset']))
        site_key2id[key] = cur.lastrowid
        site_main_name[key] = _norm_key(name)
        site_main_admin[key] = _norm_key(admin)
        site_main_raw[key] = main_raw

    for rec in records:
        k = rec.get('site_key')
        sid = site_key2id.get(k) if k else None
        # override 只在「确实不是同一地点」时才写：
        #   主名不同 → 写；主名相同但两侧都有行政区域且不同 → 写；
        #   仅写法差异（'Unnamed，Aksay' vs 'Aksay'、'Ghulkin' vs 'Ghulkin, Hunza'）→ 不写
        override = None
        if k and rec['location_raw']:
            ev_name, ev_admin = split_location(rec['location_raw'])
            m_name = site_main_name.get(k)
            m_admin = site_main_admin.get(k)
            e_name = _norm_key(ev_name)
            e_admin = _norm_key(ev_admin)
            if (e_name and e_name != m_name) or (e_admin and m_admin and e_admin != m_admin):
                override = rec['location_raw']
        cur.execute(
            'INSERT INTO disaster_event (site_id, status, dataset, segment, type_raw, type_code, '
            'subtype, country, location_override, lon, lat, coord_quality, year_start, year_end, '
            'date_start, time_precision, time_raw, cause_raw, deaths, injured, displaced, '
            'damage_json, scale_raw, source_text, remark, src_row) '
            'VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
            (sid, rec['status'], rec['dataset'], rec['segment'], rec['type_raw'], rec['type_code'],
             rec['subtype'], rec['country'], override, rec['lon'], rec['lat'],
             rec['coord_quality'], rec['year_start'], rec['year_end'], rec['date_start'],
             rec['time_precision'], rec['time_raw'], rec['cause_raw'], rec['deaths'],
             rec['injured'], rec['displaced'], rec['damage_json'], rec['scale_raw'],
             rec['source_text'], rec['remark'], rec['src_row']))

    # 回填点位统计
    cur.execute('''
        UPDATE disaster_site SET
            event_count = (SELECT COUNT(*) FROM disaster_event e
                           WHERE e.site_id = disaster_site.site_id AND e.status = 'active'),
            first_year  = (SELECT MIN(year_start) FROM disaster_event e
                           WHERE e.site_id = disaster_site.site_id AND e.status = 'active'),
            last_year   = (SELECT MAX(year_end) FROM disaster_event e
                           WHERE e.site_id = disaster_site.site_id AND e.status = 'active')
    ''')
    con.commit()

    # ---- 中间态 CSV（供人工核对）
    CSV_OUT.parent.mkdir(parents=True, exist_ok=True)
    cols = ['src_row', 'segment', 'status', 'type_raw', 'type_code', 'subtype', 'country',
            'location_raw', 'lon', 'lat', 'coord_quality', 'year_start', 'year_end',
            'date_start', 'time_precision', 'time_raw', 'cause_raw', 'deaths', 'injured',
            'displaced', 'scale_raw', 'source_text']
    with open(CSV_OUT, 'w', encoding='utf-8-sig', newline='') as f:
        w = csv.DictWriter(f, fieldnames=cols, extrasaction='ignore')
        w.writeheader()
        for rec in records:
            w.writerow(rec)

    # ---- 对账
    def q(sql, *a):
        return cur.execute(sql, a).fetchall()

    n_ev = q('SELECT COUNT(*) FROM disaster_event')[0][0]
    n_site = q('SELECT COUNT(*) FROM disaster_site')[0][0]
    report.append('')
    report.append('【条数守恒】')
    report.append('  事件表 disaster_event : %d 条（编目 %d + 热融滑塌 %d）'
                  % (n_ev,
                     q("SELECT COUNT(*) FROM disaster_event WHERE segment='event_catalog'")[0][0],
                     q("SELECT COUNT(*) FROM disaster_event WHERE segment='rts_swath'")[0][0]))
    report.append('  其中 status: %s'
                  % dict(q('SELECT status, COUNT(*) FROM disaster_event GROUP BY status')))
    report.append('  点位数 disaster_site : %d 个' % n_site)

    report.append('')
    report.append('【类型分布】事件数 / 点位数 / 可上图事件数')
    for code, cnt in q('SELECT type_code, COUNT(*) FROM disaster_event GROUP BY type_code ORDER BY 2 DESC'):
        sc = q('SELECT COUNT(*) FROM disaster_site WHERE type_code=?', code)[0][0]
        mc = q("SELECT COUNT(*) FROM disaster_event WHERE type_code=? AND coord_quality IN ('exact','approx_100m') AND status='active'", code)[0][0]
        report.append('  %-24s %5d / %5d / %5d   %s' % (code, cnt, sc, mc, TYPE_NAMES.get(code, '')))

    report.append('')
    report.append('【时间解析】')
    for prec, cnt in q('SELECT time_precision, COUNT(*) FROM disaster_event GROUP BY time_precision ORDER BY 2 DESC'):
        report.append('  %-8s %d' % (prec, cnt))
    bad = q("SELECT src_row, time_raw FROM disaster_event WHERE time_precision='unknown' LIMIT 15")
    if bad:
        report.append('  未解析样本（最多 15 条）:')
        for rw, raw in bad:
            report.append('    R%s  %r' % (rw, raw))

    report.append('')
    report.append('【坐标质量】')
    for cq, cnt in q('SELECT coord_quality, COUNT(*) FROM disaster_event GROUP BY coord_quality ORDER BY 2 DESC'):
        report.append('  %-22s %d' % (cq, cnt))

    report.append('')
    report.append('【规模解析命中】（仅编目段）')
    for col in ('deaths', 'injured', 'displaced', 'damage_json'):
        c = q("SELECT COUNT(*) FROM disaster_event WHERE segment='event_catalog' AND %s IS NOT NULL" % col)[0][0]
        report.append('  %-12s %d 条' % (col, c))
    tot = q("SELECT COUNT(*) FROM disaster_event WHERE segment='event_catalog' AND scale_raw IS NOT NULL")[0][0]
    report.append('  scale_raw 有值 %d 条（分母）' % tot)

    report.append('')
    report.append('【每点位事件数分布】')
    for n, c in q('SELECT event_count, COUNT(*) FROM disaster_site GROUP BY event_count ORDER BY 1'):
        report.append('  %3d 次/点位: %d 个' % (n, c))

    con.close()

    REPORT.parent.mkdir(parents=True, exist_ok=True)
    REPORT.write_text('\n'.join(report), encoding='utf-8')
    print('\n'.join(report))
    print('\nDB  ->', DB_OUT)
    print('CSV ->', CSV_OUT)
    print('报告 ->', REPORT)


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
        _LOG.close()
