# -*- coding: utf-8 -*-
"""从 disaster_catalog.db 导出点位 GeoJSON（P2）

一个点位一个要素，该点位的全部事件挂在 properties.events 里，
前端弹窗直接读这个数组，不再需要额外接口。

粒度判定（我定的，不是数据自带）：
  granularity = 'area'  坐标小数位 ≤2（河段/区级占位），或事件数 ≥20（高聚集）
             = 'point' 其余
  前端只放大 'point'，'area' 用统一小尺寸——否则 Kumarik River 那种
  挂 61 次事件、坐标只有两位小数的河段点会变成图上最大的点，误导。

输出：data/processed/geo/disaster/<type_code>.geojson
"""
import json
import re
import sys
from collections import defaultdict
from pathlib import Path

sys.path.insert(0, str(next(p for p in Path(__file__).resolve().parents if p.name == 'research')))
from _paths import data_dir, project_root  # noqa: E402

# 复用后端的语义角色判定，确保 catalog 与 legacy 两条线的 details 口径一致
sys.path.insert(0, str(project_root(__file__, 'webgis_backend')))
from config import detail_role  # noqa: E402

import sqlite3  # noqa: E402

DB = data_dir('processed', 'db', 'disaster_catalog.db')
OUT_DIR = data_dir('processed', 'geo', 'disaster')

TYPE_NAMES = {
    # legacy 数据集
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

AREA_EVENT_THRESHOLD = 20


def split_sources(text):
    """把一条 source_text 里用分号串起来的文献拆成独立条目。

    数据库里有 156 条事件的来源是「多篇文献用 ; 连成一段」的写法，最长 1077 字符
    （冰湖溃决的 Yarkant 那批）。弹窗按一条渲染时，第 4 项就会占满整屏。
    在导出阶段拆开，一条文献一行、一个编号。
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


def dec_places(x):
    s = ('%.9f' % float(x)).rstrip('0')
    return len(s.split('.')[1]) if '.' in s else 0


def _clean_type(s):
    """类型原文去掉英文括号注释，避免「冰岩崩（ice and rock avalanche）」过长。"""
    if not s:
        return None
    t = re.sub(r'[（(]\s*[A-Za-z ,.&\-]+\s*[)）]', '', str(s)).strip()
    return t or None


def event_details(ev, type_name):
    """按事件自身字段挑出最能描述它的属性，供弹窗「事件记录」逐条展示。

    不套固定模板：只在字段有值时才加入，标签与取值都来自数据本身。
    dmg 不单独列——246 条 dmg 全被 scale 的叙述覆盖，重复展示只会啰嗦。
    """
    d = []

    def add(k, v):
        if v is None:
            return
        s = str(v).strip()
        if s and s not in ('-', 'NA', 'None'):
            d.append({'k': k, 'v': s, 'role': detail_role(k)})

    # 子类（冰岩崩 / 岩崩 / 冰碛湖…）比「雪崩」这种大类更能区分事件。
    # 2026-12-09 类型细分后，subtype 常与一级类型名同义（「板状」vs「板状雪崩」、
    # 「冰川混合型」vs「混合型洪水」），这种重复不再展示。
    sub = (ev.get('st') or '').strip()
    if sub:
        if sub not in type_name and type_name not in sub:
            add('类型', sub)
    else:
        raw = _clean_type(ev.get('ty'))
        if raw and raw != type_name and raw not in (type_name or '') and type_name not in raw:
            add('类型', raw)

    add('成因', ev.get('cause'))
    add('灾害影响', ev.get('scale'))
    # scale 缺失时才用 damage_json 兜底
    if not ev.get('scale') and ev.get('dmg'):
        try:
            items = json.loads(ev['dmg'])
            text = '，'.join('%s%s%s' % (i.get('item', ''), i.get('value', ''), i.get('unit', ''))
                            for i in items if i.get('item'))
            add('灾害影响', text)
        except (ValueError, TypeError, AttributeError):
            pass
    add('发生地', ev.get('ov'))
    add('备注', ev.get('rmk'))
    return d


def main():
    con = sqlite3.connect(str(DB))
    con.row_factory = sqlite3.Row
    cur = con.cursor()

    sites = cur.execute(
        "SELECT site_id, type_code, type_name, lon, lat, coord_quality, granularity, "
        "location_name, location_raw, admin_unit, country, "
        "event_count, first_year, last_year FROM disaster_site ORDER BY type_code, site_id"
    ).fetchall()

    events_by_site = defaultdict(list)
    site_names = {s['site_id']: s['type_name'] or TYPE_NAMES.get(s['type_code'], '') for s in sites}
    for e in cur.execute(
            "SELECT site_id, event_id, year_start, year_end, date_start, time_precision, time_raw, "
            "type_raw, subtype, location_override, deaths, injured, displaced, "
            "scale_raw, damage_json, cause_raw, source_text, remark, coord_quality "
            "FROM disaster_event WHERE site_id IS NOT NULL AND status='active' "
            "ORDER BY year_start DESC, date_start DESC"):
        ev = {
            'eid': e['event_id'],
            'y': e['year_start'],
            'ye': e['year_end'],
            'd': e['date_start'],
            'p': e['time_precision'],
            'tr': e['time_raw'],
            'ty': e['type_raw'],
            'st': e['subtype'],
            'ov': e['location_override'],
            'death': e['deaths'],
            'inj': e['injured'],
            'disp': e['displaced'],
            'scale': e['scale_raw'],
            'dmg': e['damage_json'],
            'cause': e['cause_raw'],
            'srcs': split_sources(e['source_text']),
            'rmk': e['remark'],
            'cq': e['coord_quality'],
        }
        ev['details'] = event_details(ev, site_names.get(e['site_id'], ''))
        events_by_site[e['site_id']].append(ev)

    by_type = defaultdict(list)
    n_area = 0
    for s in sites:
        n_ev = s['event_count'] or 0
        gran = s['granularity'] or 'point'
        if gran == 'area':
            n_area += 1
        by_type[s['type_code']].append({
            'type': 'Feature',
            'geometry': {
                'type': 'Point',
                'coordinates': [round(s['lon'], 6), round(s['lat'], 6)],
            },
            'properties': {
                'site_id': s['site_id'],
                'type': s['type_code'],
                'type_name': s['type_name'] or TYPE_NAMES.get(s['type_code'], s['type_code']),
                'lon': round(s['lon'], 6),
                'lat': round(s['lat'], 6),
                'location_name': s['location_name'],
                'location_raw': s['location_raw'],
                'admin_unit': s['admin_unit'],
                'country': s['country'],
                'coord_quality': s['coord_quality'],
                'granularity': gran,
                'event_count': n_ev,
                'first_year': s['first_year'],
                'last_year': s['last_year'],
                'events': events_by_site.get(s['site_id'], []),
            },
        })

    OUT_DIR.mkdir(parents=True, exist_ok=True)

    # processed/geo/disaster 是纯构建产物，产出集合必须与 DB 类型集合严格一致。
    # 2026-12-09：subtype 提升为独立类型码后 avalanche_hazard 从 DB 消失，但旧的
    # 合并口径 avalanche_hazard.geojson（348 点）留在目录里，被 API 当作 catalog
    # 点位读进「雪崩危害范围（历史）」，导致该图层多加载一整批雪崩点。
    # 每次重建先清掉不属于本次产出清单的过期 geojson，防止残留复发。
    keep = {'%s.geojson' % code for code in by_type}
    removed = []
    for old in OUT_DIR.glob('*.geojson'):
        if old.name not in keep:
            old.unlink()
            removed.append(old.name)
    if removed:
        print('清理过期 geojson：%s' % ', '.join(sorted(removed)))

    lines = []
    total = 0
    for code, feats in sorted(by_type.items()):
        path = OUT_DIR / ('%s.geojson' % code)
        fc = {'type': 'FeatureCollection', 'name': code, 'features': feats}
        path.write_text(json.dumps(fc, ensure_ascii=False, separators=(',', ':')), encoding='utf-8')
        size_mb = path.stat().st_size / 1024 / 1024
        ev = sum(f['properties']['event_count'] for f in feats)
        lines.append('%-24s %5d 点位 / %5d 事件 / %.2f MB' % (code, len(feats), ev, size_mb))
        total += len(feats)

    lines.append('')
    lines.append('合计 %d 个点位，其中 granularity=area %d 个、point %d 个' % (total, n_area, total - n_area))
    con.close()

    report = data_dir('interim', 'export_layers.txt')
    report.write_text('\n'.join(lines), encoding='utf-8')
    print('\n'.join(lines))


if __name__ == '__main__':
    main()
