# -*- coding: utf-8 -*-
"""
生成软件著作权登记用「用户使用手册」。

版式对齐参考件：
  封面（黑体36pt）+ 修订记录 + 1 概述 + 2 安装与操作说明 + 3 功能模块 + 4 注意事项
  A4 / 2.5cm 边距 / 页眉「系统名 V1.0」/ 页脚居中页码 / 正文 12pt
图片从「手册配图」目录读取；缺图时自动留占位框，不影响成文。
"""
import os
import tempfile

from docx import Document
from docx.enum.section import WD_SECTION
from docx.enum.table import WD_TABLE_ALIGNMENT
from docx.enum.text import WD_ALIGN_PARAGRAPH, WD_BREAK, WD_LINE_SPACING
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Cm, Pt, RGBColor

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT_DIR = r'F:\软著\青藏高原冰冻圈灾害数字孪生系统'
FIG_DIR = os.path.join(OUT_DIR, '手册配图')

NAME = '青藏高原冰冻圈灾害数字孪生系统'
VERSION = 'V1.0'
SHORT = 'QTP-CryoTwin'

BODY_SIZE = Pt(12)
LINE = Pt(22)


# ------------------------------------------------------------------ 基础工具
def set_font(run, size=BODY_SIZE, latin='宋体', east='宋体', bold=False):
    run.font.size = size
    run.font.bold = bold
    run.font.name = latin
    rpr = run._element.get_or_add_rPr()
    rfonts = rpr.find(qn('w:rFonts'))
    if rfonts is None:
        rfonts = OxmlElement('w:rFonts')
        rpr.append(rfonts)
    rfonts.set(qn('w:ascii'), latin)
    rfonts.set(qn('w:hAnsi'), latin)
    rfonts.set(qn('w:eastAsia'), east)


def para(doc, text='', size=BODY_SIZE, bold=False, align=None, indent=True,
         space_before=0, space_after=0, line=LINE, east='宋体', latin='宋体'):
    p = doc.add_paragraph()
    pf = p.paragraph_format
    pf.space_before = Pt(space_before)
    pf.space_after = Pt(space_after)
    pf.line_spacing_rule = WD_LINE_SPACING.EXACTLY
    pf.line_spacing = line
    if indent:
        pf.first_line_indent = size * 2
    if align is not None:
        p.alignment = align
    if text:
        set_font(p.add_run(text), size, latin, east, bold)
    return p


def heading(doc, text, level):
    cfg = {
        1: (Pt(14), Pt(14), Pt(8)),
        2: (Pt(13), Pt(10), Pt(6)),
        3: (Pt(12), Pt(8), Pt(4)),
    }[level]
    p = doc.add_paragraph()
    pf = p.paragraph_format
    pf.space_before = cfg[1]
    pf.space_after = cfg[2]
    pf.line_spacing_rule = WD_LINE_SPACING.EXACTLY
    pf.line_spacing = Pt(24 if level == 1 else 20)
    pf.keep_with_next = True
    set_font(p.add_run(text), cfg[0], '黑体', '黑体', bold=False)
    # 让标题进入 Word 导航窗格
    p.style = doc.styles['Heading %d' % level]
    for r in p.runs:
        set_font(r, cfg[0], '黑体', '黑体')
        r.font.color.rgb = RGBColor(0, 0, 0)
        r.font.italic = False
    return p


def page_break(doc):
    """在最后一个段落的末尾插入分页符。

    不新增空段落：空段落在页尾放不下时会被挤到下一页，形成整页空白
    （实测附录前各多出一页）。分页符直接挂在前一段末尾最稳妥。
    """
    if doc.paragraphs:
        doc.paragraphs[-1].add_run().add_break(WD_BREAK.PAGE)


def add_page_field(paragraph, size=Pt(9)):
    def _new_run():
        r = paragraph.add_run()
        set_font(r, size, '宋体', '宋体')
        return r

    r = _new_run()
    fc = OxmlElement('w:fldChar')
    fc.set(qn('w:fldCharType'), 'begin')
    r._r.append(fc)
    r = _new_run()
    it = OxmlElement('w:instrText')
    it.set(qn('xml:space'), 'preserve')
    it.text = ' PAGE '
    r._r.append(it)
    r = _new_run()
    fc = OxmlElement('w:fldChar')
    fc.set(qn('w:fldCharType'), 'separate')
    r._r.append(fc)
    r = _new_run()
    r.text = '1'
    r = _new_run()
    fc = OxmlElement('w:fldChar')
    fc.set(qn('w:fldCharType'), 'end')
    r._r.append(fc)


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


def setup_section(section):
    section.page_width = Cm(21.0)
    section.page_height = Cm(29.7)
    section.top_margin = Cm(2.5)
    section.bottom_margin = Cm(2.5)
    section.left_margin = Cm(2.5)
    section.right_margin = Cm(2.5)
    section.header_distance = Cm(1.5)
    section.footer_distance = Cm(1.5)


def build_header_footer(section):
    header = section.header
    header.is_linked_to_previous = False
    hp = header.paragraphs[0]
    hp.alignment = WD_ALIGN_PARAGRAPH.CENTER
    hp.paragraph_format.space_before = Pt(0)
    hp.paragraph_format.space_after = Pt(2)
    set_font(hp.add_run('%s %s' % (NAME, VERSION)), Pt(9), '宋体', '宋体')
    add_bottom_border(hp)

    footer = section.footer
    footer.is_linked_to_previous = False
    fp = footer.paragraphs[0]
    fp.alignment = WD_ALIGN_PARAGRAPH.CENTER
    fp.paragraph_format.space_before = Pt(0)
    fp.paragraph_format.space_after = Pt(0)
    add_page_field(fp)


def _shrink(src, max_w=1400, quality=85):
    """把截图压成 JPEG，控制 docx 体积（原图 PNG 每张 2~3.5 MB）。"""
    try:
        from PIL import Image
    except ImportError:
        return src
    try:
        im = Image.open(src)
        if im.mode in ('RGBA', 'P', 'LA'):
            im = im.convert('RGB')
        w, h = im.size
        if w > max_w:
            im = im.resize((max_w, max(1, int(h * max_w / w))), Image.LANCZOS)
        tmp = os.path.join(tempfile.gettempdir(), '_rz_%08d.jpg' % (abs(hash(src)) % 100000000))
        im.save(tmp, 'JPEG', quality=quality, optimize=True)
        return tmp
    except Exception:
        return src


def figure(doc, filename, caption, width_cm=14.0):
    """插入配图；文件不存在时留占位框。"""
    path = os.path.join(FIG_DIR, filename)
    p = doc.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    p.paragraph_format.space_before = Pt(6)
    p.paragraph_format.space_after = Pt(2)
    p.paragraph_format.line_spacing = 1.0
    if os.path.isfile(path):
        p.add_run().add_picture(_shrink(path), width=Cm(width_cm))
    else:
        # 占位框：单元格式边框 + 提示文字
        pf = p.paragraph_format
        pf.left_indent = Cm(2.0)
        pf.right_indent = Cm(2.0)
        ppr = p._p.get_or_add_pPr()
        pbdr = OxmlElement('w:pBdr')
        for edge in ('top', 'left', 'bottom', 'right'):
            e = OxmlElement('w:%s' % edge)
            e.set(qn('w:val'), 'dashed')
            e.set(qn('w:sz'), '6')
            e.set(qn('w:space'), '6')
            e.set(qn('w:color'), 'AAAAAA')
            pbdr.append(e)
        ppr.append(pbdr)
        for _ in range(3):
            br_run = p.add_run()
            set_font(br_run, Pt(10.5), '宋体', '宋体')
            br_run.add_break()
        set_font(p.add_run('【此处插入界面截图：%s】' % caption), Pt(10.5), '宋体', '宋体')
        for _ in range(3):
            br_run = p.add_run()
            set_font(br_run, Pt(10.5), '宋体', '宋体')
            br_run.add_break()
    cap = doc.add_paragraph()
    cap.alignment = WD_ALIGN_PARAGRAPH.CENTER
    cap.paragraph_format.space_before = Pt(0)
    cap.paragraph_format.space_after = Pt(10)
    cap.paragraph_format.line_spacing = 1.0
    set_font(cap.add_run(caption), Pt(10.5), '宋体', '宋体')


def make_table(doc, header, rows, widths=None, caption=None):
    if caption:
        cap = doc.add_paragraph()
        cap.alignment = WD_ALIGN_PARAGRAPH.CENTER
        cap.paragraph_format.space_before = Pt(8)
        cap.paragraph_format.space_after = Pt(3)
        cap.paragraph_format.line_spacing = 1.0
        set_font(cap.add_run(caption), Pt(10.5), '宋体', '宋体')
    t = doc.add_table(rows=1, cols=len(header))
    t.style = 'Table Grid'
    t.alignment = WD_TABLE_ALIGNMENT.CENTER
    hdr = t.rows[0].cells
    for i, h in enumerate(header):
        hdr[i].text = ''
        p = hdr[i].paragraphs[0]
        p.alignment = WD_ALIGN_PARAGRAPH.CENTER
        p.paragraph_format.space_before = Pt(2)
        p.paragraph_format.space_after = Pt(2)
        set_font(p.add_run(h), Pt(10.5), '宋体', '宋体', bold=True)
    for row in rows:
        cells = t.add_row().cells
        for i, v in enumerate(row):
            cells[i].text = ''
            p = cells[i].paragraphs[0]
            p.paragraph_format.space_before = Pt(2)
            p.paragraph_format.space_after = Pt(2)
            if i == 0:
                p.alignment = WD_ALIGN_PARAGRAPH.CENTER
            set_font(p.add_run(str(v)), Pt(10.5), '宋体', '宋体')
    if widths:
        t.autofit = False
        for i, w in enumerate(widths):
            for r in t.rows:
                r.cells[i].width = Cm(w)
    return t


# ------------------------------------------------------------------ 正文
def set_page_start(section, start=1):
    """让该节的页码重新从 start 开始计（封面不计数）。"""
    sectPr = section._sectPr
    pg = sectPr.find(qn('w:pgNumType'))
    if pg is None:
        pg = OxmlElement('w:pgNumType')
        sectPr.append(pg)
    pg.set(qn('w:start'), str(start))


def add_toc(doc):
    """插入目录域（三级标题）。生成后由 Word 更新域填入页码。"""
    para(doc, '目  录', size=Pt(16), bold=False, align=WD_ALIGN_PARAGRAPH.CENTER,
         indent=False, space_before=0, space_after=12, east='黑体')
    p = doc.add_paragraph()
    p.paragraph_format.line_spacing_rule = WD_LINE_SPACING.EXACTLY
    p.paragraph_format.line_spacing = Pt(22)
    run = p.add_run()
    set_font(run, Pt(12), '宋体', '宋体')
    fld_begin = OxmlElement('w:fldChar')
    fld_begin.set(qn('w:fldCharType'), 'begin')
    instr = OxmlElement('w:instrText')
    instr.set(qn('xml:space'), 'preserve')
    instr.text = 'TOC \\o "1-3" \\h \\z \\u'
    fld_sep = OxmlElement('w:fldChar')
    fld_sep.set(qn('w:fldCharType'), 'separate')
    placeholder = OxmlElement('w:t')
    placeholder.text = '（目录将在打开文档时自动更新）'
    fld_end = OxmlElement('w:fldChar')
    fld_end.set(qn('w:fldCharType'), 'end')
    for el in (fld_begin, instr, fld_sep, placeholder, fld_end):
        run._r.append(el)


def build_cover(doc):
    for _ in range(4):
        para(doc, '', indent=False)
    para(doc, '青藏高原冰冻圈灾害', size=Pt(32), align=WD_ALIGN_PARAGRAPH.CENTER,
         indent=False, line=Pt(50), east='黑体', latin='黑体')
    para(doc, '数字孪生系统', size=Pt(32), align=WD_ALIGN_PARAGRAPH.CENTER,
         indent=False, line=Pt(50), east='黑体', latin='黑体')
    para(doc, SHORT, size=Pt(20), align=WD_ALIGN_PARAGRAPH.CENTER,
         indent=False, space_before=10, line=Pt(34), east='宋体', latin='Times New Roman')
    para(doc, VERSION, size=Pt(32), align=WD_ALIGN_PARAGRAPH.CENTER,
         indent=False, line=Pt(50), east='黑体', latin='黑体')
    para(doc, '', indent=False)
    para(doc, '用户使用手册', size=Pt(32), align=WD_ALIGN_PARAGRAPH.CENTER,
         indent=False, line=Pt(50), east='黑体', latin='黑体')
    for _ in range(6):
        para(doc, '', indent=False)
    para(doc, '著作权人：中国科学院西北生态环境资源研究院', size=Pt(14),
         align=WD_ALIGN_PARAGRAPH.CENTER, indent=False, east='宋体')
    para(doc, '编制日期：2026 年 12 月', size=Pt(14), align=WD_ALIGN_PARAGRAPH.CENTER,
         indent=False, east='宋体')


def build_revision(doc):
    heading(doc, '修订记录', 1)
    para(doc, '本手册随系统版本同步更新，历次修订情况如下表所示。')
    make_table(
        doc,
        ['版本号', '生成日期', '作者', '修订内容'],
        [['V1.0', '2026.12.04', '余浩、许民、康世昌', '初始版本，涵盖系统全部功能模块的操作说明']],
        widths=[2.6, 3.4, 4.6, 5.2],
    )
    para(doc, '')


def build_ch1(doc):
    heading(doc, '1 概述', 1)

    heading(doc, '1.1 研发背景', 2)
    para(doc, '青藏高原是我国乃至亚洲重要的水源涵养区，被誉为“亚洲水塔”，'
              '冰川、积雪、多年冻土等冰冻圈要素广泛发育。'
              '在全球气候变暖背景下，青藏高原升温速率明显高于全球平均水平，'
              '冰川持续退缩、冻土加速退化、冰湖数量与面积显著扩张，导致冰湖溃决洪水、融雪型洪水、'
              '热融滑塌、雪崩、风吹雪等冰冻圈灾害发生频率与影响范围不断增加。'
              '这些灾害对下游居民点、牧区道路、青藏铁路与公路干线、能源与水利设施构成直接威胁。')
    para(doc, '传统的冰冻圈灾害管理手段存在三方面不足：一是气象、水文、冰川冻土、社会经济等多源数据分散存储、'
              '口径不一，难以在同一时空框架下综合分析；二是水文模型与业务系统相互割裂，'
              '模拟结果多以离线图表呈现，缺乏空间化表达与快速复现能力；'
              '三是风险评估多停留在行政区尺度，难以刻画灾害影响在像元尺度上的空间差异，'
              '决策建议缺乏可追溯的数据支撑。')
    para(doc, '针对上述问题，本系统以 WebGIS 为统一时空载体，将数据管理、过程模拟、风险评估、'
              '决策支持与系统管理集成于一体。系统以地形、气象、水文与社会经济数据构建灾害场景的数字映射，'
              '使灾害过程可计算、可推演、可回溯，成为面向青藏高原冰冻圈灾害的数字孪生平台。')

    heading(doc, '1.2 研发目的', 2)
    para(doc, '本系统面向从事冰冻圈、水文水资源、灾害风险研究的科研人员，以及从事防灾减灾、'
              '国土空间规划与应急管理的业务人员，提供一套可部署于本地、可离线运行的'
              '浏览器/服务器（B/S）架构分析系统。系统的主要目的包括：')
    para(doc, '（1）构建冰冻圈灾害数据库。系统整理青藏高原及周边山区的历史冰冻圈灾害事件，'
              '按洪水、积雪、冰川、冻土四类归集，覆盖降雨型洪水、融雪型洪水、冰湖溃决型洪水、'
              '滑坡堰塞湖溃决型洪水、雪崩、风吹雪、跃动冰川、冰崩、热融滑塌、冻融与冻胀等灾种，'
              '逐条记录发生时间、发生位置、所属流域、影响人口、经济损失与数据来源。', indent=True)
    para(doc, '数据库同时汇聚 ERA5 气象强迫场、GLDAS 融雪数据、冰川与冻土分布、河湖水系、'
              '居民地与交通干线、县域社会经济统计等数据，纳入统一的时空索引，'
              '支持按灾种、变量与日期检索，并在地图上叠加显示。', indent=True)
    para(doc, '（2）实现灾害过程的数值模拟。基于长短期记忆网络（LSTM）开展逐像元日径流模拟，'
              '按年最大值方法从径流序列中提取每年的洪水过程；结合分位数阈值判定淹没范围；'
              '模拟结果以 GeoTIFF 形式落盘，并可在浏览器端直接渲染。', indent=True)
    para(doc, '（3）实现像元级灾害风险评估。按照“危险性 × 暴露度 × 脆弱性”框架逐像元合成风险指数，'
              '输出五级风险分级栅格与县域统计结果，支持结果导出与图表保存。', indent=True)
    para(doc, '（4）实现基于真实数据的决策支持。接入冰冻圈灾害大模型，'
              '通过检索增强方式将系统内部的灾害案例、县域统计与方法学资料注入对话上下文，'
              '要求回答标注数据来源，避免无依据生成。', indent=True)
    para(doc, '（5）实现孪生示范。以数字高程模型与卫星影像构建三维地形沙盘，'
              '支持洪水过程的动态推演，增强灾害场景的直观表达能力。', indent=True)
    para(doc, 'V1.0 完成四类灾害的数据查询与风险评估，以及洪水灾害的过程模拟；'
              '积雪、冰川、冻土的过程模拟，实时监测数据接入与高保真数字孪生场景，'
              '列入后续版本的开发计划。')

    heading(doc, '1.3 系统特点', 2)
    para(doc, '（1）灾害数据资产化。将分散在多个公开数据集中的冰冻圈灾害记录整理为统一的属性结构，'
              '按洪水、积雪、冰川、冻土四类归集十余个灾种，每条记录标注数据来源文献，'
              '可按灾种查看记录数、按位置检索并在地图上定位，'
              '使原本零散于文献与数据集中的灾情信息成为可查询、可统计的数据资产。')
    para(doc, '（2）业务闭环完整。系统按“数据—模拟—评估—决策—管理”主线组织，'
              '上游模块的产出即为下游模块的输入，模拟结果可直接驱动风险评估，评估结论可进入决策支持，'
              '形成可追溯的分析链条。')
    para(doc, '（3）后端计算、前端免插件渲染。所有栅格计算在服务端完成，'
              '浏览器端通过 GeoTIFF.js 解码并绘制到画布，无需安装任何插件或客户端软件。')
    para(doc, '（4）风险评估空间化。以像元为基本单元合成风险指数，'
              '并采用熵权法与层次分析法先验相结合的混合赋权方式，避免单一方法导致的权重失真。')
    para(doc, '（5）结论可溯源。大模型回答强制标注数据来源，数据未覆盖时显式声明，'
              '不做无依据推断。')
    para(doc, '（6）三维场景可交互。三维地形沙盘支持视角旋转、垂直夸张调整、'
              '影像与晕渲底图切换，洪水过程跟随镜头动态推进。')
    para(doc, '（7）安全与可运维。提供基于角色的访问控制、操作审计日志、'
              '受控数据文件管理与模型参数配置，支持本地化部署与离线运行。')

    heading(doc, '1.4 适用对象与业务流程', 2)
    para(doc, '本系统适用于以下三类用户：一是从事冰冻圈变化、水文过程与灾害风险研究的科研人员，'
              '可利用系统开展长序列径流模拟、淹没范围分析与风险评估试验；'
              '二是从事防灾减灾、应急管理与国土空间规划的业务人员，'
              '可借助系统了解辖区内的灾害分布与风险等级；'
              '三是高校师生，可将系统作为冰冻圈水文学与灾害风险管理的教学演示工具。')
    para(doc, '系统的典型使用流程分为五步：')
    para(doc, '第一步，确定研究区。在首页地图中输入地名定位，或在模拟与评估页面选择研究流域，'
              '明确分析的空间范围；', indent=True)
    para(doc, '第二步，了解灾害背景。在灾害数据库模块中浏览研究区内的历史灾害事件，'
              '掌握灾害类型、发生时间与影响对象；', indent=True)
    para(doc, '第三步，开展过程模拟。选择时间范围与模型，依次完成径流模拟、'
              '洪水识别与淹没模拟，获得灾害过程的时空分布；', indent=True)
    para(doc, '第四步，评估灾害风险。在淹没结果的基础上计算危险性、暴露度与脆弱性，'
              '合成风险等级并查看县域统计；', indent=True)
    para(doc, '第五步，形成决策建议。结合大模型问答、专家名录与决策内容库，'
              '就防灾措施与应对策略形成初步建议。', indent=True)
    para(doc, '上述五步构成完整的分析闭环，每一步的产出均可作为下一步的输入，'
              '也可单独使用某一模块完成特定任务。')


def build_ch2(doc):
    heading(doc, '2 系统安装与操作说明', 1)

    heading(doc, '2.1 框架与流程', 2)
    para(doc, '本系统采用浏览器/服务器（B/S）架构。服务端基于 Flask 框架，'
              '按业务功能划分为认证、系统管理、空间数据、灾害库、过程模拟、风险评估、'
              '决策支持、三维瓦片等模块，各模块以蓝图方式注册到统一应用入口；'
              '前端采用原生 HTML、CSS 与 JavaScript 编写，'
              '地图引擎、图表库与字体资源均本地托管，可在断网环境下运行。')
    para(doc, '系统整体流程为：数据层完成气象、水文、冰冻圈与社会经济数据的入库与索引；'
              '服务层提供图层检索、数据查询与栅格计算接口；'
              '模型层执行径流模拟、淹没模拟与风险评估；'
              '应用层组织各业务页面的交互逻辑；'
              '展示层在浏览器中完成地图渲染、图表绘制与结果呈现。')
    para(doc, '系统主要技术组成见表 1。')
    make_table(
        doc,
        ['层次', '技术选型', '主要作用'],
        [
            ['服务端框架', 'Flask + Blueprint', '模块化路由注册、会话认证、统一错误处理'],
            ['数据存储', 'SQLite + GeoTIFF', '元数据索引、栅格数据落盘'],
            ['空间计算', 'rasterio / geopandas / shapely / numpy / scipy', '栅格读写、矢量处理、插值与统计'],
            ['深度学习', 'PyTorch（LSTM）', '逐像元日径流模拟'],
            ['前端地图', 'OpenLayers', '多源图层叠加、交互与定位'],
            ['前端解码', 'GeoTIFF.js', '浏览器端栅格解码与着色'],
            ['图表统计', 'ECharts', '统计图表与结果可视化'],
            ['三维渲染', 'Three.js / WebGL', '三维地形沙盘与洪水动态推演'],
        ],
        widths=[3.2, 6.3, 7.5],
        caption='表 1 系统技术组成',
    )
    para(doc, '')

    heading(doc, '2.2 运行环境', 2)
    para(doc, '系统对运行环境的要求见表 2。服务端部署于 64 位 Windows 操作系统，'
              '客户端使用 Chrome 或 Edge 等现代浏览器访问。')
    make_table(
        doc,
        ['项目', '最低要求', '建议配置'],
        [
            ['操作系统', 'Windows 10 64 位', 'Windows 10 / 11 64 位'],
            ['运行环境', 'Python 3.10', 'Python 3.12'],
            ['内存', '8 GB', '16 GB 及以上'],
            ['磁盘空间', '20 GB（不含数据区）', '150 GB 以上（含气象与栅格数据）'],
            ['浏览器', 'Chrome 90 / Edge 90 以上', 'Chrome 最新版'],
            ['显示分辨率', '1366 × 768', '1920 × 1080 及以上'],
        ],
        widths=[3.5, 6.0, 7.5],
        caption='表 2 运行环境要求',
    )
    para(doc, '')

    heading(doc, '2.3 系统安装', 2)
    heading(doc, '2.3.1 安装 Python 运行环境', 3)
    para(doc, '前往 Python 官方网站（https://www.python.org/）下载适用于 Windows 的 64 位安装包，'
              '运行安装程序时勾选“Add Python to PATH”选项，按默认设置完成安装。'
              '安装完成后，在命令行中执行 python --version 命令，若返回版本号则说明安装成功。')

    heading(doc, '2.3.2 安装系统依赖', 3)
    para(doc, '打开命令行终端，进入系统所在目录（该目录下应包含 requirements.txt 文件），依次执行以下命令：')
    para(doc, '（1）创建虚拟环境：python -m venv .venv', indent=True)
    para(doc, '（2）激活虚拟环境：.venv\\Scripts\\activate', indent=True)
    para(doc, '（3）安装依赖包：pip install -r requirements.txt', indent=True)
    para(doc, '依赖包包括 Flask、rasterio、geopandas、shapely、numpy、scipy、PyTorch 等，'
              '安装过程需保持网络畅通。安装完成后无报错即表示环境准备就绪。')

    heading(doc, '2.3.3 配置环境变量', 3)
    para(doc, '将系统目录下的 .env.example 文件复制为 .env，用文本编辑器打开并填写以下配置项：')
    para(doc, '（1）SECRET_KEY：用于会话签名的随机字符串，生产环境务必修改为强随机值；', indent=True)
    para(doc, '（2）AMAP_KEY：高德地图地理编码服务密钥，用于地名搜索定位；', indent=True)
    para(doc, '（3）DEEPSEEK_API_KEY：冰冻圈灾害大模型调用密钥，仅保存在服务端，不下发至浏览器；', indent=True)
    para(doc, '（4）三个内置账号的初始密码，首次登录后应立即修改。', indent=True)
    para(doc, '未填写的可选项不影响系统启动，仅对应功能不可用。')

    heading(doc, '2.4 启动系统', 2)
    para(doc, '在系统目录下执行启动脚本，或在命令行中直接运行服务入口文件：')
    para(doc, '（1）脚本启动：run.bat 或 run.ps1；', indent=True)
    para(doc, '（2）命令启动：python webgis_backend\\app.py。', indent=True)
    para(doc, '服务默认监听本地 5000 端口。启动成功后，打开浏览器访问 http://127.0.0.1:5000/ '
              '即可进入系统首页；管理页面地址为 http://127.0.0.1:5000/admin.html，需登录后访问。'
              '若端口被占用，可通过启动参数指定其他端口。')

    para(doc, '停止服务时，在命令行窗口按 Ctrl+C 中断进程；若通过脚本在后台启动，'
              '关闭对应窗口即结束进程。仅关闭浏览器标签页不会停止服务端，进程退出前仍可正常访问。')
    heading(doc, '2.5 登录系统', 2)
    para(doc, '系统区分游客与登录用户。游客可浏览首页地图、切换图层与查询灾害数据库；'
              '灾害过程模拟、风险评估、决策支持与系统管理需登录后使用。')
    para(doc, '点击页面右上角的“登录”，在弹窗中输入账号与密码即可进入。系统内置三种角色：')
    para(doc, '（1）系统管理员，拥有全部权限；', indent=True)
    para(doc, '（2）运维人员，负责用户、角色、系统日志与数据的管理；', indent=True)
    para(doc, '（3）访客，只读查看。', indent=True)
    para(doc, '三种角色的账号在系统首次启动时自动创建，初始密码在配置文件中设置。'
              '登录后页面右上角显示头像按钮，点击可进行账号设置或退出登录。登录界面见图 1。')
    figure(doc, '系统登陆界面.png', '图 1 系统登录界面')
    heading(doc, '2.6 界面概览', 2)
    para(doc, '系统界面由三部分构成。顶部为两行导航区：第一行是系统名称、英文标识 QTP-CryoTwin '
              '与全局搜索框；第二行是首页、灾害数据库、灾害过程模拟、风险评估、决策支持五个主菜单，'
              '其中后四项展开为下拉菜单，可直接进入对应子功能。')
    para(doc, '中部为地图主视区，承载底图、专题图层与计算结果的可视化。'
              '地图右侧为浮层控制面板，含底图切换与图层开关；各业务页面另在右侧设业务侧边栏。')
    figure(doc, '首页.png', '图 2 系统主界面')

    heading(doc, '2.7 系统目录结构', 2)
    para(doc, '系统安装完成后，根目录下各文件夹的作用见表 3。部署时应保持目录相对位置不变，'
              '系统内部所有路径均以根目录为基准解析，不依赖绝对路径。')
    make_table(
        doc,
        ['目录或文件', '说明'],
        [
            ['webgis_backend/', '服务端程序，含应用入口、全局配置与各功能模块'],
            ['webgis_frontend/', '前端页面、脚本、样式表与自托管的第三方库'],
            ['data/raw/', '原始数据区，含气象强迫场、融雪数据、矢量底图与模型权重'],
            ['data/processed/', '中间成果区，含数据索引库、三维瓦片与派生数据'],
            ['data/webgis/', '业务数据与运行产物，含决策内容、上传数据与计算结果'],
            ['docs/', '系统设计文档与运维说明'],
            ['scripts/', '数据预处理、瓦片生成与批量计算脚本'],
            ['tests/', '自动化冒烟测试与接口回归测试'],
            ['run.bat / run.ps1', '一键启动脚本'],
            ['requirements.txt', '依赖包清单'],
        ],
        widths=[4.6, 11.2],
        caption='表 3 系统目录结构',
    )
    para(doc, '')
    para(doc, '原始数据与运行产物均位于 data 目录下，该目录可在不同机器之间整体复制，'
              '复制后系统无需修改任何配置即可继续使用。运行产物可随时删除并由系统重新生成，'
              '原始数据目录则需妥善保管。')


def build_ch3(doc):
    heading(doc, '3 功能模块操作', 1)

    heading(doc, '3.1 首页与地图', 2)
    para(doc, '首页是全系统的空间入口，以地图为载体集中展示青藏高原自然地理与社会经济要素，'
              '并为其他模块提供空间参照。')
    heading(doc, '3.1.1 图层管理', 3)
    para(doc, '地图右侧的“查看选项”浮层将图层按五个分组组织：基础地理、行政区划、气象水文、'
              '冰冻圈、社会经济。点击分组标题即可展开或折叠该组图层。')
    para(doc, '基础地理分组含一级流域边界、五级流域边界、河网水系、湖泊分布；行政区划分组含省级、'
              '地市级、县级行政中心，以及国界、省界、地级行政界线、县级行政界线；'
              '气象水文分组含温度数据、降水数据、积雪数据、水文站点、气象站点；'
              '冰冻圈分组含冻土分布、冰川分布；社会经济分组含 GDP、铁路网络、公路网络、'
              '能源站点、水坝、水库。')
    para(doc, '勾选图层前的复选框即可将其叠加到地图上，取消勾选则移除。'
              '同一时刻可叠加多个图层。“查看选项”浮层顶部另设“普通地图”与“卫星地图”'
              '两个按钮，用于切换底图类型（见图 2、图 3）。')
    figure(doc, '首页图层加载后.png', '图 3 多图层叠加显示')
    heading(doc, '3.1.2 地名搜索与流域选择', 3)
    para(doc, '顶部搜索框支持按地名或流域名称定位。输入名称后点击搜索按钮，'
              '系统调用地理编码服务解析经纬度，并将地图视图平移至目标位置。')
    para(doc, '在灾害过程模拟与风险评估页面中，通过“研究流域”下拉框选择流域，'
              '选定后该流域边界即作为模拟与评估的计算范围；未选择时按青藏高原全域裁剪。')
    figure(doc, '地名与流域定位演示.png', '图 4 地名搜索定位结果')
    heading(doc, '3.1.3 气象数据查询', 3)
    para(doc, '在“气象水文”分组中勾选“温度数据”或“降水数据”，其下方展开查询子面板。'
              '温度可选日均温或日最高温，降水可选日总降水或日最大降水；'
              '设定起止日期后点击“查询”按钮。')
    para(doc, '查询结果以表格形式按日期列出区域均值，温度单位为摄氏度，降水单位为毫米；'
              '对应的栅格图层可加载到地图上渲染。温度图层采用发散色带，零度上下分别着色；'
              '降水图层采用顺序色带，零值区域透明显示。')
    figure(doc, '日均温图层展示.png', '图 5 日均温图层渲染结果')
    heading(doc, '3.1.4 地图操作与视图控制', 3)
    para(doc, '地图支持鼠标拖动平移、滚轮缩放与双击放大。'
              '各业务页面右侧的侧边栏可通过页面边缘的竖向标签收起或展开，收起后地图视区随之扩展。')
    # 气象数据查询不单独配图，操作示意统一放在灾害数据库一节

    heading(doc, '3.2 灾害数据库', 2)
    para(doc, '导航栏“灾害数据库”下拉菜单按洪水、积雪、冰川、冻土四类分设入口，'
              '进入后右侧侧边栏同样按这四类组织灾害事件。'
              '洪水类含降雨型洪水、融雪型洪水、冰湖溃决型洪水、滑坡堰塞湖溃决型洪水；'
              '积雪类含雪崩灾害、风吹雪灾害；冰川类含跃动冰川、冰崩灾害；'
              '冻土类含热融滑塌、冻融灾害、冻胀灾害。每个灾种后标注该类的记录起数。')
    para(doc, '勾选灾种前的复选框即可叠加对应灾害点，取消勾选则移除。'
              '侧边栏底部标注该类数据集的来源文献与数据平台。')
    figure(doc, '灾害数据库界面.png', '图 6 灾害数据库界面')
    para(doc, '点击地图上的灾害点，弹出“灾害事件详情”窗口。窗口按灾种列出对应字段，'
              '常见字段包括灾害类型、发生时间、发生地区、影响地区、所属流域、海拔、'
              '受影响人口与房屋数量、受影响桥梁数量与交通里程、经济损失、事件来源等。')
    para(doc, '详情窗口下方提供 5 公里、10 公里、15 公里、20 公里四档缓冲区按钮，'
              '点击后在灾害点周围绘制相应半径的缓冲区范围，用于判断灾害波及的空间尺度；'
              '点击“清除”按钮可移除已绘制的缓冲区。')
    figure(doc, '灾害数据库结果展示.png', '图 7 灾害事件详情与缓冲区分析')

    heading(doc, '3.3 灾害过程模拟', 2)
    para(doc, '导航栏“灾害过程模拟”下拉菜单按洪水、积雪、冰川、冻土四类分设入口。'
              'V1.0 完成洪水灾害的全链条模拟，进入后分为径流模拟、洪水识别、淹没模拟三个子页，'
              '通过侧边栏顶部的页签切换。三者按顺序使用：径流模拟的输出同时作为洪水识别与淹没模拟的输入，'
              '洪水识别按年最大值方法提取洪水过程，淹没模拟按阈值逐像元判定淹没范围。')
    figure(doc, '灾害过程模拟界面.png', '图 8 灾害过程模拟界面')
    para(doc, '径流模拟与淹没模拟共用的参数见表 4，洪水识别只需设定起止日期，不涉及模型与阈值。')
    make_table(
        doc,
        ['参数', '含义', '取值说明'],
        [
            ['研究流域', '参与计算的流域范围', '下拉选择；未选择时按青藏高原全域裁剪'],
            ['起始日期', '模拟时段的起始日', '需在数据覆盖区间内'],
            ['结束日期', '模拟时段的结束日', '需晚于起始日期'],
            ['径流模拟模型', '计算径流所用的预训练模型', '下拉选择系统内置模型'],
            ['洪水阈值模型', '判定淹没所用的分级阈值', '下拉选择；未选择则无法执行淹没模拟'],
        ],
        widths=[3.4, 6.4, 6.0],
        caption='表 4 模拟参数',
    )
    para(doc, '')
    heading(doc, '3.3.1 径流模拟', 3)
    para(doc, '在“径流模拟”子页中选择研究流域、径流模拟模型与起止日期，点击“开始”按钮。'
              '系统读取该时段的气象强迫场，按像元逐日计算径流量并写入输出目录。'
              '计算完成后地图上以彩色栅格显示径流分布（见图 9），颜色按分位数拉伸映射，'
              '底部播放条可逐日循环播放，播放速度可调。')
    figure(doc, '径流模拟.png', '图 9 径流模拟结果与播放控制')
    para(doc, '逐日结果同时以弹窗形式列出，窗口内可按日期查看区域统计量。')
    figure(doc, '径流模拟（带模拟结果弹窗）.png', '图 10 径流模拟结果弹窗')
    heading(doc, '3.3.2 洪水识别', 3)
    para(doc, '在“洪水识别”子页中设定起止日期，点击“执行洪水识别”。'
              '系统读取该时段的逐日径流序列，按年最大值方法提取每年的洪水峰值及其发生日期，'
              '结果以弹窗形式给出统计信息与洪水日期列表。')
    figure(doc, '洪水识别.png', '图 11 洪水识别结果分布')
    figure(doc, '洪水识别结果（带弹窗.png', '图 12 洪水识别结果弹窗')
    heading(doc, '3.3.3 淹没模拟', 3)
    para(doc, '在“淹没模拟”子页中选择研究流域、洪水阈值模型与起止日期，点击“执行淹没模拟”。'
              '系统逐像元比较径流与所选阈值，超过阈值的像元判定为淹没区并输出淹没栅格。'
              '栅格可在地图上以蓝色系渲染，并支持循环播放淹没演进过程；'
              '结果以弹窗形式给出统计信息与逐日结果表。')
    figure(doc, '淹没模拟.png', '图 13 淹没模拟结果分布')
    figure(doc, '洪水淹没结果（带弹窗.png', '图 14 淹没模拟结果弹窗')

    heading(doc, '3.4 风险评估', 2)
    para(doc, '风险评估按洪水、积雪、冰川、冻土四类灾害分设入口，导航栏“风险评估”'
              '下拉菜单对应四个子项，四类共用同一套评估框架，各自读取对应灾害类型的致灾因子图层。')
    figure(doc, '风险评估界面.png', '图 15 四类灾害风险评估入口')
    para(doc, '进入任一类评估后，页面按照“危险性 × 暴露度 × 脆弱性”框架开展像元级风险计算，'
              '三类要素的数据来源与空间化方法见本节末表格。'
              '侧边栏顶部设综合风险、危险性、暴露度、脆弱性四个页签，'
              '可在同一评估结果下切换查看各单项要素与合成风险的图层分布。')
    para(doc, '评估前需选择研究流域、评估模型与起止日期。权重方法提供两种选择：'
              '默认的“熵权·先验混合”由系统在评估完成后自动计算并显示各项权重；'
              '选择“自定义”则展开滑块面板，可分别调整危险性、暴露度、脆弱性的相对权重，'
              '以及暴露度内部 GDP、人口、耕地面积、粮食产量、牲畜存栏五项权重，'
              '每组权重均可一键重置为等权。')
    para(doc, '以 2024 年 7 月至 8 月的全域评估为例，混合赋权给出的结果为：危险性 40%、'
              '暴露度 45%、脆弱性 15%；暴露度内部依次为 GDP 23%、人口 16%、耕地 24%、'
              '粮食 27%、牲畜 9%。熵权法依据各时段指标的离散程度定权，指标分布不同则权重不同。')
    para(doc, '点击“执行风险评估”，系统依次完成要素计算与风险合成。地图上以五级色带展示分级结果'
              '（见图 16），左侧图例列出高、较高、中、较低、低五个等级，右侧面板显示本次采用的权重明细。')
    figure(doc, '风险评估结果.png', '图 16 风险评估分级结果')
    para(doc, '评估完成后弹出的结果窗口如下，窗口同时给出综合得分、各等级面积构成、'
              '匹配到的县域统计与风险提示，并附三个导出入口：导出等级统计与汇总为 CSV、'
              '下载综合风险分级 GeoTIFF、保存结果窗口为 PNG 图片。')
    figure(doc, '风险评估结果（带弹窗.png', '图 17 风险评估结果弹窗')

    para(doc, '三类要素的数据来源与空间化方法见表 5。')
    make_table(
        doc,
        ['要素', '数据来源', '空间化方法'],
        [
            ['危险性', '评估时段内的淹没栅格', '逐日取最大值后在淹没区内归一化'],
            ['暴露度', '县域生产总值、人口、耕地、粮食、牲畜统计',
             '县域质心点反距离权重插值，并按土地利用类型调制'],
            ['脆弱性', '社会脆弱性指数栅格', '按评估年份就近取期并栅格化，缺失区用中位数填充'],
        ],
        widths=[2.6, 6.6, 6.6],
        caption='表 5 风险评估要素与数据来源',
    )
    para(doc, '')
    heading(doc, '3.5 决策支持', 2)
    para(doc, '决策支持页面集成冰冻圈灾害大模型、院士专家名录与防灾决策内容库三项能力，'
              '将系统积累的真实数据转化为可读、可溯源的建议。')
    figure(doc, '决策支持界面.png', '图 18 决策支持界面')
    heading(doc, '3.5.1 冰冻圈灾害大模型', 3)
    para(doc, '对话窗口顶部显示模型在线状态；对话为空时提供冰川跃动典型事件、冰湖溃决洪水风险、'
              '冻土融沉与路基等示例问题，点击即可填入输入框。'
              '输入问题后按 Enter 发送，按 Shift+Enter 换行，回答以流式方式逐字显示。')
    para(doc, '系统在回答前检索内部的灾害案例、县域统计与方法学资料，将其作为上下文与问题一并送至大模型；'
              '涉及系统内数据的结论会标注数据来源，数据未覆盖时明确说明。'
              '模型密钥仅保存在服务端，浏览器端不接触任何密钥。')
    figure(doc, '冰冻圈灾害大模型.png', '图 19 冰冻圈灾害大模型对话')
    heading(doc, '3.5.2 专家名录', 3)
    para(doc, '专家名录收录冰冻圈与防灾减灾领域的院士、研究员等专家信息，'
              '包括研究方向、所属单位与公开联系方式。顶部搜索框支持按姓名、研究领域、'
              '所属单位或标签检索，专家名册随输入内容实时过滤。')
    figure(doc, '专家咨询.png', '图 20 专家名录检索')
    heading(doc, '3.5.3 防灾决策内容', 3)
    para(doc, '决策内容库按防灾实例、工程措施与非工程措施三类组织，'
              '每条内容记录措施要点、适用条件与资料来源，'
              '三类内容分别对应导航菜单中的三个子入口，可直接进入查看。')
    figure(doc, '防灾实例.png', '图 21 防灾实例')
    figure(doc, '工程措施.png', '图 22 工程措施')
    figure(doc, '非工程措施.png', '图 23 非工程措施')

    heading(doc, '3.6 孪生示范', 2)
    para(doc, '该页面以数字高程模型构建地形网格，叠加卫星影像与地形晕渲，'
              '形成可交互的三维场景（见图 24）。'
              '场景支持鼠标拖动旋转视角、滚轮缩放、右键拖动平移，按住 Shift 拖动同样可平移。'
              '画布工具条提供自动旋转、重置视角、全景俯拍、洪水航拍四个按钮；'
              '切换到 Cesium 视图时另显示“自动运镜”按钮。')
    para(doc, '左侧“推演控制”面板提供“全链条自动推演”按钮，按灾害链顺序串起各推演阶段；'
              '右侧“态势数据”面板提供播放、后退 30 秒、前进 30 秒三个控制，'
              '用于在推演过程中手动步进时间。任何手动视角操作都会立即接管相机，自动运镜随之停止。')
    para(doc, '页面顶部的“数据与说明”按钮打开说明窗口，列出该沙盘所用水文、地形与影像数据的来源与精度说明。')
    figure(doc, '孪生示范.png', '图 24 孪生示范界面')

    heading(doc, '3.7 系统管理', 2)
    para(doc, '系统管理页面需登录后访问，按角色分配权限。页面左侧为导航栏，'
              '依次为系统状态、数据管理、大模型管理、用户管理、角色与权限、系统日志六个功能区。')
    figure(doc, '系统登录后台.png', '图 25 系统管理后台')
    para(doc, '（1）系统状态：展示运行概况、账户与权限统计、运行环境与服务健康状态，'
              '只读显示外部服务的配置情况，并提供配置文件备份、恢复与缓存清理。', indent=True)
    figure(doc, '系统状态.png', '图 26 系统运行状态')
    para(doc, '（2）数据管理：按原始输入、中间成果等类别展示数据资产及其路径、规模与用途，'
              '可浏览数据目录树与文件清单，并向指定目录上传新文件。', indent=True)
    figure(doc, '数据管理.png', '图 27 数据资产管理')
    para(doc, '（3）大模型管理：配置模型密钥与调用参数，编辑系统提示词并支持恢复默认，'
              '查看检索知识库的构建状态并触发重建。', indent=True)
    figure(doc, '大模型管理.png', '图 28 冰冻圈灾害大模型管理')
    para(doc, '（4）用户管理：新增、编辑、停用用户账号，重置密码，分配角色。', indent=True)
    figure(doc, '用户管理.png', '图 29 用户管理')
    para(doc, '（5）角色与权限：查看系统内置权限点，为角色勾选可访问的功能。', indent=True)
    figure(doc, '角色与权限.png', '图 30 角色与权限')
    para(doc, '（6）系统日志：按时间、用户与操作类型检索审计记录，并以图表展示访问趋势。', indent=True)
    figure(doc, '系统日志.png', '图 31 系统日志查询')
    para(doc, '系统禁止删除当前登录账号与最后一名管理员账号，避免因误操作导致无法登录。')


def build_ch4(doc):
    heading(doc, '4 注意事项', 1)
    para(doc, '（1）使用查询、模拟与评估功能前，请确认所选日期在数据覆盖区间内，'
              '且数据库中存有对应变量与日期的数据，否则相关功能将无法返回结果。')
    para(doc, '（2）淹没模拟依赖于径流模拟的产出结果，需先完成径流模拟再执行淹没模拟；'
              '风险评估依赖于淹没结果，需先完成淹没模拟再执行评估。')
    para(doc, '（3）栅格计算为同步执行，长时段、大范围的模拟会占用较多计算资源与时间。'
              '计算过程中请勿关闭浏览器页面或切换功能模块，以免请求中断。')
    para(doc, '（4）模拟与评估结果保存在系统输出目录中，长期使用会持续占用磁盘空间，'
              '建议定期清理历史结果文件。原始数据目录请勿随意改动，以免索引失效。')
    para(doc, '（5）前端依赖库与字体资源已本地化，断网环境下系统主体功能仍可使用；'
              '在线底图瓦片与地理编码服务需要网络连接，断网时将无法加载。')
    para(doc, '（6）风险评估采用分位数分级，各等级阈值由评估时段内的数值分布动态确定，'
              '因此同一时段内不同区域之间的等级具有可比性；跨时段评估时阈值随分布移动，等级不宜直接沿用。')
    para(doc, '（7）多人同时使用时，建议将系统部署在独立服务器上，并通过反向代理启用 HTTPS，'
              '同时修改默认账号密码、定期备份数据库与配置文件。')


def build_appendix(doc):
    page_break(doc)
    heading(doc, '附录 A  常见问题', 1)
    para(doc, '本节汇总使用过程中可能遇到的典型问题及处理办法。若问题仍未解决，'
              '可查看启动服务时命令行窗口输出的日志信息，其中记录了具体的错误原因。')

    qa = [
        ('A.1 系统启动后浏览器无法访问页面',
         '首先确认命令行窗口中没有报错并保持在运行状态；其次检查所选端口是否被其他程序占用，'
         '如被占用可更换端口后重新启动；再次确认浏览器访问的地址与端口号一致。'
         '若服务运行在远程服务器上，还需确认防火墙已放行对应端口。'),
        ('A.2 页面可以打开，但地图区域为空白',
         '常见原因是底图瓦片未能加载。在线底图需要网络连接，断网时地图区域会显示为灰色空白，'
         '但矢量图层与计算结果仍可正常显示。若使用孪生示范页面时出现空白，'
         '请检查浏览器是否启用了硬件加速与 WebGL 支持。'),
        ('A.3 查询或模拟时提示没有数据',
         '系统只保留数据覆盖区间内的记录。请核对所选日期是否落在数据覆盖范围内，'
         '以及所选变量在该日期是否存在对应文件。跨年份的长时段模拟还需要确认中间年份数据完整。'),
        ('A.4 模拟执行时间很长',
         '径流模拟与风险评估为同步计算，计算量随研究区面积与时段长度线性增长，'
         '全高原范围的长时段模拟可能需要数分钟。此时页面会保持等待状态，属正常现象，'
         '请勿重复点击或关闭页面。缩小研究区范围可显著缩短耗时。'),
        ('A.5 结果栅格的颜色差异不明显',
         '系统对栅格采用 2% 与 98% 分位拉伸着色。当研究区内数值分布较为集中时，'
         '颜色层次会显得扁平。可将研究区缩小到子流域重新计算，'
         '或在风险评估侧边栏切换危险性、暴露度、脆弱性单个要素图层，观察各要素的分布差异。'),
        ('A.6 决策支持对话没有返回内容',
         '请确认配置文件中已填写大模型调用密钥，且运行环境可以访问外部服务。'
         '密钥仅保存在服务端，若更换密钥需重启服务生效。网络不通时，'
         '系统会返回明确的错误提示而非空白。'),
        ('A.7 三维沙盘首次加载较慢',
         '三维场景的地形瓦片按当前视角范围请求，首次进入时需要下载较多瓦片，'
         '加载完成后再次浏览会明显加快。建议使用配备独立显卡、内存 8 GB 以上的设备，'
         '并在稳定的本地网络环境下使用。'),
        ('A.8 忘记管理员账号密码',
         '若仍有其他管理员账号可用，在“系统管理—用户管理”中对该账号重置密码；'
         '若全部管理员账号均无法登录，请联系系统管理员处理，或备份数据后重新初始化数据库。'
         '重新初始化会清空现有用户与日志记录。'),
        ('A.9 更换电脑后系统无法启动',
         '请依次确认：目标电脑是否具备可用的 Python 运行环境；依赖包是否已按清单安装；'
         'data 数据目录是否完整复制；配置文件是否随项目一同拷贝。'
         '系统全部路径均以项目根目录为基准，只要目录结构不变，更换盘符不影响运行。'),
        ('A.10 导出的栅格文件无法直接打开',
         '系统导出的结果为带地理坐标信息的 GeoTIFF 文件，需使用支持地理坐标的软件打开，'
         '如 QGIS、ArcGIS 等。普通图片查看软件不具备解析地理坐标的能力，会提示格式不支持。'),
    ]
    for title, body in qa:
        heading(doc, title, 3)
        para(doc, body)

    page_break(doc)
    heading(doc, '附录 B  术语与缩略语', 1)
    para(doc, '本手册中出现的专业术语与缩略语含义见表 6。')
    make_table(
        doc,
        ['术语', '全称或释义', '说明'],
        [
            ['AMS', '年最大值法', '从逐日序列中取每年最大值作为洪水样本的取样方法'],
            ['DEM', '数字高程模型', '以栅格形式表达地面高程的数据'],
            ['EPSG:4326', 'WGS84 地理坐标系', '以经纬度表示位置的全球通用坐标系'],
            ['ERA5', 'ECMWF 第五代再分析', '提供逐小时气温、降水、辐射等气象要素的再分析数据集'],
            ['GeoTIFF', '地理标记图像文件格式', '在 TIFF 中嵌入地理坐标信息的栅格格式'],
            ['GLDAS', '全球陆面数据同化系统', '提供地表温度、土壤水分、融雪等陆面变量的数据集'],
            ['GLOF', '冰湖溃决洪水', '冰川末端冰碛湖溃决形成的突发性洪水'],
            ['H-E-V', '危险性—暴露度—脆弱性', '风险评估的三要素框架，三项加权合成综合风险'],
            ['IDW', '反距离权重插值', '按距离倒数加权估算未知位置数值的方法'],
            ['LSTM', '长短期记忆网络', '一种适合处理时序数据的循环神经网络'],
            ['RAG', '检索增强生成', '先检索资料再交由大模型作答的技术路线'],
            ['RBAC', '基于角色的访问控制', '通过角色分配权限的访问控制模型'],
            ['SSE', '服务器发送事件', '由服务端向浏览器单向推送数据的技术'],
            ['WebGIS', '网络地理信息系统', '以浏览器为客户端、通过网络发布与交互空间数据的地理信息系统'],
            ['熵权法', '客观赋权方法', '依据指标离散程度确定权重，离散程度越大权重越高'],
            ['数字孪生', '物理对象的数字映射', '以实测与模拟数据构建可计算、可推演的场景映射'],
        ],
        widths=[2.4, 5.0, 8.4],
        caption='表 6 术语与缩略语',
    )
    para(doc, '')
    para(doc, '本手册对应 V1.0 版本，后续版本的功能变更记录在修订记录中。')


def main():
    doc = Document()

    style = doc.styles['Normal']
    style.font.size = BODY_SIZE
    style.font.name = '宋体'
    style.element.rPr.rFonts.set(qn('w:eastAsia'), '宋体')

    sec0 = doc.sections[0]
    setup_section(sec0)
    build_cover(doc)

    doc.add_section(WD_SECTION.NEW_PAGE)
    sec1 = doc.sections[1]
    setup_section(sec1)
    build_header_footer(sec1)
    set_page_start(sec1, 1)

    add_toc(doc)
    build_revision(doc)
    build_ch1(doc)
    build_ch2(doc)
    build_ch3(doc)
    build_ch4(doc)
    build_appendix(doc)

    os.makedirs(OUT_DIR, exist_ok=True)
    os.makedirs(FIG_DIR, exist_ok=True)
    out = os.path.join(OUT_DIR, '%s%s_用户使用手册.docx' % (NAME, VERSION))
    doc.save(out)
    print('saved: %s' % out)


if __name__ == '__main__':
    main()
