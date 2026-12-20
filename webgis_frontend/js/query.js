// 灾害图层管理器
// 弹窗结构统一为：标题 → 四框概要 → 事件记录 → 灾害影响区域 → 数据来源。
// 事件记录逐条来自数据的 details 数组（由预处理按类型抽取），前端只做渲染，
// 不再按图层维护第二套字段模板。
const EVENT_GROUPS = {
    outburst_floods: {
        title: '冰湖溃决型洪水',
        types: {
            glacial_lake_floods: '冰湖溃决',
            moraine_lake_floods: '冰碛湖溃决',
            ice_dam_lake_floods: '冰坝湖溃决',
            landslide_dam_floods: '滑坡堰塞湖溃决'
        }
    },
    avalanche_events: {
        title: '雪崩事件',
        types: {
            snow_avalanche: '雪崩',
            slab_avalanche: '板状雪崩',
            wet_snow_avalanche: '湿雪雪崩',
            ice_snow_avalanche: '冰雪雪崩'
        }
    }
};

const DISASTER_TYPE_NAMES = {
    // legacy 数据集
    'rainfall_floods': '降雨型洪水',
    'avalanche_hazard': '雪崩灾害',
    'blizzard_hazard': '风吹雪灾害',
    'glacier_surging': '冰川跃动',
    // 新编目：洪水（按原始 Excel 细分）
    'snowmelt_floods': '融雪型洪水',
    'glacial_lake_floods': '冰湖溃决型洪水',
    'moraine_lake_floods': '冰碛湖溃决型洪水',
    'ice_dam_lake_floods': '冰坝湖溃决型洪水',
    'landslide_dam_floods': '滑坡堰塞湖溃决型洪水',
    'mixed_floods': '混合型洪水',
    'glacier_melt_floods': '冰川融水型洪水',
    // 新编目：雪崩 / 崩塌
    'slab_avalanche': '板状雪崩',
    'snow_avalanche': '雪崩',
    'wet_snow_avalanche': '湿雪雪崩',
    'ice_snow_avalanche': '冰雪雪崩',
    'ice_avalanche': '冰崩',
    'ice_rock_avalanche': '冰岩崩',
    'rock_avalanche': '岩崩',
    // 新编目：泥石流 / 滑塌 / 冻土
    'debris_flow': '泥石流',
    'glacier_debris_flow': '冰川泥石流',
    'glacier_collapse': '冰川滑塌',
    'rts_qtp': '热融滑塌',
    'rts_qtp_distribution': '热融滑塌分布',
    // 以下为历史遗留占位名，实际数据集中已不使用
    'blizzard': '暴雪灾害',
    'snow_cover': '积雪覆盖灾害',
    'glacier_failure': '冰川垮塌',
    'permafrost_melt': '冻土融化',
    'ground_subsidence': '地面沉降'
};

// 灾害图层配色与形状：唯一事实源（2026-12-10）。
// 地图样式（getLayerStyle）与右侧栏图例（renderLayerLegend）都读这一张表，
// 改颜色/形状只需改这里，不会出现「图上一个色、图例另一个色」的漂移。
// 形状按灾害大类定：洪水=圆（水珠/水面）、积雪=三角（山峰/雪线）、
// 冰川=六边形（冰晶）、冻土=方（地表块体/栅格单元）；类内靠颜色区分具体类型。
const EVENT_COLORS = {
    red: '#FF5252', orange: '#FF9416', yellow: '#FFDC32',
    blue: '#38BDF8', purple: '#C084FC', green: '#2DD4A7'
};
const LAYER_STYLE = {
    outburst_floods: { color: EVENT_COLORS.red, shape: 'circle' },
    glacier_melt_floods: { color: EVENT_COLORS.orange, shape: 'circle' },
    snowmelt_floods: { color: EVENT_COLORS.yellow, shape: 'circle' },
    rainfall_floods: { color: EVENT_COLORS.blue, shape: 'circle' },
    mixed_floods: { color: EVENT_COLORS.purple, shape: 'circle' },

    avalanche_events: { color: EVENT_COLORS.blue, shape: 'triangle' },
    blizzard_hazard: { color: '#93C5FD', shape: 'polygon', hatch: true },

    ice_avalanche: { color: EVENT_COLORS.blue, shape: 'hexagon' },
    ice_rock_avalanche: { color: EVENT_COLORS.purple, shape: 'hexagon' },
    rock_avalanche: { color: EVENT_COLORS.red, shape: 'hexagon' },
    glacier_collapse: { color: EVENT_COLORS.green, shape: 'hexagon' },
    glacier_debris_flow: { color: EVENT_COLORS.yellow, shape: 'hexagon' },
    debris_flow: { color: EVENT_COLORS.orange, shape: 'hexagon' },
    glacier_surging: { color: '#22D3EE', shape: 'polygon' },

    rts_qtp: { color: EVENT_COLORS.orange, shape: 'square' },
    rts_qtp_distribution: { color: '#D6A268', shape: 'polygon' }
};

// 旧图层的数据集来源（与 query.html 右侧栏 disaster-source-note 文案一致）。
// 旧 GeoJSON 里 GLOFs/LLOFs/雪崩/风吹雪/跃动/热融滑塌都没有来源字段，
// 靠这张表兜底，避免弹窗把数据来源显示成「暂无」。
const LAYER_SOURCES = {
    'rainfall_floods': '白远远, 李东锋. (2024). 青藏高原及周边山区历史洪水灾害分布数据集（1950-2023）. 国家青藏高原科学数据中心.',
    'snowmelt_floods': '白远远, 李东锋. (2024). 青藏高原及周边山区历史洪水灾害分布数据集（1950-2023）. 国家青藏高原科学数据中心.',
    'glacial_lake_floods': '白远远, 李东锋. (2024). 青藏高原及周边山区历史洪水灾害分布数据集（1950-2023）. 国家青藏高原科学数据中心.',
    'landslide_dam_floods': '白远远, 李东锋. (2024). 青藏高原及周边山区历史洪水灾害分布数据集（1950-2023）. 国家青藏高原科学数据中心.',
    'avalanche_hazard': '李吉均. (2021). 横断山区雪崩、风吹雪、异常降雪数据集（1982-1984）. 国家青藏高原科学数据中心.',
    'blizzard_hazard': '李吉均. (2021). 横断山区雪崩、风吹雪、异常降雪数据集（1982-1984）. 国家青藏高原科学数据中心.',
    'glacier_surging': '郭磊, 李佳. (2023). 1970s以来高亚洲跃动冰川编目. 国家青藏高原科学数据中心.',
    'rts_qtp': '罗京. (2023). 青藏高原多年冻土区热融滑塌分布数据（2018-2020）. 国家青藏高原科学数据中心.',
    'rts_qtp_distribution': '罗京. (2023). 青藏高原多年冻土区热融滑塌分布数据（2018-2020）. 国家青藏高原科学数据中心.'
};

// 面要素的标题要说清它是什么范围，不能只写类型名。
// 2026-12-10：原先这里另有一张 POLYGON_TITLES，与右侧栏图层名两套叫法
// （「雪崩危害范围」vs「雪崩分布」）。已删除——分布/编目类统一由
// DATASET_KIND.title 决定，其余面要素用「类型名 + 范围」兜底，只有一份命名来源。

// 分布 / 编目类旧数据集：记的是制图范围或冰川清单，不是「带发生时间的灾害事件」。
// 时间跨度与范围是数据集说明给定的元信息（源要素本身没有事件时间字段），
// 弹窗据此单独排版，不套事件记录模板。口径由用户口述给定，见 2026-12-09 日志。
//
// 2026-12-10：分布/编目做成与事件模板同构的弹窗——前面「类型 / 时间 / 区域」三胶囊，
// 后面属性区可折叠。title 必须与 query.html 的 .disaster-layer-name 一字不差（验收会比对）；
// badge 统一「分布数据 / 编目数据」，属性区标题统一「详细信息」。
// 同一图层在侧栏、弹窗标题、胶囊、属性区四处只允许一套叫法。
const DATASET_KIND = {
    'avalanche_hazard': { title: '雪崩分布', badge: '分布数据',
        span: '1982–1984', region: '横断山区', label: '详细信息' },
    'blizzard_hazard': { title: '风吹雪分布', badge: '分布数据',
        span: '1982–1984', region: '横断山区', label: '详细信息' },
    'glacier_surging': { title: '跃动冰川编目', badge: '编目数据',
        span: '1970–2023', region: '青藏高原', label: '详细信息' },
    'rts_qtp_distribution': { title: '热融滑塌分布', badge: '分布数据',
        span: '2018–2020', region: '青藏高原', label: '详细信息' }
};

// 归一化后的旧要素带 dataset='legacy'。热融滑塌已拆成两个图层：
// rts_qtp 全是新编目事件点（不在上表 → 走事件模板），
// rts_qtp_distribution 全是旧分布面（→ 走分布模板）。
function datasetKindOf(layerId, properties) {
    const k = DATASET_KIND[layerId];
    return (k && properties.dataset === 'legacy') ? k : null;
}

// 标题：分布/编目类一律用 DATASET_KIND.title（与右侧栏同源）；
// 事件类用灾害类型名，面要素补「范围」。不拼地点——地点已在胶囊里，
// 拼进标题会让同类弹窗标题长短不一。
// 判据与模板同源：都看 datasetKindOf 的结果，避免「标题说分布、正文走事件模板」。
function buildPopupTitle(kind, typeName, isPolygon) {
    if (kind) return kind.title;
    if (!isPolygon) return typeName;
    return `${typeName}范围`;
}

function siteCountryOf(p) {
    return p.country || p.Country || p.c || '';
}

function hasValue(v) {
    return v !== null && v !== undefined && v !== '' &&
        !(typeof v === 'number' && Number.isNaN(v));
}

function escapeHtml(s) {
    return String(s)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

// 来源串的归一化键：只压缩空白，不改变内容，保证「同一来源只占一个编号」
function srcKey(s) {
    return String(s == null ? '' : s).replace(/[ \t]+/g, ' ').trim();
}

// 旧数据兜底：后端 config.py 的 DETAIL_ROLE_SETS 在前端的镜像，仅用于
// 没有 role 字段的历史缓存。新数据一律带 role，不走这里。
function legacyDetailRole(k) {
    if (['成因', '原因', '触发因素'].indexOf(k) >= 0) return 'cause';
    if (['灾害影响', '灾情', '影响范围', '发生地', '备注', '损失'].indexOf(k) >= 0) return 'story';
    return 'fact';
}

// 经纬度统一保留两位小数（约 1 km），与页面其他数值口径一致
function fmtCoord(v) {
    const n = parseFloat(v);
    return Number.isNaN(n) ? '—' : n.toFixed(2);
}

// 时间统一成可读形式：去掉 ISO 里的 T 与时刻（2015-07-29T00:00:00 → 2015-07-29），
// 斜杠换连字符（1956/09/09 → 1956-09-09）。
// 纯数字是 Excel 日期序列号（如 25759、41730），对读者没有意义，返回 null 不展示。
function formatTimeValue(v) {
    if (!hasValue(v)) return null;
    let s = String(v).trim();
    s = s.split('T')[0].split(' ')[0].replace(/\//g, '-');
    s = s.replace(/\.0+$/, '');
    if (/^\d+$/.test(s) && s.length !== 4) return null;
    // 全零日期（0000-00-00）是占位值，按缺失处理
    if (/^0{4}-0{2}-0{2}$/.test(s)) return null;
    return s || null;
}

// 统一时间区间显示：year_start–year_end，跨度为 0 时只显示一年
function formatYearRange(a, b) {
    if (!hasValue(a)) return null;
    if (!hasValue(b) || a === b) return String(a);
    return `${a}–${b}`;
}

async function fetchDisasterLayer(id, signal) {
    const response = await fetch(`/api/disaster/${id}`, { signal });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response.json();
}

// 同坐标合成一个可点击点，逐条保留不同来源的事件和具体类型。
async function readDisasterLayer(id, signal) {
    const group = EVENT_GROUPS[id];
    if (!group) return fetchDisasterLayer(id, signal);

    const ids = Object.keys(group.types);
    const layers = await Promise.all(ids.map(key => fetchDisasterLayer(key, signal)));
    const sites = new Map();
    layers.forEach((layer, i) => {
        const key = ids[i];
        for (const feature of layer.features) {
            const p = feature.properties;
            const coords = feature.geometry.coordinates.join(',');
            if (!sites.has(coords)) {
                sites.set(coords, {
                    type: 'Feature', geometry: feature.geometry,
                    properties: { ...p, type_name: group.title, events: [], event_count: 0 }
                });
            }
            const site = sites.get(coords).properties;
            for (const event of p.events) {
                const record = { ...event, subtype: group.types[key] };
                if (!record.srcs?.length && !record.src) {
                    record.src = p.source_text || p.Reference || p.F17 || LAYER_SOURCES[key];
                }
                site.events.push(record);
            }
            site.event_count = site.events.length;
        }
    });
    return { type: 'FeatureCollection', features: Array.from(sites.values()) };
}

class DisasterLayerManager {
    constructor() {
        this.layers = {};
        this.pending = new Map();
        // 事件列表的展开状态：跨弹窗保留，搜索定位后重开不会被重置
        this.eventsExpanded = false;
        this.init();
    }

    init() {
        console.log('灾害图层管理器初始化');
        
        // 在query页面禁用经济数据弹窗功能
        if (window.location.pathname.endsWith('query.html')) {
            this.disableEconomyPopup();
        }
        
        this.setupEventListeners();
    }

    setupEventListeners() {
        // 监听图层复选框变化
        document.addEventListener('change', (e) => {
            if (e.target.classList.contains('layer-checkbox')) {
                this.handleLayerToggle(e.target);
            }
        });
    }

    handleLayerToggle(checkbox) {
        const layerId = checkbox.id.replace('layer-', '').replace(/-/g, '_');
        const isDisasterLayer = checkbox.closest('.category').querySelector('.category-header span i.fa-exclamation-triangle') !== null;
        
        if (!isDisasterLayer) return;

        if (checkbox.checked) {
            this.loadLayer(layerId);
        } else {
            this.removeLayer(layerId);
        }
    }

    async loadLayer(layerId) {
        console.log('加载灾害图层:', layerId);
        
        // 检查地图对象
        if (!window.map) {
            console.error('地图对象未初始化');
            return;
        }

        // 移除现有图层
        if (this.layers[layerId]) {
            this.removeLayer(layerId);
        }

        this.pending.get(layerId)?.abort();
        const request = new AbortController();
        this.pending.set(layerId, request);
        try {
            const geojsonData = await readDisasterLayer(layerId, request.signal);
            if (request.signal.aborted) return;

            // 创建矢量图层
            const vectorSource = new ol.source.Vector({
                features: new ol.format.GeoJSON().readFeatures(geojsonData, {
                    featureProjection: 'EPSG:3857'
                })
            });

            // 为每个要素添加layerId属性
            vectorSource.getFeatures().forEach(feature => {
                feature.set('layerId', layerId);
            });

            console.log(`加载到 ${vectorSource.getFeatures().length} 个要素`);

            const vectorLayer = new ol.layer.Vector({
                source: vectorSource,
                style: this.getLayerStyle(layerId),
                title: `disaster-${layerId}`,
                zIndex: LAYER_STYLE[layerId]?.shape === 'polygon' ? 99 : 100,
                visible: true
            });

            // 添加到地图
            vectorLayer.set('eventPoints', LAYER_STYLE[layerId]?.shape !== 'polygon');
            window.map.addLayer(vectorLayer);
            this.layers[layerId] = vectorLayer;
            
            // 添加点击事件处理
            vectorLayer.set('clickInteraction', this.addClickInteraction(vectorLayer));
            this.enablePointHover();
            
            console.log(`图层 ${layerId} 加载成功`);
            
        } catch (error) {
            if (request.signal.aborted) return;
            console.error(`加载图层 ${layerId} 失败:`, error);
            alert(`加载 ${layerId} 图层失败`);
        } finally {
            if (this.pending.get(layerId) === request) this.pending.delete(layerId);
        }
    }

    removeLayer(layerId) {
        this.pending.get(layerId)?.abort();
        console.log('移除灾害图层:', layerId);
        
        if (this.layers[layerId]) {
            const layer = this.layers[layerId];
            if (this.hovered?.layer === layer) this.setHoveredPoint(null);
            window.map.removeInteraction(layer.get('clickInteraction'));
            window.map.removeLayer(layer);
            delete this.layers[layerId];
            console.log(`图层 ${layerId} 移除成功`);
        }
    }

    enablePointHover() {
        if (this.hoverEnabled) return;
        this.hoverEnabled = true;
        window.map.on('pointermove', event => {
            if (event.dragging || event.originalEvent?.pointerType === 'touch') {
                this.setHoveredPoint(null);
                return;
            }
            const hit = window.map.forEachFeatureAtPixel(event.pixel,
                (feature, layer) => ({ feature, layer }), {
                    layerFilter: layer => layer.get('eventPoints') === true
                });
            this.setHoveredPoint(hit);
        });
        window.map.getViewport().addEventListener('pointerleave', () => this.setHoveredPoint(null));
    }

    setHoveredPoint(hit) {
        const previous = this.hovered;
        if (previous?.feature === hit?.feature) return;
        this.hovered = hit;
        previous?.layer.changed();
        if (hit && previous?.layer !== hit.layer) hit.layer.changed();
    }

    getLayerStyle(layerId) {
        const entry = LAYER_STYLE[layerId] || { color: '#808080', shape: 'circle' };
        const { shape, color } = entry;
        if (shape === 'polygon') {
            return new ol.style.Style({
                fill: entry.hatch ? this.createDiagonalLinePattern(color)
                    : new ol.style.Fill({ color: color + '40' }),
                stroke: new ol.style.Stroke({ color, width: 1.5 })
            });
        }
        const pointFill = new ol.style.Fill({ color: color + 'F2' });
        const normalStroke = new ol.style.Stroke({ color: '#0F172A', width: 1.2 });
        const hoverStroke = new ol.style.Stroke({ color: '#FFFFFF', width: 2 });

        // 半径按事件次数分级，同一「半径+形状」只建一次 Style。
        // 形状尺寸略作补偿：方/三角/六边形在同等外接半径下视觉面积比圆小，放大一点才等重。
        const cache = {};
        const imageFor = (radius, pointStroke) => {
            if (shape === 'square') {
                // 旋转 45° 的四边 RegularShape = 正方形（冻土：地表块体）
                return new ol.style.RegularShape({
                    points: 4,
                    radius: radius * 1.28,
                    angle: Math.PI / 4,
                    fill: pointFill,
                    stroke: pointStroke
                });
            }
            if (shape === 'triangle') {
                // 三角形（积雪：山峰/雪线）
                return new ol.style.RegularShape({
                    points: 3,
                    radius: radius * 1.32,
                    angle: 0,
                    fill: pointFill,
                    stroke: pointStroke
                });
            }
            if (shape === 'hexagon') {
                // 六边形（冰川：冰晶），与圆的外接半径相近，稍作放大
                return new ol.style.RegularShape({
                    points: 6,
                    radius: radius * 1.12,
                    angle: 0,
                    fill: pointFill,
                    stroke: pointStroke
                });
            }
            // 圆形（洪水：水珠/水面）
            return new ol.style.Circle({
                radius: radius,
                fill: pointFill,
                stroke: pointStroke
            });
        };
        const byRadius = (radius, hover) => {
            const key = hover ? 'hover' + radius : radius;
            if (!cache[key]) {
                cache[key] = new ol.style.Style({
                    image: imageFor(hover ? radius + 2 : radius, hover ? hoverStroke : normalStroke),
                    zIndex: hover ? 5 : 0
                });
            }
            return cache[key];
        };

        // 点位要素按 event_count 分档：1–2 次小、3–9 次中、10 次以上大；
        // granularity='area' 的点（河段/区级占位，如 Kumarik River 那个挂 61 次
        // 事件但只有两位小数的点）统一画小，不参与放大，否则图上最大的点会
        // 是一条河而不是一个灾害点。旧图层要素没有 event_count，按 6 绘制。
        return (feature) => {
            const n = feature.get('event_count');
            const radius = !n ? 6 : feature.get('granularity') === 'area' ? 4
                : n >= 10 ? 11 : n >= 3 ? 8 : 5;
            return byRadius(radius, this.hovered?.feature === feature);
        };
    }

    createDiagonalLinePattern(color) {
        const canvas = document.createElement('canvas');
        const size = 10;
        canvas.width = canvas.height = size;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = color + '33';
        ctx.fillRect(0, 0, size, size);
        ctx.strokeStyle = color + '99';
        ctx.beginPath();
        for (const offset of [0, size, 2 * size]) {
            ctx.moveTo(offset - size, size);
            ctx.lineTo(offset, 0);
        }
        ctx.stroke();
        return new ol.style.Fill({ color: ctx.createPattern(canvas, 'repeat') });
    }

    addClickInteraction(layer) {
        // 选中态不能退回 ol.interaction.Select 的默认黄色圆点：那会让三角/六边形/方块
        // 一点就变圆。这里直接复用图层常态样式的 image（形状、半径、配色都来自
        // getLayerStyle → LAYER_STYLE），只把描边换成高亮色、略微放大。
        const baseStyle = layer.getStyle();
        const highlightStyle = (feature, resolution) => {
            const base = typeof baseStyle === 'function'
                ? baseStyle(feature, resolution) : baseStyle;
            const one = Array.isArray(base) ? base[0] : base;
            const gType = feature.getGeometry() && feature.getGeometry().getType();
            const isPoint = gType === 'Point' || gType === 'MultiPoint';
            // 面图层的 Style 上也挂着 image，但几何不是点，必须走面的描边高亮。
            const image = isPoint && one && one.getImage ? one.getImage() : null;
            const hiStroke = new ol.style.Stroke({ color: '#FFE066', width: 3 });

            if (image) {
                const fill = image.getFill();
                const shared = {
                    fill: fill ? new ol.style.Fill({ color: fill.getColor() }) : undefined,
                    stroke: hiStroke
                };
                let hi = null;
                if (image instanceof ol.style.Circle) {
                    hi = new ol.style.Circle({ ...shared, radius: image.getRadius() + 2 });
                } else if (image instanceof ol.style.RegularShape) {
                    hi = new ol.style.RegularShape({
                        ...shared,
                        points: image.getPoints(),
                        radius: image.getRadius() + 2,
                        angle: image.getAngle()
                    });
                }
                if (hi) return new ol.style.Style({ image: hi, zIndex: 10 });
            }

            // 面图层（分布/编目）：保持几何形状，仅高亮描边。
            return new ol.style.Style({
                stroke: hiStroke,
                fill: new ol.style.Fill({ color: 'rgba(255, 224, 102, 0.18)' }),
                zIndex: 10
            });
        };

        // 创建点击交互
        const selectInteraction = new ol.interaction.Select({
            layers: [layer],
            condition: ol.events.condition.click,
            style: highlightStyle
        });

        selectInteraction.on('select', (e) => {
            if (e.selected.length > 0) {
                const feature = e.selected[0];
                this.showDisasterPopup(feature);
            }
        });

        window.map.addInteraction(selectInteraction);
        return selectInteraction;
    }

    showDisasterPopup(feature) {
        // 获取灾害特征信息
        const properties = feature.getProperties();
        const geometry = feature.getGeometry();
        // 面要素的 getCoordinates() 返回嵌套数组，直接喂给 toLonLat 会得到 NaN，
        // 所以点取自身坐标、面取内部点、其余取范围中心。
        let center;
        if (geometry.getType() === 'Point') {
            center = geometry.getCoordinates();
        } else if (typeof geometry.getInteriorPoint === 'function') {
            center = geometry.getInteriorPoint().getCoordinates();
        } else {
            const ext = geometry.getExtent();
            center = [(ext[0] + ext[2]) / 2, (ext[1] + ext[3]) / 2];
        }
        const [lng, lat] = ol.proj.toLonLat(center);

        const layerId = feature.get('layerId') || '未知类型';
        const typeName = feature.get('type_name') || DISASTER_TYPE_NAMES[layerId] || layerId;
        const isPolygon = geometry.getType() !== 'Point';
        const kind = datasetKindOf(layerId, properties);
        const title = buildPopupTitle(kind, typeName, isPolygon);

        // events 是弹窗唯一的数据来源：事件次数、年份跨度都从这里算，
        // 不再和 properties.event_count 各算一套——否则会出现「顶部 1 次、下面没有事件」。
        const siteEvents = Array.isArray(feature.get('events')) ? feature.get('events') : [];
        const srcReg = this.collectSources(properties, siteEvents, layerId);

        // 两套模板：事件数据 → 指标条 + 事件记录；分布/编目数据 → 性质条 + 范围属性。
        // 后者没有逐次事件的发生时间与灾情，硬套事件模板只会得到一排「暂无」。
        // 数据来源是滚动内容区的最后一块；灾害影响区域是操作控件，另放底部固定工具条。
        let content = '<div class="disaster-popup">';
        content += '<div class="popup-header">';
        content += `<h3>${escapeHtml(title)}</h3>`;
        content += '<button class="close-popup" title="关闭">&times;</button>';
        content += '</div>';

        content += kind ? this.renderDatasetIntro(kind)
                        : this.renderSummary(properties, lng, lat, siteEvents);
        content += kind ? this.renderDatasetSection(siteEvents, kind)
                        : this.renderEventSection(siteEvents, srcReg);

        // 数据来源（滚动内容区最后一块，带序号，完整不截断）
        content += this.renderSourceSection(srcReg);
        content += '</div>'; // /.disaster-popup

        // 灾害影响区域：纯操作控件，不是信息分区。放在滚动内容区之外做成底部工具条，
        // 标签与 4 个距离按钮 + 清除同一行；不再占独立标题行、两行按钮和大块留白。
        content += '<div class="disaster-buffer-controls">';
        content += '<span class="buf-label">灾害影响区域</span>';
        content += '<div class="buffer-buttons">';
        content += '<button class="buffer-btn" data-radius="5">5公里</button>';
        content += '<button class="buffer-btn" data-radius="10">10公里</button>';
        content += '<button class="buffer-btn" data-radius="15">15公里</button>';
        content += '<button class="buffer-btn" data-radius="20">20公里</button>';
        content += '<button class="buffer-btn-clear">清除</button>';
        content += '</div>';
        content += '</div>';

        // 显示弹窗
        this.showPopup(center, content);
        
        // 存储当前要素以便在缓冲区操作中使用
        // 缓冲按钮的点击绑定统一在 showPopup() → bindBufferControlEvents() 里完成
        this.currentFeature = feature;
    }

    // 分布 / 编目数据的概要条：与事件模板完全同一套胶囊（类型 / 时间 / 区域），
    // 不再另加说明小字——数据集口径已由「类型」胶囊与标题表达。
    renderDatasetIntro(kind) {
        const tiles = [
            ['类型', kind.badge],
            ['时间', kind.span],
            ['区域', kind.region]
        ];
        let html = '<div class="popup-dataset"><div class="ps-tiles">';
        for (const [k, v] of tiles) {
            html += `<div class="ps-tile" data-key="${escapeHtml(k)}">` +
                    `<span class="pt-key">${escapeHtml(k)}</span>` +
                    `<span class="pt-val">${escapeHtml(v)}</span>` +
                    '</div>';
        }
        html += '</div></div>';
        return html;
    }

    // 分布 / 编目要素的属性：归一化时把面积/周长/冰川参数放在一条 event 的
    // details 里，这里按 role 摊平（叙述独占一行，短属性 >3 项走网格）。
    // 不叫「事件记录」——这些属性属于范围/编目本身，不是一次灾害事件。
    renderDatasetSection(events, kind) {
        const facts = [];
        const narrative = [];
        (Array.isArray(events) ? events : []).forEach(e => {
            (Array.isArray(e.details) ? e.details : []).forEach(row => {
                if (!row || !hasValue(row.v)) return;
                const k = String(row.k || '');
                const v = String(row.v);
                const role = row.role || legacyDetailRole(k);
                if (role === 'story') narrative.push(v);
                else facts.push({ k: k, v: v });
            });
        });

        // 与事件记录同构的可折叠分区：标题 → 箭头 → 计数，默认折叠，
        // 状态源仍是 aria-expanded（CSS 派生箭头/间距/显隐），委托复用 .sec-head。
        const n = facts.length;
        let html = '<section class="popup-section section-dataset">';
        html += '<h4 class="dataset-head sec-head is-toggleable" role="button" tabindex="0"' +
                ' aria-expanded="false" aria-controls="pop-ds-body" id="pop-ds-head">';
        html += `<span class="sec-title">${escapeHtml(kind.label)}</span>`;
        html += '<span class="sec-toggle" aria-hidden="true"></span>';
        html += `<span class="sec-count">${n} 项</span>`;
        html += '</h4>';
        html += '<div class="ds-body" id="pop-ds-body" role="region" aria-labelledby="pop-ds-head">';
        for (const t of narrative) html += `<div class="ev-extra">${escapeHtml(t)}</div>`;
        if (facts.length > 3) {
            html += '<div class="ev-extra ev-facts ev-facts-grid">';
            for (const f of facts) {
                html += '<div class="ev-fact">' +
                        (f.k ? `<span class="efk">${escapeHtml(f.k)}</span>` : '') +
                        `<span class="efv">${escapeHtml(f.v)}</span></div>`;
            }
            html += '</div>';
        } else if (facts.length) {
            html += '<div class="ev-extra ev-facts">' +
                    escapeHtml(facts.map(f => f.k ? `${f.k} ${f.v}` : f.v).join(' · ')) +
                    '</div>';
        } else {
            html += '<p class="ev-extra">该要素无附加属性</p>';
        }
        html += '</div>';
        html += '</section>';
        return html;
    }

    // 概要区：固定四格（事件 / 跨度 / 地点 / 坐标）。
    // 面积等面要素属性归到事件记录区展示，不进这里，避免与跨度/地点/坐标同级。
    // 事件次数与年份跨度一律从 events 推导，不再读 properties 里的统计字段，
    // 这样「顶部写几次」和「下面列几条」永远一致。
    renderSummary(properties, lng, lat, events) {
        const placeName = properties.location_name || properties.F5 || properties.Regions || '';
        const admin = properties.admin_unit || '';
        const country = siteCountryOf(properties);
        const place = [placeName, admin, country].filter(Boolean).join(' · ') || '暂无';

        const px = hasValue(properties.lon) ? properties.lon
            : hasValue(properties.Longitude) ? properties.Longitude
            : hasValue(properties.long) ? properties.long : lng;
        const py = hasValue(properties.lat) ? properties.lat
            : hasValue(properties.Latitude) ? properties.Latitude : lat;
        const coord = (fmtCoord(px) === '—' || fmtCoord(py) === '—')
            ? '暂无' : `${fmtCoord(px)}, ${fmtCoord(py)}`;

        const n = Array.isArray(events) ? events.length : 0;
        const years = (Array.isArray(events) ? events : [])
            .map(e => (e && e.y)).filter(v => hasValue(v)).map(Number);
        const y0 = years.length ? Math.min.apply(null, years) : properties.first_year;
        const y1 = years.length ? Math.max.apply(null, years) : properties.last_year;

        // 排列顺序即视觉顺序：事件 / 时间 / 坐标 放第一行（都是短值，能并排），
        // 地点在最右、常是「行政单位 · 国家」长串，自然换到第二行，不再把坐标挤下去。
        // 标签用「时间」而不是「跨度」：只有一次事件或同一年时，值本来就是单个年份，
        // 叫「跨度」既不符实（没有跨度可言）也容易让人误以为是时长。
        const tiles = [
            ['事件', n > 0 ? `${n} 次` : '暂无'],
            ['时间', formatYearRange(y0, y1) || '暂无'],
            ['坐标', coord],
            ['地点', place]
        ];

        let html = '<div class="popup-summary"><div class="ps-tiles">';
        for (const [k, v] of tiles) {
            const empty = String(v) === '暂无';
            html += '<div class="ps-tile">' +
                    `<span class="pt-key">${escapeHtml(k)}</span>` +
                    `<span class="pt-val${empty ? ' is-empty' : ''}">${escapeHtml(v)}</span>` +
                    '</div>';
        }
        html += '</div></div>';
        return html;
    }

    // 事件记录区：默认整体折叠，只留标题 + 箭头；点标题展开全部事件。
    // 每个点位独立重置为折叠，不沿用上一个点位的展开状态——用户要的是
    // 打开弹窗先看到概要，事件详情「需要时才看」。折叠不等于删除，条目全在 DOM 里。
    renderEventSection(events, srcReg) {
        const hasEvents = events.length > 0;

        let html = '<section class="popup-section section-events">';
        if (!hasEvents) {
            // 0 次事件：静态标题 + 空态，不给可点热区，避免「0 次还能点开空内容」。
            html += '<h4 class="events-head"><span class="evh-title">事件记录</span></h4>';
        } else {
            // 唯一状态源 = aria-expanded；箭头旋转、折叠间距、正文显隐全由 CSS 属性选择器派生。
            html += '<h4 class="events-head sec-head is-toggleable" role="button" tabindex="0"' +
                    ' aria-expanded="false" aria-controls="pop-ev-body" id="pop-ev-head">';
            html += '<span class="sec-title evh-title">事件记录</span>';
            html += '<span class="sec-toggle ev-toggle" aria-hidden="true"></span>';
            html += `<span class="sec-count">${events.length} 次</span>`;
            html += '</h4>';
        }

        if (!hasEvents) {
            html += '<p class="ev-empty">暂无事件记录</p>';
        } else {
            // 全部事件放同一个 .ev-list：原来拆成「前 3 条」+「.ev-rest 其余」两个兄弟容器，
            // 而 gap 只在容器内部生效、两个容器之间没有间距，导致第 3 条与第 4 条之间少一档。
            // 折叠/展开已由 .ev-body 整块控制，拆分不再有意义，合并后行距完全一致。
            html += '<div class="ev-body" id="pop-ev-body" role="region" aria-labelledby="pop-ev-head">';
            html += '<div class="ev-list">' +
                    events.map(e => this.renderEventItem(e, srcReg)).join('') + '</div>';
            html += '</div>';
        }
        html += '</section>';
        return html;
    }

    // 单条事件的展示逻辑：角色在预处理阶段已判定并固化，这里只按角色分三档：
    //   cause 成因        → 第一行，跟在时间和来源编号之间（成因都很短）；
    //   story 灾情/影响叙述 → 独占一行（通常较长）；
    //   fact  面积/海拔等   → 合并成一行，用 · 串起，不逐个字段开行。
    // 前端不判断字段名、不猜长度——新增数据类型只要把字段登记进后端角色表即可。
    // 旧数据（无 role）用同一张表的兜底映射，保证升级前后展示一致。
    renderEventItem(e, srcReg) {
        const when = formatTimeValue(e.d) || formatYearRange(e.y, e.ye) || null;
        const details = Array.isArray(e.details) ? e.details : [];

        let cause = null;
        const narrative = [];
        const facts = [];
        for (const row of details) {
            if (!row || !hasValue(row.v)) continue;
            const k = String(row.k || '');
            const v = String(row.v);
            const role = row.role || legacyDetailRole(k);
            if (role === 'cause') {
                cause = v;
            } else if (role === 'story') {
                narrative.push(v);
            } else {
                // 保留 k/v 结构：≤3 项仍串成一行，>3 项改网格逐项对齐（见下方渲染）。
                facts.push({ k: k, v: v });
            }
        }

        // 同一条事件的多个来源共用一个编号：取第一条即可
        const srcList = Array.isArray(e.srcs) ? e.srcs : (e.src ? [e.src] : []);
        const firstSrc = srcList.length ? srcList[0] : null;
        const srcNo = firstSrc && srcReg && srcReg.index ? srcReg.index.get(srcKey(firstSrc)) : null;

        let html = '<div class="ev-item">';
        const hasMetaLine = !!(when || cause || e.subtype || srcNo);
        if (hasMetaLine) {
            html += '<div class="ev-line">';
            if (when) html += `<span class="ev-time">${escapeHtml(when)}</span>`;
            if (cause) html += `<span class="ev-cause">${escapeHtml(cause)}</span>`;
            if (e.subtype) html += `<span class="ev-subtype">${escapeHtml(e.subtype)}</span>`;
            if (srcNo) html += `<span class="ev-src-idx">来源 ${srcNo}</span>`;
            html += '</div>';
        }

        // 正文块（危害叙述 + 事实属性）整体包一层，虚线挂在这一层上、且只在有元信息行时出现。
        // 原来的虚线挂在「事实属性行」，而那一行只有 2/18 个图层存在（滑坡堰塞湖、混合洪水），
        // 其余图层没有该元素 → 虚线「有的有有的没有」。现在与是否带属性无关，
        // 凡有正文的卡片恰好一条。
        const hasBody = narrative.length > 0 || facts.length > 0;
        if (hasBody) {
            html += `<div class="ev-content${hasMetaLine ? ' has-meta' : ''}">`;
            for (const text of narrative) html += `<div class="ev-extra">${escapeHtml(text)}</div>`;
            if (facts.length) {
                // 实测：93% 的事件 ≤1 项事实，跃动冰川却有 593 条带 9–11 项。
                // 前者串成一行最紧凑；后者若也串成一行会挤成 3 行小字难扫读，
                // 故 >3 项改双列网格，让每对「键 值」独立成格、左对齐。
                if (facts.length > 3) {
                    html += '<div class="ev-extra ev-facts ev-facts-grid">';
                    for (const f of facts) {
                        html += `<div class="ev-fact">` +
                                (f.k ? `<span class="efk">${escapeHtml(f.k)}</span>` : '') +
                                `<span class="efv">${escapeHtml(f.v)}</span></div>`;
                    }
                    html += '</div>';
                } else {
                    html += `<div class="ev-extra ev-facts">` +
                            escapeHtml(facts.map(f => f.k ? `${f.k} ${f.v}` : f.v).join(' · ')) +
                            '</div>';
                }
            }
            html += '</div>';
        }
        if (!when && !cause && !e.subtype && !narrative.length && !facts.length) {
            html += '<div class="ev-extra">暂无</div>';
        }
        html += '</div>';
        return html;
    }

    // 收集来源并建索引：同一串只占一个号，事件通过编号引用，保证「一个事件对应一个来源」。
    // 事件级 srcs 是预处理归好的权威来源；点位级 source_text/Reference/F17 是 legacy
    // 原始字段，而 srcs 正是由 Reference 切分而来——两者同源。并列收集会把同一篇文献
    // 算成两条（切分时末尾句点被剥掉，归一化只看空格，去重侥幸失效），故点位级字段
    // 仅在事件级一条来源都没收集到时兜底。
    collectSources(properties, events, layerId) {
        const list = [];
        const index = new Map();
        const add = (s) => {
            const t = srcKey(s);
            if (!t || index.has(t)) return;
            list.push(t);
            index.set(t, list.length);
        };
        if (Array.isArray(events)) events.forEach(e => {
            if (Array.isArray(e.srcs)) e.srcs.forEach(add);
            else if (e.src) add(e.src);
        });
        if (!list.length) {
            add(properties.source_text);
            add(properties.Reference);
            add(properties.F17);
        }
        if (!list.length) add(LAYER_SOURCES[layerId]);
        return { list: list, index: index };
    }

    renderSourceSection(srcReg) {
        const list = (srcReg && srcReg.list && srcReg.list.length) ? srcReg.list : ['暂无'];
        // 计数取真实来源数：list 在无来源时被兜底成 ['暂无']，不能用它冒充「1 条」。
        const n = (srcReg && srcReg.list) ? srcReg.list.length : 0;
        // 一律默认折叠（含单条来源），每个点位独立重置，不跨弹窗保留展开状态。
        // 来源全文是「需要时才看」的溯源信息，不该一开弹窗就占掉大半个弹窗。

        let html = '<section class="popup-section section-sources">';
        html += '<h4 class="sources-head sec-head is-toggleable" role="button" tabindex="0"' +
                ' aria-expanded="false" aria-controls="pop-src-list" id="pop-src-head">';
        html += '<span class="sec-title src-h-title">数据来源</span>';
        html += '<span class="sec-toggle src-toggle" aria-hidden="true"></span>';
        html += `<span class="sec-count">${n} 条</span>`;
        html += '</h4>';
        html += '<div class="src-list" id="pop-src-list" role="region" aria-labelledby="pop-src-head">';
        list.forEach((s, i) => {
            html += `<p><span class="src-idx">${i + 1}</span>${escapeHtml(s)}</p>`;
        });
        html += '</div></section>';
        return html;
    }

    // 计算弹窗落点（地图容器像素坐标）。
    // 规则：不再固定居中——每次点击都锚在被点要素旁，在左/右/上/下中选空间更充裕的
    // 一侧摆放（留 GAP 余量），保证弹窗永不盖住要素。始终 clamp 在安全区内。
    computePopupPixel(featurePx, popupElement) {
        const size = window.map.getSize() || [window.map.getViewport().clientWidth, window.map.getViewport().clientHeight];
        const [W, H] = size;
        const margin = 16;   // 弹窗离地图容器边缘的最小留白
        const GAP = 12;      // 要素与弹窗边缘的间距
        const cx = W / 2, cy = H / 2;

        // 弹窗实际尺寸（此时已插入 DOM，可量到真实高度）
        const w = popupElement.offsetWidth || 321;
        const h = popupElement.offsetHeight || 300;
        const needW = w + GAP, needH = h + GAP;

        let nx = cx, ny = cy;   // 要素坐标无效时的兜底：仍居中
        if (featurePx && isFinite(featurePx[0]) && isFinite(featurePx[1])) {
            const [fx, fy] = featurePx;
            const spaceR = W - margin - fx;  // 要素右侧可用宽度
            const spaceL = fx - margin;      // 要素左侧可用宽度
            const spaceB = H - margin - fy;  // 要素下方可用高度
            const spaceT = fy - margin;      // 要素上方可用高度

            if (Math.max(spaceR, spaceL) >= needW) {
                // 水平方向放得下：选空间更大的一侧（相等时优先右），弹窗垂直中心对齐要素
                nx = spaceR >= spaceL ? fx + GAP + w / 2 : fx - GAP - w / 2;
                ny = fy;
            } else if (Math.max(spaceB, spaceT) >= needH) {
                // 水平放不下（窗口太窄）：改走垂直方向，弹窗水平中心对齐要素
                ny = spaceB >= spaceT ? fy + GAP + h / 2 : fy - GAP - h / 2;
                nx = fx;
            }
            // 四个方向都装不下：保持居中兜底（极窄窗口）
        }

        // clamp 到安全区：弹窗整体留在地图容器内；容器比弹窗还小时退化为居中。
        const minX = w / 2 + margin, maxX = W - w / 2 - margin;
        const minY = h / 2 + margin, maxY = H - h / 2 - margin;
        nx = maxX >= minX ? Math.min(Math.max(nx, minX), maxX) : cx;
        ny = maxY >= minY ? Math.min(Math.max(ny, minY), maxY) : cy;
        return [nx, ny];
    }

    showPopup(coordinates, content) {
        // 移除现有弹窗
        if (this.popup) {
            window.map.removeOverlay(this.popup);
        }

        // 创建弹窗元素
        const popupElement = document.createElement('div');
        popupElement.className = 'disaster-popup-container';
        popupElement.innerHTML = content;

        // 创建弹窗覆盖层 - 位置设置为屏幕中央
        this.popup = new ol.Overlay({
            element: popupElement,
            positioning: 'center-center',  // 居中定位
            stopEvent: true,  // 阻止事件传播
            autoPan: true,
            autoPanAnimation: {
                duration: 250
            }
        });

        window.map.addOverlay(this.popup);

        // 弹窗不再固定居中：每次点击都按被点要素的位置，锚定到它左/右/上/下
        // 空间更充裕的一侧，保证不遮住要素（见 computePopupPixel）。位置每次都重算。
        const featurePx = window.map.getPixelFromCoordinate(coordinates);
        const popupPx = this.computePopupPixel(featurePx, popupElement);
        this.popup.setPosition(window.map.getCoordinateFromPixel(popupPx));

        // 添加关闭按钮事件
        const closeBtn = popupElement.querySelector('.close-popup');
        if (closeBtn) {
            closeBtn.addEventListener('click', () => {
                // 修改：只关闭弹窗，不清除缓冲区
                this.closePopupWithoutClearingBuffer();
            });
        }

        // 点击地图其他地方关闭弹窗
        window.map.once('click', () => {
            // 修改：只关闭弹窗，不清除缓冲区
            this.closePopupWithoutClearingBuffer();
        });
        
        // 在弹窗完全渲染后，立即添加事件监听器
        setTimeout(() => {
            this.bindBufferControlEvents(popupElement, coordinates);
        }, 50);
    }

    bindBufferControlEvents(popupElement, coordinates) {
        console.log('Setting up buffer control events');
        
        // 数据来源标题行：点标题展开/收起来源全文；默认折叠，每个点位独立重置，不跨弹窗保留展开状态。
        // 事件记录 / 数据来源共用同一委托，唯一状态源是 aria-expanded；箭头旋转、折叠间距、
        // 正文显隐全由 CSS 属性选择器派生，JS 不再写 display / .expanded / title。
        const setExpanded = (head, on) => {
            head.setAttribute('aria-expanded', String(on));
        };

        // 为弹窗元素添加事件监听器
        popupElement.addEventListener('click', (e) => {
            const head = e.target.closest && e.target.closest('.sec-head.is-toggleable');
            if (head) {
                setExpanded(head, head.getAttribute('aria-expanded') !== 'true');
                return;
            }
            if (e.target.classList.contains('buffer-btn')) {
                console.log('Buffer button clicked:', e.target);
                const radius = parseInt(e.target.getAttribute('data-radius'));
                console.log('Radius to draw:', radius);
                
                // 获取当前要素的原始几何形状
                let originalGeometry;
                if (this.currentFeature) {
                    originalGeometry = this.currentFeature.getGeometry();
                }
                
                if (originalGeometry) {
                    // 使用原始几何形状进行缓冲区操作
                    const originalCoordinates = originalGeometry.getCoordinates();
                    console.log('Using original geometry for buffer:', originalCoordinates);
                    this.drawDisasterBuffer(originalCoordinates, radius);
                } else {
                    // 如果没有可用的几何形状，回退到中心点方法
                    let centerCoord;
                    
                    // 计算几何图形的中心点
                    function calculateCentroid(coords) {
                        if (!Array.isArray(coords)) {
                            return null;
                        }
                        
                        // 如果已经是 [x, y] 格式
                        if (coords.length === 2 && typeof coords[0] === 'number' && typeof coords[1] === 'number') {
                            return coords;
                        }
                        
                        // 递归查找所有坐标点
                        function findAllCoordinates(arr) {
                            const points = [];
                            
                            function traverse(current) {
                                if (!Array.isArray(current)) {
                                    return;
                                }
                                
                                if (current.length === 2 && typeof current[0] === 'number' && typeof current[1] === 'number') {
                                    points.push(current);
                                    return;
                                }
                                
                                for (const item of current) {
                                    if (Array.isArray(item)) {
                                        traverse(item);
                                    }
                                }
                            }
                            
                            traverse(arr);
                            return points;
                        }
                        
                        const allPoints = findAllCoordinates(coords);
                        
                        if (allPoints.length === 0) {
                            return null;
                        }
                        
                        // 计算所有点的平均值作为中心点
                        let sumX = 0;
                        let sumY = 0;
                        
                        for (const point of allPoints) {
                            sumX += point[0];
                            sumY += point[1];
                        }
                        
                        return [sumX / allPoints.length, sumY / allPoints.length];
                    }
                    
                    centerCoord = calculateCentroid(coordinates);
                    
                    if (centerCoord) {
                        console.log('Calculated centroid coordinates:', centerCoord);
                    } else {
                        console.error('Could not calculate centroid from coordinates:', coordinates);
                        return;
                    }
                    
                    console.log('Using center coordinates:', centerCoord);
                    this.drawDisasterBuffer(centerCoord, radius);
                }
            } else if (e.target.classList.contains('buffer-btn-clear')) {
                console.log('Clear button clicked');
                this.clearDisasterBuffers();
            }
        });

        // 键盘可达：role="button" 的标题行支持 Enter / 空格，忽略长按重复触发。
        popupElement.addEventListener('keydown', (e) => {
            const head = e.target.closest && e.target.closest('.sec-head.is-toggleable');
            if (!head) return;
            if (e.key !== 'Enter' && e.key !== ' ' && e.key !== 'Spacebar') return;
            e.preventDefault();
            if (e.repeat) return;
            setExpanded(head, head.getAttribute('aria-expanded') !== 'true');
        });
    }

    drawDisasterBuffer(originalCoords, radiusKm) {
        console.log('drawDisasterBuffer called with:', originalCoords, radiusKm);
        
        // 清除现有的缓冲区图层
        this.clearDisasterBuffers();
        
        // 创建缓冲区矢量源
        this.bufferSource = new ol.source.Vector();
        
        // 生成基于原始几何形状的缓冲区
        const bufferedGeometry = this.createBufferFromOriginalGeometry(originalCoords, radiusKm);
        console.log('Buffered geometry created:', bufferedGeometry);
        
        if (!bufferedGeometry) {
            console.error('Failed to create buffered geometry');
            return;
        }
        
        // 创建特征
        const bufferFeature = new ol.Feature({
            geometry: bufferedGeometry
        });
        
        // 设置样式
        const color = [128, 0, 0, 0.3]; // 红褐色，透明度0.3
        
        bufferFeature.setStyle(new ol.style.Style({
            fill: new ol.style.Fill({
                color: `rgba(${color[0]}, ${color[1]}, ${color[2]}, ${color[3]})`
            }),
            stroke: new ol.style.Stroke({
                color: `rgba(${color[0]}, ${color[1]}, ${color[2]}, 1.0)`,
                width: 3  // 增加边框宽度使缓冲区更明显
            })
        }));
        
        // 添加到源
        this.bufferSource.addFeature(bufferFeature);
        console.log('Feature added to source');
        
        // 创建缓冲区图层
        this.bufferLayer = new ol.layer.Vector({
            source: this.bufferSource,
            zIndex: 200
        });
        console.log('Buffer layer created');
        
        window.map.addLayer(this.bufferLayer);
        console.log('Buffer layer added to map');
        
        // 确保地图视图更新
        window.map.render();
    }
    
    createBufferFromOriginalGeometry(originalCoords, radiusKm) {
        // 从原始坐标创建几何对象
        const originalGeometry = this.coordsToGeometry(originalCoords);
        if (!originalGeometry) {
            console.error('Could not convert coordinates to geometry');
            // 如果无法转换，回退到中心点方法
            return this.createCircularBufferFromCentroid(originalCoords, radiusKm);
        }
        
        // 将半径从公里转换为米
        const radiusMeters = radiusKm * 1000;
        
        // 使用Turf.js库来进行缓冲区操作（如果可用）
        if (typeof turf !== 'undefined') {
            try {
                // 将OpenLayers几何转换为GeoJSON
                const geoJsonFormat = new ol.format.GeoJSON();
                const feature = new ol.Feature({
                    geometry: originalGeometry
                });
                const geoJson = geoJsonFormat.writeFeatureObject(feature);
                
                // 使用Turf.js创建缓冲区
                const buffered = turf.buffer(geoJson, radiusMeters / 1000, { units: 'kilometers' });
                
                // 将结果转换回OpenLayers几何
                const bufferedFeature = geoJsonFormat.readFeature(buffered);
                return bufferedFeature.getGeometry();
            } catch (e) {
                console.warn('Turf.js buffering failed, falling back to manual method:', e);
            }
        }
        
        // 如果Turf.js不可用或失败，使用手动方法
        return this.createManualBuffer(originalGeometry, radiusMeters);
    }
    
    // 辅助函数：将坐标数组转换为几何对象
    coordsToGeometry(coords) {
        if (!Array.isArray(coords)) {
            return null;
        }
        
        // 如果是 [x, y] 格式的点
        if (coords.length === 2 && typeof coords[0] === 'number' && typeof coords[1] === 'number') {
            return new ol.geom.Point(coords);
        }
        
        // 递归查找坐标点并构建几何对象
        function findAndBuildGeometry(data) {
            if (!Array.isArray(data)) {
                return null;
            }
            
            // 查找所有坐标点
            function extractPoints(arr) {
                const points = [];
                
                function traverse(current) {
                    if (!Array.isArray(current)) {
                        return;
                    }
                    
                    if (current.length === 2 && typeof current[0] === 'number' && typeof current[1] === 'number') {
                        points.push(current);
                        return;
                    }
                    
                    for (const item of current) {
                        if (Array.isArray(item)) {
                            traverse(item);
                        }
                    }
                }
                
                traverse(arr);
                return points;
            }
            
            const allPoints = extractPoints(data);
            
            if (allPoints.length === 0) {
                return null;
            } else if (allPoints.length === 1) {
                // 单个点
                return new ol.geom.Point(allPoints[0]);
            } else if (allPoints.length === 2) {
                // 线段
                return new ol.geom.LineString(allPoints);
            } else if (allPoints.length >= 3) {
                // 多边形（假设最后一点连接到第一点）
                return new ol.geom.Polygon([allPoints.concat([allPoints[0]])]);
            }
            
            return null;
        }
        
        return findAndBuildGeometry(coords);
    }
    
    // 手动创建缓冲区的方法
    createManualBuffer(geometry, radiusMeters) {
        // 对于点几何，创建圆形缓冲区
        if (geometry instanceof ol.geom.Point) {
            const center = geometry.getCoordinates();
            return this.createCircularBuffer(center, radiusMeters / 1000);
        }
        
        // 对于其他几何类型，我们使用原始几何的边界来确定缓冲区大小
        // 获取原始几何的边界框
        const extent = geometry.getExtent();
        const centerX = ol.extent.getCenter(extent)[0];
        const centerY = ol.extent.getCenter(extent)[1];
        
        // 计算原始几何的对角线长度的一半（相当于原始区域的"半径"）
        const originalWidth = ol.extent.getWidth(extent) / 2;
        const originalHeight = ol.extent.getHeight(extent) / 2;
        // 使用较大的维度作为原始"半径"
        const originalRadius = Math.max(originalWidth, originalHeight);
        
        // 创建一个更大半径的圆形缓冲区，以包含原始几何并扩展指定距离
        const totalRadiusKm = (originalRadius + radiusMeters) / 1000;
        
        // 创建以几何中心为圆心的圆形缓冲区
        return this.createCircularBuffer([centerX, centerY], totalRadiusKm);
    }
    
    // 从质心创建圆形缓冲区的辅助方法
    createCircularBufferFromCentroid(coords, radiusKm) {
        // 计算几何中心
        const center = this.calculateCentroidForBuffer(coords);
        if (!center) {
            console.error('Could not calculate centroid for buffer');
            return null;
        }
        
        return this.createCircularBuffer(center, radiusKm);
    }
    
    // 用于缓冲区计算的质心算法
    calculateCentroidForBuffer(coords) {
        if (!Array.isArray(coords)) {
            return null;
        }
        
        if (coords.length === 2 && typeof coords[0] === 'number' && typeof coords[1] === 'number') {
            return coords;
        }
        
        // 递归查找所有坐标点
        function findAllCoordinates(arr) {
            const points = [];
            
            function traverse(current) {
                if (!Array.isArray(current)) {
                    return;
                }
                
                if (current.length === 2 && typeof current[0] === 'number' && typeof current[1] === 'number') {
                    points.push(current);
                    return;
                }
                
                for (const item of current) {
                    if (Array.isArray(item)) {
                        traverse(item);
                    }
                }
            }
            
            traverse(arr);
            return points;
        }
        
        const allPoints = findAllCoordinates(coords);
        
        if (allPoints.length === 0) {
            return null;
        }
        
        let sumX = 0;
        let sumY = 0;
        
        for (const point of allPoints) {
            sumX += point[0];
            sumY += point[1];
        }
        
        return [sumX / allPoints.length, sumY / allPoints.length];
    }
    
    createCircularBuffer(centerXY, radiusKm) {
        // 创建圆形缓冲区，使用更精确的方法
        const radiusMeters = radiusKm * 1000; // 半径单位为米
        
        // 使用几何计算方法创建圆形多边形
        const center = centerXY; // 使用输入的坐标作为中心点
        const numPoints = 64; // 圆形精度
        const circlePoints = [];
        
        for (let i = 0; i < numPoints; i++) {
            const angle = (i / numPoints) * 2 * Math.PI;
            // 使用球面计算来获得更精确的缓冲区
            const dx = radiusMeters * Math.cos(angle);
            const dy = radiusMeters * Math.sin(angle);
            
            // 在 EPSG:3857 坐标系中直接计算新坐标
            const newX = center[0] + dx;
            const newY = center[1] + dy;
            
            circlePoints.push([newX, newY]);
        }
        
        // 确保多边形闭合
        circlePoints.push(circlePoints[0]);
        
        // 创建多边形几何体
        const polygon = new ol.geom.Polygon([circlePoints]);
        
        return polygon;
    }

    clearDisasterBuffers() {
        if (this.bufferSource) {
            this.bufferSource.clear();
        }
        if (this.bufferLayer) {
            window.map.removeLayer(this.bufferLayer);
            this.bufferLayer = null;
        }
    }

    closePopup() {
        // 关闭弹窗时也清除缓冲区
        this.clearDisasterBuffers();
        
        if (this.popup) {
            window.map.removeOverlay(this.popup);
            this.popup = null;
        }
    }
    
    closePopupWithoutClearingBuffer() {
        // 关闭弹窗但不清除缓冲区
        if (this.popup) {
            window.map.removeOverlay(this.popup);
            this.popup = null;
        }
    }

    disableEconomyPopup() {
        // 移除经济数据弹窗交互
        if (window.map) {
            const interactions = window.map.getInteractions().getArray();
            for (let i = interactions.length - 1; i >= 0; i--) {
                const interaction = interactions[i];
                if (interaction instanceof ol.interaction.Select) {
                    // 检查是否是经济数据弹窗交互
                    const listeners = interaction.getListeners('select');
                    if (listeners && listeners.length > 0) {
                        window.map.removeInteraction(interaction);
                    }
                }
            }
        }
    }
}

// 灾害侧边栏管理器
class DisasterSidebarManager {
    constructor() {
        this.sidebar = null;
        this.isOpen = false;
        this.currentCategory = null;
        this.categoryNames = {
            'flood': '洪水灾害数据库',
            'snow': '积雪灾害数据库',
            'ice': '冰川灾害数据库',
            'permafrost': '冻土灾害数据库'
        };
        // 右侧栏标题图标代表模块本身（数据库），不随灾害类型变化
        this.titleIcon = 'fa-database';
        this.titleColor = '#fbbf24';
        this.dropdown = null;
        this.toggle = null;
        this.init();
    }

    init() {
        this.sidebar = document.getElementById('disaster-sidebar');
        this.dropdown = document.getElementById('disaster-dropdown');
        this.toggle = document.querySelector('.dropdown-toggle[data-page="query"]');
        
        if (!this.sidebar || !this.dropdown) return;

        this.setupSidebarInteractions();
        this.registerNavCategoryHandler();
    }

    // 注册导航栏下拉项点击处理（由 main.js 统一导航调用）
    registerNavCategoryHandler() {
        window.applyNavCategory = (category) => {
            // 高亮对应的下拉菜单项
            document.querySelectorAll('#disaster-dropdown .dropdown-item').forEach(i => {
                i.classList.toggle('active', i.dataset.category === category);
            });
            // 侧边栏已打开且点击的是当前分类 -> 收起；否则打开/切换
            if (this.sidebar.classList.contains('active') && this.currentCategory === category) {
                this.hideSidebar();
            } else {
                this.showSidebar(category);
            }
        };
    }

    setupSidebarInteractions() {
        // 关闭按钮
        const closeBtn = document.getElementById('disaster-sidebar-close');
        if (closeBtn) {
            closeBtn.addEventListener('click', () => this.hideSidebar());
        }

        // 侧边栏遮罩（点击关闭）
        this.mask = document.getElementById('disaster-sidebar-mask');
        if (this.mask) {
            this.mask.addEventListener('click', () => this.hideSidebar());
        }

        // Esc 关闭
        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape' && this.sidebar.classList.contains('active')) {
                this.hideSidebar();
            }
        });

        // 侧边栏内复选框事件处理
        const checkboxes = document.querySelectorAll('.disaster-layer-checkbox-sidebar');
        checkboxes.forEach(checkbox => {
            checkbox.addEventListener('change', (e) => {
                this.handleSidebarLayerToggle(e.target);
            });
        });
    }

    showSidebar(category) {
        if (!this.sidebar) return;

        // 显示侧边栏
        this.sidebar.classList.add('active');
        if (this.mask) this.mask.classList.add('active');
        this.isOpen = true;
        this.currentCategory = category;

        this.restoreCategoryContent();
    }

    restoreCategoryContent() {
        if (!this.currentCategory) return;

        // 更新侧边栏标题 - 根据选中的类别动态变化
        const titleElement = document.getElementById('disaster-sidebar-title');
        if (titleElement) {
            // 根据类别显示不同的标题
            const categoryName = this.categoryNames[this.currentCategory] || '灾害数据库';
            titleElement.innerHTML = `<i class="fa ${this.titleIcon} rhs-title-icon" style="color:${this.titleColor}"></i>${categoryName}`;
        }

        // 隐藏所有灾害分类
        const allCategories = document.querySelectorAll('.disaster-category-sidebar');
        allCategories.forEach(cat => {
            cat.style.display = 'none';
        });

        // 显示选中的灾害分类
        const selectedCategory = document.getElementById(`${this.currentCategory}-category-sidebar`);
        if (selectedCategory) {
            selectedCategory.style.display = 'block';
        }

        // 同步现有图层状态到侧边栏
        this.syncLayerStates();
    }

    hideSidebar() {
        if (this.sidebar) {
            this.sidebar.classList.remove('active');
            if (this.mask) this.mask.classList.remove('active');
            this.isOpen = false;
            // 注意：不再清除currentCategory，保留类别状态
        }
    }

    syncLayerStates() {
        // 同步现有图层勾选状态到侧边栏 - 支持所有灾害类型
        document.querySelectorAll('.disaster-layer-checkbox-sidebar').forEach(checkbox => {
            const id = checkbox.id.replace('sidebar-layer-', '').replace(/-/g, '_');
            const manager = window.disasterLayerManager;
            checkbox.checked = !!manager.layers[id] || manager.pending.has(id);
        });
    }

    handleSidebarLayerToggle(checkbox) {
        const layerId = checkbox.id.replace('sidebar-layer-', '').replace(/-/g, '_');

        if (checkbox.checked) {
            // 芯片显示加载转圈，请求完成后移除
            const item = checkbox.closest('.disaster-layer-item-sidebar');
            if (item) item.classList.add('loading');
            Promise.resolve(window.disasterLayerManager.loadLayer(layerId)).finally(() => {
                const manager = window.disasterLayerManager;
                if (manager.pending.has(layerId)) return;
                checkbox.checked = !!manager.layers[layerId];
                if (item) item.classList.remove('loading');
            });
        } else {
            window.disasterLayerManager.removeLayer(layerId);
        }
    }
}

// 初始化灾害图层管理器
window.disasterLayerManager = new DisasterLayerManager();

// 初始化灾害侧边栏管理器
window.disasterSidebarManager = new DisasterSidebarManager();

// 右侧栏每行图层前渲染图例符号（2026-12-10）。
// 数据源是文件顶部的 LAYER_STYLE，与地图样式同源：改颜色/形状只改那张表，
// 图例自动跟随，不会出现「图上一个色、图例另一个色」。
// 注意 id 命名：sidebar-layer-glacial-lake-floods → glacial_lake_floods。
function renderSidebarLegend() {
    document.querySelectorAll('.disaster-layer-checkbox-sidebar').forEach(cb => {
        const layerId = cb.id.replace('sidebar-layer-', '').replace(/-/g, '_');
        const entry = LAYER_STYLE[layerId];
        if (!entry) return;
        const label = cb.parentElement && cb.parentElement.querySelector('.disaster-layer-label-sidebar');
        if (!label || label.querySelector('.dl-shape')) return;

        const mark = document.createElement('span');
        mark.className = `dl-shape dl-${entry.shape}`;
        mark.style.setProperty('--dl-color', entry.color);
        if (entry.hatch) mark.classList.add('dl-hatch');
        mark.setAttribute('aria-hidden', 'true');
        label.insertBefore(mark, label.firstChild);
    });
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', renderSidebarLegend);
} else {
    renderSidebarLegend();
}

// 查询页面专用功能
document.addEventListener('DOMContentLoaded', function() {
    // 检查是否为查询页面
    if (!window.location.pathname.endsWith('query.html')) {
        return;
    }

    // 初始化折叠面板
    const categoryHeaders = document.querySelectorAll('.category-header');
    categoryHeaders.forEach(header => {
        header.addEventListener('click', function() {
            const category = this.parentElement;
            const content = category.querySelector('.category-content');
            const icon = this.querySelector('.toggle-icon');
            
            if (content.classList.contains('expanded')) {
                content.classList.remove('expanded');
                icon.classList.remove('fa-chevron-up');
                icon.classList.add('fa-chevron-down');
            } else {
                content.classList.add('expanded');
                icon.classList.remove('fa-chevron-down');
                icon.classList.add('fa-chevron-up');
            }
        });
    });
});

