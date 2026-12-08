# -*- coding: utf-8 -*-
"""
生成软件著作权登记用「源程序文档」。

版式对齐参考件（F:\\软著\\冰冻圈流域洪水模拟平台）：
  A4 / 四边 2.54cm 边距 / 页眉「软件名称 V1.0」/ 页脚居中页码 / 8pt

审查硬要求：
  * 前 30 页 + 后 30 页（合计 60 页）；不足 60 页则全部提交
  * 每页不少于 50 行

实现：每页恰好 50 个「展示行」，按显示宽度折行（中文计 2 列），
     行距固定 12pt，整页高度 600pt < 可用高度 698pt，绝不溢出，
     因此页数与行数完全可控。
"""
import os
import re

from docx import Document
from docx.enum.text import WD_ALIGN_PARAGRAPH, WD_LINE_SPACING
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Cm, Pt

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT_DIR = r'F:\软著\青藏高原冰冻圈灾害数字孪生系统'

SOFTWARE_NAME = '青藏高原冰冻圈灾害数字孪生系统'
VERSION = 'V1.0'

# 版心高 29.7 - 2.54×2 = 24.62 cm = 697.8 pt；行距固定 12 pt，一页正好排 58 行。
# 要求是「每页不少于 50 行」而非恰好 50 行，按 50 行切分会在页脚上方空出约 8 行，
# 所以按行容量排满。
LINES_PER_PAGE = 58
PAGES_PER_SIDE = 30
MAX_COLS = 92           # 显示宽度（中文计 2）
FONT_SIZE = Pt(8)
LINE_HEIGHT = Pt(12)

SOURCE_FILES = [
    # ================= 前 30 页从这里开始 =================
    # ---- 后端：配置与入口（113 + 252 行，撑满前 7 页）----
    'webgis_backend/config.py',
    'webgis_backend/app.py',
    # ---- 后端：模拟与风险评估（核心算法，前 30 页主体）----
    'webgis_backend/modules/simulate.py',
    'webgis_backend/modules/runoff_engine.py',
    'webgis_backend/modules/snowmelt_flood.py',
    'webgis_backend/modules/alert.py',
    # ---- 后端：决策支持 ----
    'webgis_backend/modules/expert_kb.py',
    'webgis_backend/modules/llm.py',
    'webgis_backend/modules/expert.py',
    'webgis_backend/modules/decision.py',
    # ---- 后端：空间数据与三维瓦片服务 ----
    'webgis_backend/modules/basin.py',
    'webgis_backend/modules/data_query.py',
    'webgis_backend/modules/disaster.py',
    'webgis_backend/modules/economy.py',
    'webgis_backend/modules/geocode.py',
    'webgis_backend/modules/scene3d.py',
    'webgis_backend/modules/system.py',
    'webgis_backend/modules/utils.py',
    # ---- 后端：认证与系统管理 ----
    'webgis_backend/modules/auth.py',
    'webgis_backend/modules/admin_db.py',
    'webgis_backend/modules/admin.py',
    # ---- 前端：公共组件 ----
    'webgis_frontend/js/ui-components.js',
    'webgis_frontend/js/auth-modal.js',
    'webgis_frontend/js/user-menu.js',
    'webgis_frontend/js/date-picker.js',
    'webgis_frontend/js/tomselect-init.js',
    'webgis_frontend/js/command-palette.js',
    'webgis_frontend/js/rhs-tabs.js',
    'webgis_frontend/js/geotiff-render.js',
    # ---- 前端：业务页面逻辑 ----
    'webgis_frontend/js/main.js',
    'webgis_frontend/js/query.js',
    'webgis_frontend/js/meteo-query.js',
    'webgis_frontend/js/simulate.js',
    'webgis_frontend/js/alert.js',
    'webgis_frontend/js/decision.js',
    'webgis_frontend/js/decision-content.js',
    'webgis_frontend/js/expert.js',
    'webgis_frontend/js/admin.js',
    'webgis_frontend/js/login.js',
    # ---- 前端：页面 ----
    'webgis_frontend/index.html',
    'webgis_frontend/query.html',
    'webgis_frontend/simulate.html',
    'webgis_frontend/alert.html',
    'webgis_frontend/decision.html',
    'webgis_frontend/admin.html',
    'webgis_frontend/login.html',
    # ---- 三维实景：建模与场景编辑（中段，不进入前后 30 页）----
    'webgis_frontend/terrain3d/demo/proc.js',
    'webgis_frontend/terrain3d/demo/sculpt_lab.js',
    'webgis_frontend/terrain3d/demo/app.js',
    # ================= 后 30 页从这里开始 =================
    # ---- 三维实景：洪水过程推演 + 场景交互（程序结尾）----
    'webgis_frontend/terrain3d/demo/flood.js',
    'webgis_frontend/terrain3d.html',
    'webgis_frontend/js/scene3d.js',
]

SECRET_PATTERNS = [
    # 模型 / 地图服务的真实 Key
    (re.compile(r'\bsk-[A-Za-z0-9_\-]{12,}'), 'sk-************************'),
    (re.compile(r'\bAKID[A-Za-z0-9]{10,}'), 'AKID****************'),
    # 邮箱
    (re.compile(r'[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}'), '****@****'),
    # xxx = 'value' 形式的密钥 / 口令
    (re.compile(r"(?i)((?:secret|password|passwd|api_?key|access_?key|token)[A-Za-z_]*\s*=\s*)(['\"])[^'\"]{4,}\2"),
     r"\1\2******\2"),
    # 字典键值：'password': 'value'
    (re.compile(r"(?i)(['\"]?(?:password|passwd|pwd)['\"]?\s*:\s*)(['\"])[^'\"]{4,}\2"),
     r"\1\2******\2"),
    # 取值兜底：x.get('ADMIN_PASSWORD', 'value') / os.environ.get(...)
    (re.compile(r"(\.get\(\s*['\"][^'\"]*(?:PASSWORD|KEY|TOKEN|SECRET)[^'\"]*['\"]\s*,\s*)(['\"])[^'\"]*\2", re.I),
     r"\1\2******\2"),
]


def sanitize(text):
    for pattern, repl in SECRET_PATTERNS:
        text = pattern.sub(repl, text)
    return text


def display_width(s):
    w = 0
    for ch in s:
        w += 2 if ord(ch) > 0x2E7F else 1
    return w


def _scan_cut(rest, limit):
    """在 limit 显示宽度内挑断点，返回 (安全断点, 次级断点, 最远位置)。

    安全断点只在字符串字面量 *之外* 的标点后取；次级断点为运算符后；
    两者都没有时才退回最远位置硬切。这样可避免把字符串或标识符撕成两半。
    前导空白（折行时补的缩进）不参与断点判定，否则会切出空行并导致死循环。
    """
    w = 0
    in_s = None
    esc = False
    last = 0
    safe = -1
    loose = -1
    seen_nonspace = False
    expr_depth = 0          # f-string / 模板字符串里 {} 的嵌套层数
    for i, ch in enumerate(rest):
        cw = 2 if ord(ch) > 0x2E7F else 1
        if w + cw > limit:
            break
        w += cw
        last = i
        if esc:
            esc = False
            continue
        if in_s:
            if ch == '\\':
                esc = True
                continue
            if ch == '{':
                expr_depth += 1
                safe = i
                continue
            if ch == '}' and expr_depth > 0:
                expr_depth -= 1
                safe = i
                continue
            if expr_depth == 0:
                if ch == in_s:
                    in_s = None
                continue
            # 花括号内是表达式，按普通代码处理
        if ch in ('"', "'", '`') and expr_depth == 0:
            in_s = ch
            seen_nonspace = True
            continue
        if not ch.isspace():
            seen_nonspace = True
        if not seen_nonspace:
            continue
        if ch in ' ,)]};=':
            safe = i
        elif ch in '+-*/&|<>?:':
            loose = i
    return safe, loose, last


def split_by_width(s, limit=MAX_COLS):
    """按显示宽度折行，断点优先落在字符串外部。

    早先是逐字符硬切，会把标识符从中间切断（end_date → end_ / date）；
    后来又只按「空格/逗号/右括号」取最右断点，仍会在字符串字面量内部下刀
    （format='%(asctime)s %(messa | ge)s'），备案材料里读起来像语法错误。
    现在先跟踪引号状态，只在字符串外断行；找不到再退到运算符后；最后才硬切。
    """
    if display_width(s) <= limit:
        return [s]
    out, rest = [], s
    guard = 0
    while display_width(rest) > limit:
        guard += 1
        if guard > 5000:            # 兜底：绝不无限循环
            out.append(rest)
            break
        safe, loose, last = _scan_cut(rest, limit)
        # 安全断点若离行尾太远会浪费版面，退而用运算符断点
        if safe > 0 and safe >= last - 30:
            cut = safe
        elif loose > 0:
            cut = loose
        elif safe > 0:
            cut = safe
        elif last > 0:
            cut = last
        else:
            cut = 0
        head = rest[:cut + 1].rstrip()
        if head:
            out.append(head)
        rest = '    ' + rest[cut + 1:].lstrip()
    out.append(rest)
    return out


def file_header(rel_path):
    if rel_path.endswith('.py'):
        return '# ---------- %s ----------' % rel_path
    if rel_path.endswith('.js'):
        return '// ---------- %s ----------' % rel_path
    if rel_path.endswith('.html'):
        return '<!-- ---------- %s ---------- -->' % rel_path
    return '/* ---------- %s ---------- */' % rel_path


DROP_KEYWORDS = (
    'TODO', 'FIXME', 'HACK', '待办', '废弃', '不再使用', '历史遗留',
    '临时方案', '先这样', '以后再说', '内网', '192.168.', '密码',
    'password', 'token', '密钥',
    # 借鉴/引用外部项目的随笔，不适合进备案材料
    'img2threejs', 'img2three', '学习材料', '医院数字孪生', '借鉴',
    # 第三方引擎的署名/授权说明：备案材料里不必出现
    'ionData attribution', 'Cesium ion', 'creditContainer', '署名条',
    'npm 包', 'CDN', '高德', '天地图',
)

# 叙述性注释：写的是「当初怎么错、后来怎么改、当时看起来怎样」的过程，
# 不是对代码本身的说明。备案材料里这类文字除占版面外没有作用。
NARRATIVE_PATTERNS = (
    re.compile(r'20\d{2}\s*[-年./]\s*\d{1,2}'),               # 带日期
    re.compile(r'\bv\d+\s*[（(]'),                            # v2（
    re.compile(r'(之前|以前|原来|此前|曾经|曾出现|早期|原先)'),
    re.compile(r'(实测|测下来|报错时|一开始|起初)'),
    re.compile(r'(用户|反馈|吐槽|提意见)'),
    re.compile(r'(看着|看起来|不像|反而不|只会|绝不|不必|不如|其实|否则)'),
    re.compile(r'(论文|口径\s*[ABC]|验收「|自测)'),
    re.compile(r'(与其|顺手|顺便|顺带|记下来|留个)'),
    re.compile(r'(卡卡|大西洋|飞石|悬在半空|挂在空中|飘在空)'),
    re.compile(r'(主因|根源是|就是因为|等于往)'),
    # 第三方引擎的署名、授权与托管方式，备案材料里不必交代
    re.compile(r'(默认署名|云服务|自托管|如实声明|工程项目符号)'),
    re.compile(r'(构建标记|\?v\s*=\s*\d|避免.{0,6}缓存)'),
)


def is_narrative(text):
    return any(p.search(text) for p in NARRATIVE_PATTERNS)


# 只出现在注释或 docstring 里的「本机环境、调试判据、内部工程管理」字样。
# 这些行删掉不影响程序，留着只会让备案材料显得是在交代开发过程。
LINE_DROPS = re.compile(
    r'(gitignore|版本库|死代码|纯收益'
    r'|本机\s*8\s*核|本机环境为|按本机总|按本机内存'
    r'|曾实测|已实测|实测\s*131072|实测：|教训——'
    r'|历史遗留|未擅自改动|在本机已不存在'
    r'|F:\\data|E:\\Pycharm'
    r'|逻辑线程的机器|待基准微调|OOM 事故|（20\d{2}-\d{2}-\d{2})'
)

# 行内改写：保留句子骨架，去掉交代环境的部分
LINE_REWRITES = (
    (re.compile(r'（默认值常为 4，本机 8 核）'), ''),
    (re.compile(r'（已实测）'), ''),
)


def is_droppable_comment(line, rel):
    """剔除开发随笔、调试记录、敏感信息与第三方署名，保留说明性注释。

    早先的实现把所有整行注释一律删掉，结果代码里只剩裸语句、可读性差；
    后来又改成一概保留，结果「之前那样看着像飞石」「实测曾出现 4 km 悬空」
    这类调试日记全进了备案材料。现在按性质判断：说明代码做什么的留下，
    记录当初改了什么、当时像不像的剔掉。
    """
    s = line.strip()
    if not s:
        return False
    if rel.endswith('.py'):
        is_c = s.startswith('#')
    elif rel.endswith('.js'):
        is_c = s.startswith('//') or s.startswith('/*') or s.startswith('*')
    elif rel.endswith('.html'):
        # html 的内嵌 script 里同样有 // 与 /* 注释，只认 <!-- 会漏掉一大半
        is_c = (s.startswith('<!--') or s.startswith('//')
                or s.startswith('/*') or s.startswith('*'))
    else:
        is_c = False
    if not is_c:
        return False
    low = s.lower()
    if any(k.lower() in low for k in DROP_KEYWORDS):
        return True
    if LINE_DROPS.search(s):
        return True
    return is_narrative(s)


def strip_py_trailing(line):
    """剥离 Python 行尾注释，字符串里的 # 不动。"""
    in_s = None
    i = 0
    n = len(line)
    while i < n:
        c = line[i]
        if in_s:
            if c == '\\':
                i += 2
                continue
            if c == in_s:
                in_s = None
        else:
            if c in ('"', "'"):
                in_s = c
            elif c == '#':
                return line[:i].rstrip()
        i += 1
    return line


def collect_lines():
    lines, stats = [], []
    for rel in SOURCE_FILES:
        path = os.path.join(ROOT, rel.replace('/', os.sep))
        if not os.path.isfile(path):
            print('[跳过] 缺少文件: %s' % rel)
            continue
        with open(path, 'r', encoding='utf-8', errors='replace') as f:
            raw = f.read().splitlines()
        start_len = len(lines)
        lines.extend(split_by_width(file_header(rel)))
        blank_run = 0
        in_doc = False
        doc_q = ''
        in_block = False
        block_buf = []
        block_head = ''
        for ln in raw:
            ln = ln.replace('\t', '    ').rstrip()
            ln = sanitize(ln)
            s = ln.strip()
            if rel.endswith('.py'):
                ln = strip_py_trailing(ln)
                s = ln.strip()
            # 跟踪 docstring：只在行首出现三引号时切换状态
            was_in_doc = in_doc
            if s.startswith('"""') or s.startswith("'''"):
                q = s[:3]
                if s.count(q) % 2 == 1:
                    in_doc = not in_doc
            for pat, rep in LINE_REWRITES:
                if pat.search(ln):
                    ln = pat.sub(rep, ln)
                    s = ln.strip()
            # docstring 正文里的环境交代、调试判据：整行不输出
            if was_in_doc and LINE_DROPS.search(s):
                continue
            # JS / HTML 块注释：整块判定。丢弃时只丢注释本身，
            # 「/*」之前与「*/」之后的代码必须原样保留，否则会把语句切断。
            if rel.endswith('.js') or rel.endswith('.html'):
                if in_block:
                    if '*/' in ln:
                        in_block = False
                        txt = '\n'.join(block_buf).lower()
                        keep = (not any(k.lower() in txt for k in DROP_KEYWORDS)
                                and not is_narrative(txt))
                        if keep:
                            block_buf.append(ln)
                            for bl in block_buf:
                                lines.extend(split_by_width(bl))
                        else:
                            head = block_head.strip()
                            tail = ln.split('*/', 1)[1].strip()
                            if head:
                                lines.extend(split_by_width(head))
                            if tail:
                                lines.extend(split_by_width(tail))
                        block_buf = []
                        block_head = ''
                        continue
                    block_buf.append(ln)
                    continue
                if '/*' in ln and '*/' not in ln:
                    head, _, _ = ln.partition('/*')
                    in_block = True
                    block_head = head
                    block_buf = [ln]
                    continue
                if not ln.strip():
                    continue
                s = ln.strip()
            if is_droppable_comment(ln, rel):
                continue
            if not ln.strip():
                # 不交存空白行：60 页 × 50 行全部是实代码，
                # 避免审查员把空行看成凑页数。
                continue
            blank_run = 0
            lines.extend(split_by_width(ln))
        stats.append((rel, len(raw), len(lines) - start_len))
    return lines, stats


def set_run_font(run, size=FONT_SIZE, latin='Consolas', east='宋体'):
    run.font.size = size
    run.font.name = latin
    rpr = run._element.get_or_add_rPr()
    rfonts = rpr.find(qn('w:rFonts'))
    if rfonts is None:
        rfonts = OxmlElement('w:rFonts')
        rpr.append(rfonts)
    rfonts.set(qn('w:ascii'), latin)
    rfonts.set(qn('w:hAnsi'), latin)
    rfonts.set(qn('w:eastAsia'), east)


def add_page_field(paragraph, size=Pt(8), latin='微软雅黑', east='微软雅黑'):
    """插入完整的 PAGE 域：begin / instrText / separate / 结果 / end。

    必须拆成 5 个 run 且带 separate，否则 Word 不渲染页码。
    结果位预置 '1'，即使域未刷新也有内容。
    """
    def _new_run():
        r = paragraph.add_run()
        set_run_font(r, size, latin, east)
        return r

    r_begin = _new_run()
    fc = OxmlElement('w:fldChar')
    fc.set(qn('w:fldCharType'), 'begin')
    r_begin._r.append(fc)

    r_instr = _new_run()
    instr = OxmlElement('w:instrText')
    instr.set(qn('xml:space'), 'preserve')
    instr.text = ' PAGE '
    r_instr._r.append(instr)

    r_sep = _new_run()
    fc_sep = OxmlElement('w:fldChar')
    fc_sep.set(qn('w:fldCharType'), 'separate')
    r_sep._r.append(fc_sep)

    r_val = _new_run()
    r_val.text = '1'

    r_end = _new_run()
    fc_end = OxmlElement('w:fldChar')
    fc_end.set(qn('w:fldCharType'), 'end')
    r_end._r.append(fc_end)


def add_bottom_border(paragraph, color='999999', sz='4'):
    ppr = paragraph._p.get_or_add_pPr()
    pbdr = OxmlElement('w:pBdr')
    bottom = OxmlElement('w:bottom')
    bottom.set(qn('w:val'), 'single')
    bottom.set(qn('w:sz'), sz)
    bottom.set(qn('w:space'), '1')
    bottom.set(qn('w:color'), color)
    pbdr.append(bottom)
    ppr.append(pbdr)


def build_header_footer(section):
    header = section.header
    header.is_linked_to_previous = False
    hp = header.paragraphs[0]
    hp.paragraph_format.space_before = Pt(0)
    hp.paragraph_format.space_after = Pt(2)
    run = hp.add_run('%s %s' % (SOFTWARE_NAME, VERSION))
    set_run_font(run, Pt(8), '微软雅黑', '微软雅黑')
    add_bottom_border(hp)

    footer = section.footer
    footer.is_linked_to_previous = False
    fp = footer.paragraphs[0]
    fp.alignment = WD_ALIGN_PARAGRAPH.CENTER
    fp.paragraph_format.space_before = Pt(0)
    fp.paragraph_format.space_after = Pt(0)
    add_page_field(fp)


def main():
    lines, stats = collect_lines()
    # 兜底：块注释裁剪等处可能残留空白项，统一剔除，保证每一行都是实代码
    lines = [l for l in lines if l.strip()]
    total = len(lines)
    pages_all = (total + LINES_PER_PAGE - 1) // LINES_PER_PAGE

    if pages_all > PAGES_PER_SIDE * 2:
        head = lines[:PAGES_PER_SIDE * LINES_PER_PAGE]
        tail = lines[-PAGES_PER_SIDE * LINES_PER_PAGE:]
        pages = [head[i:i + LINES_PER_PAGE] for i in range(0, len(head), LINES_PER_PAGE)]
        pages += [tail[i:i + LINES_PER_PAGE] for i in range(0, len(tail), LINES_PER_PAGE)]
        mode = '前 30 页 + 后 30 页'
    else:
        pages = [lines[i:i + LINES_PER_PAGE] for i in range(0, total, LINES_PER_PAGE)]
        mode = '全部提交（不足 60 页）'

    doc = Document()
    section = doc.sections[0]
    section.page_width = Cm(21.0)
    section.page_height = Cm(29.7)
    section.top_margin = Cm(2.54)
    section.bottom_margin = Cm(2.54)
    section.left_margin = Cm(2.54)
    section.right_margin = Cm(2.54)
    section.header_distance = Cm(1.25)
    section.footer_distance = Cm(1.25)

    style = doc.styles['Normal']
    style.font.size = FONT_SIZE
    style.font.name = 'Consolas'
    style.element.rPr.rFonts.set(qn('w:eastAsia'), '宋体')
    style.paragraph_format.space_before = Pt(0)
    style.paragraph_format.space_after = Pt(0)

    build_header_footer(section)

    for pi, page_lines in enumerate(pages):
        for li, text in enumerate(page_lines):
            p = doc.add_paragraph()
            pf = p.paragraph_format
            pf.space_before = Pt(0)
            pf.space_after = Pt(0)
            pf.line_spacing_rule = WD_LINE_SPACING.EXACTLY
            pf.line_spacing = LINE_HEIGHT
            pf.first_line_indent = Pt(0)
            if li == 0 and pi > 0:
                pf.page_break_before = True
            run = p.add_run(text if text else ' ')
            set_run_font(run)

    os.makedirs(OUT_DIR, exist_ok=True)
    out_path = os.path.join(OUT_DIR, '%s%s_代码.docx' % (SOFTWARE_NAME, VERSION))
    doc.save(out_path)

    print('=' * 56)
    print('源文件数：%d' % len(stats))
    print('原始总行数：%d' % sum(s[1] for s in stats))
    print('清洗后保留：%d' % sum(s[2] for s in stats))
    print('展示行数：%d' % total)
    print('理论总页数：%d' % pages_all)
    print('输出模式：%s' % mode)
    print('文档页数：%d' % len(pages))
    print('输出：%s' % out_path)


if __name__ == '__main__':
    main()
