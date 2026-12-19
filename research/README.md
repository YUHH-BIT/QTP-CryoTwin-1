# research/ —— 研究与验证资产

[项目导览](docs/项目导览.md) · [路由索引](docs/路由索引.md) · [技术总览](docs/系统技术文档_结构化总览.md)

本目录集中管理数据加工、训练、验证、测试和交付物。知识库构建与吉隆预处理分别依赖下文列出的文档。
系统本体只有 `webgis_backend/` 与 `webgis_frontend/`，本目录**不被运行时 import**（例外：`docs/` 里两份材料被代码真读）。

## 目录总览

| 路径 | 内容 | 文件数 |
|---|---|---|
| **`pipeline/`** | **有先后依赖的加工链：预处理 → 训练 → 验证** | 167 |
| `pipeline/preprocess/` | 数据预处理：DEM / 沟道 / 场数据 / 淹没包络 / 影像与三维瓦片 / 经济与 landuse | 16 |
| `pipeline/train/` | 模型生产线：采集 → 预处理 → 特征 → 训练 → 推理 → 输出 | 60 |
| `pipeline/validate/system/` | 系统级验收：诊断 / API 对账 / 性能基准 / CDP 前端验收 + `shots/` | 9 |
| `pipeline/validate/flood_hazard/` | 洪水危险性检验**一个包**：`code/`(9) + `data/`(16) + `outputs_v2/`(54) + `gis/` + 交接说明 | 84 |
| `analysis/` | 探索性分析与原型，**不进流水线**：二维泥石流运动学、单文件 LSTM 径流模拟 | 2 |
| `tests/` | pytest 套件与冒烟测试 | 7 |
| `docs/` | 项目文档（00–07 分层 + `tools/` 软著生成）。**其中两处被运行时真读**，见下 | 32 |
| `deliverables/` | 科研交付物：进展报道、图标预览 | 3 |
| `_paths.py`、`environment.ipynb` | 项目根定位、环境自检 | 2 |

## `pipeline/preprocess/` —— 数据预处理（产出 `data/` 与前端静态资产）

| 脚本 | 干什么 | 主要产出 |
|---|---|---|
| `fetch_gyirong_terrain.py` | 拉 AWS Terrarium DEM，拼吉隆走廊高程 | `demo/data/height.bin`、`meta.json` |
| `build_gyirong_channel.py` | DEM 上受限最小代价路径（Dijkstra）提取沟道剖面 | `demo/data/channel.json` |
| `build_gyirong_model.py` | 一维沿程运动学模型（坡度控速，按总历时标定） | `demo/data/model.json` |
| `build_gyirong_field.py` | 一维模型铺成二维「到达时间 + 最大流深」场 | `arrival.bin`、`depth.bin`、`field.json` |
| `build_gyirong_flood_shape.py` | 烘焙淹没包络（扇形源头 + 峡谷主流，含纵向宽度剖面） | `demo/data/shape.bin` |
| `build_gyirong_flood_shape_fig7.py` | 直接从论文 PDF 图 7 勾取淹没形态 | `shape.bin`、`figure7_route.json` |
| `rebuild_channel_from_fig7.py` | 按图 7 淹没区测地中轴重建沟道 | `channel.json` |
| `fetch_osm_buildings.py` | 拉口岸 OSM 建筑轮廓（含 damage 标签） | `osm_buildings.geojson` |
| `build_buildings_gltf.py` | 程序化生成建筑 glb（全部几何合并成 1 个 primitive） | `webgis_frontend/models/*.glb` |
| `build_imagery_tiles.py` | 走廊单张影像切 Web Mercator XYZ 瓦片金字塔 | `webgis_frontend/tiles/imagery/` |
| `build_corridor_imagery_hires.py` | 重取 z16 高清影像并重建金字塔 | `gyirong_corridor/texture.jpg` |
| `build_flow_frames.py` | 逐帧流深场贴图（前锋白浪 / 泡沫 / 条纹 / 碎屑） | 帧序列 PNG |
| `preprocess_economy.py` | 县域统计 xlsx → 系统规范 CSV / JSON | `data/raw/economy/*_latest.csv` |
| `preprocess_osm_landuse.py` | OSM landuse 矢量 → 多波段权重掩膜 GeoTIFF | `gis_osm_landuse_masks.tif/.json` |
| `build_3d_tiles.py` | 三维瓦片生产线：DEM 填洞 / quantized-mesh 地形 / 矢量简化 / 影像缓存（被 `tests/test_scene3d.py` 按路径加载） | `data/processed/3d/` |
| `build_terrain_page.py` | Three.js 单块地形生成（独立地形资产，吉隆演示另见 terrain3d/demo） | `webgis_frontend/terrain3d/` |

> `build_gyirong_channel.py` 与 `build_corridor_imagery_hires.py` 从**同目录**导入 `build_terrain_page`，
> 两者必须保持在同一个目录下。

## `analysis/` —— 探索性分析与原型（不进流水线）

| 脚本 | 干什么 |
|---|---|
| `gyirong_sim2d.py` | 二维扩散波 + Voellmy 摩擦运动学模拟（自研，有限体积，自由水面梯度驱动） |
| `径流模拟.py` | 单文件独立版 LSTM 径流模拟，不依赖 Flask，可直接命令行跑 |

## `pipeline/validate/` —— 验证与验收

### 系统级验收（`pipeline/validate/system/`）

| 脚本 | 干什么 |
|---|---|
| `diagnose.py` | 系统诊断：运行时、依赖、端口、关键文件（换机先跑这个） |
| `check_api.py` | 后端路由与前端调用对账，找「前端调了后端没有」的接口 |
| `bench_runoff_speed.py` | 径流模拟端到端耗时基线 |
| `bench_before_after.py` | 新旧实现在同机同数据上的实测对比 |
| `check_login.mjs` | 登录链路 CDP 验收（需 5000 端口已起服务） |
| `check_firstpaint.mjs` | 首屏绘制时序验收 |
| `check_adminnav.mjs` | 管理端导航几何审计 |

- `shots/`：基准截图（`nav_before.png` / `nav_after.png`），供像素差异比对。
- 临时产物（截图、日志、中间 npy）统一落 `research/.tmp/`（gitignore），用完即删，不要写系统 Temp。

### `pipeline/validate/flood_hazard/` —— 洪水危险性真实性检验（一个完整包）

| 脚本 | 干什么 |
|---|---|
| `threshold_batch_hazard.py` | 逐日径流 p99 阈值 → 时段最大淹没强度 → 等面积五级危险性栅格 |
| `hazard_verify_holdout.py` | 时间留出验证主体：323 个历史洪水点 vs 323 个随机对照点，出逐级命中率与富集倍数 |
| `natural_breaks_hazard.py` / `natural_breaks_assets.py` | 自然断点（Jenks）分级，配套图件与 ROC |
| `make_jenks_hazard.py` | Jenks 分级栅格生成 |
| `make_intensity.py` | 淹没强度合成（逐日最大值） |
| `make_fig1_map.py` | 图 1 制图（路径硬编码指向 flood_hazard） |
| `export_arcgis_colorramp.py` | 图 1 配色导出为 ArcGIS 色表 `.clr` |
| `common.py` | 公共常量与栅格抽样；`PROJ = parents[3]` 定位项目根，`BASE` 指回 `research/pipeline/validate/flood_hazard/` |

配套数据在 `validation/flood_hazard/`：真值点位 SHP/CSV、危险性栅格、图件、交付 docx/pptx 与交接说明。
脚本靠 `PROJ` 绝对定位回读，复现步骤见那边的 `洪水危险性验证_交接说明.md`。

> `natural_breaks_hazard.py` 依赖 `jenkspy`，`requirements.txt` 里没有，用之前先装：
> `.runtime\python\python.exe -m pip install jenkspy`。其余 8 个脚本依赖齐全。
>
> `natural_breaks_assets.py` 在**模块级**出图（没有 `__main__` 保护），import 它就会重写
> `outputs_v2/图件/` 下的 ROC 图与表 1。实测重跑结果与仓库里的图逐字节一致，但别在别的分析里顺手 import。

## `pipeline/train/` —— 模型生产线

| 子目录 | 职责 |
|---|---|
| `acquisition/` | 从 GEE / 本地源获取并转换原始栅格矢量（导出、波段提取、坐标系与格式转换） |
| `preprocessing/` | 训练/推理前的栅格对齐、掩膜、CRS 修复、网格一致性 |
| `features/` | 阈值场与索引构建 |
| `extraction/` | 由原始数据提取年最大值等派生数据集（GLDAS 融雪、洪水、温度） |
| `db/` | SQLite 索引与连接 helper |
| `training/` | 模型训练与评估（train / evaluate） |
| `inference/` | 推理与推理基准（predict / predict_streaming / bench_predict） |
| `output/` | 模型 `.pt`、分位阈值 txt、中间 npy 与评估图 |
| `scratch/` | 实验草稿，不参与主流程 |

运行时只读 `data/raw/models/lstm_runoff_model.pt`（训练产物的复制件）；本目录的 `output/` 是原件。
2026-12-08 已清掉 22 个逐字节重复的中英副本（82 → 60 个文件），保留英文名与主区版本。

## `deliverables/` —— 科研交付物

科研进展报道 docx（含 130 MB 原图版，不入库）、品牌图标预览、docx 生成流水线的中间状态。

## 运行约定

**1. 路径一律走 `_paths.project_root()`，与工作目录无关。**
2026-12-08 起，本目录 13 个脚本原有的 `os.getcwd()` 与硬编码盘符已全部替换，任意目录启动都能正确定位：

```powershell
cd C:\
F:\QTP‑CryoTwin\.runtime\python\python.exe F:\QTP‑CryoTwin\research\pipeline\preprocess\preprocess_economy.py
```

新增脚本照抄这段头部，不要写 `os.getcwd()` 或盘符：

```python
import sys
from pathlib import Path as _Path
sys.path.insert(0, str(next(p for p in _Path(__file__).resolve().parents if (p / '_paths.py').exists())))
from _paths import project_root

ROOT = str(project_root())              # 项目根
DATA = str(project_root('data', 'raw', 'dem'))
```

`research/_paths.py` 除 `project_root()` 外还提供 `data_dir()`、`frontend_dir()`、`research_dir()`，
都以「向上找到同时含 `webgis_backend` / `webgis_frontend` / `pyproject.toml` 的目录」为准，不依赖层数。

**2. 用自带运行时**，不要用系统 Python——依赖只装在 `.runtime` 里。

**3. 数据在 `data/`（约 82 GB，gitignore 不入库）。** 换机器只 clone 代码跑不起来，得先拷数据。

## 与 `scripts/` 的分工

根目录 `scripts/` 负责启动、诊断和部署，文档生成工具放在 `research/docs/tools/`。

- Windows 启动顺序为 `run.bat → run.ps1 → scripts/start.py`。运行时维护与诊断工具包括 build_runtime.py、setup_runtime.ps1、runpy.ps1 和 diagnose.ps1。
- `scripts/deploy/`：`make_desktop_shortcut.ps1`、`verify_shortcut.py`、`shell_icon_probe.ps1`

判据：**`scripts/` 只放 `run.ps1` → `start.py` 这条启动链路直接依赖的东西；数据构建、文档生成、研究验证一律进 `research/`。**

2026-12-08 从 `scripts/` 迁出的：

| 文件 | 新位置 |
|---|---|
| `gen_copyright_form.py`、`gen_copyright_manual.py`、`gen_copyright_source.py`、`check_manual.py` | `research/docs/tools/` |
| `build_3d_tiles.py`、`build_terrain_page.py` | `research/pipeline/preprocess/` |
| `make_desktop_shortcut.ps1`、`verify_shortcut.py`、`shell_icon_probe.ps1` | `scripts/deploy/` |

## 不在 `research/` 里的目录

| 目录 | 为什么 |
|---|---|
| `webgis_backend/`、`webgis_frontend/` | 系统本体，运行时 |
| `data/` | 运行时数据（含 `raw/branding/` 品牌图标，被 `/favicon.ico` 路由真读） |
| `scripts/` | 启动链路与部署工具（`run.ps1` → `scripts/start.py`），见上 |

## `tests/` —— pytest 套件（2026-12-08 从根目录迁入）

| 文件 | 覆盖 |
|---|---|
| `smoke_test.py` | 冒烟 13 项：核心 API / 知识库 / RAG 检索。独立脚本，`pyproject.toml` 用 `--ignore` 排除在 pytest 外 |
| `test_route_smoke.py` | 路由可达性 |
| `test_scene3d.py` | 三维示范区 47 项回归：瓦片网格契约 / quantized-mesh 编解码 / 接缝连续性 / layer.json / 路由安全 |
| `test_output_frontend_readable.py` | GeoTIFF 压缩与前端解码回归（踩过线上事故后的硬约束） |
| `test_concurrency_safety.py` | 并发安全 |
| `test_runoff_engine.py` | 径流引擎。**9 个用例报 `fixture 'model' not found`**——2026-09-06 代码优化清单已记录的结构性缺陷（`tests/` 与 `conftest.py` 中从未定义过该 fixture），至今未修 |
| `verify_geotiff_node.js` | 上表 GeoTIFF 测试调用的 node 解码脚本 |

```powershell
.runtime\python\python.exe -m pytest -q                      # 22 collected → 13 passed / 9 errors（见上）
.runtime\python\python.exe research\tests\smoke_test.py      # 13/13
.runtime\python\python.exe research\tests\test_scene3d.py    # 47/47
```

`pyproject.toml` 的 `testpaths` 指向 `research/tests`；根 `conftest.py` 仍负责把 `webgis_backend` 注入 `sys.path`（pytest 的 rootdir 仍是项目根）。

## docs/ 的依赖与更新

| 读取点 | 读什么 | 用途 |
|---|---|---|
| `webgis_backend/modules/expert_kb.py:503` | `02_模块技术说明/01_洪水灾害风险评估技术文档.md` | 知识库「风险评估方法学」条目的来源，缺文件则该条目失效 |
| `pipeline/preprocess/build_gyirong_flood_shape_fig7.py:28` | `西藏吉隆“8·26”…_刘昌军.pdf` | 洪水形态烘焙要从图 7 直接勾取淹没形态 |

2026-12-19 核对时，脚本指定的论文 PDF 在 docs 根目录缺失。重新提取图 7 前需按脚本中的 PDF 常量补齐文件。查看已有演示使用 demo/data 中的资产。

修改 Flask 路由后，在项目根目录运行 `python research/docs/tools/build_route_index.py` 更新索引。生成器静态解析源码，无需启动 Flask。

### `docs/tools/` —— 软著材料生成

| 脚本 | 产出 |
|---|---|
| `gen_copyright_manual.py` | 用户手册 docx（表 1–6、附录分页、章级格式） |
| `gen_copyright_source.py` | 源代码文档（前 30 页 + 后 30 页，含密钥脱敏） |
| `gen_copyright_form.py` | 申请表 docx |
| `check_manual.py` | 手册自检（页数、表格、标题层级） |

四个脚本互不 import，只依赖 `python-docx`。

## 环境自检

`environment.ipynb` 检查解释器、17 项依赖、关键数据文件与目录清单。需要 kernel：

```powershell
.runtime\python\python.exe -m pip install jupyterlab ipykernel
```

装完 `.runtime` 会变大（已 gitignore，不入库）。

## 新增文件

- 分析类新东西写成 `.ipynb`，放本目录，命名 `01_主题.ipynb`。
- notebook 开头用自愈式根定位，避免受启动目录影响：

```python
from pathlib import Path
ROOT = Path.cwd().resolve()
while not (ROOT / 'webgis_backend').is_dir() and ROOT.parent != ROOT:
    ROOT = ROOT.parent
```

- 一次性排查脚本用完就删，别留在目录根部；需要留档的放进 `validation/` 并写清用途。

## git 范围

- `deliverables/科研进展报道.docx`（130 MB）超 GitHub 单文件限制，`.gitignore` 单独排除。
- `validation/flood_hazard/data/` 与 `**/*.tif` 被 `.gitignore` 白名单放行（真值数据与验证栅格要求入库）。
