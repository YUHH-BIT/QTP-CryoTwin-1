# -*- coding: utf-8 -*-
"""校验用户使用手册：配图数量、图注编号连续性、缺图占位框。

用法：python research/docs/tools/check_manual.py
"""
import re
import sys

from docx import Document

DOC = r'F:\软著\青藏高原冰冻圈灾害数字孪生系统\青藏高原冰冻圈灾害数字孪生系统V1.0_用户使用手册.docx'

d = Document(DOC)
caps = [x.text.strip() for x in d.paragraphs if x.text.strip().startswith('图 ')]
nums = [int(re.match(r'图\s*(\d+)', c).group(1)) for c in caps if re.match(r'图\s*(\d+)', c)]
ph = [x.text.strip() for x in d.paragraphs if '此处插入界面截图' in x.text]

print('图片=%d  图注=%d  占位框=%d  表格=%d' % (
    len(d.inline_shapes), len(caps), len(ph), len(d.tables)))
ok = nums == list(range(1, len(nums) + 1))
print('编号连续=%s  范围=%s' % (ok, (min(nums), max(nums)) if nums else None))

if ph:
    print('\n!! 缺图（走占位框）:')
    for x in ph:
        print('   ' + x)

if len(d.inline_shapes) != len(caps):
    print('\n!! 图片数与图注数不一致')
    sys.exit(1)
if not ok:
    sys.exit(1)
