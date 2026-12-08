# -*- coding: utf-8 -*-
"""research/ 下所有脚本共用的路径工具。

解决两类硬绑定：
  1) `os.getcwd()` 拼路径 —— 必须在项目根启动，换个工作目录就全盘找错数据；
  2) 硬编码盘符（`F:\\QTP‑CryoTwin`）—— 换机器或换盘符即失效。

用法（脚本顶部，任意目录深度都适用）：

    import sys
    from pathlib import Path
    sys.path.insert(0, str(next(p for p in Path(__file__).resolve().parents if p.name == 'research')))
    from _paths import project_root

    ROOT = project_root()            # pathlib.Path，指向项目根
    DATA = project_root('data', 'raw', 'dem')

需要字符串时用 `str(project_root())`。
"""
from pathlib import Path

# 同时存在这三个才算项目根，避免在 data/ 或某个同名子目录里提前命中
_MARKERS = ('webgis_backend', 'webgis_frontend', 'pyproject.toml')


def project_root(start=None, *parts):
    """向上找到项目根；给了 parts 时直接返回拼好的路径。

    start 默认取调用方文件（__file__），也可以传任意文件或目录。
    """
    if start is None:
        start = __file__
    p = Path(start).resolve()
    if p.is_file():
        p = p.parent
    for cand in (p, *p.parents):
        if all((cand / m).exists() for m in _MARKERS):
            return cand.joinpath(*parts) if parts else cand
    raise RuntimeError(
        '找不到项目根：%s 的各级父目录里没有任何一个同时包含 %s'
        % (start, '、'.join(_MARKERS))
    )


def data_dir(*parts):
    """`data/` 下的路径。"""
    return project_root(__file__, 'data', *parts)


def frontend_dir(*parts):
    """`webgis_frontend/` 下的路径。"""
    return project_root(__file__, 'webgis_frontend', *parts)


def research_dir(*parts):
    """`research/` 下的路径。"""
    return project_root(__file__, 'research', *parts)


def scratch_dir(*parts):
    """临时产物统一落 `research/.tmp/`，不再往系统 Temp 或 .workbuddy/tmp 写。"""
    d = research_dir('.tmp', *parts)
    d.mkdir(parents=True, exist_ok=True)
    return d
