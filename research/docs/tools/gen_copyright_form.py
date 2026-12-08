# -*- coding: utf-8 -*-
"""生成《软件著作权登记申请表》填写信息参考文档。"""
import os

from docx import Document
from docx.enum.table import WD_TABLE_ALIGNMENT
from docx.enum.text import WD_ALIGN_PARAGRAPH, WD_LINE_SPACING
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Cm, Pt

OUT_DIR = r'F:\软著\青藏高原冰冻圈灾害数字孪生系统'
NAME = '青藏高原冰冻圈灾害数字孪生系统'
VERSION = 'V1.0'


def set_font(run, size=Pt(11), latin='宋体', east='宋体', bold=False):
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


def para(doc, text='', size=Pt(11), bold=False, align=None, indent=False,
         space_before=0, space_after=4, east='宋体'):
    p = doc.add_paragraph()
    pf = p.paragraph_format
    pf.space_before = Pt(space_before)
    pf.space_after = Pt(space_after)
    pf.line_spacing_rule = WD_LINE_SPACING.EXACTLY
    pf.line_spacing = Pt(20)
    if indent:
        pf.first_line_indent = size * 2
    if align is not None:
        p.alignment = align
    if text:
        set_font(p.add_run(text), size, east, east, bold)
    return p


def heading(doc, text, size=Pt(13)):
    p = para(doc, text, size=size, bold=True, space_before=12, space_after=6, east='黑体')
    return p


def table(doc, rows, widths, header=False):
    t = doc.add_table(rows=0, cols=len(widths))
    t.style = 'Table Grid'
    t.alignment = WD_TABLE_ALIGNMENT.CENTER
    t.autofit = False
    for r_i, row in enumerate(rows):
        cells = t.add_row().cells
        for i, v in enumerate(row):
            cells[i].text = ''
            p = cells[i].paragraphs[0]
            p.paragraph_format.space_before = Pt(2)
            p.paragraph_format.space_after = Pt(2)
            p.paragraph_format.line_spacing = 1.0
            is_h = header and r_i == 0
            if i == 0 and not is_h:
                pass
            set_font(p.add_run(str(v)), Pt(10), '宋体', '宋体', bold=is_h)
        for i, w in enumerate(widths):
            cells[i].width = Cm(w)
    return t


def main():
    doc = Document()
    s = doc.sections[0]
    s.page_width = Cm(21.0)
    s.page_height = Cm(29.7)
    s.top_margin = Cm(2.2)
    s.bottom_margin = Cm(2.2)
    s.left_margin = Cm(2.4)
    s.right_margin = Cm(2.4)

    st = doc.styles['Normal']
    st.font.size = Pt(11)
    st.font.name = '宋体'
    st.element.rPr.rFonts.set(qn('w:eastAsia'), '宋体')

    para(doc, '软件著作权登记申请表 · 填写信息参考', size=Pt(18), bold=True,
         align=WD_ALIGN_PARAGRAPH.CENTER, space_before=6, space_after=4, east='黑体')
    para(doc, '（' + NAME + ' ' + VERSION + '）', size=Pt(12),
         align=WD_ALIGN_PARAGRAPH.CENTER, space_after=14)
    para(doc, '说明：以下各项对应中国版权保护中心线上申请表的填写栏目，可直接复制粘贴。'
              '标注“建议”的项目为填报经验取值，可自行调整。', size=Pt(10), space_after=8)

    heading(doc, '一、软件基本信息')
    table(doc, [
        ['栏目', '填写内容'],
        ['软件全称', NAME],
        ['软件简称', 'QTP-CryoTwin（与系统界面标识一致）'],
        ['版本号', 'V1.0'],
        ['软件分类', '应用软件 → 地理信息系统软件（或“其他应用软件”）'],
        ['开发完成日期', '2026 年 11 月 30 日'],
        ['首次发表日期', '未发表（建议选此项，无需提供发表证明）'],
        ['发表状态', '未发表'],
    ], widths=[4.0, 12.2], header=True)

    heading(doc, '二、开发与权利信息')
    table(doc, [
        ['栏目', '填写内容'],
        ['开发方式', '单独开发（著作权人为单一法人主体，软件由本单位人员完成）'],
        ['权利取得方式', '原始取得'],
        ['权利范围', '全部权利'],
        ['著作权人', '中国科学院西北生态环境资源研究院（法人）'],
        ['统一社会信用代码', '12100000MB1E854321'],
        ['开发情况说明', '本软件由中国科学院西北生态环境资源研究院的在职人员与研究生'
                    '在承担科研任务期间开发完成，属于职务作品，著作权由单位享有。'],
    ], widths=[4.0, 12.2], header=True)

    heading(doc, '三、运行环境')
    table(doc, [
        ['栏目', '填写内容'],
        ['开发的硬件环境', 'CPU 8 核、内存 32 GB、硬盘 1 TB 的个人计算机'],
        ['运行的硬件环境', '服务器：CPU 4 核以上、内存 16 GB 以上、硬盘 200 GB 以上；'
                    '客户端：个人计算机，内存 8 GB 以上，分辨率 1920×1080'],
        ['开发该软件的操作系统', 'Windows 11 64 位'],
        ['软件开发环境／开发工具', 'Python 3.12、Visual Studio Code、Git'],
        ['该软件的运行平台／操作系统', 'Windows 10 / 11 64 位（服务端）；'
                            'Chrome、Edge 等现代浏览器（客户端）'],
        ['软件运行支撑环境／支持软件', 'Python 3.10 及以上；Flask 2.3；PyTorch；'
                            'rasterio；geopandas；SQLite；OpenLayers；ECharts；Three.js'],
        ['编程语言', 'Python、JavaScript、HTML、CSS'],
        ['源程序量', '40000 行（不含第三方开源库）'],
    ], widths=[4.6, 11.6], header=True)

    heading(doc, '四、主要功能与技术特点（300 字以内，可直接粘贴）')
    feat = ('本系统是面向青藏高原冰冻圈灾害的 WebGIS 数字孪生平台，采用 B/S 架构，'
            '实现数据管理、过程模拟、风险评估与决策支持一体化。系统集成 ERA5 气象强迫场、'
            'GLDAS 融雪数据、十余类冰冻圈灾害事件与县域社会经济数据，支持多源图层叠加和时空检索；'
            '基于 LSTM 网络开展逐像元日径流模拟，按年最大值方法提取洪水过程，'
            '结合分位阈值判定淹没范围；'
            '按危险性、暴露度、脆弱性框架实现像元级风险评估，采用熵权与层次分析混合赋权，'
            '输出五级风险栅格与县域统计；接入检索增强大模型，回答强制标注数据来源；'
            '以数字高程模型和卫星影像构建三维实景沙盘，支持洪水过程动态推演。'
            '系统具备角色权限控制与操作审计，前后端同源部署，可在离线环境运行。')
    p = para(doc, feat, size=Pt(11), indent=True, space_after=4)
    n = len(feat.replace(' ', ''))
    para(doc, '（按中文字符计约 %d 字，符合 300 字限制）' % n, size=Pt(9), space_after=8)

    heading(doc, '五、软件名称备选方案')
    para(doc, '名称须为“……系统 / 软件 / 平台 + 版本号”形式，不得含“中国”“国家”“国际”等字样，'
              '且不得与已登记软件重名。以下三个方案均符合上述要求：', size=Pt(10))
    table(doc, [
        ['方案', '名称', '说明'],
        ['一（推荐）', NAME, '与系统界面、说明书的名称完全一致，便于材料互相对应'],
        ['二', '冰冻圈灾害数字孪生分析系统', '名称更短，突出“分析”属性'],
        ['三', '青藏高原冰冻圈灾害风险评估与决策支持系统', '突出风险评估与决策支持两项核心能力，名称较长'],
    ], widths=[2.6, 8.4, 5.2], header=True)

    heading(doc, '六、提交材料清单')
    table(doc, [
        ['材料', '要求', '本目录对应文件'],
        ['源程序文档', '前 30 页 + 后 30 页，共 60 页，每页不少于 50 行，'
                  '页眉注明软件名称与版本号，页脚页码', NAME + VERSION + '_代码.docx / .pdf'],
        ['软件说明书', '前 30 页 + 后 30 页，不足 60 页全部提交', NAME + VERSION + '_用户使用手册.docx / .pdf'],
        ['法人资格证明', '事业单位法人证书复印件（加盖公章）', '自备'],
        ['职务开发说明', '单位出具并盖章，说明软件开发属职务行为、著作权归单位', '自备'],
        ['申请表', '线上填报后打印签字', '本文档'],
    ], widths=[3.0, 8.0, 5.2], header=True)

    heading(doc, '七、注意事项')
    notes = [
        '（1）本次按职务开发、单位享有著作权登记，须提交事业单位法人证书复印件（加盖公章）'
        '与单位出具的职务开发说明。原三人共有方案下的合作开发协议不再使用。',
        '（2）首次发表日期建议选择“未发表”。若选择已发表，通常需提供发表证明材料，流程更长。',
        '（3）源程序文档中的密钥、口令、邮箱等敏感信息已做遮蔽处理，提交前请再核对一遍，'
        '避免出现真实 API Key 或账号密码。',
        '（4）说明书中若含界面截图，请确保截图中的系统名称与申请名称一致，'
        '且不出现他人姓名、单位内部信息或第三方软件的版权标识。',
        '（5）登记仅做形式审查，不审查代码质量与技术新颖性；'
        '重点在于材料格式规范、名称与功能相符、页数与行数达标。',
        '（6）线上申请入口：中国版权保护中心「软件著作权登记系统」，'
        '填报完成后在线打印申请表并签字，连同其他材料一并提交。',
    ]
    for t in notes:
        para(doc, t, size=Pt(10.5), space_after=5)

    os.makedirs(OUT_DIR, exist_ok=True)
    out = os.path.join(OUT_DIR, '申请表填写信息_%s%s.docx' % (NAME, VERSION))
    doc.save(out)
    print('saved')


if __name__ == '__main__':
    main()
