from flask import Blueprint, jsonify, current_app
import os
import re
import json
import gzip
import sqlite3
import logging
from datetime import date, timedelta

# 面要素几何面积（雪崩/风吹雪危害范围面只有 Id 一个字段，面积只能由几何算）
from pyproj import Geod
from shapely.geometry import shape as _shapely_shape
_GEOD = Geod(ellps='WGS84')
from config import DISASTER_TYPES, detail_role
from modules.utils import get_project_root, load_json_cached

# 设置日志
logger = logging.getLogger(__name__)

# 创建蓝图
disaster_bp = Blueprint('disaster', __name__)

def _read_geojson(path):
    """读一个 GeoJSON；文件不存在/为空/格式不对都返回 None。"""
    if not path or not os.path.exists(path) or os.path.getsize(path) == 0:
        return None
    data = load_json_cached(path)
    if not isinstance(data, dict) or 'features' not in data:
        return None
    return data


# ---------------------------------------------------------------- 旧数据归一化
# 旧图层（data/raw/geo/disaster/*.geojson）是各数据集的原始导出，字段命名、类型
# 和语义都与新编目不同：时间在不同图层叫 Began_time / Began / Time，死亡人数在
# PFs 里是字符串 Dealth、在 SFs 里是浮点 Dead，成因是英文枚举，影响则常常是一整段
# 中文叙述（SFs 的 losses）。
#
# 新编目（data/processed）的要素结构是「点位属性 + events 数组」。这里把旧要素
# 按同一结构补齐，前端弹窗就能用同一套渲染逻辑，不需要为旧数据维护第二套样式。

# 旧图层里用英文记录的成因，统一成中文，与新编目的 cause_raw 口径一致
CAUSE_CN = {
    'heavy rain': '强降雨',
    'heavy rainfall': '强降雨',
    'torrential rain': '暴雨',
    'monsoonal rain': '季风降雨',
    'rain': '降雨',
    'rainfall': '降雨',
    'snowmelt': '融雪',
    'snow melt': '融雪',
    '融雪型': '融雪',
    'moraine collapse': '冰碛物崩塌',
    'dam piping': '坝体管涌',
    'dam seepage': '坝体渗漏',
    'dam overtopping': '坝体漫顶',
    'earthquake': '地震',
    'landslide': '滑坡',
    'landslide, moraine failure': '滑坡、冰碛物失稳',
    'glacier calving': '冰川崩解',
    'ice avalanche': '冰崩',
    'melting ice': '冰体消融',
    'ice melt': '冰体消融',
    'ice core thawing': '冰芯消融',
    'glacier melt': '冰川消融',
    'supraglacial lake drainage': '冰面湖排水',
    'englacial tunnel': '冰内隧道',
    'permafrost thaw': '冻土融化',
    'flood discharge': '洪水泄流',
    'mining': '采矿',
    'freeze-thaw': '冻融作用',
    'thaw settlement': '融沉',
    'unknown': None,
    'na': None,
}

_LEGACY_CACHE = {}


def _to_num(v):
    """旧字段里的数值：可能是 "100"、"260.0"、"27,000,000"，也可能带单位。
    取第一个数字；无数字返回 None。"""
    if v is None:
        return None
    if isinstance(v, (int, float)):
        return float(v) if isinstance(v, float) and not float(v).is_integer() else int(v)
    s = str(v).strip().replace(',', '').replace('，', '')
    if not s or s in ('-', 'NA', 'na', 'None'):
        return None
    m = re.search(r'-?\d+(?:\.\d+)?', s)
    if not m:
        return None
    f = float(m.group())
    return int(f) if f.is_integer() else f


def _fmt_count(n):
    """人数/户数这类大数用「万 / 亿」收一下，避免 27000000 这种读不出来的串。"""
    if isinstance(n, float) and not n.is_integer():
        return '%g' % n
    n = int(n)
    if n >= 100000000:
        return '%s亿' % ('%.2f' % (n / 1e8)).rstrip('0').rstrip('.')
    if n >= 10000:
        return '%s万' % ('%.2f' % (n / 1e4)).rstrip('0').rstrip('.')
    return str(n)


def _people(n):
    """「2700万人」「100 人」——带万/亿时不再插空格。"""
    s = _fmt_count(n)
    return s + '人' if s.endswith(('万', '亿')) else s + ' 人'


def _norm_time(v):
    """旧时间写法归一成 ISO，返回 (日期串, 精度)。

    覆盖：1956-09-09 / 1956/09/09 / 1956-09-09T00:00:00 / 9/7/2022（日/月/年）/
    1951-01 / 1959 / 0000-00-00（占位，按缺失处理）。
    """
    if v is None:
        return None, None
    s = str(v).strip()
    if not s or s.upper() in ('NA', 'NONE', '-'):
        return None, None
    s = s.split('T')[0].split(' ')[0]
    if re.fullmatch(r'0{4}-0{2}-0{2}', s):
        return None, None

    m = re.fullmatch(r'(\d{4})[-/](\d{1,2})[-/](\d{1,2})', s)
    if m:
        y, mo, d = (int(x) for x in m.groups())
        if 1 <= mo <= 12 and 1 <= d <= 31:
            return '%04d-%02d-%02d' % (y, mo, d), 'day'
        return None, None

    # 旧 SFs 的 Began 是「日/月/年」：13/3/2012、9/7/2022
    m = re.fullmatch(r'(\d{1,2})[-/](\d{1,2})[-/](\d{4})', s)
    if m:
        d, mo, y = (int(x) for x in m.groups())
        if 1 <= mo <= 12 and 1 <= d <= 31:
            return '%04d-%02d-%02d' % (y, mo, d), 'day'
        return None, None

    m = re.fullmatch(r'(\d{4})[-/](\d{1,2})', s)
    if m:
        y, mo = (int(x) for x in m.groups())
        if 1 <= mo <= 12:
            return '%04d-%02d' % (y, mo), 'month'
        return None, None

    m = re.fullmatch(r'(\d{4})', s)
    if m:
        return m.group(1), 'year'

    # 5–6 位纯数字是 Excel 日期序列号（LLOF 的 Time 有 32797 / 36625 这类），
    # 按 1899-12-30 起算还原成日期；4 位数字上面已按年份处理，不会混淆。
    if re.fullmatch(r'\d{5,6}', s):
        serial = int(s)
        if 20000 <= serial <= 80000:
            d = date(1899, 12, 30) + timedelta(days=serial)
            return d.strftime('%Y-%m-%d'), 'day'

    # 其余纯数字无法判读，按缺失处理
    return None, None


def _split_sources(text):
    """与导出脚本同一口径：把「多篇文献用分号串起来」的来源拆成独立条目。

    旧图层大多只有一条（Reference / F17），统一成列表后前端只认 srcs，
    不再需要为「一条 or 多条」写分支。
    """
    if not text:
        return []
    s = str(text).replace('；', ';')
    out = []
    for part in s.split(';'):
        p = part.strip().strip('.').strip()
        if p and p not in out:
            out.append(p)
    return out


def _fmt_num(v, digits=None):
    """数值收成可读串：6213.0 → 6213，21.013 → 21.013，108.72339606 → 108.72。"""
    n = _to_num(v)
    if n is None:
        return None
    if digits is not None:
        return ('%.*f' % (digits, n)).rstrip('0').rstrip('.')
    if isinstance(n, float) and not n.is_integer():
        return ('%.2f' % n).rstrip('0').rstrip('.')
    return str(n)


# 旧图层各有各的字段，事件记录不能套固定模板：按图层挑出最能描述该事件的
# 属性，逐条写成 {k: 标签, v: 取值}。前端只负责逐条渲染，不再判断图层类型。
def _polygon_area_km2(geom):
    """GeoJSON 面几何的球面面积（km²，保留 2 位）；解析失败返回 None。"""
    try:
        area_m2, _ = _GEOD.geometry_area_perimeter(_shapely_shape(geom))
        # pyproj 按环序可能返回负面积，取绝对值后再判断
        area_m2 = abs(area_m2) if area_m2 else 0
        if area_m2 > 0:
            return '%.2f km²' % (area_m2 / 1e6)
    except (ValueError, TypeError, KeyError):
        pass
    return None


def _legacy_details(layer_id, props, cause, impact, death, inj, disp):
    d = []

    def add(k, v):
        if v is None:
            return
        s = str(v).strip()
        if s and s not in ('-', 'NA', 'None', '0000-00-00'):
            d.append({'k': k, 'v': s, 'role': detail_role(k)})

    if layer_id == 'rainfall_floods':  # PFs: EM-DAT 型，降雨/伤亡/受灾面积齐全
        # impact 已由 death/inj/disp 拼成「死亡 X 人，受影响 Y 人」，
        # 不再逐项重复列出，否则同一数字出现两遍。
        add('成因', cause)
        add('灾害影响', impact)
        add('降雨量', _fmt_num(props.get('Rainfall_m'), 2))
        add('受灾面积', _fmt_num(props.get('Affected_a'), 2))
    elif layer_id == 'snowmelt_floods':  # SFs: 灾情是一整段叙述，F11 是影响范围
        add('灾情', impact)
        add('成因', cause)
        add('影响范围', props.get('F11'))
        add('死亡', _people(death) if death else None)
        add('受影响', _people(disp) if disp else None)
    elif layer_id == 'glacial_lake_floods':  # GLOFs: 湖面海拔 + 溃决原因
        add('湖面海拔', '%s m' % _fmt_num(props.get('Elevation')) if _fmt_num(props.get('Elevation')) else None)
        add('成因', cause)
    elif layer_id == 'landslide_dam_floods':  # LLOFs: 堵江时长 + 堰塞原因
        add('堰塞持续时间', props.get('Blocking_d'))
        add('成因', cause)
    elif layer_id == 'rts_qtp':  # RTS: 面积/周长/类型——面要素的核心属性
        area = _fmt_num(props.get('area'))
        perimeter = _fmt_num(props.get('perimeter'))
        add('面积', '%s m²' % area if area else None)
        add('周长', '%s m' % perimeter if perimeter else None)
        # 原始类型编码：A=活动层滑脱，R=河流冲刷，L=湖泊侵蚀（见数据集说明）
        t = str(props.get('Type') or '').strip().upper()
        add('类型', {'A': '活动层滑脱', 'R': '河流冲刷', 'L': '湖泊侵蚀'}.get(t, t))
    elif layer_id == 'glacier_surging':  # 跃动冰川编目：形态参数 + 跃动分类
        # 单位取自数据集 README：面积 km²，海拔 m，坡度/坡向 °，最大长度 m
        add('冰川编号', props.get('Glac_ID'))
        area = _fmt_num(props.get('Area'), 3)
        add('面积', '%s km²' % area if area else None)
        zmin, zmax, zmed = (_fmt_num(props.get(k)) for k in ('Zmin', 'Zmax', 'Zmed'))
        if zmin and zmax:
            add('海拔范围', '%s–%s m' % (zmin, zmax))
        add('中位海拔', '%s m' % zmed if zmed else None)
        slope = _fmt_num(props.get('Slope'), 1)
        aspect = _fmt_num(props.get('Aspect'), 1)
        add('坡度', '%s°' % slope if slope else None)
        add('坡向', '%s°' % aspect if aspect else None)
        maxl = _fmt_num(props.get('MaxL'))
        add('最大长度', '%s m' % maxl if maxl else None)
        add('跃动类型', props.get('surge_20'))
        add('历史跃动', props.get('surge_70s'))
        add('确证等级', props.get('Surge_clas'))
        add('区域', props.get('Himap_regi'))
    else:
        # 雪崩/风吹雪危害范围面只有 Id，没有事件级属性
        add('成因', cause)
        add('灾害影响', impact)

    # 时间已单独在事件首行显示，不重复进 details
    return d


def _legacy_event(props, layer_id):
    """把一个旧要素里散落的字段拼成一条 event（与编目事件同结构）。"""
    raw_time = (props.get('Began_time') or props.get('Began') or props.get('Time') or
                props.get('Ended_time') or props.get('Ended'))
    date, prec = _norm_time(raw_time)
    year = int(date[:4]) if date else None

    raw_cause = props.get('MainCause') or props.get('Maincause') or props.get('cause')
    cause = None
    if raw_cause:
        key = str(raw_cause).strip().lower()
        cause = CAUSE_CN[key] if key in CAUSE_CN else str(raw_cause).strip()

    death = _to_num(props.get('Dealth') if props.get('Dealth') is not None else props.get('Dead'))
    disp = _to_num(props.get('Displaced'))
    inj = _to_num(props.get('Injured'))

    # SFs 的影响是一整段叙述（losses），优先用它；否则按伤亡拼一句
    losses = props.get('losses') if props.get('losses') is not None else props.get('Losses')
    losses = str(losses).strip() if losses is not None else ''
    if losses in ('', '-', 'NA', 'None'):
        losses = ''

    bits = []
    if death:
        bits.append('死亡 %s' % _people(death))
    if inj:
        bits.append('受伤 %s' % _people(inj))
    if disp:
        bits.append('受影响 %s' % _people(disp))
    impact = losses or '，'.join(bits) or None

    src = props.get('Reference') or props.get('F17') or props.get('F171')
    details = _legacy_details(layer_id, props, cause, impact, death, inj, disp)

    # 有类型属性（如 RTS 面积/周长、跃动冰川参数）也算一条可展示的事件，
    # 即便没有时间/成因/影响——否则这些面要素会显示「暂无事件记录」。
    if not any((date, cause, impact, details)):
        return None

    return {
        'eid': None,
        'y': year,
        'ye': None,
        'd': date,
        'p': prec,
        'tr': None,
        'st': None,
        'cause': cause,
        'scale': impact,
        'death': death,
        'inj': inj,
        'disp': disp,
        'srcs': _split_sources(src),
        'ov': None,
        'rmk': None,
        'details': details,
    }


def _normalize_legacy_feature(feat, layer_id):
    """旧要素 → 与编目点位同结构：点位属性（含 events 数组）。"""
    props = dict(feat.get('properties') or {})
    geom = feat.get('geometry') or {}
    coords = geom.get('coordinates')
    if geom.get('type') == 'Point' and isinstance(coords, (list, tuple)) and len(coords) >= 2:
        props.setdefault('lon', coords[0])
        props.setdefault('lat', coords[1])
    if not props.get('lon'):
        props['lon'] = props.get('Longitude') if props.get('Longitude') is not None else props.get('long')
    if not props.get('lat'):
        props['lat'] = props.get('Latitude') if props.get('Latitude') is not None else props.get('lat')

    # 地名：SFs 的 F5 是真地名，PFs 的 Regions 是「Himalaya」这种区域名，都算发生地
    props['location_name'] = props.get('F5') or props.get('Regions') or None
    props['country'] = props.get('Country') or None

    ev = _legacy_event(props, layer_id)

    # 雪崩/风吹雪危害范围面：原始 shp 只有 Id 一个字段，没有时间/成因/灾情，
    # 唯一的实质属性就是几何面积。按用户要求，面积属于「事件记录」而不是概要网格，
    # 所以在这里把几何面积作为一条事件的属性注入（与 RTS 面 area 字段同级）。
    if layer_id in ('avalanche_hazard', 'blizzard_hazard') and geom.get('type') in ('Polygon', 'MultiPolygon'):
        area_km2 = _polygon_area_km2(geom)
        if area_km2 is not None:
            area_row = {'k': '面积', 'v': area_km2, 'role': detail_role('面积')}
            if ev is None:
                # 造一条只有面积的事件，保证事件记录区有实际内容而非空占位
                ev = {
                    'eid': None, 'y': None, 'ye': None, 'd': None, 'p': None, 'tr': None,
                    'st': None, 'cause': None, 'scale': None,
                    'death': None, 'inj': None, 'disp': None,
                    'srcs': [], 'ov': None, 'rmk': None, 'details': [area_row],
                }
            else:
                details = ev.get('details') or []
                if not any(r.get('k') == '面积' for r in details):
                    details.insert(0, area_row)
                ev['details'] = details

    events = [ev] if ev else []
    props['events'] = events
    props['event_count'] = len(events)
    props['first_year'] = ev['y'] if ev else None
    props['last_year'] = ev['y'] if ev else None
    props['dataset'] = 'legacy'
    return {'type': 'Feature', 'geometry': geom, 'properties': props}


def _normalize_legacy(legacy, layer_id, path):
    """整个旧图层归一化，按 (图层, 文件 mtime) 缓存，避免每个请求重算 2669 个面。"""
    if legacy is None:
        return None
    try:
        key = (layer_id, os.path.getmtime(path))
    except OSError:
        key = None
    if key is not None and key in _LEGACY_CACHE:
        return _LEGACY_CACHE[key]

    feats = [_normalize_legacy_feature(f, layer_id) for f in (legacy.get('features') or [])]
    out = {'type': 'FeatureCollection', 'features': feats}
    if key is not None:
        _LEGACY_CACHE[key] = out
    logger.info('旧图层归一化 %s：%d 要素，带事件 %d 个',
                layer_id, len(feats), sum(1 for f in feats if f['properties']['events']))
    return out


# ---------------------------------------------------------------- 成品层（disaster_layer）
# 2026-12-10：数据库改为「成品库」。
# 原先库里是半成品且分散：编目在 disaster_site / disaster_event（点位与事件分表），
# 旧数据在 disaster_legacy_feature（每条一整段 geometry_json + props_json），
# 而前端要的「一个点位 + 嵌套 events 数组」这个成品结构只存在于
# data/processed/geo 的 GeoJSON 文件里。于是运行时必须现场 _merge_layers() 合并新旧、
# 按坐标去重，并保留一条回退到 raw GeoJSON 现场算 pyproj 面积的路径。
#
# 现在 ETL 阶段把每个图层算好（合并 / 归一化 / 面积 / events 嵌套），
# 以 gzip 压缩的完整 FeatureCollection 存进 disaster_layer 一行。
# 运行时一条 SELECT 即可，零合并零计算。表缺失或该层未入库时回退原始路径，
# 保证系统不中断、也允许单层先迁移。
_WAREHOUSE_CACHE = {}
# 已解压的响应体缓存。存 bytes 而不是 dict：dict 解析后内存膨胀 3–5 倍，
# 而 bytes 就是可以直接发给浏览器的东西，省掉每次请求的 json.loads + json.dumps。
_PAYLOAD_CACHE = {}


def _db_path():
    """成品层数据库路径：优先研究区筛选库，缺失时回退全量库。

    2026-12-10 起前端默认读 disaster_catalog_qtp.db（青藏高原边界 + 100 km
    缓冲筛选后，23 层共 8359 要素）；全量库 disaster_catalog.db 原样保留存档，
    新库未生成或损坏时自动回退，系统不中断。
    """
    db_dir = os.path.join(get_project_root(), 'data', 'processed', 'db')
    qtp = os.path.join(db_dir, 'disaster_catalog_qtp.db')
    if os.path.exists(qtp) and os.path.getsize(qtp) > 0:
        return qtp
    return os.path.join(db_dir, 'disaster_catalog.db')


def _open_db_ro(db_path):
    return sqlite3.connect('file:%s?mode=ro' % db_path.replace('\\', '/'), uri=True)


def load_layer_from_warehouse(layer_id):
    """从 disaster_layer 成品表读一个图层；无表 / 无该层返回 None。"""
    if layer_id in _WAREHOUSE_CACHE:
        return _WAREHOUSE_CACHE[layer_id]
    db_path = _db_path()
    if not os.path.exists(db_path) or os.path.getsize(db_path) == 0:
        return None
    try:
        con = _open_db_ro(db_path)
        try:
            row = con.execute(
                'SELECT payload, feature_count FROM disaster_layer WHERE layer_id=?',
                (layer_id,)).fetchone()
        finally:
            con.close()
        if not row:
            return None
        payload, expected = row
        data = json.loads(gzip.decompress(payload).decode('utf-8'))
        actual = len(data.get('features') or [])
        if expected is not None and actual != expected:
            logger.warning('成品层计数不符 %s：表内 %s，payload 实际 %d', layer_id, expected, actual)
        _WAREHOUSE_CACHE[layer_id] = data
        logger.info('从成品层读取 %s：%d 要素', layer_id, actual)
        return data
    except (sqlite3.Error, OSError, ValueError, TypeError, gzip.BadGzipFile) as e:
        logger.warning('读成品层失败（回退原始路径）：%s — %s', layer_id, e)
        return None


def read_layer_payload(layer_id):
    """从成品层取出可直接作为响应体的 JSON 字节，返回 (body, feature_count)。

    这是成品层的正统用法：库里存的就是「已经序列化好、可以直接发给前端」的
    FeatureCollection 文本。省掉每次请求的 json.loads（实测跃动冰川 20.4 MB
    要 1.2 s）与 json.dumps（1.5 s），只付一次 gzip 解压（0.2 s）。

    无表 / 无该层 / 解码失败返回 None，由调用方回退原始路径。
    """
    if layer_id in _PAYLOAD_CACHE:
        return _PAYLOAD_CACHE[layer_id]
    db_path = _db_path()
    if not os.path.exists(db_path) or os.path.getsize(db_path) == 0:
        return None
    try:
        con = _open_db_ro(db_path)
        try:
            row = con.execute(
                'SELECT payload, encoding, feature_count FROM disaster_layer WHERE layer_id=?',
                (layer_id,)).fetchone()
        finally:
            con.close()
        if not row:
            return None
        payload, encoding, count = row
        body = bytes(payload) if encoding == 'plain' else gzip.decompress(payload)
        out = (body, count)
        _PAYLOAD_CACHE[layer_id] = out
        logger.info('成品层直出 %s：%s 要素，%.1f MB', layer_id, count, len(body) / 1048576.0)
        return out
    except (sqlite3.Error, OSError, ValueError, TypeError, gzip.BadGzipFile) as e:
        logger.warning('成品层取响应体失败（回退原始路径）：%s — %s', layer_id, e)
        return None


def warehouse_feature_counts():
    """一次查出全部图层要素数，供 /api/disaster/types 用。

    原先该接口为统计数量要对 23 个图层逐个 load_disaster_data()，
    背后触达全量 34.9 MB；成品层一条 SQL 就够。
    无表时返回 None，由调用方回退。
    """
    db_path = _db_path()
    if not os.path.exists(db_path) or os.path.getsize(db_path) == 0:
        return None
    try:
        con = _open_db_ro(db_path)
        try:
            rows = con.execute('SELECT layer_id, feature_count FROM disaster_layer').fetchall()
        finally:
            con.close()
        return {r[0]: r[1] for r in rows} if rows else None
    except (sqlite3.Error, OSError, ValueError, TypeError) as e:
        logger.warning('读成品层计数失败（回退逐层统计）：%s', e)
        return None


# ---------------------------------------------------------------- 从库读物化后的 legacy
# 预处理阶段已把 8 个 legacy 图层归一化（含几何面积）写进 disaster_legacy_feature。
# 后端优先读这张表：运行时不再做字段映射、时间解析和 pyproj 面积计算。
# 表不存在 / 数据库损坏 / 该类型没入库时返回 None，由 load_disaster_data 回退旧路径。
_DB_LEGACY_CACHE = {}


def _load_legacy_from_db(layer_id):
    """从 disaster_legacy_feature 读已归一化的旧要素，重建 FeatureCollection。"""
    if layer_id in _DB_LEGACY_CACHE:
        return _DB_LEGACY_CACHE[layer_id]
    try:
        db_path = os.path.join(get_project_root(), 'data', 'processed', 'db',
                               'disaster_catalog.db')
        if not os.path.exists(db_path) or os.path.getsize(db_path) == 0:
            return None
        con = sqlite3.connect('file:%s?mode=ro' % db_path.replace('\\', '/'), uri=True)
        try:
            rows = con.execute(
                'SELECT geometry_json, props_json FROM disaster_legacy_feature '
                'WHERE type_code=? ORDER BY fid', (layer_id,)).fetchall()
        finally:
            con.close()
        if not rows:
            return None
        feats = []
        for geom_json, props_json in rows:
            feats.append({
                'type': 'Feature',
                'geometry': json.loads(geom_json),
                'properties': json.loads(props_json),
            })
        out = {'type': 'FeatureCollection', 'features': feats}
        _DB_LEGACY_CACHE[layer_id] = out
        logger.info('从库读取 legacy %s：%d 要素', layer_id, len(feats))
        return out
    except (sqlite3.Error, OSError, ValueError, TypeError) as e:
        logger.warning('读 legacy 库失败（回退 GeoJSON 归一化）：%s — %s', layer_id, e)
        return None


def _merge_layers(legacy, catalog):
    """旧图层与新编目点位合并。

    旧 Point 的坐标若已被新编目点位覆盖则丢弃——同一事件不重复上图；
    旧 Polygon / MultiPolygon（RTS 面、雪崩与风吹雪危害范围）全部保留，
    它们是制图范围，新数据是点位，两者不能互相替代。
    """
    if legacy is None:
        return catalog
    if catalog is None:
        return legacy

    new_feats = catalog.get('features') or []
    covered = set()
    for f in new_feats:
        g = f.get('geometry') or {}
        c = g.get('coordinates')
        if g.get('type') == 'Point' and isinstance(c, (list, tuple)) and len(c) >= 2:
            covered.add((round(float(c[0]), 5), round(float(c[1]), 5)))

    merged = []
    dropped = 0
    for f in legacy.get('features') or []:
        g = f.get('geometry') or {}
        c = g.get('coordinates')
        if g.get('type') == 'Point' and isinstance(c, (list, tuple)) and len(c) >= 2:
            if (round(float(c[0]), 5), round(float(c[1]), 5)) in covered:
                dropped += 1
                continue
        merged.append(f)
    merged.extend(new_feats)
    logger.info('合并图层：旧 %d 要素（丢弃被新点位覆盖的 %d 个）+ 新 %d 点位 = %d',
                len(legacy.get('features') or []), dropped, len(new_feats), len(merged))
    return {'type': 'FeatureCollection', 'features': merged}


# 「视图图层」→ 实际 legacy 数据源。rts_qtp_distribution 是 rts_qtp 的分布面子集，
# 复用同一份物化数据，不重复入库、不重复算面积。
_LEGACY_ALIAS = {'rts_qtp_distribution': 'rts_qtp'}

# 按数据性质拆开、不再把 legacy 与新编目合并的图层（2026-12-09 用户要求）：
#   rts_qtp              → 仅新编目点位（带发生时间的事件）
#   rts_qtp_distribution → 仅旧分布范围面（2018–2020 青藏高原）
_SPLIT_ONLY_CATALOG = {'rts_qtp'}
_SPLIT_ONLY_LEGACY = {'rts_qtp_distribution'}


def load_disaster_data(disaster_type, prefer_warehouse=True):
    """加载灾害数据。

    默认优先读 disaster_layer 成品表（ETL 已把新旧合并、归一化、面积、events
    全部算好），命中即直接返回，运行时零合并零计算。

    未命中或成品表缺失时回退原始路径：旧 GeoJSON（data/raw）+ 新编目点位
    （data/processed）现场合并。ETL 生成成品层时必须传 prefer_warehouse=False，
    否则会读到它自己要写的那张表，形成自引用。

    例外：热融滑塌按数据性质拆成「事件」与「分布」两个独立图层，
    分别只返回新编目点 / 旧分布面，不再混在同一份 FeatureCollection 里。
    """
    try:
        valid_types = {key: filename for key, filename, _ in DISASTER_TYPES}

        if disaster_type not in valid_types:
            logger.error(f"无效的灾害类型: {disaster_type}")
            return None

        # 成品层优先
        if prefer_warehouse:
            cached = load_layer_from_warehouse(disaster_type)
            if cached is not None:
                return cached

        filename = valid_types[disaster_type]
        legacy_src = _LEGACY_ALIAS.get(disaster_type, disaster_type)
        legacy_filename = valid_types.get(legacy_src)
        project_root = get_project_root()
        legacy_path = (os.path.join(project_root, 'data', 'raw', 'geo', 'disaster', legacy_filename)
                       if legacy_filename else None)
        catalog_path = os.path.join(project_root, 'data', 'processed', 'geo', 'disaster',
                                    disaster_type + '.geojson')

        catalog = None if disaster_type in _SPLIT_ONLY_LEGACY else _read_geojson(catalog_path)

        # 旧要素优先从物化库读（归一化与面积都在 ETL 阶段算好）；
        # 库不可用/该类型未入库时回退到 GeoJSON 运行时归一化，保证系统不中断。
        # 「仅事件」图层不读 legacy，避免白读 2669 个面。
        legacy = None
        if disaster_type not in _SPLIT_ONLY_CATALOG and legacy_filename:
            legacy = _load_legacy_from_db(legacy_src)
            if legacy is None:
                legacy_raw = _read_geojson(legacy_path)
                legacy = _normalize_legacy(legacy_raw, legacy_src, legacy_path)

        if legacy is None and catalog is None:
            logger.error(f"灾害数据文件不存在: {disaster_type} (旧={legacy_path}, 新={catalog_path})")
            return None

        if disaster_type in _SPLIT_ONLY_CATALOG:
            data = catalog or {'type': 'FeatureCollection', 'features': []}
        elif disaster_type in _SPLIT_ONLY_LEGACY:
            data = legacy or {'type': 'FeatureCollection', 'features': []}
        else:
            data = _merge_layers(legacy, catalog)
        logger.info(f"成功加载灾害数据 {disaster_type}，共{len(data.get('features', []))}个要素")
        return data

    except json.JSONDecodeError as e:
        logger.error(f"解析灾害数据JSON失败: {str(e)}")
        return None
    except Exception as e:
        logger.error(f"加载灾害数据时出错: {str(e)}")
        return None

@disaster_bp.route('/api/disaster/<disaster_type>')
def get_disaster_data(disaster_type):
    """获取冰冻圈灾害数据

    2026-12-10：优先从 disaster_layer 成品层直接吐响应体。
    库里存的就是已经序列化好的 FeatureCollection，省掉每次请求的
    json.loads（跃动冰川 20.4 MB 要 1.2 s）与 json.dumps（1.5 s）。
    """
    try:
        logger.info(f"获取灾害数据请求: {disaster_type}")

        payload = read_layer_payload(disaster_type)
        if payload is not None:
            body, count = payload
            logger.info(f"成品层直出 {disaster_type}：{count} 个要素")
            return current_app.response_class(
                response=body, status=200, mimetype='application/json')

        # 回退：原始路径现场加载 + 合并
        disaster_data = load_disaster_data(disaster_type)
        
        if disaster_data is None:
            logger.error(f"无法加载灾害数据: {disaster_type}")
            return jsonify({
                'error': '灾害数据文件不存在或格式错误',
                'disaster_type': disaster_type
            }), 404
        
        if 'features' not in disaster_data:
            logger.error(f"灾害数据缺少features字段: {disaster_type}")
            return jsonify({
                'error': '灾害数据格式不正确',
                'disaster_type': disaster_type
            }), 500
        
        feature_count = len(disaster_data['features'])
        logger.info(f"成功返回 {feature_count} 个灾害数据要素")
        
        # 确保返回正确的JSON格式，避免坐标被转换为字符串
        response = current_app.response_class(
            response=json.dumps(disaster_data, ensure_ascii=False),
            status=200,
            mimetype='application/json'
        )
        return response
        
    except Exception as e:
        logger.error(f"获取灾害数据时出错: {str(e)}")
        return jsonify({
            'error': '获取灾害数据失败',
            'disaster_type': disaster_type
        }), 500

@disaster_bp.route('/api/disaster/types')
def get_disaster_types():
    """获取所有灾害类型信息（数量从数据文件动态统计，缺失文件计数为 0）

    2026-12-09：类型清单改为从 config.DISASTER_TYPES 动态生成。
    原先这里硬编码 10 类，按原始 Excel 细分新增 12 类后会漏报。

    2026-12-10：计数优先从 disaster_layer 成品表一条 SQL 查出。
    原先为统计数量要对 23 个图层逐个 load_disaster_data()，背后触达全量
    34.9 MB；成品表缺失时仍回退逐层统计，行为不变。
    """
    descriptions = {
        'rainfall_floods': '由强降雨引发的洪水事件',
        'snowmelt_floods': '由积雪融化引发的洪水事件',
        'glacial_lake_floods': '由冰川湖溃决引发的洪水事件',
        'moraine_lake_floods': '由冰碛湖溃决引发的洪水事件',
        'ice_dam_lake_floods': '由冰坝湖溃决引发的洪水事件',
        'landslide_dam_floods': '由滑坡形成的堰塞湖溃决引发的洪水事件',
        'mixed_floods': '融雪/降雨/冰川融水等多成因叠加的洪水事件',
        'glacier_melt_floods': '由冰川融水引发的洪水事件',
        'glacier_surging': '冰川周期性快速前进引发的灾害事件',
        'rts_qtp': '青藏高原热融滑塌/热喀斯特灾害事件（带发生时间）',
        'rts_qtp_distribution': '青藏高原多年冻土区热融滑塌分布范围（2018–2020）',
        'blizzard_hazard': '风吹雪导致的积雪与能见度灾害',
        'avalanche_hazard': '山区雪崩危害范围（历史数据）',
        'slab_avalanche': '板状雪崩事件',
        'snow_avalanche': '雪崩事件',
        'wet_snow_avalanche': '湿雪雪崩事件',
        'ice_snow_avalanche': '冰雪雪崩事件',
        'ice_avalanche': '冰崩事件',
        'ice_rock_avalanche': '冰岩崩事件',
        'rock_avalanche': '岩崩事件',
        'glacier_debris_flow': '冰川退缩区冰碛物失稳引发的泥石流',
        'debris_flow': '泥石流事件',
        'glacier_collapse': '冰川体局部失稳滑塌',
    }
    counts = warehouse_feature_counts()
    types = []
    for tid, _filename, name in DISASTER_TYPES:
        if counts is not None and tid in counts:
            count = counts[tid]
        else:
            data = load_disaster_data(tid)
            count = len(data.get('features', [])) if data else 0
        types.append({'id': tid, 'name': name, 'count': count,
                      'description': descriptions.get(tid, name)})
    return jsonify(types)