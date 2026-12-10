# 左侧栏图层成品库映射表

> 单一事实源：ETL 脚本与后端改造都按此表生成/读取。新增图层先改这里。
> 2026-12-10 定稿。口径：成品层存「后端返回给前端的那份数据」，不是原始文件。

## 分库方案（用户 2026-12-10 拍板：按左侧栏 5 类 + 专家单独，共 6 库）

| 库文件 | 主题 | 图层数 |
|---|---|---|
| `data/processed/db/webgis_basin.db` | 基础地理 | 4 |
| `data/processed/db/webgis_boundary.db` | 行政区划 | 7 |
| `data/processed/db/webgis_station.db` | 气象水文站点 | 2 |
| `data/processed/db/webgis_cryosphere.db` | 冰冻圈 | 2 |
| `data/processed/db/webgis_socioeconomic.db` | 社会经济 | 6 |
| `data/processed/db/webgis_expert.db` | 专家名录 | 1 |

## 表结构（6 库统一）

```sql
CREATE TABLE webgis_layer (
  layer_id     TEXT PRIMARY KEY,
  feature_count INTEGER NOT NULL,
  encoding     TEXT NOT NULL,       -- gzip | plain
  payload      BLOB NOT NULL,       -- 已序列化、可直接回给前端的 JSON 字节
  source_bytes INTEGER NOT NULL,
  built_at     TEXT NOT NULL
)
```

## 图层映射

### webgis_basin.db（基础地理）

| layer_id | 前端/API | 后端加载函数 | 源文件 | 返回形态 |
|---|---|---|---|---|
| `basin_level1` | `/api/basin/data` | `load_basin_data()` | `data/raw/geo/hydrology/TP_Basins_China.geojson` | GeoJSON + 动态字段（`matched_count`/`debug_info` 不入库存，运行时拼） |
| `basin_level5` | 前端直读 | 无（main.js `loadBasin5Data()` fetch） | `data/raw/geo/hydrology/TP_China_lev05.geojson` | 原始 GeoJSON |
| `river` | `/api/basin/river` | `get_river_geojson()` | `data/raw/geo/hydrology/TP_rivers.geojson` | 原始 GeoJSON |
| `lake` | `/api/basin/lake` | `get_lake_geojson()` | `data/raw/geo/hydrology/TP_China_Lake.geojson` | 原始 GeoJSON（56 MB，最大热点之一） |

### webgis_boundary.db（行政区划）

| layer_id | API | 源文件 |
|---|---|---|
| `capital_settlement` | `/api/basin/capital_settlement` | `data/raw/geo/settlement/res1_4m.geojson` |
| `city_settlement` | `/api/basin/city_settlement` | `data/raw/geo/settlement/res2_4m.geojson` |
| `settlement` | `/api/basin/settlement` | `data/raw/geo/settlement/XianCh_point.geojson` |
| `boundary_country` | `/api/basin/boundary_country` | `data/raw/geo/boundary/bou1_4m.geojson` |
| `boundary_province` | `/api/basin/boundary_province` | `data/raw/geo/boundary/bou2_4m.geojson` |
| `boundary_city` | `/api/basin/boundary_city` | `data/raw/geo/boundary/bou3_4m.geojson` |
| `boundary_county` | `/api/basin/boundary_county` | `data/raw/geo/boundary/bou4_4m.geojson` |

均返回原始 GeoJSON（`load_json_cached`）。

### webgis_station.db（气象水文站点）

| layer_id | API | 源文件 |
|---|---|---|
| `hydrology_station` | `/api/basin/cma` | `data/raw/geo/station/TP_Stations.geojson` |
| `weather_station` | `/api/basin/weather_station` | `data/raw/geo/station/weather_station.geojson` |

温度/降水栅格查询走 `TibetanPlateau_index.db`，**本次不动**。

### webgis_cryosphere.db（冰冻圈）

| layer_id | API | 源文件 | 备注 |
|---|---|---|---|
| `glacier` | `/api/basin/glaciers` | `data/raw/geo/cryosphere/TP_China_glaciers.geojson` | 269 MB / 54909 要素，原接口用 `send_file` 直发文件 |
| `permafrost` | `/api/basin/permafrost` | `data/raw/geo/cryosphere/TP_China_permafrost.geojson` | 9.2 MB / 12534 要素 |

### webgis_socioeconomic.db（社会经济）

| layer_id | API | 加载函数 | 源文件 | 返回形态 |
|---|---|---|---|---|
| `gdp` | `/api/economy/gdp_data` | `load_gdp_data()` | `data/raw/geo/socioeconomic/economy_counties.geojson` | **加工数组**：`{county, latest_gdp, latest_year, growth_rate, all_years}`，不是 GeoJSON |
| `railway` | `/api/basin/railway` | — | `data/raw/geo/infrastructure/rai_4m.geojson` | 原始 GeoJSON |
| `road` | `/api/basin/road` | — | `data/raw/geo/infrastructure/roa_4m.geojson` | 原始 GeoJSON |
| `powerplant` | `/api/economy/powerplant_data` | `load_powerplant_data()` | `data/raw/geo/infrastructure/powerplant.geojson` | **加工数组**：`{id,name,type,commission,capacity,geometry}` |
| `dam` | `/api/economy/dam_data` | `load_dam_data()` | `data/raw/geo/infrastructure/GDW_barriers.geojson` | **加工数组** |
| `reservoir` | `/api/economy/reservoir_data` | `load_reservoir_data()` | `data/raw/geo/infrastructure/GDW_reservoirs.geojson` | **加工数组** |

### webgis_expert.db（专家名录）

| layer_id | API | 加载函数 | 源文件 | 返回形态 |
|---|---|---|---|---|
| `expert_profiles` | `/api/expert/profiles` | `load_profiles()` + `_summarize()` | `data/webgis/content/expert_profiles.json` | `{success, experts[], count}` |

## 关键口径（不可回退）

1. **存加工后、不存原始**：GDP/能源/水坝/水库/专家都经过加工字段裁剪，成品层必须与 `load_*()` 返回值逐字节一致，否则口径漂移。
2. **动态字段不固化**：`basin_level1` 的 `matched_count`/`searched_name`/`debug_info.timestamp` 是运行时生成的，入库存纯 GeoJSON，API 返回时再拼。
3. **回退保底**：库缺失/无该层/解码失败 → 回退原函数读文件，行为与改造前完全一致。
4. **不重写加工逻辑**：ETL 直接调用后端现有 `load_*()` 函数（`get_*` 的底层），与灾害成品层同一口径。
