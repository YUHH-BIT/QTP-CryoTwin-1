import * as THREE from './lib/three.module.js?v=20261114z';
import { OrbitControls } from './lib/OrbitControls.js?v=20261114z';
// 程序化建模骨架：spec → 可编辑 THREE.Group + 材质色板 + 着色器画岸边/立面
import { material, assertAnchors, diagnose, attachBank, buildDistanceField } from './proc.js?v=20261114z';
// 洪水演进实景层：④ GPU 高度场 + 亚网格连续曲面 + 碎冰 / 飞溅粒子（④②⑤①⑥）
import { FloodSystem, FLOOD_CONSTANTS } from './flood.js?v=20261127b';

/* ==========================================================================
   吉隆「8·26」冰岩崩—泥石流灾害链 · 实景三维数字孪生推演（演示级）

   三维底座不再程序化示意，而是复用项目已有的真实地理数据：
     - DEM   : data/height.bin         1001×1001 Int16，AWS Terrarium / SRTM 派生
     - 影像  : data/texture.jpg        8192×4617，Esri World Imagery 离线切片
     - 晕渲  : data/texture_hillshade.jpg
     - 沟道  : data/channel.json       DEM 最小代价路径，22 km、5197 m → 1789 m
     - 场    : data/arrival.bin / depth.bin  512×289 到达时间 / 最大流深
     - 建筑  : data/osm_buildings.geojson    OSM 实测轮廓，按轮廓挤出
   论文数值（表 2 / 表 4 / §3.2 八阶段）只用于 KPI、时间轴与剧本。
   flood.js 的 GPU 高度场只解「表面波动与泡沫」（线性化浅水波方程），
   宏观淹没范围 / 到达时间来自上述真实场数据、水位包络来自论文表 4，
   不求解二维水动力、不产出任何流量 / 流速 / 到达时间的预测数字。
   论文：刘昌军等，水利学报，网络首发 2026-09-18，doi:10.3724/j.slxb.20260653
   ========================================================================== */

/* ------------------------------ 论文数据 ------------------------------ */

// 表 2：基准工况（1.8 亿 m³）关键控制断面模拟结果
const SECTIONS = [
  { name: '错坚河',   path: 0.18, q: 52.60, depth: 67.97, v: 42.68, vmax: 71.50 },
  { name: '色琼',     path: 0.72, q: 31.35, depth: 61.72, v: 34.39, vmax: 51.00 },
  { name: '吉隆口岸', path: 1.00, q: 18.83, depth: 47.50, v: 25.13, vmax: 33.19 },
];

// 表 4：不同物源规模下吉隆口岸模拟结果（到达时间换算为秒）
const SCENARIOS = [
  { v: 0.10, arrival: 33 * 60 + 45, depth: 15.02, vmax: 6.95,  q: 0.31 },
  { v: 0.20, arrival: 21 * 60 + 55, depth: 21.61, vmax: 11.85, q: 1.03 },
  { v: 0.40, arrival: 15 * 60 + 25, depth: 23.73, vmax: 15.85, q: 2.68 },
  { v: 0.60, arrival: 12 * 60 + 50, depth: 25.71, vmax: 20.04, q: 4.54 },
  { v: 0.90, arrival: 10 * 60 + 45, depth: 30.59, vmax: 24.76, q: 7.57 },
  { v: 1.30, arrival:  9 * 60 + 25, depth: 40.18, vmax: 29.11, q: 12.17 },
  { v: 1.60, arrival:  8 * 60 + 45, depth: 43.09, vmax: 31.76, q: 16.03 },
  { v: 1.80, arrival:  8 * 60 + 25, depth: 47.50, vmax: 33.19, q: 18.83 },
];
const BASE_TOTAL = SCENARIOS[SCENARIOS.length - 1].arrival; // 505 s

/* 情景滑块与两张响应曲线图的横轴范围（2026-11-15 用户指出）：
   默认案例的物源规模改成 1.20 亿之后，滑块进度条的全长与图的横轴却还留到 1.80,
   看上去像「只改了数字没改范围」。这里统一收到 0.10~1.20：
   滑块手柄落在最右端、两张图的曲线也画到右端，横轴端点标 0.1 / 1.2。
   SCENARIOS 仍保留论文表 4 的 8 组工况（含 1.30 / 1.60 / 1.80），只是 UI 不再展示这一段。 */
const VOL_UI_MIN = 0.10, VOL_UI_MAX = 1.20;

// 节点沿真实沟道按弧长比例定位（0 = 源区，1 = 吉隆口岸）
const NODES = [
  { id: 'source',     name: '冰岩崩源区',       sub: '错坚河上游 · 约 5150 m',        t: 0.00, kind: 'source' },
  { id: 'crater',     name: '撞击破碎区',       sub: '短距离骤降约 1400 m',           t: 0.08, kind: 'process' },
  { id: 'cuojian',    name: '错坚河断面',       sub: '平均坡降 30.56%',               t: 0.18, kind: 'section' },
  { id: 'confluence', name: '汇入口急弯',       sub: '错坚河 → 普热普强藏布',         t: 0.36, kind: 'process' },
  { id: 'barrier',    name: '普热普强堰塞湖',   sub: '坝高约 60 m · 库容 220 万 m³',  t: 0.60, kind: 'lake' },
  { id: 'seqiong',    name: '色琼断面',         sub: '10:55 前缘到达',                t: 0.72, kind: 'section' },
  { id: 'donglin',    name: '东林藏布',         sub: '下游坡降 6.08%',                t: 0.86, kind: 'process' },
  { id: 'port',       name: '吉隆口岸',         sub: '约 1800 m · 待抵达',            t: 1.00, kind: 'port' },
];

// 论文 §3.2 的 8 阶段动力演化链；r 为总历时比例（10:55 到色琼 ≈ 180/505 ≈ 0.356）
const STAGES = [
  { r: 0.000, name: '高位冰岩体失稳',           desc: '约 5150 m 高位冰岩体整体失稳，初始物源约 1.8 亿 m³，面积约 400 万 m²、厚约 45 m。', lvl: 'crit', node: 'source' },
  { r: 0.050, name: '高速坠落与撞击破碎',       desc: '数百米水平距离内骤降约 1400 m 至约 3750 m，强烈撞击形成冲击坑，冰岩体解体破碎。', lvl: 'crit', node: 'crater' },
  { r: 0.120, name: '冰水释放及冰川岩屑流形成', desc: '冰内、冰下储水释放，冰体破碎消融，液相比例上升，转化为高流动性冰川岩屑流。', lvl: 'warn', node: 'cuojian' },
  { r: 0.220, name: '沟道侵蚀裹挟和沿程增容',   desc: '沿错坚河高速下泄，持续铲刮沟床与岸坡，冰碛物、块石与浅层滑坡物质不断卷入。', lvl: 'warn', node: 'confluence' },
  { r: 0.300, name: '局部堵蓄与集中释放',       desc: '急弯与收缩段粗颗粒短时停滞堆积，形成普热普强堰塞水体；蓄积物质随后集中释放。', lvl: 'warn', node: 'barrier' },
  { r: 0.356, name: '多源水体补给及冰体消融',   desc: '10:55 前缘到达色琼控制断面；河道水、支沟汇水与融水持续加入，峰值流量约 31.35 万 m³/s。', lvl: 'crit', node: 'seqiong' },
  { r: 0.700, name: '高流动性碎屑流转泥石流',   desc: '东林藏布河谷展宽，水沙充分混合，粗颗粒沉积、细颗粒与水体继续向下游集中输出。', lvl: 'warn', node: 'donglin' },
  { r: 1.000, name: '冲击吉隆口岸',             desc: '约 11:00 到达吉隆口岸；洪峰约 18.83 万 m³/s，平均流深约 47.5 m，最大流速约 33.19 m/s。', lvl: 'crit', node: 'port' },
];

/* 图层按「看见什么」分三组，而不是按代码里的开关顺序摊平。
   `alias` 把同源的第二个状态位挂在同一个开关上：本地沙盘的实景洪水水面与
   旧「示意流深场」用的是同一份 arrival/depth 场（同时开会叠两层水），
   故合并成一项「洪水淹没场」；三维地球侧该位仍是泥流帧场开关。 */
// 「灾害体推进」默认关：它是 22 km 全景用的橙色相态示意带（C 层视觉合成），
// 近景下半透明盖住真实泥流与碎冰，观感干扰大；需要时由左侧图层卡手动勾选。
const LAYERS = [
  { id: 'imagery',   label: '卫星影像',   on: true,  group: '底图与地形' },
  { id: 'contour',   label: '等高线',     on: false, group: '底图与地形' },

  { id: 'hazard',    label: '灾害体推进', on: false, group: '灾害与水体' },
  { id: 'channel',   label: '演进沟道',   on: true,  group: '灾害与水体' },
  { id: 'flood',     label: '洪水淹没场', on: true,  group: '灾害与水体', alias: ['field'] },
  // 「图7 淹没范围」= 直接把论文图 7 勾出的包络贴在地形上（范围图层，与时间无关），
  // 动态水面只画「此刻有水」的地方，这一层画「最终铺到哪里」，两者互补不重复。
  { id: 'extent',    label: '淹没范围',     on: true, group: '灾害与水体' },
  { id: 'debris',    label: '碎冰 / 冰碛物', on: true, group: '灾害与水体' },
  { id: 'spray',     label: '浪花 / 扬尘', on: true, group: '灾害与水体' },
  { id: 'lake',      label: '堰塞水体',   on: true,  group: '灾害与水体' },

  { id: 'bank',      label: '岸边细节',   on: true,  group: '场景与标注' },
  { id: 'glacier',   label: '冰川源区',   on: true,  group: '场景与标注' },
  { id: 'nodes',     label: '节点标记',   on: true,  group: '场景与标注' },
  { id: 'labels',    label: '地名标签',   on: true,  group: '场景与标注' },
];

// 默认 1.5×（2026-11-14 用户「速度再稍快一点」）：只改演示播放倍率，
// 论文 505 s 的仿真总时长与所有 KPI 口径不变。1.5 纳入选项，倍速按钮高亮才不会错位。
// 2026-11-15 用户「这是洪水啊，全面提速」：14 → 18 场秒/秒（默认 1.5× 下约 27 场秒/秒），
// 1.2 亿工况 585 s 全程从约 37 s 收到约 22 s。仍然只动播放倍率，不动论文时间口径。
const SPEEDS = [1, 1.5, 2, 4, 8];
const SIM_SECONDS_PER_REAL_SECOND = 18;

/* 视觉节奏补偿（2026-11-17 用户：「错坚河、色琼、吉隆口岸的速度不相同，我知道这是对的，
   但视觉上后面两段太慢，视觉上不可行，你只要慢一点点就可以了」）。
   问题在**数据**，不在播放倍率 —— 沿沟道中轴把 arrival.bin 的到达时间抽出来实测：
     ratio 0.05~0.30：每 0.05 推进 2.0~2.2 km（视觉 1.77~1.86 km/墙钟秒）
     ratio 0.35~0.95：每 0.05 只推进 0.42~0.73 km（视觉 0.39~0.51 km/墙钟秒）
   后段只有前段的 27%，看上去像水爬到色琼之后就"不走"了。
   物理上不该改：论文锚点是 180 s 到色琼(15 km)、505 s 到口岸，后 7 km 天然占 56% 时长；
   硬把后段 T 拉直就等于改论文数据。
   所以这里只补偿**播放节奏**（t 的推进速率随 ratio 放大）：水面、时钟、前锋球、
   冲击判据全部读同一条 t 轴，彼此仍然严格对应，KPI 与口径一个字不动 ——
   只是"墙上时间 → 仿真时刻"的斜率在后段变陡。
   表的来源：PACE[i] = 0.90 × 前段平均推进 / 第 i 段推进（i = ratio×40，0.025 一档共 41 档），
   只加速不减速，再对 pace 做 3 点平滑，上限 6.0；0~0.26 保持 1.0（源区起步本来就该慢），
   0.26~0.32 用 smoothstep 接入。0.90 就是用户要的"只慢一点点"（后段保持前段的九成）。
   效果：后段视觉速度 0.51 → 1.53~1.69 km/s，为前段 1.82 的 84~93%；
   1.2 亿工况全程 22.7 s → 11.8 s（前段节奏不变，省下来的全在磨叽的后两段）。
   末段 0.9~1.0 只有 1.18（65%）是刻意的：那里水已经铺进口岸扇区、冲击正要发生，
   留一点"到站"的顿挫；再往后 T 场已饱和（水头不再前进），pace 拉到 5.5 只是把
   空转的时钟快进掉，不产生位移。
   场数据 / 默认工况变了要重算：node scripts/_pacegen.mjs 0.90 6.0。 */
const PACE_TABLE = [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1.16, 1.99, 2.71, 3.25, 3.24, 3.34, 3.33,
                    3.24, 3.13, 3.25, 3.68, 3.91, 3.89, 3.69, 3.58, 3.4, 3.1, 3.09, 3.41, 3.72, 3.58,
                    3.35, 3.22, 3.26, 3.05, 3.4, 4.35, 5.51];
function paceAt(ratio) {
  const n = PACE_TABLE.length - 1;
  const x = clamp(ratio, 0, 1) * n;
  const i = Math.floor(x);
  return i >= n ? PACE_TABLE[n] : lerp(PACE_TABLE[i], PACE_TABLE[i + 1], x - i);
}

/* ------------------------------ 工具函数 ------------------------------ */
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const lerp = (a, b, t) => a + (b - a) * t;
const smooth = t => t * t * (3 - 2 * t);
const $ = id => document.getElementById(id);

function fmtClock(sec) {
  const total = 10 * 3600 + 52 * 60 + Math.floor(sec);
  const h = Math.floor(total / 3600) % 24;
  const m = Math.floor(total / 60) % 60;
  const s = total % 60;
  return [h, m, s].map(n => String(n).padStart(2, '0')).join(':');
}
function fmtDur(sec) {
  const m = Math.floor(sec / 60), s = Math.round(sec % 60);
  return `${m} min ${String(s).padStart(2, '0')} s`;
}
function interpScenario(vol) {
  const v = clamp(vol, SCENARIOS[0].v, SCENARIOS[SCENARIOS.length - 1].v);
  let a = SCENARIOS[0], b = SCENARIOS[SCENARIOS.length - 1];
  for (let i = 0; i < SCENARIOS.length - 1; i++) {
    if (v >= SCENARIOS[i].v && v <= SCENARIOS[i + 1].v) {
      a = SCENARIOS[i]; b = SCENARIOS[i + 1]; break;
    }
  }
  const k = b.v === a.v ? 0 : (v - a.v) / (b.v - a.v);
  return {
    v,
    arrival: lerp(a.arrival, b.arrival, k),
    depth: lerp(a.depth, b.depth, k),
    vmax: lerp(a.vmax, b.vmax, k),
    q: lerp(a.q, b.q, k),
  };
}
// 前缘位置：t=0 源区；基准工况 180 s 到色琼(path .72)；总历时到口岸(path 1.0)
// 2026-11-14：优先用洪水层换算出的前锋比例（与水面湿边、跟拍机位同一口径）。
// 原来这条是按「180 s → 0.72、505 s → 1.0」手标的两段折线，和场里的实际湿边
// 差 1.2~1.6 km（时间口径 470/505 + 裁剪后里程基准 1610 m 两处都没换算），
// 观感就是「球跑到水前面去了」。洪水层没建好时仍回退到这条折线。
function frontPath(ratio) {
  if (flood && flood.frontPathAt) return flood.frontPathAt(ratio);
  const rSeq = 180 / BASE_TOTAL;
  const r = clamp(ratio, 0, 1);
  return r <= rSeq ? 0.72 * (r / rSeq) : 0.72 + 0.28 * ((r - rSeq) / (1 - rSeq));
}
/* 橙色前锋球的位置（2026-11-15 重做）。
   旧实现的致命问题：球从 f.frontS 起步 —— 那是用**论文剖面**（model.json profile）
   反查出来的里程；而水面是**到达时间场**（arrival.bin）逐像素画的。两套数据在峡谷段
   差得很远，实测（tField 对应 ratio=0.3 / 0.6 / 0.9）：
     frontS = 3.9 / 10.4 / 17.9 km，而场里真正有水的下游端点是 11.4 / 16.0 / 20.4 km，
     差 7.4 / 5.6 / 2.4 km。
   也就是说球不是「慢半拍」，而是停在泥石流后方几公里处：球在水的下游端上游几公里，
   画面里自然追不上。根因不是阈值（旧代码调过 0.005 / 0.12 两个值），是**取错了数据源**。
   现在直接在渲染用的同一个场上、沿居中中轴线从下游往回找湿边的下游端点，
   球与水面天生同源，不再需要两套数据互相换算。
   阈值 1.0 场景单位对齐水面着色器的 wet = smoothstep(0.0, 1.1, h)：
   水一显形就是前锋，不做「深到看得见」的额外打折（那会让球又退回水里）。
   只增不减 + 时间轴回拨时重置，保证球不抖、不倒退。 */
let markerS = -1, markerRatio = -1, markerT = NaN;
let uiFrontM = 0;                 // 面板「累计传播」用的里程（= markerS），0 表示未就绪
const FRONT_H_VIS = 1.0;          // 与 WATER_VERT 的 wet 起亮阈值同口径
/* 沿中轴线取「连续水体的下游端」。粗扫 150 m、再 30 m 精修；
   必须连续 —— 口岸扇区那片水与主水体之间实测隔着 1 km 干沟（tField=423 时
   19.4~20.2 km 全干、20.3 km 又有 60 单位深水），取「最下游湿点」会让球
   提前跳到口岸。所以连续 900 m 没有湿点就判定前锋到头，球跟着主水体走。
   起点从上一次前锋回退 2 km 开始 —— 前锋只前进，不必每帧从 0 扫起。 */
const FRONT_STEP = 150, FRONT_GAP = 900;
function fieldFrontS(f, L) {
  const cs = v => Math.max(0, Math.min(L, v));
  const wet = s => {
    const c = cenAt(cs(s)), n = cenAt(cs(s + 80));
    const dx = n.x - c.x, dz = n.z - c.z, d = Math.hypot(dx, dz) || 1;
    const nx = -dz / d, nz = dx / d;
    if (f.waterY(c.x, c.z, f.tField).h >= FRONT_H_VIS) return true;
    // 弯道 / 辫状段中轴线可能落在干坡上，横向 ±150 m 兜一层
    for (const o of [-150, 150]) {
      if (f.waterY(c.x + nx * o, c.z + nz * o, f.tField).h >= FRONT_H_VIS) return true;
    }
    return false;
  };
  const scan = from => {
    let last = -1, dry = 0;
    for (let s = from; s <= L; s += FRONT_STEP) {
      if (wet(s)) { last = s; dry = 0; }
      else if ((dry += FRONT_STEP) > FRONT_GAP) break;
    }
    return last;
  };
  const start = markerS > 0 ? cs(markerS - 2000) : 0;
  let hit = scan(start);
  if (hit < 0 && start > 0) hit = scan(0);   // 拖时间轴回拨后起点可能已在干区
  if (hit < 0) return 0;                     // 场里一滴水都没有（t=0 / 洪水层关闭）
  let best = hit;
  const end = cs(hit + FRONT_STEP);
  for (let s = hit + 30; s <= end; s += 30) if (wet(s)) best = s;
  return cs(best);
}
function visibleFrontS(f, ratio, L) {
  const cs = v => Math.max(0, Math.min(L, v));
  if (ratio < markerRatio - 0.01) { markerS = -1; markerT = NaN; }  // 拖时间轴往回，允许球退回
  markerRatio = ratio;
  // 湿边只随 tField 变：暂停 / 自动旋转时不必每帧重扫沟道
  if (markerS < 0 || !(Math.abs((f.tField || 0) - markerT) < 0.25)) {
    const found = fieldFrontS(f, L);
    markerT = f.tField || 0;
    markerS = markerS < 0 ? found : Math.max(markerS, found);
  }
  return cs(markerS);
}
function stageIndexAt(ratio) {
  let idx = 0;
  for (let i = 0; i < STAGES.length; i++) if (ratio >= STAGES[i].r - 1e-6) idx = i;
  return idx;
}
function sectionAt(path) {
  if (path < 0.45) return null;
  if (path < 0.86) return SECTIONS[1];
  return SECTIONS[2];
}
// 所有面板数字的唯一来源，避免多处各自写死导致对不上账
function computeFrame(t, vol) {
  const s = interpScenario(vol);
  const total = s.arrival;
  const ratio = clamp(t / total, 0, 1);
  const path = frontPath(ratio);
  const lenM = channel ? channel.lengthM : 22000;
  let elev = 5150 - 3350 * path;
  if (channel && heights) {
    const c = chanAt(path * lenM);
    elev = trueHeight(c.lon, c.lat);           // 真实 DEM 采样，不再用示意剖面
  }
  return {
    s, total, ratio, path,
    clock: fmtClock(t),
    dist: lenM / 1000 * path,                  // km，沿 22 km 实测沟道
    elev,
    stageIdx: stageIndexAt(ratio),
    section: sectionAt(path),
    remain: Math.max(0, total - t),
  };
}

/* ------------------------------ 真实地理数据 ------------------------------ */
const DATA = './data/';
const EXAG = 1.3;                 // 垂直夸张，与项目既有三维页一致
const KZ = 110574;                // 每纬度米
const GRID = 321;                 // 显示网格：从 1001 原始 DEM 双线性降采样
const FIELD_GX = 256, FIELD_GY = 145;  // 流深场显示网格（纹理仍是 512×289 原精度）
const FIELD_T_SCALE = 390;        // 到场时间场按 390 s 口径生成，演示时间轴按总历时等比映射

let meta, heights, field, channel, model, osm, texSat, texHill, texWaterN0, texWaterN1;
let P, chanPts = [], chanS = [], dispH = null;

async function getJSON(name) {
  const r = await fetch(DATA + name, { cache: 'no-store' });
  if (!r.ok) throw new Error(`${name} 读取失败（HTTP ${r.status}）`);
  return r.json();
}
async function getBuf(name) {
  const r = await fetch(DATA + name, { cache: 'no-store' });
  if (!r.ok) throw new Error(`${name} 读取失败（HTTP ${r.status}）`);
  return r.arrayBuffer();
}
function loadTexture(name) {
  return new Promise((res, rej) => new THREE.TextureLoader().load(DATA + name, t => {
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = 4;
    res(t);
  }, undefined, () => rej(new Error('贴图加载失败：' + name))));
}
/* three.js r160 官方水面法线贴图（Valve Portal 2 Flow 法用两张）。
   法线贴图是数据纹理，绝不能按 sRGB 解码；缺失时返回 null，水面自动回退到
   程序化波纹，保证页面不会因为少两个素材就整体崩掉。 */
function loadNormalTexture(name) {
  return new Promise(res => new THREE.TextureLoader().load('./lib/water/' + name, t => {
    t.colorSpace = THREE.NoColorSpace;
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.anisotropy = 8;
    t.minFilter = THREE.LinearMipmapLinearFilter;
    t.magFilter = THREE.LinearFilter;
    res(t);
  }, undefined, () => { console.warn('水法线贴图缺失，回退程序化波纹：' + name); res(null); }));
}
async function loadAssets() {
  const [m, hBuf, ch, md, fd, ob, ts, th, wn0, wn1] = await Promise.all([
    getJSON('meta.json'), getBuf('height.bin'),
    getJSON('channel.json'), getJSON('model.json'), getJSON('field.json'),
    getJSON('osm_buildings.geojson'),
    loadTexture('texture.jpg'), loadTexture('texture_hillshade.jpg'),
    loadNormalTexture('Water_1_M_Normal.jpg'),
    loadNormalTexture('Water_2_M_Normal.jpg'),
  ]);
  meta = m;
  heights = new Int16Array(hBuf);
  const n = meta.meshSize + 1;
  if (heights.length !== n * n) throw new Error('高度场长度不符：' + heights.length);
  channel = ch; model = md; field = fd; osm = ob;
  texSat = ts; texHill = th;
  texWaterN0 = wn0; texWaterN1 = wn1;
  P = makeProjector();
  buildDisplayHeight();
  buildChannelIndex();
}
function makeProjector() {
  const b = meta.bbox, cx = (b[0] + b[2]) / 2, cy = (b[1] + b[3]) / 2;
  const kx = 111320 * Math.cos(cy * Math.PI / 180);
  return {
    cx, cy, kx,
    x: lon => (lon - cx) * kx,
    z: lat => -(lat - cy) * KZ,
    lon: x => cx + x / kx,
    lat: z => cy - z / KZ,
  };
}
// 双线性采样原始 1001 格 DEM，返回「相对 minHeight 的增量」
function demAt(lon, lat) {
  const b = meta.bbox, n = meta.meshSize, N = n + 1;
  const fx = (lon - b[0]) / (b[2] - b[0]) * n;
  const fy = (b[3] - lat) / (b[3] - b[1]) * n;
  const c = clamp(Math.floor(fx), 0, n - 1), r = clamp(Math.floor(fy), 0, n - 1);
  const tx = clamp(fx - c, 0, 1), ty = clamp(fy - r, 0, 1);
  const h00 = heights[r * N + c], h10 = heights[r * N + c + 1];
  const h01 = heights[(r + 1) * N + c], h11 = heights[(r + 1) * N + c + 1];
  return (h00 * (1 - tx) + h10 * tx) * (1 - ty) + (h01 * (1 - tx) + h11 * tx) * ty;
}
const trueHeight = (lon, lat) => meta.minHeight + demAt(lon, lat);   // 绝对高程 m（KPI 用）
const sceneY = (lon, lat) => demAt(lon, lat) * EXAG;                  // 原始 1001 格 DEM 的 y
const xOf = lon => P.x(lon), zOf = lat => P.z(lat);

// 地形显示网格是 321 格降采样，陡谷里它比原始 DEM 谷底高出数百米。
// 沟道 / 灾害体 / 建筑等贴地要素必须采样「显示网格高度」才能与地形严格共面，
// 否则会被埋进山体（这也是高度图精度取舍里最容易踩的一坑）。
function buildDisplayHeight() {
  dispH = new Float32Array(GRID * GRID);
  for (let r = 0; r < GRID; r++) for (let c = 0; c < GRID; c++) {
    const lon = meta.bbox[0] + (meta.bbox[2] - meta.bbox[0]) * c / (GRID - 1);
    const lat = meta.bbox[3] - (meta.bbox[3] - meta.bbox[1]) * r / (GRID - 1);
    dispH[r * GRID + c] = sceneY(lon, lat);
  }
}
function displayY(x, z) {
  const sx = meta.sizeMeters.x, sz = meta.sizeMeters.z;
  const fx = (x + sx / 2) / sx * (GRID - 1);
  const fy = (z + sz / 2) / sz * (GRID - 1);
  const c = clamp(Math.floor(fx), 0, GRID - 2), r = clamp(Math.floor(fy), 0, GRID - 2);
  const tx = clamp(fx - c, 0, 1), ty = clamp(fy - r, 0, 1);
  const h00 = dispH[r * GRID + c], h10 = dispH[r * GRID + c + 1];
  const h01 = dispH[(r + 1) * GRID + c], h11 = dispH[(r + 1) * GRID + c + 1];
  return (h00 * (1 - tx) + h10 * tx) * (1 - ty) + (h01 * (1 - tx) + h11 * tx) * ty;
}

/* 地形网格每个 quad 被切成 (a,cc,b) 与 (a,d,cc) 两个三角形，
   渲染出来是分片线性，不是双线性。水面网格若用 displayY 的双线性值，
   浅水区会与地形互相穿插，出现三角形网格状的 z-fighting「编织纹」。
   这里按同一条对角线做分片线性采样，保证两层严格共面。 */
function terrainTriY(x, z) {
  const sx = meta.sizeMeters.x, sz = meta.sizeMeters.z;
  const fx = (x + sx / 2) / sx * (GRID - 1);
  const fy = (z + sz / 2) / sz * (GRID - 1);
  const c = clamp(Math.floor(fx), 0, GRID - 2), r = clamp(Math.floor(fy), 0, GRID - 2);
  const tx = clamp(fx - c, 0, 1), ty = clamp(fy - r, 0, 1);
  const h00 = dispH[r * GRID + c], h10 = dispH[r * GRID + c + 1];
  const h01 = dispH[(r + 1) * GRID + c], h11 = dispH[(r + 1) * GRID + c + 1];
  return ty <= tx ? h00 + tx * (h10 - h00) + ty * (h11 - h10)
                  : h00 + ty * (h01 - h00) + tx * (h11 - h01);
}

function buildChannelIndex() {
  chanPts = channel.points.map(p => ({
    lon: p[0], lat: p[1], x: xOf(p[0]), z: zOf(p[1]),
    y: displayY(xOf(p[0]), zOf(p[1])),
  }));
  chanS = channel.points.map(p => p[3]);
}
function chanAt(s) {
  const n = chanS.length;
  if (s <= chanS[0]) return { ...chanPts[0] };
  if (s >= chanS[n - 1]) return { ...chanPts[n - 1] };
  let lo = 0, hi = n - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (chanS[m] <= s) lo = m; else hi = m; }
  const k = (s - chanS[lo]) / Math.max(chanS[hi] - chanS[lo], 1e-6);
  const a = chanPts[lo], b = chanPts[hi];
  return {
    lon: lerp(a.lon, b.lon, k), lat: lerp(a.lat, b.lat, k),
    x: lerp(a.x, b.x, k), z: lerp(a.z, b.z, k), y: lerp(a.y, b.y, k),
  };
}

// 演进沟道点列（由 buildHazardCenter 生成），供画线 / 前锋球 / 节点 / 机位共用。
// `?center=0` 时不生成，所有消费方自动退回原始 chanPts。
const HAZ_CEN = { on: false, s: null, x: null, y: null, z: null, half: null };
let cenPts = [];

/* ================= 演进沟道 = 一条顺滑的线（2026-11-14 重做）=================
   之前按「断面形心」逐点沿法向加偏移：急弯处法向翻转、爬升限幅又逐点独立收缩，
   相邻两点偏移能差几百米 —— 实测 16 组自交、34 处 180° 掉头、最大跳点 772 m，
   看起来就是缠绕打结，前锋沿线推进也会来回绕。
   原沟道本身自交 0、无折返（最大转角 97.8°），所以现在不做任何横向偏移：
   按里程均匀重采样 → 滑动平均 → 端点渐变 → 再顺一遍，得到一条从头到尾
   单调前进的线。实测转角 p90 < 10°、最大步长 < 100 m。 */
function buildHazardCenter() {
  const qC = new URLSearchParams(location.search);
  // 旧名 ?center=0 保留兼容：居中逻辑已删，这个开关现在只控制「是否生成平滑沟道线」
  if (qC.get('smooth') === '0' || qC.get('center') === '0') return;
  const L = channel.lengthM, DS = 60;
  const n = Math.floor(L / DS) + 1;
  const S = new Float32Array(n), X = new Float32Array(n), Z = new Float32Array(n);
  for (let k = 0; k < n; k++) {
    const s = (k === n - 1) ? L : k * DS, c = chanAt(s);   // 末点精确落到口岸
    S[k] = s; X[k] = c.x; Z[k] = c.z;
  }
  const mv = (a, rad) => {
    const out = new Float32Array(a.length);
    for (let k = 0; k < a.length; k++) {
      let sum = 0, m = 0;
      for (let d = -rad; d <= rad; d++) {
        sum += a[clamp(k + d, 0, a.length - 1)]; m++;
      }
      out[k] = sum / m;
    }
    return out;
  };
  let cx = X, cz = Z;
  for (let r = 0; r < 3; r++) { cx = mv(cx, 3); cz = mv(cz, 3); }
  // 端点渐变：把首尾硬钉回原点会让第一/最后一段突然跳几百米
  const TAPER = 10;
  for (let k = 0; k < n; k++) {
    const w = Math.min(1, k / TAPER, (n - 1 - k) / TAPER);
    cx[k] = X[k] * (1 - w) + cx[k] * w;
    cz[k] = Z[k] * (1 - w) + cz[k] * w;
  }
  // 末轮再顺一遍，抹掉残余的小折角
  for (let r = 0; r < 2; r++) { cx = mv(cx, 2); cz = mv(cz, 2); }
  const cy = new Float32Array(n);
  for (let k = 0; k < n; k++) cy[k] = displayY(cx[k], cz[k]);
  HAZ_CEN.on = true; HAZ_CEN.s = S; HAZ_CEN.half = null;
  HAZ_CEN.x = cx; HAZ_CEN.y = cy; HAZ_CEN.z = cz;
  cenPts = Array.from({ length: n }, (_, k) => ({
    lon: P.lon(cx[k]), lat: P.lat(cz[k]), x: cx[k], y: cy[k], z: cz[k],
  }));
  // 自检出口：转角与步长，防止以后又把线改回打结状态。
  // 注：__hazCenter 是历史名（CDP 验收脚本在用），现已不居中，只输出平滑线指标。
  let maxTurn = 0, maxStep = 0;
  for (let k = 1; k < n - 1; k++) {
    const ax = cx[k] - cx[k - 1], az = cz[k] - cz[k - 1];
    const bx = cx[k + 1] - cx[k], bz = cz[k + 1] - cz[k];
    const la = Math.hypot(ax, az) || 1, lb = Math.hypot(bx, bz) || 1;
    const ang = Math.acos(clamp((ax * bx + az * bz) / (la * lb), -1, 1)) * 180 / Math.PI;
    maxTurn = Math.max(maxTurn, ang); maxStep = Math.max(maxStep, la);
  }
  window.__hazCenter = () => ({
    n, maxTurn: +maxTurn.toFixed(1), maxStep: +maxStep.toFixed(0),
    centerOffset: 0,
  });
}

function cenAt(s) {
  if (!HAZ_CEN.on) return chanAt(s);
  const S = HAZ_CEN.s, n = S.length;
  const a = i => ({ x: HAZ_CEN.x[i], y: HAZ_CEN.y[i], z: HAZ_CEN.z[i] });
  if (s <= S[0]) return a(0);
  if (s >= S[n - 1]) return a(n - 1);
  let lo = 0, hi = n - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (S[m] <= s) lo = m; else hi = m; }
  const k = (s - S[lo]) / Math.max(S[hi] - S[lo], 1e-6);
  return {
    x: lerp(HAZ_CEN.x[lo], HAZ_CEN.x[hi], k),
    y: lerp(HAZ_CEN.y[lo], HAZ_CEN.y[hi], k),
    z: lerp(HAZ_CEN.z[lo], HAZ_CEN.z[hi], k),
  };
}

/* ------------------------------ 三维场景 ------------------------------ */
let renderer, scene, camera, controls;
let chartArrival = null, chartFlow = null;   // 情景卡片两张趋势图（ECharts）
let terrainMesh, terrainMat, contourMesh, skirtMesh;
let flowMesh, flowUniforms, channelLine, hazardMesh, hazardMat, hazardGlow, hazardGlowMat;
let glacierGroup, lakeMesh, impactRing, impactFill, frontMarker, nodeGroup;
let bankField = null;
let flood = null, fieldBuffers = null;   // 洪水演进实景层 + 供其复用的原始场缓冲
let cineCam = false, cineSnap = false, cineVecA = null, cineVecB = null;
/* 扑面视角（2026-12-18 用户最终口径：贴沟道平视、水墙迎面压来，替换掉高空迎面镜像）：
   机位在水头前方一小段、贴沟床平视，掉头朝上游看，随水头推进同步后退。
   与 cineCam 互斥（共用同一套 camera rig）。front 是内部 mode key，语义即「扑面」。 */
let frontCam = false, frontSnap = false;
/* 扑面冲击感：FOV 随推演进度拉宽（近处水墙撑满画面、遮天）。
   BASE_FOV 必须与相机初始化一致；任何退出路径都靠 loop 每帧把 FOV 平滑拉回该值。 */
const BASE_FOV = 46, WALL_FOV_MAX = 60;

// 着色器 uniform 全部提到外层：材质 needsUpdate 重新编译后引用仍然有效。
// 灾害带两层（本体 + 衬底）共用同一批对象，refresh 一次即可同步。
const bankUniforms = {
  uBank: { value: null }, uBankOn: { value: 1 }, uBankTime: { value: 0 },
};
const hazardShared = {
  uFront: { value: 0 }, uTime: { value: 0 },
  uGain: { value: 0 }, uWidthBoost: { value: 0 },
  uAlpha: { value: 1 },          // 近景时淡出，别把岸边细节糊住
};
let lakeKVal = 0, overlayDepth = false;
let nodeMarks = [], labelEls = [], pickables = [];
/* 口岸节点标签的状态文案（2026-11-15）：`sub` 原来写死「受冲击」，水没到就挂着
   「受冲击」，和「球到了、路线还没到」是同一类误导。改成随前锋到口岸翻转。 */
let portSubEl = null, portHitShown = false;
const raycaster = new THREE.Raycaster();
const pointer = new THREE.Vector2();
let pointerOrigin = null;
let flight = null;
let autoFly = false;
// 推演终点（2026-11-14 最终口径）：就地退出航拍、开始自动旋转，不再切到全景俯拍。
// 只有「终点那一刻恰有飞行动画在跑」才用它兜一下，等 flight 结束再开旋转
// （SwiftShader 下 950 ms 飞行动画按渲染帧推进，按墙钟估会提前开旋转、两套运镜抢相机）。
let pendingAutoRotate = false;
/* 口岸冲击（2026-11-15 用户：「没有泥石流的冲击感」）：
   前锋首次抵达口岸时触发一次 —— flood.triggerImpact() 甩出冲击波环 + 爆散浪花，
   同时给 0.45 s 的轻微机震。只在推演播放中触发；时间轴回拨到 0.9 之前自动复位，
   重播时能再砸一次。机震是**叠加在相机位置上的瞬时偏移**，不改变视线朝向、
   不接管控制，衰减到 0 即完全消失。 */
let impactFired = false;
let shakeT = 0;
const SHAKE_DUR = 0.95;   // 2026-11-15：0.45 → 0.95，冲击那一下要够长才像「震了一下」
let lastStageIdx = -1;
let avgFrame = 1 / 60, dpr = Math.min(window.devicePixelRatio || 1, 1.5);
const MAX_DPR = 1.5;
/* 0→1 的 smoothstep（app.js 里原本只有 THREE 的 smooth，没有独立的这个）。
   子弹时间与末段压近都用它做平滑过渡，避免速度 / 机位出现阶跃。 */
const smoothstep01 = t => {
  const x = clamp(t, 0, 1);
  return x * x * (3 - 2 * x);
};

const state = {
  // 默认物源规模 1.20 亿 m³（2026-11-15 用户指定，原为 1.80 = 论文基准工况）。
  // 表 4 只有 0.90 / 1.30 两个相邻工况，1.20 走线性插值：
  // 到达 585 s（9:45）、平均流深 37.78 m、最大流速 28.02 m/s、洪峰 11.02 万 m³/s。
  // 注意：8 阶段剧本与详情文案里写的仍是论文 1.8 亿基准口径数字，未随之改动。
  t: 0, playing: false, speed: 1.5, vol: 1.20,
  rotating: false,
  engine: 'three', autoCam: false,   // Cesium 视图默认 22 km 全景；点「自动运镜」才切近景跟拍
  // field 不再单独做成开关（本地已被 flood 取代），但 Cesium 侧仍用它控制泥流帧场
  // buildings 只用于同步 Cesium 视图（那边另有 glTF 示意建筑），
  // 本地沙盘已不绘制三维建筑，故不在图层卡里出现。
  layers: Object.assign({ field: true, buildings: true }, Object.fromEntries(LAYERS.map(l => [l.id, l.on]))),
};

/* -------------------- 第二视图：Cesium 三维地球 -------------------- */
// 时间映射口径：Cesium 页基准工况到达口岸为 500 s，本页表 4 基准为 505 s。
// 用「进度比例 × 505」驱动，基准工况两视图逐秒对齐；情景变化只改变演进快慢。
const CESIUM_TIME_SCALE = 505;
const CESIUM_LAYER_KEYS = ['imagery', 'channel', 'hazard', 'field',
                           'buildings', 'glacier', 'lake', 'labels'];
// 本地沙盘专有图层：切到三维地球时置灰。
// 「洪水淹没场」不在此列 —— 它已合并了三维地球侧控制泥流帧场的 field 位，
// 两个视图都有意义，所以切换后仍可勾选。
const THREE_ONLY_LAYERS = ['contour', 'nodes', 'bank',
                           'debris', 'spray', 'extent'];
const DIAG = new URLSearchParams(location.search).get('diag') === '1';
let cesiumFrame = null, cesiumRequested = false, cesiumReady = false;
let cesiumDiag = null, cesiumErr = '', lastCesiumT = -1;

const TERRAIN_CONTOUR_VERT = `
varying vec3 vPos;
void main() {
  vPos = position;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;
const TERRAIN_CONTOUR_FRAG = `
precision highp float;
uniform float uExag;
uniform float uMinH;
varying vec3 vPos;
void main() {
  float H = vPos.y / uExag + uMinH;          // 还原成真实绝对高程（米）
  float yy = H / 200.0;                       // 每 200 m 一条首曲线
  float g = abs(fract(yy - 0.5) - 0.5) / max(fwidth(yy), 1e-4);
  float line = 1.0 - smoothstep(0.35, 1.30, g);
  float y5 = H / 1000.0;                      // 每 1000 m 一条计曲线
  float g5 = abs(fract(y5 - 0.5) - 0.5) / max(fwidth(y5), 1e-4);
  float major = 1.0 - smoothstep(0.35, 1.30, g5);
  float a = line * 0.10 + major * 0.17;
  if (a < 0.004) discard;
  gl_FragColor = vec4(0.10, 0.19, 0.26, a);
}`;
const HAZARD_VERT = `
attribute float aT;
attribute float aSide;
attribute vec2 aNrm;
uniform float uWidthBoost;
varying float vT;
varying float vSide;
void main() {
  vT = aT; vSide = aSide;
  vec3 p = position;
  // 屏幕空间可读性自适应：相机拉远时沿横向法向把带子加宽，
  // 但顶点 y 仍按显示网格高度，且本体是态势叠加层（不做深度测试）。
  p.xz += aNrm * aSide * uWidthBoost;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
}`;
const HAZARD_FRAG = `
precision highp float;
uniform float uFront;
uniform float uTime;
uniform float uGain;
uniform float uAlpha;
varying float vT;
varying float vSide;
void main() {
  if (vT > uFront) discard;
  // 相态渐变；在真实卫星影像上必须高对比，否则 22 km 全景里看不见
  // 上游压在白色雪山上、中游压在绿色山坡、下游压在褐色河谷，
  // 三段都得是高饱和色才能在真实影像上分辨出来
  vec3 ice  = vec3(0.16, 0.66, 0.95);
  vec3 rock = vec3(0.99, 0.62, 0.22);
  vec3 mud  = vec3(0.64, 0.24, 0.10);
  vec3 col = vT < 0.34 ? mix(ice, rock, vT / 0.34)
                       : mix(rock, mud, (vT - 0.34) / 0.66);
  float ripple = 0.5 + 0.5 * sin(vT * 210.0 - uTime * 8.0 + vSide * 4.0);
  col *= 0.90 + 0.10 * ripple;
  col = mix(col, col * 1.08, uGain);
  col *= 1.0 - 0.32 * smoothstep(0.62, 0.98, abs(vSide));  // 暗边，影像上更立体
  // 流向箭头（④ 的做法）：沿沟道推进的 V 形亮纹，只示意方向、不代表流速
  float ph = fract(vT * 52.0 - uTime * 0.85 + abs(vSide) * 0.16);
  float chevron = smoothstep(0.40, 0.49, ph) * (1.0 - smoothstep(0.49, 0.58, ph));
  float rim = smoothstep(0.78, 0.99, abs(vSide));
  col += vec3(0.32, 0.27, 0.18) * chevron * (1.0 - rim) * 0.45;
  // 两侧亮描边，让 22 km 全景下的细带子立得住
  col = mix(col, vec3(1.0, 0.94, 0.76), rim * 0.40);
  // 前锋脉冲亮带
  float head = 1.0 - smoothstep(0.0, 0.035, uFront - vT);
  col = mix(col, vec3(1.0, 0.98, 0.88), head * (0.40 + 0.25 * sin(uTime * 5.0)));
  gl_FragColor = vec4(col, 0.98 * uAlpha);
}`;
const FIELD_VERT = `
uniform sampler2D uArrival, uDepth;
uniform float uArrScale, uDepScale, uExag, uTime;
varying float vD;
varying vec2 vUv;
void main() {
  vUv = uv;
  float T = texture2D(uArrival, uv).r * 255.0 * uArrScale;
  float D = texture2D(uDepth, uv).r * 255.0 * uDepScale;
  float dt = uTime - T;
  vD = D * smoothstep(0.0, 22.0, dt);
  vec3 p = position;
  // 流深 18 m 在 22 km 全景里几乎不可见，按显示比例放大抬升（只影响视觉，不改数值）
  p.y += vD * uExag * 6.0 + (vD > 0.02 ? 42.0 : 0.0);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
}`;
const FIELD_FRAG = `
precision highp float;
uniform float uTime;
uniform float uAlpha;
varying float vD;
varying vec2 vUv;
void main() {
  if (vD < 0.02) discard;
  vec2 q = vec2(vUv.x * 5.0, vUv.y * 24.0);
  q.y -= uTime * 0.012;
  float n = 0.5 + 0.5 * sin(q.x * 14.0 + sin(q.y * 9.0) * 3.0);
  float t = clamp(vD / 12.0, 0.0, 1.0);
  vec3 shallow = vec3(0.78, 0.55, 0.30);
  vec3 deep    = vec3(0.42, 0.20, 0.09);
  vec3 mud = mix(shallow, deep, t);
  mud = mix(mud, vec3(0.98, 0.90, 0.76), smoothstep(0.76, 0.99, n) * 0.48);
  float a = clamp(0.52 + t * 0.42, 0.52, 0.94);
  gl_FragColor = vec4(mud, a * uAlpha);
}`;

// 由「显示网格数 + 顶点抬升」生成贴合真实 DEM 的网格几何
function terrainGeometry(gx, gy, lift) {
  const sx = meta.sizeMeters.x, sz = meta.sizeMeters.z;
  const pos = new Float32Array(gx * gy * 3), uv = new Float32Array(gx * gy * 2);
  for (let r = 0; r < gy; r++) for (let c = 0; c < gx; c++) {
    const i = r * gx + c;
    const lon = meta.bbox[0] + (meta.bbox[2] - meta.bbox[0]) * c / (gx - 1);
    const lat = meta.bbox[3] - (meta.bbox[3] - meta.bbox[1]) * r / (gy - 1);
    pos[3 * i] = -sx / 2 + sx * c / (gx - 1);
    pos[3 * i + 1] = sceneY(lon, lat) + lift;
    pos[3 * i + 2] = -sz / 2 + sz * r / (gy - 1);
    uv[2 * i] = c / (gx - 1);
    uv[2 * i + 1] = 1 - r / (gy - 1);       // 图像第一行 = 北
  }
  const idx = new Uint32Array((gx - 1) * (gy - 1) * 6);
  let k = 0;
  for (let r = 0; r < gy - 1; r++) for (let c = 0; c < gx - 1; c++) {
    const a = r * gx + c, b = a + 1, cc = a + gx + 1, d = a + gx;
    idx[k++] = a; idx[k++] = cc; idx[k++] = b;
    idx[k++] = a; idx[k++] = d; idx[k++] = cc;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  g.setIndex(new THREE.BufferAttribute(idx, 1));
  g.computeVertexNormals();
  g.computeBoundingSphere();
  return g;
}

function initScene() {
  const canvas = $('scene');
  // 透明画布 + CSS 天空渐变：比纯色背景更像真实三维场景
  renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
  renderer.setPixelRatio(dpr);
  renderer.setSize(canvas.clientWidth, canvas.clientHeight, false);
  renderer.setClearColor(0x000000, 0);
  renderer.outputColorSpace = THREE.SRGBColorSpace;

  scene = new THREE.Scene();

  camera = new THREE.PerspectiveCamera(BASE_FOV, canvas.clientWidth / canvas.clientHeight, 20, 300000);
  camera.position.set(-8200, 15000, 16500);

  controls = new OrbitControls(camera, canvas);
  controls.target.set(0, 2200, 0);
  controls.enableDamping = true;
  controls.dampingFactor = 0.075;
  controls.minDistance = 180;      // 原来 420 太远，贴不近建筑与碎冰
  controls.maxDistance = 72000;
  controls.maxPolarAngle = Math.PI * 0.492;
  // autoRotateSpeed 只在「update(deltaTime)」下才是真正的 秒/圈（2 → 30 s/圈）。
  // 不传 dt 时 r160 退回「每帧固定角」，低帧率(SwiftShader)会慢到像没转。
  // 取 1.0 ≈ 60 秒/圈，全景沙盘稳重不晃；dt 由 loop 每帧传入。
  controls.autoRotateSpeed = 1.0;
  // 地图式交互：屏幕空间平移 + 右键 / Shift+左键平移 + 滚轮按光标位置缩放。
  // 默认 screenSpacePanning=false 时平移发生在世界 XZ 平面，斜视角下几乎拖不动。
  controls.enablePan = true;
  controls.screenSpacePanning = true;
  controls.mouseButtons = {
    LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN,
  };
  controls.update();
  // 用户手动操作一律优先于任何自动运镜（跟拍 / 飞行 / 自动推演 / 自动旋转）。
  controls.addEventListener('start', onUserTakeover);
  canvas.addEventListener('pointerdown', e => {
    onUserTakeover();
    // capture 阶段先改按键映射，OrbitControls 随后的 pointerdown 才会按平移处理
    if (e.shiftKey) controls.mouseButtons.LEFT = THREE.MOUSE.PAN;
  }, { capture: true });
  window.addEventListener('pointerup', () => {
    controls.mouseButtons.LEFT = THREE.MOUSE.ROTATE;
  });
  // 滚轮缩放自己实现（锚定光标），阻止 OrbitControls 自带的 dolly；
  // 触屏 pinch 仍走 OrbitControls 的 touch 路径，不受影响。
  canvas.addEventListener('wheel', onWheelZoom, { capture: true, passive: false });

  scene.add(new THREE.HemisphereLight(0xdcefff, 0x24261d, 1.05));
  const sun = new THREE.DirectionalLight(0xfff2dc, 1.65);
  sun.position.set(-15000, 23000, -10000);
  scene.add(sun);
  const fill = new THREE.DirectionalLight(0x9ec8ff, 0.38);
  fill.position.set(13000, 9000, 12000);
  scene.add(fill);

  window.addEventListener('resize', onResize);
  canvas.addEventListener('pointerdown', e => { pointerOrigin = [e.clientX, e.clientY]; });
  canvas.addEventListener('pointerup', onPick);
}

// 岸边细节：把「到真实沟道的距离」烤成一张程序化距离场，交给地形片元着色器。
// 不新增几何体、不下载贴图 —— 与学习材料 ②「用着色器画地形」同一路子。
function buildBankField() {
  bankField = buildDistanceField(chanPts, meta.sizeMeters.x, meta.sizeMeters.z,
                                 768, 432, 900);
  bankUniforms.uBank.value = bankField.texture;
}

function buildTerrain() {
  terrainMat = attachBank(new THREE.MeshStandardMaterial({
    map: texSat, roughness: 0.96, metalness: 0, side: THREE.DoubleSide,
    color: 0xffffff,
  }), bankUniforms);
  terrainMesh = new THREE.Mesh(terrainGeometry(GRID, GRID, 0), terrainMat);
  terrainMesh.name = 'anchor_terrain';
  scene.add(terrainMesh);

  // 等高线叠层必须与地形同一网格密度，否则 161 格会与 321 格地形互相穿插
  contourMesh = new THREE.Mesh(
    terrainGeometry(GRID, GRID, 16),
    new THREE.ShaderMaterial({
      vertexShader: TERRAIN_CONTOUR_VERT, fragmentShader: TERRAIN_CONTOUR_FRAG,
      uniforms: { uExag: { value: EXAG }, uMinH: { value: meta.minHeight } },
      transparent: true, depthWrite: false, side: THREE.DoubleSide,
      polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4,
    })
  );
  contourMesh.name = 'anchor_contour';
  contourMesh.renderOrder = 1;
  scene.add(contourMesh);
}

// 四周裙边，避免整块真实地形「悬空」
function buildSkirt() {
  const sx = meta.sizeMeters.x, sz = meta.sizeMeters.z, depth = 420;
  const n = 96;
  const pos = [], idx = [];
  let v = 0;
  const quad = (x1, z1, y1, x2, z2, y2) => {
    pos.push(x1, y1, z1, x1, y1 - depth, z1, x2, y2 - depth, z2, x2, y2, z2);
    idx.push(v, v + 1, v + 2, v, v + 2, v + 3);
    v += 4;
  };
  for (let c = 0; c < n; c++) {
    const x1 = -sx / 2 + sx * c / n, x2 = -sx / 2 + sx * (c + 1) / n;
    quad(x1, sz / 2, displayY(x1, sz / 2), x2, sz / 2, displayY(x2, sz / 2));
    quad(x2, -sz / 2, displayY(x2, -sz / 2), x1, -sz / 2, displayY(x1, -sz / 2));
  }
  for (let r = 0; r < n; r++) {
    const z1 = -sz / 2 + sz * r / n, z2 = -sz / 2 + sz * (r + 1) / n;
    quad(-sx / 2, z1, displayY(-sx / 2, z1), -sx / 2, z2, displayY(-sx / 2, z2));
    quad(sx / 2, z2, displayY(sx / 2, z2), sx / 2, z1, displayY(sx / 2, z1));
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  skirtMesh = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color: 0x22394b, side: THREE.DoubleSide }));
  skirtMesh.name = 'anchor_skirt';
  scene.add(skirtMesh);
}

// 到达时间 / 流深场：纹理保持 512×289 原精度，仅显示网格降采样（性能取舍）
async function buildFlowField() {
  const [arrBuf, depBuf, shapeBuf] = await Promise.all([
    getBuf('arrival.bin'), getBuf('depth.bin'), getBuf('shape.bin').catch(() => null)]);
  // shape.bin = 预先烘焙的淹没包络（research/pipeline/preprocess/build_gyirong_flood_shape.py 生成，
  // 按论文图 7 的形态：源头扇形漫开 + 峡谷细长主流）。缺失时洪水层回退到运行时
  // 由 arrival/depth + 地形现算的老口径，不影响页面可用性。
  fieldBuffers = { arrBuf, depBuf, shapeBuf };
  const mk = buf => {
    const t = new THREE.DataTexture(new Uint8Array(buf), field.nx, field.ny,
      THREE.RedFormat, THREE.UnsignedByteType);
    t.minFilter = t.magFilter = THREE.LinearFilter;
    t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
    t.needsUpdate = true;
    return t;
  };
  const texArr = mk(arrBuf), texDep = mk(depBuf);

  const gx = FIELD_GX, gy = FIELD_GY;
  const sx = meta.sizeMeters.x, sz = meta.sizeMeters.z;
  const pos = new Float32Array(gx * gy * 3), uv = new Float32Array(gx * gy * 2);
  for (let r = 0; r < gy; r++) for (let c = 0; c < gx; c++) {
    const i = r * gx + c;
    const px = -sx / 2 + sx * c / (gx - 1), pz = -sz / 2 + sz * r / (gy - 1);
    pos[3 * i] = px;
    pos[3 * i + 1] = displayY(px, pz) + 14;
    pos[3 * i + 2] = pz;
    uv[2 * i] = c / (gx - 1);
    uv[2 * i + 1] = r / (gy - 1);           // 行 0 = 北，与 DataTexture 一致
  }
  const idx = new Uint32Array((gx - 1) * (gy - 1) * 6);
  let k = 0;
  for (let r = 0; r < gy - 1; r++) for (let c = 0; c < gx - 1; c++) {
    const a = r * gx + c, b = a + 1, cc = a + gx + 1, d = a + gx;
    idx[k++] = a; idx[k++] = cc; idx[k++] = b;
    idx[k++] = a; idx[k++] = d; idx[k++] = cc;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  g.setIndex(new THREE.BufferAttribute(idx, 1));
  g.computeBoundingSphere();

  flowUniforms = {
    uArrival: { value: texArr }, uDepth: { value: texDep },
    uTime: { value: 0 },
    uArrScale: { value: field.arrivalScale }, uDepScale: { value: field.depthScale },
    uExag: { value: EXAG }, uAlpha: hazardShared.uAlpha,
  };
  flowMesh = new THREE.Mesh(g, new THREE.ShaderMaterial({
    uniforms: flowUniforms, vertexShader: FIELD_VERT, fragmentShader: FIELD_FRAG,
    transparent: true, depthWrite: false, side: THREE.DoubleSide,
    polygonOffset: true, polygonOffsetFactor: -6, polygonOffsetUnits: -6,
  }));
  flowMesh.name = 'anchor_flow';
  flowMesh.renderOrder = 3;
  scene.add(flowMesh);
}

/* 洪水演进实景层：与既有态势叠加层并存，不改动任何既有资产。
   opts 里全部是本项目已有的真实数据 / 函数，flood.js 不自行编造地形或沟道。 */
function buildFlood() {
  flood = new FloodSystem({
    scene, renderer,
    meta, field, channel, model, osm, projector: P,
    chanPts, chanS, chanAt, cenAt, displayY, terrainY: terrainTriY,
    texSat, texWaterN0, texWaterN1, exag: EXAG,
    arrBuf: fieldBuffers.arrBuf, depBuf: fieldBuffers.depBuf,
    shapeBuf: fieldBuffers.shapeBuf,
  }).build();
  const f = computeFrame(state.t, state.vol);
  flood.setLayers(state.layers);
  flood.setFrame(f.ratio, f.s.depth);
}

function buildChannelLine() {
  // WebGL 的 LineBasicMaterial 线宽固定 1px，22 km 全景等于看不见；
  // 用细管代替，半径 26 m 才是这个尺度上可辨的沟道
  // 2026-11-14：改走「居中中轴线」（见 buildHazardCenter），不再贴着一岸走
  const src = cenPts.length ? cenPts : chanPts;
  const pts = src.map(p => new THREE.Vector3(p.x, p.y + 34, p.z));
  const cv = new THREE.CatmullRomCurve3(pts);
  channelLine = new THREE.Mesh(
    new THREE.TubeGeometry(cv, Math.min(src.length, 460), 75, 8, false),
    // 峡谷里山脊会挡住谷底，态势层不做深度测试，保证全段可辨
    new THREE.MeshBasicMaterial({
      color: 0x7dd3fc, transparent: true, opacity: 0.88, depthTest: false, depthWrite: false,
    })
  );
  channelLine.name = 'anchor_channel';
  channelLine.renderOrder = 1;
  scene.add(channelLine);

  frontMarker = new THREE.Group();
  const ball = new THREE.Mesh(
    new THREE.SphereGeometry(190, 16, 12),
    new THREE.MeshBasicMaterial({ color: 0x38bdf8, depthTest: false, depthWrite: false })
  );
  ball.renderOrder = 4;
  frontMarker.add(ball);
  const halo = new THREE.Mesh(
    new THREE.RingGeometry(260, 380, 32),
    new THREE.MeshBasicMaterial({
      color: 0x9be3ff, transparent: true, opacity: 0.8,
      side: THREE.DoubleSide, depthTest: false, depthWrite: false,
    })
  );
  halo.rotation.x = -Math.PI / 2;
  halo.renderOrder = 4;
  frontMarker.add(halo);
  frontMarker.name = 'anchor_front';
  frontMarker.renderOrder = 4;
  scene.add(frontMarker);
}

// 灾害体：沿真实沟道生成贴地带，按论文时间线推进并做相态渐变
function makeHazardGeometry(widthScale, liftExtra) {
  const SEG = 340;
  // 真实沟道点密集且急弯多，用 chanAt(s+Δ) 差分求法向会让带子折断；
  // 用弧长参数化的 CatmullRom 切线才连续平滑（与项目既有三维页同一做法）
  // 2026-11-14：跟「居中中轴线」走，避免与演进线、淹没体三者互相错位
  const src = cenPts.length ? cenPts : chanPts;
  const cv = new THREE.CatmullRomCurve3(
    src.map(p => new THREE.Vector3(p.x, p.y, p.z)), false, 'catmullrom', 0.5
  );
  const pos = new Float32Array((SEG + 1) * 2 * 3);
  const ts = new Float32Array((SEG + 1) * 2), sides = new Float32Array((SEG + 1) * 2);
  const nrms = new Float32Array((SEG + 1) * 2 * 2);   // 横向法向，供顶点着色器动态加宽
  const idx = [];
  const p = new THREE.Vector3(), tan = new THREE.Vector3(), nrm = new THREE.Vector3();
  for (let i = 0; i <= SEG; i++) {
    const u = i / SEG;
    cv.getPointAt(u, p);
    cv.getTangentAt(u, tan);
    nrm.set(-tan.z, 0, tan.x).normalize();
    // 22 km 全景下 100 m 宽的带子只有几个像素，按谷宽量级放大到 190~790 m
    const w = (190 + 600 * smooth(u)) * widthScale;
    for (let sd = 0; sd < 2; sd++) {
      const side = sd === 0 ? -1 : 1;
      const x = p.x + nrm.x * w * side, z = p.z + nrm.z * w * side;
      const k = (i * 2 + sd) * 3;
      pos[k] = x;
      // 与显示网格共面后只需很小抬升，避免 z-fighting
      pos[k + 1] = displayY(x, z) + 52 + 18 * (1 - u) + liftExtra;
      pos[k + 2] = z;
      ts[i * 2 + sd] = u;
      sides[i * 2 + sd] = side;
      nrms[(i * 2 + sd) * 2] = nrm.x;
      nrms[(i * 2 + sd) * 2 + 1] = nrm.z;
    }
    if (i < SEG) {
      const a = i * 2, b = a + 1, cc = a + 2, d = a + 3;
      idx.push(a, b, cc, b, d, cc);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('aT', new THREE.BufferAttribute(ts, 1));
  g.setAttribute('aSide', new THREE.BufferAttribute(sides, 1));
  g.setAttribute('aNrm', new THREE.BufferAttribute(nrms, 2));
  g.setIndex(idx);
  g.computeBoundingSphere();
  return g;
}

function buildHazardStrip() {
  hazardMat = new THREE.ShaderMaterial({
    vertexShader: HAZARD_VERT, fragmentShader: HAZARD_FRAG,
    uniforms: hazardShared,
    // 态势叠加层：真实峡谷的山脊会完全挡住谷底，关掉深度测试才能看见演进
    transparent: true, depthTest: false, depthWrite: false, side: THREE.DoubleSide,
  });

  // 浅色衬底：真实影像有雪山、绿坡、褐谷三段，单靠相态色会被底图吃掉。
  // 两层共用同一批 uniform 对象（uFront / uTime / uWidthBoost），一次刷新同步。
  // 衬底改成「中间淡、外缘亮」的发光描边，比均匀一片白更不遮影像。
  hazardGlowMat = new THREE.ShaderMaterial({
    vertexShader: HAZARD_VERT,
    fragmentShader: `
precision highp float;
uniform float uFront;
uniform float uTime;
uniform float uAlpha;
varying float vT;
varying float vSide;
void main() {
  if (vT > uFront) discard;
  float e = smoothstep(0.42, 1.0, abs(vSide));
  float pulse = 0.82 + 0.18 * sin(uTime * 2.6 - vT * 18.0);
  // 衬底按底图明度自适应：上游压在白色雪山上用深蓝托底，
  // 下游压在绿坡/褐谷上用浅色托底，冰蓝与橙褐两段才都立得住。
  vec3 under = mix(vec3(0.10, 0.20, 0.31), vec3(1.0, 0.95, 0.82),
                   smoothstep(0.20, 0.52, vT));
  gl_FragColor = vec4(under, (0.07 + 0.23 * e) * pulse * uAlpha);
}`,
    uniforms: {
      uFront: hazardShared.uFront, uTime: hazardShared.uTime,
      uWidthBoost: hazardShared.uWidthBoost, uAlpha: hazardShared.uAlpha,
    },
    transparent: true, depthTest: false, depthWrite: false, side: THREE.DoubleSide,
  });
  hazardGlow = new THREE.Mesh(makeHazardGeometry(1.18, -8), hazardGlowMat);
  hazardGlow.renderOrder = 1.5;
  scene.add(hazardGlow);

  hazardMesh = new THREE.Mesh(makeHazardGeometry(1, 0), hazardMat);
  hazardMesh.name = 'anchor_hazard';
  hazardMesh.renderOrder = 2;
  scene.add(hazardMesh);
}

/* 冰崩源位置（2026-11-12 用户指正）：不能压在沟道口上，要放在「靠近演进路线那座山的
   另一边」。按 DEM 实测，取沟道起点（85.4981, 28.2460, 5245 m）正北 2.3 km 的
   6911 m 冰壁北坡 (85.4985, 28.2605)：它与沟道之间隔着一道山脊（起点方向上被地形挡
   127 m），而沿坡下行的通道 2.34 km、落差 1666 m 是单调下降的 —— 冰体失稳后顺坡崩落
   直接跌进错坚河上游。这是 8·26 冰岩崩的形态：源区在山背后高处，不在河谷里。
   （试过西北 3.5 km 的 5435 m 平缓冰斗：与沟道不连通，要绕 13 km 或翻 6400 m 垭口，
     物理上不成立，已废弃。） */
const GLACIER_LL = [85.51028, 28.25899];

/* 2026-11-12 18:50 用户要求：删掉源区那五个大冰块。
   冰体本身是示意几何（Icosahedron），在 22 km 全景里既不像真实冰体、又抢主体水面的
   注意力，所以整体撤掉，只留下面那条贴地的冰崩崩落带表达「源区在哪、怎么下来的」。
   保留一个空 Group 占位：图层的 visible / 消融 scale / 诊断接口都按 glacierGroup 取，
   删变量会连锁改 setLayers 与 updateFlood，空组零风险。 */
function buildGlacier() {
  glacierGroup = new THREE.Group();
  glacierGroup.name = 'anchor_glacier';
  scene.add(glacierGroup);
}

/* 冰崩崩落带：冰体失稳后顺坡崩落、跌进错坚河上游的通道。
   用 DEM 上的「最陡下行路径」算出来（只允许每步上升 ≤8 m 的硬约束，得到唯一一条
   从源区 6925 m 落到沟道起点 5245 m 的走廊，长 2.34 km、落差 1680 m）。
   冰体本身藏在山脊后面，光有冰块观众看不出源区在哪；这条带子把「山那边的冰源」
   和「山这边的沟道口」在视觉上连起来，冰崩的来路一眼可读（2026-11-12 用户指正）。
   带宽由 95 m 渐变到 170 m（崩落扇），贴地 20 单位，跟随「冰川源区」图层开关。 */
/* 冰崩崩落带：冰体失稳后顺坡崩落、跌进沟道起点的通道。
   2026-11-13 重算：演进起点已从坡底（5255 m）裁到坡顶（6738 m），源区随之
   挪到起点东侧 1.6 km 的 6951 m 山脊 —— 从那条脊往西是一路下坡，中途只翻一道
   6884 m 的小梁，不再出现「先爬 1400 m 再下坡」。路径用固定终点的 Dijkstra
   （上升 1 m 折算 25 m 行程）求得，带宽 95→170 m 渐变，贴地 20 单位。 */
const ICE_TRACK = [
  [85.51028, 28.25899],
  [85.51006, 28.25899],
  [85.50984, 28.25913],
  [85.5094, 28.25926],
  [85.50896, 28.2594],
  [85.50852, 28.25953],
  [85.50808, 28.25967],
  [85.50764, 28.25981],
  [85.5072, 28.25981],
  [85.50676, 28.25994],
  [85.50632, 28.26008],
  [85.50588, 28.26008],
  [85.50544, 28.26008],
  [85.505, 28.26008],
  [85.50456, 28.26021],
  [85.50412, 28.26035],
  [85.50368, 28.26048],
  [85.50324, 28.26048],
  [85.5028, 28.26048],
  [85.50236, 28.26035],
  [85.50192, 28.26021],
  [85.50148, 28.26008],
  [85.50104, 28.26008],
  [85.5006, 28.25994],
  [85.50016, 28.25967],
  [85.49972, 28.25953],
  [85.49928, 28.25953],
  [85.49884, 28.2594],
  [85.4984, 28.25926],
  [85.49796, 28.25913],
  [85.49752, 28.25899],
  [85.49708, 28.25899],
  [85.49664, 28.25886],
  [85.4962, 28.25872],
  [85.49598, 28.25859],
];
let iceTrackMesh = null;
function buildIceTrack() {
  const P = ICE_TRACK.map(([lon, lat]) => {
    const x = xOf(lon), z = zOf(lat);
    return new THREE.Vector3(x, terrainTriY(x, z) + 20, z);
  });
  const pos = [], idx = [], uv = [];
  for (let i = 0; i < P.length; i++) {
    const a = P[Math.max(0, i - 1)], b = P[Math.min(P.length - 1, i + 1)];
    let dx = b.x - a.x, dz = b.z - a.z;
    const l = Math.hypot(dx, dz) || 1; dx /= l; dz /= l;
    const t = i / (P.length - 1);
    const w = lerp(210, 360, t) * 0.5;
    pos.push(P[i].x - dz * w, P[i].y, P[i].z + dx * w);
    pos.push(P[i].x + dz * w, P[i].y, P[i].z - dx * w);
    uv.push(0, t, 1, t);
    if (i < P.length - 1) {
      const k = i * 2;
      idx.push(k, k + 1, k + 2, k + 1, k + 3, k + 2);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  const m = new THREE.MeshBasicMaterial({
    color: 0xb8dcef, transparent: true, opacity: 0.34,
    depthWrite: false, side: THREE.DoubleSide,
    polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
  });
  iceTrackMesh = new THREE.Mesh(g, m);
  iceTrackMesh.name = 'anchor_ice_track';
  iceTrackMesh.renderOrder = 2.6;
  iceTrackMesh.frustumCulled = false;
  scene.add(iceTrackMesh);
}

function buildLakeAndImpact() {
  const lp = chanAt(19900);
  const g = new THREE.CircleGeometry(760, 48);
  g.rotateX(-Math.PI / 2);
  lakeMesh = new THREE.Mesh(g, new THREE.MeshStandardMaterial({
    color: 0x3d7fb8, transparent: true, opacity: 0, roughness: 0.2,
    metalness: 0.22, side: THREE.DoubleSide, depthWrite: false,
  }));
  lakeMesh.scale.set(1, 1, 0.36);
  lakeMesh.position.set(lp.x, lp.y + 22, lp.z);
  lakeMesh.name = 'anchor_lake';
  lakeMesh.renderOrder = 5;
  scene.add(lakeMesh);

  // 官方通报 0.7 km² 受灾范围：沿真实地形贴一圈
  const R = Math.sqrt(0.7e6 / Math.PI), pts = [];
  for (let i = 0; i <= 72; i++) {
    const a = i / 72 * Math.PI * 2;
    const x = xOf(channel.port[0]) + Math.cos(a) * R * 1.15;
    const z = zOf(channel.port[1]) + Math.sin(a) * R * 0.88;
    pts.push(new THREE.Vector3(x, displayY(x, z) + 26, z));
  }
  impactRing = new THREE.Line(
    new THREE.BufferGeometry().setFromPoints(pts),
    new THREE.LineBasicMaterial({
      color: 0xff5a4a, transparent: true, opacity: 0,
      depthTest: false, depthWrite: false,
    })
  );
  impactRing.name = 'anchor_impact';
  impactRing.renderOrder = 6;
  scene.add(impactRing);

  // 0.7 km² 受灾范围填充：只有边线的话 22 km 全景里几乎看不见
  const fg = new THREE.CircleGeometry(1, 64);
  fg.rotateX(-Math.PI / 2);
  impactFill = new THREE.Mesh(fg, new THREE.MeshBasicMaterial({
    color: 0xff5a4a, transparent: true, opacity: 0,
    side: THREE.DoubleSide, depthTest: false, depthWrite: false,
  }));
  impactFill.scale.set(R * 1.15, 1, R * 0.88);
  impactFill.position.set(xOf(channel.port[0]),
    displayY(xOf(channel.port[0]), zOf(channel.port[1])) + 30, zOf(channel.port[1]));
  impactFill.renderOrder = 5;
  scene.add(impactFill);
}

function nodePos(n) {
  const c = cenAt(n.t * channel.lengthM);   // 节点跟着居中中轴线，别悬在淹没体边上
  return new THREE.Vector3(c.x, c.y, c.z);
}
function buildNodes() {
  nodeGroup = new THREE.Group();
  nodeGroup.name = 'anchor_nodes';
  const labelHost = $('labels');
  NODES.forEach(n => {
    const p = nodePos(n);
    const color = n.kind === 'port' ? 0xd9602c : n.kind === 'lake' ? 0x2b7fd0 : 0xe8f2fb;
    const mark = new THREE.Mesh(
      new THREE.SphereGeometry(52, 14, 10),
      new THREE.MeshBasicMaterial({ color, depthTest: false, depthWrite: false })
    );
    mark.renderOrder = 7;
    mark.position.set(p.x, p.y + 95, p.z);
    mark.name = `anchor_${n.id}`;
    mark.userData.nodeId = n.id;
    nodeGroup.add(mark);
    nodeMarks.push(mark);
    pickables.push(mark);

    const el = document.createElement('div');
    el.className = 'node-label' + (n.kind === 'port' ? ' hot' : '');
    el.innerHTML = `<i></i>${n.name}<small>${n.sub}</small>`;
    labelHost.appendChild(el);
    labelEls.push(el);
    if (n.kind === 'port') portSubEl = el.querySelector('small');
  });
  scene.add(nodeGroup);

  // 锚点缺失直接抛错，不允许静默降级
  for (const key of ['terrain', 'contour', 'skirt', 'flow', 'channel', 'front',
                     'hazard', 'glacier', 'lake', 'impact', 'nodes', ...NODES.map(n => n.id)]) {
    if (!scene.getObjectByName(`anchor_${key}`)) throw new Error(`模型锚点缺失：anchor_${key}`);
  }
}

function onResize() {
  const c = $('scene');
  const w = c.clientWidth, h = c.clientHeight;
  if (!w || !h) return;
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  renderer.setSize(w, h, false);
  // 面板宽度随断点变化，两张趋势图跟着重排
  if (chartArrival) chartArrival.resize();
  if (chartFlow) chartFlow.resize();
}
const isVisible = o => !o.visible ? false : (o.parent ? isVisible(o.parent) : true);
function onPick(e) {
  if (!pointerOrigin) return;
  const dx = e.clientX - pointerOrigin[0], dy = e.clientY - pointerOrigin[1];
  pointerOrigin = null;
  if (Math.hypot(dx, dy) > 6) return;        // 拖拽转视角不算点击
  const rect = renderer.domElement.getBoundingClientRect();
  pointer.set(
    (e.clientX - rect.left) / rect.width * 2 - 1,
    -(e.clientY - rect.top) / rect.height * 2 + 1
  );
  raycaster.setFromCamera(pointer, camera);
  const hits = raycaster.intersectObjects(pickables, false);
  for (const hit of hits) {
    if (!isVisible(hit.object)) continue;    // Raycaster 不认 visible，需递归判断父级
    const idx = NODES.findIndex(n => n.id === hit.object.userData.nodeId);
    if (idx >= 0) { jumpToNode(idx); break; }
  }
}

/* ------------------------------ 镜头 ------------------------------ */
// 相机与地形的最小安全余量（场景单位，含 1.3× 垂直夸张）。
// 321 格显示网格对局部山脊会低估，三角形插值与双线性取较大值再叠加余量。
const CAM_GROUND_CLEAR = 60;    // 自由视角：只防「相机钻进地里」，不抢用户控制权
const CAM_AUTO_CLEAR = 140;     // 自动运镜：最小离地余量（过大会把镜头推到山顶、丢掉谷底洪水）
const WALL_CLEAR = 30;          // 扑面贴地：最小离地余量，保留贴沟床的平视，不被顶到山脊
function groundAt(x, z) {
  return Math.max(terrainTriY(x, z), displayY(x, z));
}
/* 每帧最后一道保险：跟拍 / 飞行 / 自动旋转 / 自动推演都是沿直线插值，
   中途可能穿过山脊。这里按地形把相机抬到安全高度。
   用户自由视角只做最小防穿地约束，所以手动拉近看建筑不会被强行抬高。 */
function enforceCameraClearance() {
  const p = camera.position, t = controls.target;
  const auto = cineCam || frontCam || !!flight || autoFly || state.rotating || rigStatic;
  let need = groundAt(p.x, p.z) + CAM_GROUND_CLEAR;
  if (frontCam) {
    // 扑面贴地：只做最小防穿地，不能被 140 m 的航拍兜底顶回高空
    need = Math.max(groundAt(p.x, p.z) + WALL_CLEAR, t.y + 20);
    if (flood) {
      const w = flood.waterY(p.x, p.z, flood.tField);
      if (w.h > 0) need = Math.max(need, w.y + WALL_CLEAR);
    }
  } else if (auto) {
    need = groundAt(p.x, p.z) + CAM_AUTO_CLEAR;
    // 只检查相机身边极近的两点（防贴崖壁）；不沿整条视线抬升，
    // 否则峡谷侧翼山脊会把镜头推到山顶，谷底洪水反而看不见了。
    for (let i = 1; i <= 2; i++) {
      const u = i * 0.03;
      const qx = p.x + (t.x - p.x) * u, qz = p.z + (t.z - p.z) * u;
      need = Math.max(need, groundAt(qx, qz) + 60);
    }
  }
  if (p.y < need) p.y = need;
}
/* 用户一旦在画布上操作就立即接管视角：取消飞行、停自动推演/旋转、退出跟拍。
   OrbitControls 的 start 事件只在真实指针 / 滚轮输入时触发，程序 update 不会触发。 */
function onUserTakeover() {
  // 用户一接管就取消「飞行后自动旋转」，绝不抢相机
  pendingAutoRotate = false;
  let changed = false;
  if (flight) { flight = null; changed = true; }
  if (autoFly) { autoFly = false; changed = true; }
  if (state.rotating) {
    state.rotating = false; controls.autoRotate = false;
    $('btn-rotate').classList.remove('active'); changed = true;
  }
  if (cineCam) { enableCine(false); changed = true; }
  if (frontCam) { enableFront(false); changed = true; }
  if (state.autoCam) {
    state.autoCam = false;
    $('btn-autocam').classList.remove('active');
    postCesium({ type: 'setAutoCam', value: false });
    changed = true;
  }
  // 用户一旦手动动镜头，就不再是「全景俯拍」这个成片视角了：无条件灭掉高亮，
  // 但不动时间轴与图层（那是 resetView 的活）。
  syncViewBtns(null);
  if (changed) {
    pushLog('已接管视角：自动运镜与洪水跟拍已停止，鼠标操作不再被拉回。', 'info', state.t);
  }
}
/* 地图式缩放：滚轮以「光标下的地面点」为锚点，而不是永远围绕固定 target。
   把相机与轨道中心同时相对锚点 P 按比例缩放：
     C' = P + (C-P)*s，T' = P + (T-P)*s
   则从 C' 看 P 的方向不变，P 在屏幕上不动；T' 同时向 P 靠拢，
   连续放大几次轨道中心自然移到光标处，于是可以放大任意局部。
   指到天空（射线无交点）时退化为普通围绕 target 缩放。 */
function onWheelZoom(e) {
  e.preventDefault();
  e.stopImmediatePropagation();   // 阻止 OrbitControls 自带 dolly，避免双重缩放
  onUserTakeover();
  if (state.engine !== 'three' || !terrainMesh) return;

  const rect = renderer.domElement.getBoundingClientRect();
  pointer.set((e.clientX - rect.left) / rect.width * 2 - 1,
              -(e.clientY - rect.top) / rect.height * 2 + 1);
  raycaster.setFromCamera(pointer, camera);
  const hits = raycaster.intersectObject(terrainMesh, false);
  const P = hits.length ? hits[0].point.clone() : controls.target.clone();

  const C = camera.position.clone(), T = controls.target.clone();
  const d0 = Math.max(C.distanceTo(T), 1e-6);
  const s0 = Math.exp(clamp(e.deltaY, -300, 300) * 0.0011);
  const s = clamp(d0 * s0, controls.minDistance, controls.maxDistance) / d0;
  camera.position.copy(P.clone().add(C.sub(P).multiplyScalar(s)));
  controls.target.copy(P.clone().add(T.sub(P).multiplyScalar(s)));
}
function flyTo(targetVec, camVec, duration = 900) {
  autoFly = false;   // 任何主动飞行都退出播放跟拍，避免两套运镜抢相机
  // 终点先做地形约束，避免「飞到山里」；插值途中再由 enforceCameraClearance 兜底
  const to = camVec.clone();
  to.y = Math.max(to.y, groundAt(to.x, to.z) + CAM_AUTO_CLEAR);
  flight = {
    t0: performance.now(), dur: duration,
    fromPos: camera.position.clone(), toPos: to,
    fromTgt: controls.target.clone(), toTgt: targetVec.clone(),
  };
}
function flyToNode(idx) {
  const n = NODES[idx], p = nodePos(n);
  const target = new THREE.Vector3(p.x, p.y + 60, p.z);
  // 取景距离按节点类型给（口岸/断面看近，源区看远），不写死一组相机参数
  // 口岸看得更近：30 m 高的建筑在 2 km 视距下只有十几像素，立面层次出不来
  const d = n.kind === 'port' ? 1200 : n.kind === 'section' ? 2100 : 3100;
  const cam = target.clone().add(new THREE.Vector3(-d * 0.45, d * 0.72, d * 0.86));
  flyTo(target, cam, 900);
}

function updateFlight(now) {
  if (!flight) return;
  const k = clamp((now - flight.t0) / flight.dur, 0, 1);
  const e = smooth(k);
  camera.position.lerpVectors(flight.fromPos, flight.toPos, e);
  controls.target.lerpVectors(flight.fromTgt, flight.toTgt, e);
  if (k >= 1) flight = null;
}
/* 两套固定机位，互不干扰（2026-11-14 用户强调：「全景俯拍」≠「重置视角」）。
   ① DEFAULT_POSE = 打开系统时的斜侧沙盘机位，俯角 34.8°、斜距 22.5 km、
      cam(−8200,15000,16500)→tgt(0,2200,0)。首屏、重置视角、重播都用它，
      **逐字保持原样**，不受这次俯视改动影响。
   ② OV_POSE = 画布工具条「全景俯拍」按钮专用（2026-11-14 23:28 用户把按钮名从
      「全景机位」改为「全景俯拍」，内部标识仍是 OV_POSE / `#btn-ov`，改的只是文案），
      按用户要求做成近正上方俯视：
      俯角 78°（留 12° 倾角，别变成正交平面图）、斜距 19.5 km、方位角 0，
      按 fov 46° 反算竖向覆盖 ≈16.2 km，装得下 14.9 km 南北 / 21.6 km 东西；
      沟谷长轴在画面里横着展开（东→西），符合看地图习惯。
   调参：?opitch= / ?oyaw= 只作用于全景俯拍；?dpitch= / ?dyaw= 只作用于默认机位。 */
const DEFAULT_POSE = {
  tgt: [0, 2200, 0],
  baseAz: -26.4,
  dist: 22500,
  yaw: (() => {
    const q = parseFloat(new URLSearchParams(location.search).get('dyaw'));
    return Number.isFinite(q) ? q : 0;
  })(),
  pitch: (() => {
    const q = parseFloat(new URLSearchParams(location.search).get('dpitch'));
    return Number.isFinite(q) ? q : 34.8;
  })(),
};
const OV_POSE = {
  tgt: [0, 2200, 0],
  baseAz: 0,
  dist: 19500,
  yaw: (() => {
    const q = parseFloat(new URLSearchParams(location.search).get('oyaw'));
    return Number.isFinite(q) ? q : 0;
  })(),
  pitch: (() => {
    const q = parseFloat(new URLSearchParams(location.search).get('opitch'));
    return Number.isFinite(q) ? q : 78;
  })(),
};
function overviewCamera(pose) {
  const P = pose || DEFAULT_POSE;
  const [tx, ty, tz] = P.tgt;
  const a = (P.baseAz + P.yaw) * Math.PI / 180;
  const p = P.pitch * Math.PI / 180;
  const hd = P.dist * Math.cos(p), vy = P.dist * Math.sin(p);
  const px = tx + hd * Math.sin(a), pz = tz + hd * Math.cos(a);
  const py = Math.max(ty + vy, groundAt(px, pz) + CAM_AUTO_CLEAR);
  return { cam: new THREE.Vector3(px, py, pz), tgt: new THREE.Vector3(tx, ty, tz) };
}
/* pose 不传 = 默认（重置）机位；只有「全景俯拍」按钮显式传 OV_POSE。 */
function applyOverviewCam(anim, pose) {
  const o = overviewCamera(pose);
  if (!o) return null;
  if (anim) flyTo(o.tgt, o.cam, 950);
  else {
    camera.position.copy(o.cam);
    controls.target.copy(o.tgt);
    camera.lookAt(o.tgt);
    controls.update();
  }
  return o;
}

/* 重置视角：回到**打开系统时那台斜侧沙盘机位**（DEFAULT_POSE），不是俯视全景。
   2026-11-14 用户明确：全景俯拍按钮与重置视角是两个机位，不能混。
   必须先把跟拍 / 自动运镜 / 自动旋转停掉——否则下一帧 updateDisasterFollow
   会把相机又拉回水头，用户看到的就是「点了没反应」。 */
function resetView() {
  if (state.engine === 'cesium') { resetCesiumView(); return; }
  if (cineCam) enableCine(false);
  if (frontCam) enableFront(false);
  autoFly = false;
  state.rotating = false;
  controls.autoRotate = false;
  $('btn-rotate').classList.remove('active');
  followSnap = false;
  applyLayers();
  markFloodJump();
  applyOverviewCam(true, DEFAULT_POSE);
  // 重置后是默认机位，不是俯视全景 —— 别把「全景俯拍」按钮点亮
  syncViewBtns(null);
}

/* -------------------- 播放跟拍：镜头始终在灾害上方 -------------------- */
// 播放时跟着的是灾害体前锋（computeFrame.path → chanAt），与 frontMarker 同一位置；
// 原来每换阶段就 flyToNode 一次，8 次跳飞会让镜头脱离灾害并来回晃动。
let followSnap = false;
// 「沉浸式跟拍」= 洪水航拍 或 播放跟拍：两种模式都让镜头贴近灾害，
// 此时必须收起彩色态势符号，否则近景下巨大的前锋球/圆环会盖住真实水面与地形。
// ?rig= 定点构图验收：图层按沉浸模式收起，但不触发自动跟拍抢相机。
// 这样截图里看到的是跟拍模式的真实画面，不会混进全景的橙色态势带与节点标签。
let rigStatic = false, rigPending = null, rigPlaceInfo = null;
const immersiveCam = () => cineCam || frontCam || autoFly || rigStatic;

/* 沿沟道弧长把机位放到「可见水头」后方 back 米、横向偏 lat、离水面 H、
   瞄准点再向下游前移 ahead 米。这是 follow / cine 两种跟拍共用的几何核心。
   两个关键口径（都是实测踩坑换来的）：
   ① 机位必须沿沟道走，不能沿切线直线后退 —— 弯道处直线会切出侧壁，
      az=0 时离地实测 −182 m（相机在地下）；
   ② 锚点是「画面里真有水的水头」，不是 frontS。frontS 是到达时间等值线，
      那里水深恰好 0，瞄它等于对着水前面的干坡。 */
function placeRigAt(back, lat, H, ahead) {
  const f = flood;
  if (!f || !f.chanAt) return null;
  const L = f.channel.lengthM;
  const cs = s => Math.max(0, Math.min(L, s));
  // ±300 m 基线求切线：沟道顶点间距中位数 63 m，±45 m 差分每个顶点跳一次方向
  const tangent = s => {
    const a = f.chanAt(cs(s - 300)), b = f.chanAt(cs(s + 300));
    const dx = b.x - a.x, dz = b.z - a.z, d = Math.hypot(dx, dz) || 1;
    return { x: dx / d, z: dz / d };
  };
  let s0 = cs(f.frontS || 0);
  for (let d = 0; d <= 1500; d += 50) {
    const s = cs(s0 - d), c = f.chanAt(s);
    if (f.waterY(c.x, c.z, f.tField).h > 2) { s0 = s; break; }
  }
  const sc = cs(s0 - back), c = f.chanAt(sc), t = tangent(sc);
  const px = c.x - t.z * lat, pz = c.z + t.x * lat;
  const base = Math.max(f.waterY(px, pz, f.tField).y, groundAt(px, pz));
  const py = base + H;
  const aS = cs(s0 + ahead), ac = f.chanAt(aS), aw = f.waterY(ac.x, ac.z, f.tField);
  camera.position.set(px, py, pz);
  controls.target.set(ac.x, aw.y + 20, ac.z);
  camera.lookAt(controls.target);
  camera.updateMatrixWorld(true);
  enforceCameraClearance();
  return { s0: Math.round(s0), pos: camera.position.toArray().map(v => +v.toFixed(1)),
           aim: controls.target.toArray().map(v => +v.toFixed(1)),
           clearance: +(py - groundAt(px, pz)).toFixed(1) };
}

/* -------------------- 全链条推演 / 洪水航拍：沿沟道 camera rig --------------------
   旧实现把机位写死成「水头后 1650 m、侧移 780 m、抬高 620 m」，实测俯角只有
   24~31°、水体仅占画高 18~28%，水带横向可到 NDC −2.73（大半条在框外）。
   新做法把景别交给几何解算而不是手填常数：
   · 机位沿沟道弧长布置 —— 沿切线直线后退在弯道会切出侧壁（实测离地 −182 m）；
   · 锚点取「画面里真有水的水头」，frontS 是到达时间等值线、那里水深恰好 0；
   · 切线用 ±300 m 基线 —— 沟道顶点间距中位数 63 m，±45 m 差分每个顶点跳一次；
   · 俯角由目标角度反解高度 —— 固定离水面高度在源区陡坡会变成仰视（实测 −4.6°）；
   · 机位远近由「湿点实测占画高」反馈 —— 固定 back 在口岸段会占满 99% 画面。 */
const RIG = {
  // 默认全链条推演跟拍 = 无人机航拍视角（2026-11-12 用户要求「别贴太紧，要无人机航拍感」）。
  // 参数不是估的：__rigSearch 在 t=300 扫 back×lat×H×ahead 共 144 组，取
  // 「入画≥99%、无遮挡 100%、水头落在画面中心（headX≈0）、俯角 35~40°」那一组：
  //   back 2000 / lat −520 / H 1200 / ahead 400 → 斜距 2.4 km、俯角 37.7°、离地 1.2 km。
  // 上一版 alt=780/back=820 的问题不是「俯角不对」，而是**斜距只有 1.3 km**，
  // 镜头怼在谷里，看不出洪流在整段沟谷中的位置；再上一版 alt=1700/back=5200
  // 又飞到 4.5 km 外，谷地全在背光阴影里、还暗。2.4 km 是两者之间的可用区间。
  // 用绝对高度 alt（相对瞄准点水面）而不是俯角反解 —— 俯角反解在 back 变大时
  // 会把相机抬到 2 km 以上，反而不是「谷上方」。离地由 CAM_AUTO_CLEAR 兜底。
  // back 区间收窄：fill 反馈只做 ±15% 微调，别让它一路顶到上下限把机位拉走。
  /* 2026-11-15 v2（用户原话：「视角要跟着泥石流最前方的泥石流一直在动……
     从泥石流到泥石流没有到的地方那个过程，我要看到那个」）：
     上一版是「水头后 3.0 km、瞄水头上游 600 m」—— 那是**退远了看整段沟谷**的构图：
     3 km 外 35 m 高的水头在 900 px 画面上只有约 10~20 px，画面主体其实是
     「已经淹过的后方」，用户在 1.1 km 内看不到前缘在推进，就是「看不到泥石流」。
     现在改成**前缘跟拍**：机位在前缘后 1.2 km、抬高 620 m、瞄前缘偏下游 120 m，
     斜距约 1.8 km、俯角约 40°（__rigSearch 在 t=250 / t=430 两处实测：
     前缘落在画面中心 headY≈0、湿水点 100% 入画、视线无遮挡 headBlk=0、
     湿带占画高 26~33%）。于是画面下半是已到的泥浆、上半是还没到的干沟道，
     交界（前缘）就在画面中部随它往前推 —— 这才是「看到它吞进未到达区域」的过程。
     同时把锚点换成球的位置（见 rigHead），并加 v/k 滞后补偿（见 updateRigBaked），
     否则前缘 850 m/s 时镜头会稳定落后 400 多米，球照样跑出画面。 */
  follow: { back: 1200, lat: -430, alt: 620, pitch: 0, fill: 0.26,
            pitchMin: 18, pitchMax: 46, backMin: 1000, backMax: 1500,
            sRate: 3.0, posRate: 2.4, tgtRate: 2.6, intro: 2.4, ahead: 120, avoid: true },
  // 贴水面近景（?cam=near 切换）：取 __rigSearch 在 t=300 实测的最优区
  // （H 160~250、湿带占画高 45~50%、水头居中、零遮挡）。俯角只有约 10°，
  // 是「贴着水面看推进」的第一视角，与上面的俯瞰是两种观察方式，不互相替代。
  near:   { back: 1000, lat: 220, alt: 0, pitch: 10, fill: 0.48,
            backMin: 700, backMax: 1600,
            sRate: 2.2, posRate: 2.6, tgtRate: 2.8, intro: 1.4, ahead: 300 },
  /* 洪水航拍（2026-11-13 v2）：从「贴水面近景」改成真正的无人机斜俯拍。
     audit 实测旧参数（back 430 + 俯角 26° 反解）四个毛病：
       · 斜距只有 570~950 m，不是航拍而是「跟在水头后面跑」；
       · 实际俯角 26→50.3→31.7→42.6° 乱跳（高度常被 groundAt 兜底顶起）；
       · t=360 视线被山体切断 9/14 个采样点、最深挡 40 m；
       · 湿带占画高恒为 0（rigFill 采样点落到画外，见 rigFill 注释）。
     新参数：绝对高度 alt 640 m（不反解 → 俯角稳定在 31° 左右）+ back 1000 m +
     侧偏 300 m ⇒ 斜距 ≈ 1.2 km；ahead 240 m 让画面留出前方沟道，洪水有推进方向感。
     avoid 开启后由 losPenalty 逐级避让山体（换边 → 抬高 → 推近）。 */
  /* fill 设为 0 = 关闭「按占画高自动推拉」。航拍要的是可预测的匀速跟拍，
     而 rigFill 在「水头附近水很浅、湿点稀疏」的段落只能采到 1~2 个点（fn 字段），
     测出来的占比系统性偏低（0.07~0.14），反馈会把 back 一路拉到下限 650 —— 
     反而变回「贴脸」。固定 back 850 + 俯角约束已经够稳。 */
  /* 洪水航拍 v3（2026-11-13，用户原话「不太好看，可以换成别的吗，还有没有别的」）：
     v2 是「正后方跟着水头跑」—— 斜距 919~1171 m，画面里沟道沿视线方向收成一条，
     洪水的横向宽度、两岸坡形全被压扁，只剩一条竖直的水带。
     v3 换成**侧岸高位侧移**（纪录片常用的侧跟镜头）：相机在沟道一侧 1.05 km、
     床面之上 620 m，视线大致垂直于沟谷走向，沟道横穿画面 —— 一屏里同时读得出
     「水面有多宽」「两岸坡多陡」「水头在上游还是下游」。斜距约 1.3 km、俯角约 28°。
     遮挡/高度解算全部在 bakeRig 离线完成，运行时只查表（见上方抖动注释）。 */
  /* 2026-11-14 用户：「洪水航拍视角还是要提高一点，现在还是太近了」。
     __cam() 实测 t=300 时斜距只有 469 m、离地 435 m、离水头 277 m —— 不是航拍，
     是贴着水头跑。现在把绝对高度 300→900、后退 220→900、侧偏 120→520，
     目标斜距 1.3~1.6 km、俯角 35~40°，一屏里能同时读到水面宽度与两岸坡形。
     仍然走 bakeRig 离线烘焙，运行时只查表，不会引入抖动。 */
  cine:   { back: 900, lat: 520, alt: 900, pitch: 0, fill: 0,
            pitchMin: 22, pitchMax: 40, backMin: 800, backMax: 1600,
            sRate: 2.2, posRate: 2.4, tgtRate: 2.6, intro: 1.8, ahead: 220, avoid: false },
  // 迎流机位沿下游后退，按机位河床定高，望向前锋稍后方。
  front:  { back: 360, lat: 0, alt: 68, pitch: 0, fill: 0, dir: -1,
            pitchMin: 0, pitchMax: 18, backMin: 200, backMax: 900,
            sRate: 5, posRate: 7, tgtRate: 7, intro: 0.8, ahead: 20, avoid: true },
};
// 跟拍预设：默认折中俯瞰；加 ?cam=near 换成贴水面近景，便于直接对比。
// 不新增按钮——工具条固定五项是 11-09 定的。
const CAM_PRESET = new URLSearchParams(location.search).get('cam') === 'near' ? 'near' : 'follow';
// 末段推进到口岸（?endpush=0 关闭，见 updateRigBaked）
const END_PUSH = new URLSearchParams(location.search).get('endpush') !== '0';
const rig = { mode: null, s: 0, headS: -1, back: 600, fill: 0, snap: true, introT: 1,
              vel: 0, prevHd: -1,          // 前缘推进速度（m/墙钟秒）与上一帧锚点，供滞后补偿
              cam0: new THREE.Vector3(), tgt0: new THREE.Vector3(),
              pos: new THREE.Vector3(), aim: new THREE.Vector3(), dbg: null };
const rigTmp = new THREE.Vector3();

function rigTangent(s, f, L) {
  const cs = v => Math.max(0, Math.min(L, v));
  // 2026-11-14：切线取自居中中轴线，机位侧偏方向才与「线在哪」一致
  const a = cenAt(cs(s - 300)), b = cenAt(cs(s + 300));
  const dx = b.x - a.x, dz = b.z - a.z, d = Math.hypot(dx, dz) || 1;
  return { x: dx / d, z: dz / d };
}
// 可见水头：从 frontS 向上游找第一个真正有水的位置。
// 阈值用 h/peak 的相对值而不是绝对米数 —— 绝对阈值会随 setViewDistance 调
// depthVisual 而漂移（实测 t=300 机位因此向上游退了 500 m）；
// h/peak = pot×riseFn，与视觉放大系数无关。
function rigHead(f, L) {
  /* 2026-11-15 用户口径（原话：「视角要跟着泥石流最前方的泥石流一直在动」）：
     机位锚点**直接取前锋球的位置**。原来这里用 h/peak > 0.005（沾一点湿就算）
     向上游找，而球用的是 0.12（深到看得见）—— 两个判据差 24 倍，球与镜头锚点
     能差几百米到 1 km（11-14 记录里 frontGap 最大 4660 m），表现就是「球跑到
     前面去了，镜头还在后面看，画面里看不到泥石流」。
     现在锚点 = markerS（visibleFrontS 的返回值，球就画在那里），球恒在瞄准点上。
     markerS 未就绪（洪水层关闭 / 首帧）时才回退下面的旧扫描。 */
  if (markerS >= 0) return Math.max(0, Math.min(L, markerS));
  const cs = v => Math.max(0, Math.min(L, v));
  const pk = Math.max(f.peak || 1, 1e-3);
  const s0 = cs(f.frontS || 0);
  const wet = s => {
    const c = cenAt(s);
    return f.waterY(c.x, c.z, f.tField).h / pk > 0.005;
  };
  // 回看上限 600 m、阈值 0.005（2026-11-12 修）……
  for (let d = 0; d <= 600; d += 50) {
    const s = cs(s0 - d);
    if (wet(s)) return s;
  }
  /* 回看扩到 2600 m（2026-11-14）。__frontAudit 实测：t=330 时剖面给出的前锋在
     16 621 m，而到达时间场里有水的只有到 14 800 m —— 场是按「最近旧中轴点 + 横向
     延迟」铺的，峡谷段比剖面晚 1~2 km，而中轴原先又贴着包络边，几个因素叠起来
     差距能到 1.8 km。只回看 600 m 就找不到水，锚点停在干沟道上，
     机位于是越过水面：t=330 全帧没有一个湿点入画（wetInView 0/96）。 */
  for (let d = 700; d <= 2600; d += 100) {
    const s = cs(s0 - d);
    if (!wet(s)) continue;
    // 在 [s, s+100] 内二分找「最下游的湿点」，避免锚点一下退太多
    let lo = s, hi = cs(s + 100);
    for (let i = 0; i < 4; i++) {
      const m = (lo + hi) / 2;
      if (wet(m)) lo = m; else hi = m;
    }
    return lo;
  }
  return s0;
}
/* 相机 → 目标之间是否被地形切断（2026-11-13）：沿视线 n 等分采样地形高度，
   返回「越过视线最多那一处」的米数，0 = 完全通视。
   必须用 terrainTriY 而不是 displayY —— 山脊是凸地形，双线性值偏低，
   实测会漏判几十米的遮挡（这正是「冰块被埋进山里」的同一个坑）。 */
function losPenalty(x0, y0, z0, x1, y1, z1, n = 14) {
  let worst = 0;
  for (let k = 1; k < n; k++) {
    const u = k / n;
    const d = terrainTriY(x0 + (x1 - x0) * u, z0 + (z1 - z0) * u) - (y0 + (y1 - y0) * u);
    if (d > -8 && d > worst) worst = d;
  }
  return worst;
}
/* 湿带在画面里的纵向占比（0~1），供 back 反馈用。
   2026-11-10 逐点诊断（__rigFillDiag）确认：湿区是沿沟道的**楔形** ——
   可见水头处收成尖端，越往上游越宽；且到达时间场含横向漫流延迟，
   横向 ±40 m 就 T>tField（还没漫到）。所以固定横向偏移采样必然全落干区：
     ±90 m: wet 0/24（全干）、±40 m: wet 3/24，24/24 都在画面内 —— 不是出画。
   改为沿**中心线**先找出湿区上游端点，再投影两端量纵向跨度：
   一定落在湿区，且正好对应「水带占画高」这个反馈量。 */
function rigFill(cam, f, s0, L) {
  const cs = v => Math.max(0, Math.min(L, v));
  const pk = Math.max(f.peak || 1, 1e-3);
  const wetAt = s => {
    const c = cenAt(cs(s));      // 2026-11-14：采样走居中中轴线（湿区中间），不是沟道边
    const w = f.waterY(c.x, c.z, f.tField);
    return { c, w, wet: w.h / pk > 0.005 };
  };
  cam.updateMatrixWorld(true);
  cam.matrixWorldInverse.copy(cam.matrixWorld).invert();
  /* 取样跨度必须跟机位远近匹配（2026-11-13 修）：原来固定取 sWet → s0 的整段
     （最多 900 m），但航拍 back 只有 400~1000 m，画面纵向只覆盖 300~700 m，
     于是三个采样点里两个落到画外、n<2 直接返回 0 —— `rigFill` 长期读 0，
     back 反馈形同失效（audit 里 8 个时刻 fill 全是 0 就是证据）。
     现在按「相机到水头的水平距离」定跨度，5 点等分，全部落在画面覆盖范围内。 */
  const hc0 = cenAt(cs(s0));
  const camD = Math.hypot(cam.position.x - hc0.x, cam.position.z - hc0.z);
  const span = Math.min(900, Math.max(180, camD * 0.55));
  let y0 = 9, y1 = -9, n = 0;
  for (let i = 0; i < 5; i++) {
    const s = cs(s0 - span * i / 4);
    const { c, w, wet } = wetAt(s);
    if (!wet) continue;
    rigTmp.set(c.x, w.y, c.z).project(cam);
    if (rigTmp.z > 1 || Math.abs(rigTmp.x) > 1 || Math.abs(rigTmp.y) > 1) continue;
    n++; y0 = Math.min(y0, rigTmp.y); y1 = Math.max(y1, rigTmp.y);
  }
  rig.fillN = n;
  return n >= 2 ? Math.max(0, Math.min(y1, 1) - Math.max(y0, -1)) / 2 : 0;
}
/* ================= 机位轨迹烘焙（2026-11-13，替代 updateRig 的逐帧求解）=================
   抖动根因（实测，不是猜）：旧机位是「每帧现解」的，四个反馈环互相拉扯 ——
     ① avoid 三选一每帧重算，遮挡罚分在 4 m 临界处来回切 → 高度/侧向逐帧跳变；
     ② pitchMax/pitchMin 每帧改 back，back 一变 groundAt 也变 → py 变 → 俯角再变；
     ③ 高度以「当前时刻水面 + alt」为目标，而水深随帧变 → 高度跟着抖；
     ④ rigFill 再叠一层自动推拉。
   调参治不了这种互锁。根治办法是把求解**搬到离线**：按里程每 40 m 解一个机位
   （高度用固定床面高程，与时间无关），遮挡逐级避让，最后整条轨迹滑动平均。
   运行时只查表 + 线性插值 —— 机位是里程的确定函数，没有任何反馈环，物理上不可能抖。 */
const RIG_STEP = 40;
const RIG_PATH = { follow: null, cine: null, near: null, front: null };

/* s 邻域 (±120 m) 的最低床面：中轴个别段落骑在山脊上，直接取 chanAt(s).y
   会把机位基准抬高几十米；取局部最低更接近真实谷底。
   2026-11-14：这里保留 chanAt（河床基准），横向居中只影响机位与瞄准点，
   不把「谷底高程」换成「断面中心地表高程」，否则机位基准会随横向挪动漂。 */
function rigBedAt(f, s, cs) {
  let m = Infinity;
  for (let d = -120; d <= 120; d += 60) {
    const y = f.chanAt(cs(s + d)).y;
    if (y < m) m = y;
  }
  return m;
}

function bakeRig(mode) {
  const f = flood; if (!f || !f.chanAt) return null;
  const cfg = RIG[mode], L = f.channel.lengthM;
  /* 方向乘数：+1 = 常规（机位在水头后方 s-back、瞄 s+ahead）；
     -1 = 迎面（机位在水头前方 s+back、瞄 s-ahead）。迎面只翻"前后"量，
     侧偏、高度求解、LOS 避让、滑动平均全部复用，不新增抖动来源。 */
  const dir = cfg.dir || 1;
  const cs = v => Math.max(0, Math.min(L, v));
  const n = Math.floor(L / RIG_STEP) + 1;
  /* 1) 全程定一侧：侧移镜头一旦中途换边，画面会瞬间镜像翻转（比抖还难接受）。
     抽样 13 个里程，比较 +lat / −lat 的遮挡总罚分，取小的那一侧。 */
  let penP = 0, penN = 0;
  for (let k = 0; k < 13; k++) {
    const s = cs(L * (0.05 + 0.9 * k / 12));
    const c = cenAt(s), t = rigTangent(s, f, L);
    const a = cenAt(cs(s + dir * cfg.ahead)), bed = rigBedAt(f, s, cs);
    for (const sg of [1, -1]) {
      const x = c.x - t.z * cfg.lat * sg, zz = c.z + t.x * cfg.lat * sg;
      const y = Math.max(bed + cfg.alt, groundAt(x, zz) + (mode === 'front' ? WALL_CLEAR : CAM_AUTO_CLEAR));
      const pen = losPenalty(x, y, zz, a.x, a.y + 25, a.z);
      if (sg > 0) penP += pen; else penN += pen;
    }
  }
  const side = penN < penP ? -1 : 1;
  const pos = new Float32Array(n * 3), tgt = new Float32Array(n * 3);
  for (let k = 0; k < n; k++) {
    const s = Math.min(k * RIG_STEP, L);
    /* 末段微压（2026-11-15，随 v2 前缘跟拍调整）：基准视距已从 3.4 km 改成
       约 1.8 km（见 RIG.follow 注释），末段只需再收 18% / 降 32% 就够——
       原来 -45%/-72% 是给 3 km 外俯瞰补的，套到新基准会变成 985 m / 422 m，
       贴近 near 机位，反而容易怼进谷里。
       只对 follow 生效，cine / near 各有自己的取景口径，不跟着联动。
       值仍在同一条烘焙轨迹里算完，运行时只查表，不新增抖动来源。 */
    const nearK = mode === 'follow' ? smoothstep01(((s / L) - 0.91) / 0.09) : 0;
    const backK = cfg.back * (1 - 0.18 * nearK);   // 1200 → 985（基准已贴近，只再微压）
    const altK = cfg.alt * (1 - 0.32 * nearK);     // 620 → 422
    /* 机位里程 s − dir×back：追拍 dir=+1 落在水头后方，迎面 dir=-1 落在水头前方。
       越界时沿切线**外推**而不是钳到端点 —— 钳到端点会让相机与瞄准点重合、
       斜距只剩侧偏量（「一开场怼在冰面上」）。追拍越的是起点、迎面越的是终点，
       两端各留一份反向外推，保持同一景别。 */
    const spRaw = s - dir * backK, sp = cs(spRaw);
    const t = rigTangent(sp, f, L);
    const c = cenAt(sp), c0 = cenAt(0), cL = cenAt(L);
    const overUp = Math.max(0, -spRaw), overDn = Math.max(0, spRaw - L);
    const ts = cs(s + dir * cfg.ahead), ac = cenAt(ts);
    const bedT = rigBedAt(f, ts, cs);
    // 瞄准抬高量取「床面 +30」与「断面中心地表 +20」的较大者：
    // 横向居中后中心点可能比河床高出几十米，只按床面抬会瞄准到山体里
    const tX = ac.x, tY = Math.max(bedT + 30, ac.y + 20), tZ = ac.z;
    const at = lt => spRaw < 0
      ? { x: c0.x - t.x * overUp - t.z * lt, z: c0.z - t.z * overUp + t.x * lt }
      : spRaw > L
        ? { x: cL.x + t.x * overDn - t.z * lt, z: cL.z + t.z * overDn + t.x * lt }
        : { x: c.x - t.z * lt, z: c.z + t.x * lt };
    /* 2) 高度求解（2026-11-13 重做）。
       旧写法只取「谷底 + alt」，再逐档抬高 —— 在峡谷里同一侧的山脊会横在
       相机与水头之间，实测 28~34% 的节点视线仍被挡，且三档侧偏在节点间跳来
       跳去（lat 1050→630→0），造成每 20 m 达 97 m 的位置折角 —— 这就是抖动。
       新写法：侧偏全程固定；高度先按「本段地形 ±420 m 内最高点 + 140」兜底，
       保证相机在局部山脊之上；仍被挡时再逐级 +160 m，且**记录最优解**而不是
       第一档。上限 bedT + 1.9×alt，避免山区把相机顶到 2 km（那样俯角就成了拍地图）。 */
    const p0 = at(cfg.lat * side);
    const hug = mode === 'front';   // 扑面贴地：跳过「顶到山脊之上」，保住平视机位
    let lmax = -Infinity;
    for (let a = 0; a < 8; a++) {
      const ang = a * Math.PI / 4;
      lmax = Math.max(lmax, terrainTriY(p0.x + Math.cos(ang) * 420, p0.z + Math.sin(ang) * 420));
    }
    const yLo = bedT + altK, yHi = bedT + altK * 1.9;
    // 扑面只贴沟床 + 小余量（不 +lmax140、不 +CAM_AUTO_CLEAR），否则平视变俯视
    const py0 = hug
      ? Math.max(rigBedAt(f, sp, cs) + altK, groundAt(p0.x, p0.z) + WALL_CLEAR)
      : Math.max(yLo, lmax + 140, groundAt(p0.x, p0.z) + CAM_AUTO_CLEAR);
    let px = p0.x, pz = p0.z, py = py0, bestLos = 1e9;
    const rise = hug ? 40 : 160;   // 贴地避让步长收窄，别一抬就把水墙俯成地图
    for (let k2 = 0; k2 <= 3; k2++) {
      const yy = Math.min(py0 + rise * k2, hug ? py0 + 120 : yHi + 400);
      const los = losPenalty(px, yy, pz, tX, tY, tZ);
      if (los < bestLos) { bestLos = los; py = yy; }
      if (los <= 4) { py = yy; break; }
    }
    /* 3) 瞄准点重选（2026-11-13）：如果从这台机位看不到瞄准点 ts 处的沟道点，
       就在前后 ±360 m 内找一个真正能看见的沟道点当目标 —— 否则镜头会
       整整一段对着挡住水头的山嘴。实测这一步把「视线被挡」的节点从 27% 降到个位数。
       迎面模式 ts 在水头后方，这里同样以 ts 为基准向两侧找，方向无关。 */
    let tXf = tX, tYf = tY, tZf = tZ;
    if (!hug && bestLos > 4) {
      let found = false;
      for (let d = 40; d <= 360 && !found; d += 40) {
        for (const sg of [1, -1]) {
          const ss = cs(ts + sg * d), cc = cenAt(ss);
          const cy = cc.y + 30;
          if (losPenalty(px, py, pz, cc.x, cy, cc.z) <= 4) {
            tXf = cc.x; tYf = cy; tZf = cc.z; found = true; break;
          }
        }
      }
    }
    pos[k * 3] = px; pos[k * 3 + 1] = py; pos[k * 3 + 2] = pz;
    tgt[k * 3] = tXf; tgt[k * 3 + 1] = tYf; tgt[k * 3 + 2] = tZf;
  }
  /* 4) 轨迹平滑：机位 ±3 节点（±120 m）、目标点 ±3 节点。逐节点避让会留下
     一阶不连续的台阶，在 60 fps 下就是轻微顿挫。 */
  const sm = (arr, rad) => {
    const out = new Float32Array(arr.length), n3 = arr.length / 3;
    for (let k = 0; k < n3; k++) {
      let sx = 0, sy = 0, sz = 0, m = 0;
      for (let d = -rad; d <= rad; d++) {
        const q = Math.max(0, Math.min(n3 - 1, k + d));
        sx += arr[q * 3]; sy += arr[q * 3 + 1]; sz += arr[q * 3 + 2]; m++;
      }
      out[k * 3] = sx / m; out[k * 3 + 1] = sy / m; out[k * 3 + 2] = sz / m;
    }
    return out;
  };
  RIG_PATH[mode] = { step: RIG_STEP, n, side, pos: sm(pos, 3), tgt: sm(tgt, 3) };
  return RIG_PATH[mode];
}

function rigSample(mode, s, outPos, outAim) {
  const p = RIG_PATH[mode] || bakeRig(mode);
  if (!p) return false;
  const g = Math.max(0, Math.min(p.n - 1.001, s / p.step));
  const i = Math.floor(g), u = g - i, a = i * 3, b = Math.min(i + 1, p.n - 1) * 3;
  outPos.set(p.pos[a] + (p.pos[b] - p.pos[a]) * u,
             p.pos[a + 1] + (p.pos[b + 1] - p.pos[a + 1]) * u,
             p.pos[a + 2] + (p.pos[b + 2] - p.pos[a + 2]) * u);
  outAim.set(p.tgt[a] + (p.tgt[b] - p.tgt[a]) * u,
             p.tgt[a + 1] + (p.tgt[b + 1] - p.tgt[a + 1]) * u,
             p.tgt[a + 2] + (p.tgt[b + 2] - p.tgt[a + 2]) * u);
  return true;
}

function updateRigBaked(dt, mode) {
  const f = flood; if (!f || !f.chanAt) return;
  const cfg = RIG[mode], L = f.channel.lengthM;
  /* ?rigds=<米>：只在验收时把跟拍机位沿轨迹整体前后平移（负 = 退后），
     用来 A/B「机位该退多远才框得住演进体」，不参与默认播放。 */
  const qds = parseFloat(new URLSearchParams(location.search).get('rigds'));
  const DS = Number.isFinite(qds) ? qds : 0;
  const snap = rig.mode !== mode || rig.snap;
  const hd = rigHead(f, L);
  if (snap) {
    rig.mode = mode; rig.snap = false; rig.headS = hd;
    rig.vel = 0; rig.prevHd = hd;
    rig.cam0.copy(camera.position); rig.tgt0.copy(controls.target);
    rig.introT = 0; rig.intro0 = performance.now();
  }
  /* 前缘推进速度（m/墙钟秒）：markerS 是 80 m 步进的，直接差分有台阶，用 EMA 压平。
     默认 1.5× 播放时前缘约 1100~1200 m/s（2026-11-15 全面提速前是 800~900），
     速度只在播放/回拨/换情景时阶跃。 */
  if (!snap && rig.prevHd >= 0 && dt > 1e-4) {
    const v = Math.max(0, Math.min((hd - rig.prevHd) / dt, 6000));
    rig.vel += (v - rig.vel) * (1 - Math.exp(-dt * 6));
  }
  rig.prevHd = hd;
  /* 锚点只增不减：水头物理上不会倒退，但 markerS 在湿区端点切换时会跳几十米；
     旧实现直接喂给 rig.s，镜头就会往回退一下 —— 现在记历史最大值，只允许前进。 */
  if (!(rig.headS >= 0) || hd > rig.headS) rig.headS = hd;
  /* 滞后补偿（2026-11-15）：指数平滑的稳态误差是 v/k，k=2 时前缘 850 m/s 会让
     镜头永远落后 400 多米 —— 这是「镜头一直在后面」的第二个来源，只调大 k 治不了
     （k 太大反而跟着 markerS 的 80 m 台阶抖）。把目标点前移 v/k，稳态误差归零，
     平滑仍在，不引入跳变。回拨 / 暂停时 v→0，补偿自动消失。 */
  const lead = Math.max(0, Math.min(rig.vel / Math.max(cfg.sRate, 0.6), 700));
  const tgtS = Math.min(L, rig.headS + lead);
  rig.s = snap ? tgtS : rig.s + (tgtS - rig.s) * (1 - Math.exp(-dt * cfg.sRate));
  // 迎流时限制滤波滞后，避免高速播放时前锋越过机位。
  if (mode === 'front') rig.s = clamp(rig.s, Math.max(0, hd - 45), Math.min(L, hd + 45));
  if (DS) rig.s = Math.max(0, Math.min(L, rig.s + DS));
  if (!rigSample(mode, rig.s, rig.pos, rig.aim)) return;
  /* 收尾推进（2026-11-14，用户：「镜头就到吉隆口岸就行了」）：
     末段 1.8 km 把机位从「水头后 3.0 km」推到「口岸后 1.3 km、抬高 520」，
     收在口岸被冲击的那一下 —— 否则整段视频的终点是 3 km 外的一个小点。
     不改烘焙轨迹：rig.s 仍是里程的确定函数，这里只是把 pos/aim 往口岸混过去，
     没有反馈环。?endpush=0 关闭。 */
  if (mode === 'front') {
    // 中轴线可能落在干坡上。对前锋附近的湿点按水深加权，避免跟着单个网格跳动。
    const tangent = rigTangent(hd, f, L);
    let sum = 0, x = 0, y = 0, z = 0;
    for (const behind of [0, 45, 90, 135]) {
      const c = cenAt(Math.max(0, hd - behind));
      for (let offset = -225; offset <= 225; offset += 25) {
        const px = c.x - tangent.z * offset, pz = c.z + tangent.x * offset;
        const w = f.waterY(px, pz, f.tField);
        if (w.h < FRONT_H_VIS) continue;
        const weight = Math.sqrt(w.h) / (1 + behind / 90);
        sum += weight;
        x += px * weight;
        y += w.y * weight;
        z += pz * weight;
      }
    }
    if (sum > 0) rig.aim.set(x / sum, y / sum + 12, z / sum);
    rig.pos.y = Math.max(rig.pos.y, rig.aim.y + 55);
    // 沿视线检查近处山坡，反算刚好越过遮挡所需的机位高度。
    for (let i = 1; i <= 10; i++) {
      const u = i / 12;
      rigTmp.lerpVectors(rig.pos, rig.aim, u);
      const gap = groundAt(rigTmp.x, rigTmp.z) + 14 - rigTmp.y;
      if (gap > 0) rig.pos.y += Math.min(gap / (1 - u), 45);
    }
  }
  const ek = (mode === 'follow' && END_PUSH)
    ? smooth(clamp((rig.s - (L - 1800)) / 1300, 0, 1)) : 0;
  if (ek > 0) {
    const c = cenAt(L), tg = rigTangent(L - 240, f, L);
    const ex = c.x - tg.x * 1300, ez = c.z - tg.z * 1300;
    const ey = Math.max(displayY(ex, ez) + 420, c.y + 520);
    rig.pos.lerp(rigTmp.set(ex, ey, ez), ek);
    rig.aim.lerp(rigTmp.set(c.x, c.y + 40, c.z), ek);
  }
  const k = snap ? 1 : 1 - Math.exp(-dt * cfg.posRate);
  const kt = snap ? 1 : 1 - Math.exp(-dt * cfg.tgtRate);
  camera.position.lerp(rig.pos, k);
  controls.target.lerp(rig.aim, kt);
  // 摇臂式切入：按墙钟计时（SwiftShader 只有 0.25 fps，用 dt 累加会把 1.6 s 拖到几十秒）
  if (rig.introT < 1) {
    rig.introT = Math.min(1, (performance.now() - rig.intro0) / (cfg.intro * 1000));
    const e = smooth(rig.introT);
    camera.position.lerpVectors(rig.cam0, rig.pos, e);
    controls.target.lerpVectors(rig.tgt0, rig.aim, e);
  }
  camera.lookAt(controls.target);
  rig.fill = rig.introT >= 1 ? rigFill(camera, f, rig.s, L) : 0;
  rig.dbg = { mode, step: RIG_STEP, s: Math.round(rig.s), head: Math.round(rig.headS),
              side: RIG_PATH[mode] ? RIG_PATH[mode].side : 0,
              fill: +rig.fill.toFixed(2), intro: +rig.introT.toFixed(2),
              clear: +(camera.position.y - groundAt(camera.position.x, camera.position.z)).toFixed(1) };
}

/* 以下 updateRig 是 2026-11-13 之前的逐帧求解版，已由 updateRigBaked 取代。
   保留代码作为对照（?legacyRig=1 时仍可用），不再被默认路径调用。 */
function updateRig(dt, mode) {
  const f = flood; if (!f || !f.chanAt) return;
  const cfg = RIG[mode], L = f.channel.lengthM;
  const cs = v => Math.max(0, Math.min(L, v));
  const snap = rig.mode !== mode || rig.snap;
  if (snap) {
    rig.mode = mode; rig.s = rigHead(f, L); rig.snap = false;
    rig.cam0.copy(camera.position); rig.tgt0.copy(controls.target);
    rig.introT = 0; rig.intro0 = performance.now();
  } else {
    rig.s += (rigHead(f, L) - rig.s) * (1 - Math.exp(-dt * cfg.sRate));
  }
  /* 源区机位（2026-11-12 用户指正）：冰崩源已挪到沟道起点北偏西 3.5 km 的山背后，
     常规 2.4 km 斜距根本框不到它，画面里只剩一片雪坡 —— 就是「一开场怼在冰川面上」。
     s 很小时把机位沿沟道再退 2.6 km、并抬高 1.15 km（俯角约 27°），让「山背后的冰体」
     与「山脚下待冲的沟道」同时入画；s > 2600 m 后线性归位到常规航拍参数。 */
  const srcK = mode === 'follow' ? clamp(1 - rig.s / 2600, 0, 1) : 0;
  const backUse = cfg.back + 2600 * srcK;
  const altUse = cfg.alt ? cfg.alt + 1150 * srcK : 0;
  if (snap) rig.back = backUse;
  // fill 反馈只做 ±6% 微调（原 ±18% 会把 back 拉得忽远忽近，俯角跟着抖）
  else if (rig.fill > 0 && cfg.fill > 0) rig.back = clamp(rig.back * clamp(rig.fill / cfg.fill, 0.94, 1.06),
                                          cfg.backMin + 2600 * srcK, cfg.backMax + 2600 * srcK);
  /* 机位点：常规取 s−back；源区（s < back）时沿沟道切线**反向外推**到起点之外，
     而不是把里程钳到 0。钳到 0 会让相机和瞄准点几乎重合、斜距只剩侧偏量，
     等于把镜头怼在冰川面上 —— 这是「一开始推演贴太近」的直接原因。
     place() 抽成函数是为了让下面的「遮挡回避」能反复试算备选机位（反侧 / 抬高 / 推近），
     保证三种备选与主路径用的是同一套外推、贴地、离地兜底规则。 */
  const aS = cs(rig.s + cfg.ahead), ac = f.chanAt(aS), aw = f.waterY(ac.x, ac.z, f.tField);
  const place = (bk, lt, al) => {
    const scR = rig.s - bk, sc2 = cs(scR), t2 = rigTangent(sc2, f, L);
    let x, z;
    if (scR < 0) {
      const c0 = f.chanAt(0), over = -scR;   // 切线指向下游，上游要取负
      x = c0.x - t2.x * over - t2.z * lt;
      z = c0.z - t2.z * over + t2.x * lt;
    } else {
      const c = f.chanAt(sc2);
      x = c.x - t2.z * lt;
      z = c.z + t2.x * lt;
    }
    let y = cfg.alt
      ? aw.y + al
      : aw.y + 20 + Math.hypot(x - ac.x, z - ac.z) * Math.tan(cfg.pitch * Math.PI / 180);
    y = Math.max(y, groundAt(x, z) + CAM_AUTO_CLEAR);
    return { x, y, z };
  };
  let P = place(rig.back, cfg.lat, altUse);
  let px = P.x, py = P.y, pz = P.z;
  /* 山体遮挡回避（2026-11-13）。audit 实测旧航拍（back 430）在 t=360 有 9 个采样点被
     山体切断、最深挡 40 m —— 观众看到的就是「水头被山吃掉」，也就是用户说的山体欺负。
     无人机航拍的通行做法不是硬撞，而是逐级避让：
       ① 换边：弯道内侧岸壁挡视线时，改走沟道另一侧（判定要省 30 m 才换，防抖）；
       ② 抬高：每次 +150 m、最多 +450 m —— 再高俯角就变成「正上方拍地图」，比被挡还难看；
       ③ 推近：峡谷两侧都不通时把 back 缩到 60%，从山脊这侧切进去。
     判定 = losPenalty()：沿相机→可见水头 14 等分采样地形，越过视线即记挡。
     三种备选的位移最终都经由 camera.position.lerp 平滑，不会瞬移。 */
  let losPen = 0, avoidMode = '', raised = 0, latFinal = cfg.lat;
  if (cfg.avoid && srcK < 0.5) {
    const hp = f.chanAt(cs(rigHead(f, L))), hw = f.waterY(hp.x, hp.z, f.tField);
    const hy = hw.y + 20;
    losPen = losPenalty(px, py, pz, hp.x, hy, hp.z);
    if (losPen > 4) {
      const sP = place(rig.back, -cfg.lat, altUse);
      const sPen = losPenalty(sP.x, sP.y, sP.z, hp.x, hy, hp.z);
      if (sPen < losPen - 30) {
        P = sP; px = P.x; py = P.y; pz = P.z; losPen = sPen; avoidMode = 'side';
        latFinal = -cfg.lat;
      }
    }
    const latUse = avoidMode === 'side' ? -cfg.lat : cfg.lat;
    for (let i = 1; i <= 3 && losPen > 4; i++) {
      const uP = place(rig.back, latUse, altUse + 150 * i);
      const uPen = losPenalty(uP.x, uP.y, uP.z, hp.x, hy, hp.z);
      if (uPen < losPen) {
        P = uP; px = P.x; py = P.y; pz = P.z; losPen = uPen;
        raised = 150 * i; avoidMode = 'raise';
      }
    }
    if (losPen > 4) {
      const nP = place(Math.max(rig.back * 0.6, cfg.backMin * 0.7), latUse, altUse + raised);
      const nPen = losPenalty(nP.x, nP.y, nP.z, hp.x, hy, hp.z);
      if (nPen < losPen) {
        P = nP; px = P.x; py = P.y; pz = P.z; losPen = nPen; avoidMode = 'near';
      }
    }
  }
  /* 俯角约束（2026-11-13）：目标高度是「水面上方 alt」，但离地兜底会把相机推到
     山脊之上 —— 实测俯角因此从 20.1° 跳到 54.6°，观感就是无人机忽高忽低。
     这里不降高度（再降就穿山），改用**景别**把俯角拉回 [pitchMin, pitchMax]：
     俯角过大就后退、过小就推近，幅度按 atan2(Δy, 水平距) 反解。
     每帧最多 ±400 m，位置本身还有 lerp，所以不会瞬移。 */
  if (cfg.pitchMax || cfg.pitchMin) {
    const dyT = py - (aw.y + 20);
    const hz0 = Math.hypot(px - ac.x, pz - ac.z);
    const pNow = Math.atan2(dyT, Math.max(hz0, 1)) * 180 / Math.PI;
    const pMax = cfg.pitchMax || 90, pMin = cfg.pitchMin || 6;
    let nb = rig.back;
    if (pNow > pMax) nb = Math.max(nb, dyT / Math.tan(pMax * Math.PI / 180));
    else if (pNow < pMin) nb = Math.min(nb, dyT / Math.tan(pMin * Math.PI / 180));
    nb = clamp(nb, cfg.backMin + 2600 * srcK, cfg.backMax + 2600 * srcK);
    nb = clamp(nb, rig.back - 400, rig.back + 400);
    if (Math.abs(nb - rig.back) > 1) {
      rig.back = nb;
      P = place(nb, latFinal, altUse + raised);
      px = P.x; py = P.y; pz = P.z;
    }
  }
  let tgtX = ac.x, tgtY = aw.y + 20, tgtZ = ac.z;
  let horiz = Math.hypot(px - ac.x, pz - ac.z);
  /* 源区回望机位（2026-11-12）：冰崩源已挪到沟道起点北偏西 3.5 km 的山背后。
     常规沿沟道后退的机位在源区会退到雪原上、背对冰体，画面只剩一屏雪坡。
     源区（s 小）时改成「站在冰源—起点连线的起点一侧 4.3 km 处回望」：
     画面前景是待冲的沟道口，中景是那道山脊，远景是山背后露头的冰体 ——
     冰崩「从山的另一边起、越过山脊冲进河谷」的空间关系一眼能看懂。 */
  if (srcK > 0.001) {
    const c0 = f.chanAt(0);
    const gx2 = xOf(GLACIER_LL[0]), gz2 = zOf(GLACIER_LL[1]);
    const gy2 = displayY(gx2, gz2);
    let dx = c0.x - gx2, dz = c0.z - gz2;
    const dl = Math.hypot(dx, dz) || 1; dx /= dl; dz /= dl;
    const sx2 = c0.x + dx * 7000, sz2 = c0.z + dz * 7000;
    // 源区要「一眼看懂」：冰源在起点正北 2.3 km 的 6911 m 峰顶，比沟道口高 1666 m。
    // 机位近到 4 km 时山脊正好卡在画面上缘、把山后的冰体裁掉（实测过 4 km / 3 km 两档），
    // 所以退到 7 km、抬到沟道口以上 4.5 km（俯角约 24°）：整座山连同山顶冰体和
    // 山脚的沟道口一起入画，冰崩「从山那边崩下来」的完整路径才读得出来。
    // s>2600 m 后这一段线性归位到常规航拍参数，不影响后续跟拍。
    const sy2 = Math.max(c0.y + 4500, groundAt(sx2, sz2) + CAM_AUTO_CLEAR);
    px = lerp(px, sx2, srcK); pz = lerp(pz, sz2, srcK); py = lerp(py, sy2, srcK);
    horiz = Math.hypot(px - ac.x, pz - ac.z);
    tgtX = lerp(ac.x, (c0.x + gx2) / 2, srcK);
    tgtZ = lerp(ac.z, (c0.z + gz2) / 2, srcK);
    tgtY = lerp(aw.y + 20, (c0.y + gy2) / 2 + 60, srcK);
  }
  const pitchNow = Math.atan2(py - (aw.y + 20), Math.max(horiz, 1)) * 180 / Math.PI;
  rig.pos.set(px, py, pz); rig.aim.set(tgtX, tgtY, tgtZ);
  const k = snap ? 1 : 1 - Math.exp(-dt * cfg.posRate);
  const kt = snap ? 1 : 1 - Math.exp(-dt * cfg.tgtRate);
  camera.position.lerp(rig.pos, k);
  controls.target.lerp(rig.aim, kt);
  // 摇臂式切入：按墙钟计时而不是钳制后的 dt —— 无头 SwiftShader 只有 0.25 fps，
  // 用 dt(≤0.1) 累加会让 1.5 s 的过渡拖到十几帧、几十秒都走不完。
  // 真机 60 fps 时两条路径观感一致，仍是平滑推入。
  if (rig.introT < 1) {
    rig.introT = Math.min(1, (performance.now() - rig.intro0) / (cfg.intro * 1000));
    const e = smooth(rig.introT);
    camera.position.lerpVectors(rig.cam0, rig.pos, e);
    controls.target.lerpVectors(rig.tgt0, rig.aim, e);
  }
  camera.lookAt(controls.target);
  // 过渡帧里相机还在半路，测出来的占画高是假值，会误导 back 反馈；等落位再测。
  rig.fill = rig.introT >= 1 ? rigFill(camera, f, rig.s, L) : 0;
  rig.dbg = { mode, back: Math.round(rig.back), pitch: +pitchNow.toFixed(1), s: Math.round(rig.s),
              fill: +rig.fill.toFixed(2), intro: +rig.introT.toFixed(2),
              los: Math.round(losPen), avoid: avoidMode || null,
              clear: +(camera.position.y - groundAt(camera.position.x, camera.position.z)).toFixed(1) };
}
function updateDisasterFollow(dt) {
  if (followSnap) { rig.snap = true; followSnap = false; }
  updateRigBaked(dt, CAM_PRESET);
}
function updateCineCamera(dt) {
  if (cineSnap) { rig.snap = true; cineSnap = false; }
  updateRigBaked(dt, 'cine');
}
function updateFrontCamera(dt) {
  if (frontSnap) { rig.snap = true; frontSnap = false; }
  updateRigBaked(dt, 'front');
}
function syncViewBtns(which) {
  for (const [id, mode] of [['btn-ov','overview'], ['btn-flood','cine'], ['btn-front','front']]) {
    const btn = $(id);
    btn.classList.toggle('active', which === mode);
    btn.setAttribute('aria-pressed', String(which === mode));
  }
}
/* 两种跟拍共用的图层/运镜准备：开跟拍时强制打开洪水实景三图层、关静态场、
   停自动旋转和飞行；关时只恢复图层，不碰时间轴。 */
function prepareFollowLayers() {
  if (state.engine !== 'three') setEngine('three');
  state.layers.flood = true;
  state.layers.debris = true;
  state.layers.spray = true;
  state.layers.field = false;
  $('layer-list').querySelectorAll('input').forEach(el => {
    el.checked = !!state.layers[el.dataset.layer];
  });
  applyLayers();
  autoFly = false;
  state.rotating = false;
  controls.autoRotate = false;
  $('btn-rotate').classList.remove('active');
}
function enableCine(on) {
  if (on && frontCam) { frontCam = false; frontSnap = false; }  // 三态互斥
  cineCam = on;
  cineSnap = on;
  syncViewBtns(on ? 'cine' : null);
  if (on) {
    prepareFollowLayers();
    pushLog('洪水航拍已开启：镜头在水头侧后方跟随推进，再次点击侧后跟拍可退出。', 'info', state.t);
  } else {
    applyLayers();
    pushLog('退出洪水航拍，回到自由视角。', 'info', state.t);
  }
}
function enableFront(on) {
  if (on && cineCam) { cineCam = false; cineSnap = false; }  // 三态互斥
  frontCam = on;
  frontSnap = on;
  syncViewBtns(on ? 'front' : null);
  if (on) {
    prepareFollowLayers();
    pushLog('迎流视角已开启，镜头从下游朝向前锋，随前锋后退。', 'info', state.t);
  } else {
    applyLayers();
    pushLog('退出迎流视角，回到自由视角。', 'info', state.t);
  }
}
const markFloodJump = () => { if (flood) flood.markJump(); };

/* ------------------------------ UI ------------------------------ */
/* 阶段刻度上的时刻必须跟**当前情景总历时**走（2026-11-15）。
   原来写死 `s.r * BASE_TOTAL`（1.8 亿基准的 505 s），只要滑块不是 1.8 亿，
   刻度上印的时刻就和指针 / 时钟对不上（如 1.2 亿时总历时 585 s，
   第 6 阶段实际发生在 10:58，刻度却还印 10:55）。 */
function syncStageTimes() {
  const total = interpScenario(state.vol).arrival;
  document.querySelectorAll('#stage-list .stage-time').forEach((el, i) => {
    el.textContent = fmtClock(STAGES[i].r * total);
  });
}
function buildUI() {
  const total0 = interpScenario(state.vol).arrival;
  $('stage-list').innerHTML = STAGES.map((s, i) => `
    <div class="stage-item" data-idx="${i}">
      <span class="stage-num">${i + 1}</span>
      <span class="stage-txt"><b>${s.name}</b></span>
      <small class="stage-time">${fmtClock(s.r * total0)}</small>
    </div>`).join('');
  $('stage-list').querySelectorAll('.stage-item').forEach(el => {
    el.addEventListener('click', () => jumpToStage(+el.dataset.idx));
  });

  // 图层按组渲染：组标题 + 两列开关，避免复选框平铺成一堵墙
  const groups = [];
  LAYERS.forEach(l => {
    let g = groups.find(x => x.name === l.group);
    if (!g) groups.push(g = { name: l.group, items: [] });
    g.items.push(l);
  });
  $('layer-list').innerHTML = groups.map(g => `
    <div class="lg-title">${g.name}</div>
    <div class="lg-grid">${g.items.map(l => `
      <label class="layer-item"><input type="checkbox" data-layer="${l.id}" ${l.on ? 'checked' : ''}>${l.label}</label>`).join('')}
    </div>`).join('');
  $('layer-count').textContent = `${LAYERS.filter(l => l.on).length}/${LAYERS.length} 开启`;
  $('layer-list').querySelectorAll('input').forEach(el => {
    el.addEventListener('change', () => {
      const l = LAYERS.find(x => x.id === el.dataset.layer);
      state.layers[el.dataset.layer] = el.checked;
      if (l && l.alias) l.alias.forEach(k => { state.layers[k] = el.checked; });
      applyLayers();
    });
  });

  $('speeds').innerHTML = SPEEDS.map(s =>
    `<button class="speed ${s === state.speed ? 'active' : ''}" data-speed="${s}">${s}×</button>`).join('');
  $('speeds').querySelectorAll('.speed').forEach(el => {
    el.addEventListener('click', () => {
      state.speed = +el.dataset.speed;
      $('speeds').querySelectorAll('.speed').forEach(b => b.classList.toggle('active', b === el));
    });
  });

  $('sect-body').innerHTML = SECTIONS.map((s, i) => `
    <tr data-sec="${i}"><td>${s.name}</td><td>${s.q.toFixed(2)}</td><td>${s.depth.toFixed(2)}</td><td>${s.v.toFixed(2)}</td><td>${s.vmax.toFixed(2)}</td></tr>`).join('');

  $('tl-marks').innerHTML = STAGES.map((s, i) =>
    `<div class="tl-mark" data-idx="${i}" style="left:${s.r * 100}%"></div>`).join('');
  $('tl-marks').querySelectorAll('.tl-mark').forEach(el => {
    el.addEventListener('click', ev => { ev.stopPropagation(); jumpToStage(+el.dataset.idx); });
  });

  drawSpark();
}

/* 表 4 的两个响应量各给一张 ECharts 小图，并排放：
   左「到达时间」随物源增大而变短，右「洪峰流量」随物源增大而变长。
   原先用双 y 轴把两条曲线叠在一张图里，会被读成「洪峰比到达时间低」，
   所以拆成两张单轴图；图上不写数值（上方 4 个数字卡已经有了），
   只画曲线 + 当前位置的红色虚线与高亮点，避免同一数字出现两遍。 */
const rgbaOf = (hex, a) => {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
};

function sparkOption(name, unit, color, key, now, digits) {
  // 只画到当前案例规模（VOL_UI_MAX）为止：横轴收到 1.20 后若仍塞 8 个点，
  // 1.30 / 1.60 / 1.80 会被裁到画外、右侧留一片空白。
  // 上界若落在两个工况点之间，补一个插值点，让曲线真正走到右端。
  const data = SCENARIOS.filter(x => x.v <= VOL_UI_MAX + 1e-9)
    .map(x => [x.v, +key(x).toFixed(digits)]);
  const lastV = data.length ? data[data.length - 1][0] : VOL_UI_MIN;
  if (VOL_UI_MAX - lastV > 1e-6) {
    data.push([VOL_UI_MAX, +key(interpScenario(VOL_UI_MAX)).toFixed(digits)]);
  }
  const legendName = `${name} / ${unit}`;
  return {
    animationDuration: 280,
    grid: { left: 1, right: 8, top: 24, bottom: 4, containLabel: true },
    legend: {
      data: [legendName], left: 0, top: 0, itemWidth: 9, itemHeight: 6,
      itemGap: 4, icon: 'roundRect',
      textStyle: { fontSize: 9, color: '#b7c6dc' },
    },
    tooltip: {
      trigger: 'axis', confine: true,
      backgroundColor: 'rgba(10,20,36,.94)', borderColor: '#2f4564', borderWidth: 1,
      padding: [5, 7],
      textStyle: { fontSize: 10, color: '#e6edf7' },
      formatter: p => `${p[0].data[0].toFixed(2)} 亿 m³<br/>${name} ${p[0].data[1].toFixed(digits)} ${unit}`,
    },
    xAxis: {
      type: 'value', min: VOL_UI_MIN, max: VOL_UI_MAX, splitLine: { show: false },
      axisLine: { lineStyle: { color: '#2f4564' } }, axisTick: { show: false },
      axisLabel: {
        fontSize: 8, color: '#8496b0', margin: 5,
        formatter: v => (Math.abs(v - VOL_UI_MIN) < 1e-6 || Math.abs(v - VOL_UI_MAX) < 1e-6)
          ? v.toFixed(1) : '',
      },
    },
    yAxis: {
      type: 'value', splitNumber: 2,
      axisLine: { show: false }, axisTick: { show: false },
      axisLabel: { fontSize: 8, color: '#8496b0', margin: 4, formatter: v => Math.round(v * 10) / 10 },
      splitLine: { lineStyle: { color: 'rgba(47,69,100,.5)', type: 'dashed' } },
    },
    series: [{
      name: legendName, type: 'line', data, smooth: true,
      symbol: 'circle', symbolSize: 3.2,
      lineStyle: { width: 1.6, color }, itemStyle: { color },
      areaStyle: {
        color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
          { offset: 0, color: rgbaOf(color, .26) },
          { offset: 1, color: rgbaOf(color, 0) },
        ]),
      },
      markLine: {
        silent: true, symbol: 'none',
        lineStyle: { color: '#f87171', width: 1, type: 'dashed', opacity: .75 },
        label: { show: false }, data: [{ xAxis: state.vol }],
      },
      markPoint: {
        symbol: 'circle', symbolSize: 7, silent: true,
        data: [{ coord: [state.vol, +now.toFixed(digits)] }],
        itemStyle: { color, borderColor: '#0a1424', borderWidth: 1.4 },
        label: { show: false },
      },
    }],
  };
}

function drawSpark() {
  if (!window.echarts) {
    // 本地静态服务器是单线程的：与地形/影像同时抢连接时 echarts.min.js 可能被拒，
    // 这里补拉一次，避免图表区留一片空白。
    if (!drawSpark.retried) {
      drawSpark.retried = true;
      const tag = document.createElement('script');
      tag.src = './lib/echarts.min.js?r=' + Date.now();
      tag.onload = () => drawSpark();
      document.head.appendChild(tag);
    }
    return;
  }
  const hostA = $('spark-arrival'), hostB = $('spark-q');
  if (!hostA || !hostB) return;
  if (!chartArrival) chartArrival = echarts.init(hostA, null, { renderer: 'canvas' });
  if (!chartFlow) chartFlow = echarts.init(hostB, null, { renderer: 'canvas' });
  const s = interpScenario(state.vol);
  chartArrival.setOption(
    sparkOption('到达时间', 'min', '#7dd3fc', x => x.arrival / 60, s.arrival / 60, 1), true);
  chartFlow.setOption(
    sparkOption('洪峰流量', '万m³/s', '#fbbf24', x => x.q, s.q, 2), true);
}

function applyLayers() {
  const L = state.layers;
  // 卫星影像关 → 切到 DEM 晕渲底图（同一套真实高程，不新建几何）
  terrainMat.map = L.imagery ? texSat : texHill;
  terrainMat.color.setHex(L.imagery ? 0xffffff : 0xd9dde0);
  terrainMat.needsUpdate = true;
  // 程序化细节由 uniform 开关控制，不重建几何、不换材质。
  // 岸边细节着色器画的是「常水位河道 + 规则 V 形流纹 + 白泡沫带」，
  // 洪水层开启时必须压掉，否则规则白纹会盖在真实水面上像一块编织布。
  bankUniforms.uBankOn.value = L.bank && !L.flood ? 1 : 0;
  contourMesh.visible = L.contour;
  // 跟拍模式隐藏彩色态势叠加层：贴近灾害时巨大的前锋球 / 圆环示意符号
  // 会盖住真实水面与地形，正是「看不到灾害」的另一半原因
  hazardMesh.visible = L.hazard && !immersiveCam();
  hazardGlow.visible = L.hazard && !immersiveCam();
  // 实景洪水水面开时，旧的「示意流深场」自动让位，避免两层水叠在一起
  flowMesh.visible = L.field && !L.flood;
  if (flood) flood.setLayers(L);
  frontMarker.visible = L.channel && !cineCam && !frontCam && !rigStatic;   // 跟拍里保留，见主循环注释
  channelLine.visible = L.channel && !immersiveCam();
  glacierGroup.visible = L.glacier;
  if (iceTrackMesh) iceTrackMesh.visible = L.glacier;
  // 堰塞湖蓝饼、受灾范围圈、节点小球与地名标签也都是态势标注，一并收掉
  lakeMesh.visible = L.lake && !immersiveCam();
  impactRing.visible = L.lake && !immersiveCam();
  impactFill.visible = L.lake && !immersiveCam();
  nodeGroup.visible = L.nodes && !immersiveCam();
  labelEls.forEach(el => { el.style.display = L.labels && !immersiveCam() ? '' : 'none'; });
  // 图层计数跟着实际勾选数走（含别名位），不在每个入口各写一遍
  $('layer-count').textContent = `${LAYERS.filter(x => L[x.id]).length}/${LAYERS.length} 开启`;
  if (state.engine === 'cesium') syncCesiumLayers();
}

function updatePanels(f) {
  const s = f.s, st = STAGES[f.stageIdx];
  // 画面左上只报「第几阶段 + 阶段名 + 一句话机理」；
  // 时钟交给底部时间轴（唯一读数），避免同一时刻在页面上出现三遍。
  $('hud-idx').textContent = `${f.stageIdx + 1}/${STAGES.length}`;
  $('hud-stage').textContent = st.name;
  $('hud-desc').textContent = st.desc;
  $('stage-hud').classList.toggle('crit', st.lvl === 'crit');
  const node = NODES.find(n => n.id === st.node);
  $('focus-name').textContent = node.name;
  $('focus-sub').textContent = node.sub;
  // 前缘行程三项：累计传播 / 当前高程 / 距口岸。
  // 已删：当前时刻（=时间轴）、当前断面名（=上方标题）、口岸洪峰（=右侧情景卡洪峰流量）
  /* 2026-11-15：「累计传播 / 当前高程」改成跟球走（球 = 水面可见前缘）。
     原来这两项用论文剖面 frontPath(ratio)，而球跟排列时间场 —— 两者实测差 2~7 km，
     会出现「球在 17.6 km、卡片写 13.9 km」这种自相矛盾。以画面为准。
     「距口岸」是剩余时间（表 4 插值），仍按论文口径，不参与换算。 */
  const uiM = uiFrontM > 0 ? uiFrontM : f.path * channel.lengthM;
  const uiC = chanAt(uiM);
  const uiElev = heights ? trueHeight(uiC.lon, uiC.lat) : f.elev;
  $('kpi-grid').innerHTML = [
    { k: '累计传播', v: (uiM / 1000).toFixed(1), u: 'km', e: '沟道弧长' },
    { k: '当前高程', v: Math.round(uiElev), u: 'm', e: 'DEM 采样' },
    { k: '距口岸', v: fmtDur(f.remain).replace(' min ', ':').replace(' s', ''), u: '', e: '表 4 插值' },
  ].map(x => `<div class="kpi"><span>${x.k}</span><b>${x.v}<small>${x.u}</small></b><em>${x.e}</em></div>`).join('');
  $('scenario-kpi').innerHTML = [
    { k: '到达时间', v: fmtDur(s.arrival), u: '' },
    { k: '平均流深', v: s.depth.toFixed(2), u: 'm' },
    { k: '最大流速', v: s.vmax.toFixed(2), u: 'm/s' },
    { k: '洪峰流量', v: s.q.toFixed(2), u: '万m³/s' },
  ].map(x => `<div class="sk"><span>${x.k}</span><b>${x.v}<small>${x.u}</small></b></div>`).join('');
  $('vol-value').textContent = state.vol.toFixed(2);
  $('tl-time').textContent = f.clock;
  $('tl-total').textContent = `总历时 ${fmtDur(f.total)}`;
  $('tl-fill').style.width = `${f.ratio * 100}%`;
  $('tl-cursor').style.left = `${f.ratio * 100}%`;
  document.querySelectorAll('.stage-item').forEach((el, i) => el.classList.toggle('active', i === f.stageIdx));
  const secName = f.section ? f.section.name : '';
  $('sect-body').querySelectorAll('tr').forEach(tr => {
    tr.classList.toggle('active', SECTIONS[+tr.dataset.sec].name === secName);
  });
}

/* 播控条下方的「各时刻发生了什么」小字行已按用户要求整块删除。
   保留函数签名作为空实现，调用点不必逐个删（异常另有 #fatal 与 Cesium 加载框）。 */
function pushLog() {}

/* 冲击暗角（2026-11-15）：冲击瞬间把画面四周压暗，视线被收拢到口岸那一点，
   让爆散的浪花与机震更「聚焦」。纯 CSS 叠加层，零渲染开销；
   由冲击触发点设为 1、1.1 s 后落回 0.45，时间轴回拨到 0.9 之前复位为 0。 */
function setVignette(a) {
  const el = $('vignette');
  if (el) el.style.opacity = String(a);
}
function onStageChange(idx, f) {
  // 阶段切换不再写一行日志：阶段名已经在画面左上 HUD 和左侧列表高亮里出现，
  // 再往状态行塞一遍就是同一句话出现三次。状态行只留给「操作 / 异常 / 就绪」。
  // 播放时的镜头由 updateDisasterFollow 逐帧连续跟随灾害体，不再按阶段 flyToNode
  // —— 阶段跳飞正是「镜头晃动 / 看不到灾害」的根因；Cesium 侧由地球自身运镜。
}
function jumpToStage(idx) {
  const f = computeFrame(0, state.vol);
  state.t = STAGES[idx].r * f.total;
  autoFly = false; markFloodJump();
  lastStageIdx = stageIndexAt(state.t / f.total);
  if (state.engine !== 'cesium') flyToNode(NODES.findIndex(n => n.id === STAGES[idx].node));
  pushLog(`跳转至阶段 ${idx + 1}：${STAGES[idx].name}`, 'info', state.t);
  refresh();
}
function jumpToNode(idx) {
  const f = computeFrame(0, state.vol);
  const target = NODES[idx].t;
  let best = 0, bd = Infinity;
  for (let i = 0; i <= 200; i++) {
    const r = i / 200;
    const d = Math.abs(frontPath(r) - target);
    if (d < bd) { bd = d; best = r; }
  }
  state.t = best * f.total;
  autoFly = false; markFloodJump();
  lastStageIdx = stageIndexAt(best);
  if (state.engine !== 'cesium') flyToNode(idx);
  pushLog(`聚焦：${NODES[idx].name}`, 'info', state.t);
  refresh();
}
function bindEvents() {
  // 普通「播放/暂停」不抢机位：相机保持当前视角（含进入系统时默认开启的自动旋转）。
  // 「全链条自动推演」按钮另行切到洪水航拍（见下方 btn-replay），两者不要混。
  // 用户手动拖画布由 onUserTakeover 接管，随时能停掉自动运镜/旋转。
  $('btn-play').addEventListener('click', () => {
    state.playing = !state.playing;
    /* 2026-11-15 改：普通播放也跟拍前缘。
       旧版这里写的是 autoFly = false（「普通播放不抢机位」），后果是球一路往前跑、
       镜头原地不动 —— 用户原话「球跑走了，你还在看后面，我看不到这个泥石流」。
       现在开始播放就接管镜头，按 RIG.follow 沿着「泥石流最前缘」连续推。
       暂停时**不清** autoFly：镜头停在原位，再点播放从同一处接着跟，不会跳回去。
       用户随时可拖画布（onUserTakeover）或点重置视角 / 全景俯拍退出跟拍。 */
    if (state.playing) autoFly = true;
    flight = null; followSnap = false;
    // 播放不改视角按钮高亮：跟拍不算「洪水航拍」，也没有对应按钮
    if (state.playing) syncViewBtns(cineCam ? 'cine' : frontCam ? 'front' : null);
    $('btn-play').textContent = state.playing ? '暂停' : '播放';
    if (state.playing && state.t >= computeFrame(0, state.vol).total - 1) state.t = 0;
  });
  $('btn-prev').addEventListener('click', () => { autoFly = false; markFloodJump(); state.t = Math.max(0, state.t - 30); refresh(); });
  $('btn-next').addEventListener('click', () => {
    autoFly = false; markFloodJump();
    state.t = Math.min(computeFrame(0, state.vol).total, state.t + 30);
    refresh();
  });
  $('btn-replay').addEventListener('click', () => {
    state.t = 0; state.playing = true; autoFly = false; lastStageIdx = -1; markFloodJump();
    $('btn-play').textContent = '暂停';
    flight = null; followSnap = false;
    if (state.engine === 'cesium') resetCesiumView();
    // 2026-11-14 用户：全链条推演默认用「洪水航拍」视角，不再是静态默认机位。
    // enableCine 内部会切图层、关自动旋转、点亮航拍按钮；已在航拍时不重复开启。
    else if (!cineCam && !frontCam) enableCine(true);
    refresh();
  });
  $('btn-reset').addEventListener('click', resetView);
  $('btn-flood').addEventListener('click', () => enableCine(!cineCam));
  $('btn-front').addEventListener('click', () => enableFront(!frontCam));
  /* 全景俯拍（2026-11-13 用户要求）：与「洪水航拍」并列的第二个成片视角。
     只做视角切换 —— 不重置时间轴、不重播水面，推演播到一半也能随时切回全景看全局。 */
  $('btn-ov').addEventListener('click', () => {
    if (state.engine !== 'three') setEngine('three');
    if (cineCam) enableCine(false);
    if (frontCam) enableFront(false);
    autoFly = false; flight = null; followSnap = false;
    state.rotating = false;
    controls.autoRotate = false;
    $('btn-rotate').classList.remove('active');
    applyOverviewCam(true, OV_POSE);   // 全景俯拍按钮 = 俯视，与重置视角分开
    syncViewBtns('overview');
    pushLog('已切到全景俯拍：俯视整条沟道与淹没范围', 'info', state.t);
  });
  $('btn-rotate').addEventListener('click', () => {
    const next = !state.rotating;
    // 航拍/迎面与自动旋转互斥：两者都改相机，叠加会抖。开旋转先退出跟拍。
    if (next && cineCam) enableCine(false);
    if (next && frontCam) enableFront(false);
    if (next) syncViewBtns(null);
    state.rotating = next;
    controls.autoRotate = next;
    $('btn-rotate').classList.toggle('active', next);
  });
  $('btn-about').addEventListener('click', () => $('about').classList.remove('hidden'));
  $('btn-about-close').addEventListener('click', () => $('about').classList.add('hidden'));
  $('about').addEventListener('click', e => { if (e.target === $('about')) $('about').classList.add('hidden'); });
  $('vol-slider').addEventListener('input', e => {
    state.vol = +e.target.value;
    const f = computeFrame(0, state.vol);
    state.t = Math.min(state.t, f.total);
    markFloodJump();
    syncStageTimes();   // 总历时变了，阶段刻度上的时刻跟着重算
    drawSpark();
    refresh();
  });
  $('tl-track').addEventListener('click', e => {
    const rect = $('tl-track').getBoundingClientRect();
    const r = clamp((e.clientX - rect.left) / rect.width, 0, 1);
    state.t = r * computeFrame(0, state.vol).total;
    autoFly = false; markFloodJump();
    lastStageIdx = stageIndexAt(r);
    refresh();
  });
  $('engine-switch').querySelectorAll('.engine-btn').forEach(b => {
    b.addEventListener('click', () => setEngine(b.dataset.engine));
  });
  $('btn-autocam').addEventListener('click', () => {
    state.autoCam = !state.autoCam;
    $('btn-autocam').classList.toggle('active', state.autoCam);
    postCesium({ type: 'setAutoCam', value: state.autoCam });
  });
}

/* ------------------------------ Cesium 双视图同步 ------------------------------ */
function postCesium(msg) {
  if (!cesiumFrame || !cesiumFrame.contentWindow) return;
  try {
    cesiumFrame.contentWindow.postMessage(Object.assign({ source: 'gyirong-twin' }, msg), '*');
  } catch (_) { /* iframe 未就绪时静默 */ }
}
function resetCesiumView() {
  state.autoCam = false;
  $('btn-autocam').classList.remove('active');
  postCesium({ type: 'setAutoCam', value: false });
  postCesium({ type: 'flyHome' });
}
const cesiumTime = f => f.ratio * CESIUM_TIME_SCALE;

function syncCesiumLayers() {
  postCesium({
    type: 'setLayers',
    layers: Object.fromEntries(CESIUM_LAYER_KEYS.map(k => [k, state.layers[k]])),
  });
}
function sendCesiumState(instant = true) {
  const f = computeFrame(state.t, state.vol);
  syncCesiumLayers();
  postCesium({ type: 'setAutoCam', value: state.autoCam });
  postCesium({ type: 'setTime', t: cesiumTime(f), reset: true, instant });
  postCesium({ type: 'diagnose' });
  lastCesiumT = cesiumTime(f);
}
function syncCesium(f) {
  if (state.engine !== 'cesium' || !cesiumReady) return;
  const t = cesiumTime(f);
  // 连续播放逐帧推进；跳转（拖时间轴 / 点阶段 / ±30 s / 改情景）重置建筑与流场帧缓存
  const jump = Math.abs(t - lastCesiumT) > 25;
  lastCesiumT = t;
  postCesium({ type: 'setTime', t, reset: jump, instant: jump });
}
function setEngine(engine) {
  if (engine !== 'three' && engine !== 'cesium') return;
  if (engine === state.engine && (engine === 'three' || cesiumRequested)) return;
  if (engine === 'cesium') syncViewBtns(null);
  if (engine === 'cesium' && frontCam) enableFront(false);
  if (engine === 'cesium' && cineCam) enableCine(false);
  state.engine = engine;
  const isC = engine === 'cesium';
  document.body.classList.toggle('cesium', isC);
  $('engine-switch').querySelectorAll('.engine-btn').forEach(b =>
    b.classList.toggle('active', b.dataset.engine === engine));
  $('labels').style.display = isC ? 'none' : '';
  $('scene').style.visibility = isC ? 'hidden' : '';
  $('lg-src').textContent = isC
    ? '底图：Cesium 三维地球 · 真实 DEM 地形 · Esri 离线影像金字塔 · glTF 建筑示意重建'
    // 与 index.html 图例里的初始文案保持一致（切回沙盘时不要丢掉程序化细节说明）
    : '底图：Terrarium/SRTM DEM · Esri World Imagery · OSM 建筑轮廓　|　洪水层：GPU 高度场 + 亚网格连续曲面 + 粒子（宏观淹没范围取自既有真实场，波动/泡沫/碎冰为视觉合成）';
  $('layer-list').querySelectorAll('input').forEach(el => {
    const off = isC && THREE_ONLY_LAYERS.includes(el.dataset.layer);
    el.disabled = off;
    el.closest('.layer-item').classList.toggle('disabled', off);
  });
  if (isC) {
    $('cesium-frame').classList.add('on');
    if (!cesiumRequested) {
      // 懒加载：首次切换才创建第二个 WebGL 上下文
      cesiumRequested = true;
      cesiumReady = false;
      $('cesium-loading').classList.add('on');
      const f = computeFrame(state.t, state.vol);
      cesiumFrame.src = `./cesium_embed.html?embed=1&t=${Math.round(cesiumTime(f))}`;
      pushLog('切换到 Cesium 三维地球：22 km 全景俯视，点画布右上「自动运镜」可跟随前锋近景。', 'info', state.t);
    } else if (cesiumReady) {
      sendCesiumState(true);
      pushLog('切回 Cesium 三维地球（时间轴已同步）。', 'info', state.t);
    }
  } else {
    $('cesium-frame').classList.remove('on');
    $('cesium-loading').classList.remove('on');
    pushLog('切回本地实景沙盘（Three.js）。', 'info', state.t);
  }
}
function onCesiumMessage(ev) {
  const d = ev.data;
  if (!d || d.source !== 'gyirong-cesium' || !d.type) return;
  if (d.type === 'ready') {
    cesiumReady = true;
    cesiumDiag = d.dbg || null;
    $('cesium-loading').classList.remove('on');
    sendCesiumState(true);
    pushLog('Cesium 实景地球就绪：DEM 地形、影像瓦片、泥石流帧场与 glTF 建筑已加载。', 'info', state.t);
  } else if (d.type === 'diagnose') {
    cesiumDiag = d.dbg || null;
  } else if (d.type === 'error') {
    cesiumErr = String(d.message || '未知错误');
    const box = $('cesium-loading');
    box.classList.add('on');
    box.innerHTML = `<b>Cesium 三维地球加载失败</b><small>${cesiumErr}</small>`;
    pushLog(`Cesium 加载失败：${cesiumErr}`, 'crit', state.t);
  }
  updateDiag();
}
function updateDiag() {
  if (!DIAG || !window.__dbg) return;
  try { $('diag').textContent = JSON.stringify(window.__dbg()); } catch (_) {}
}

/* ------------------------------ 主循环 ------------------------------ */
function refresh() {
  const f = computeFrame(state.t, state.vol);
  // 洪水实景层：宏观水位取论文表 4 平均流深（口径 B），到达时间沿用既有真实场
  if (flood) flood.setFrame(f.ratio, f.s.depth);
  // 前锋位置统一口径：球、灾害体推进带都跟「看得见的水头」，不用剧本 f.path
  const markerAt = flood ? visibleFrontS(flood, f.ratio, channel.lengthM)
                         : f.path * channel.lengthM;
  const markerPath = markerAt / channel.lengthM;
  /* 球的里程同时就是洪水系统的前锋里程（2026-11-15）：碎冰 / 浪花的生成带、
     冲击环的落点、frontHint() 全都读 flood.frontS，而它原本由 inverseT（论文剖面）
     给出 —— 和球现在跟的水面前缘差 2~7 km，不定时会把碎屑撒在下游空沟道上。
     这里用球的里程覆盖它，让「球 / 水面 / 碎屑 / 冲击点」四处同一个前锋。
     refresh() 在主循环里先于 flood.update() 执行，同帧生效。 */
  if (flood && flood.enabled) flood.frontS = markerAt;
  uiFrontM = markerAt;
  // 口岸标签状态随前锋翻转，别在水还差一公里时就写「受冲击」
  if (portSubEl) {
    const hit = impactFired;      // 与冲击事件同一个判据，避免「标签说已冲击、水还没到」
    if (hit !== portHitShown) {
      portHitShown = hit;
      portSubEl.textContent = hit ? '约 1800 m · 受冲击' : '约 1800 m · 待抵达';
    }
  }

  // 三维只「演」论文的时间线，不产出数字
  hazardMat.uniforms.uFront.value = markerPath;
  hazardMat.uniforms.uGain.value = clamp((f.s.q - 0.31) / 18.5, 0, 1) * 0.22;
  // 到场时间场按 390 s 口径生成；把演示比例映射到该口径，情景只改变演进快慢
  flowUniforms.uTime.value = f.ratio * FIELD_T_SCALE;
  const c = cenAt(markerAt);
  frontMarker.position.set(c.x, c.y + 95, c.z);
  frontMarker.visible = state.layers.channel && !cineCam && !frontCam && f.ratio < 0.999;

  // 源区冰川失稳后消融（相对坐标，整组缩放不会甩离沟谷）
  const melt = clamp(f.ratio / 0.14, 0, 1);
  glacierGroup.scale.setScalar(1 - 0.82 * melt);
  glacierGroup.visible = state.layers.glacier && melt < 0.995;

  // 堰塞水体：冲击后回水成湖，受灾范围圈同步显现
  const lakeK = clamp((f.ratio - 0.97) / 0.03, 0, 1);
  lakeKVal = lakeK;
  lakeMesh.material.opacity = 0.62 * lakeK;
  impactRing.material.opacity = 0.9 * lakeK;
  impactFill.material.opacity = 0.20 * lakeK;
  lakeMesh.visible = state.layers.lake && !cineCam && !frontCam && lakeK > 0.01;
  // 受灾范围圈与虚线圆是态势符号，航拍画面里去掉，避免「示意图」感
  impactRing.visible = state.layers.lake && !cineCam && !frontCam && lakeK > 0.01;
  impactFill.visible = state.layers.lake && !cineCam && !frontCam && lakeK > 0.01;


  if (f.stageIdx !== lastStageIdx) {
    if (lastStageIdx >= 0) onStageChange(f.stageIdx, f);
    lastStageIdx = f.stageIdx;
  }
  updatePanels(f);
  syncCesium(f);
  updateDiag();
}

let prev = performance.now();
function loop(now) {
  requestAnimationFrame(loop);
  const dt = Math.min((now - prev) / 1000, 0.1);
  prev = now;
  avgFrame = avgFrame * 0.9 + dt * 0.1;

  if (state.playing) {
    const f = computeFrame(state.t, state.vol);
    /* 子弹时间（2026-11-15：用户要更猛的冲击感）。
       真实泥石流推倒口岸只有零点几秒，常速放（1.5× = 21 场秒/秒）一闪就过去了，
       观众根本来不及看清涌浪、白冠与碎屑飞散。这里在末段把推进速度压一档，
       冲击瞬间被拉长，镜头也跟着水头慢下来。
       用 smoothstep 过渡而不是硬切，否则时间轴会「一顿」。
       2026-11-15 晚（用户：「最后一段的速度实在是太慢了，这是洪水啊，全面提速」）：
       原参数 (0.84 起, 宽 0.06, 压到 0.26×) 把最后 16% 的时长放大了 4 倍 ——
       实测末段推进速度只有中段的 1/4（228 vs 900 m/s 真实时间），看上去像水爬到
       口岸前突然走不动。改为 (0.86 起, 宽 0.06, 压到 0.70×)：只保留「到口岸一顿」的
       节奏感（仍能看清涌浪与白冠），不再拖时间；末段速度回到中段的七八成。
       口径不变：只改播放速率，tField、时钟、球位置、冲击判据全部同步。 */
    const rNow = state.t / Math.max(1, f.total);
    // 0.86 起因：实测水面前锋在 ratio 0.86~0.88 之间跨过口岸那片扇区。
    const slow = 1 - 0.30 * smoothstep01((rNow - 0.86) / 0.06);
    /* paceAt：后段节奏补偿（表见文件头 PACE_TABLE 注释）。
       注意顺序：pace 是「把磨叽的后两段追上来」，slow 是「冲击瞬间顿一下」，
       两者相乘 —— 0.86 之后净速率约 3.4×0.7 ≈ 2.4 倍，仍有一下顿挫，但不再爬。 */
    const pace = paceAt(rNow);
    state.t = Math.min(f.total, state.t + dt * SIM_SECONDS_PER_REAL_SECOND * state.speed * slow * pace);
    // 口岸冲击：前锋（橙色球 = 水面可见前缘）首次压到口岸时触发一次。
    // 2026-11-15：判据从「ratio ≥ 0.985」改成「球到口岸」—— 场里的水在 ratio≈0.95
    // 就铺到口岸了，按比例判会晚十几秒，画面看起来是「水都到了半天才震一下」。
    // 只在本地沙盘（three）触发：Cesium 视图下 canvas 被 iframe 盖住，
    // 暗角会浮在一个黑框上，冲击环与机震也看不到。
    if (!impactFired && markerS >= channel.lengthM * 0.99
        && flood && flood.enabled && state.engine === 'three') {
      impactFired = true;
      flood.triggerImpact();
      shakeT = SHAKE_DUR;
      setVignette(1);                                       // 冲击瞬间压暗四周
      setTimeout(() => setVignette(0.45), 1100);            // 落回轻度暗角，别一直黑着
    }
    // 时间轴回拨（重播 / 拖回开头）后重新武装，下次到口岸还能再砸一次
    if (impactFired && f.ratio < 0.90) {
      impactFired = false;
      setVignette(0);
    }
    if (state.t >= f.total) {
      // 一、只停时间推进，**不清 autoFly**：它同时是 immersiveCam() 的判据，
      //     清掉会让橙色态势带 / 节点球在末帧突然恢复（此时 uFront 已到 1）。
      //     例外：下面「终点开始自动旋转」那一步必须清 autoFly，否则
      //     updateDisasterFollow 每帧继续驱动镜头，旋转会被覆盖。清理后该视距
      //     （约 1.4 km，nearK≈1）态势带 uAlpha 只剩 0.01 量级，肉眼看不到。
      // 二、用户拖画布 / 滚轮 / 重置视角仍会清 autoFly，退出路径不变。
      state.playing = false;
      $('btn-play').textContent = '播放';
      pushLog('推演结束：灾害体到达吉隆口岸', 'crit', state.t);
      // 2026-11-14 用户最终口径：到达终点**只做一件事 —— 开始自动旋转**。
      // 不切全景俯拍、不切机位，之后没有任何镜头动作；相机就停在终点
      // （水头）当前这个视角上原地环绕（OrbitControls 绕 controls.target）。
      // 必须做的一步是退出跟拍：否则 updateCineCamera / updateFrontCamera 每帧还在往
      // rig.aim 上写相机，autoRotate 会被它覆盖，表现为按钮亮了但画面不动。
      // 只在跟拍仍为真且是 Three.js 视图时做 —— 用户中途拖画布 / 手动切过视角时
      // onUserTakeover 已退出跟拍，这时不该把相机抢回来。
      if ((cineCam || frontCam) && state.engine === 'three') {
        if (cineCam) enableCine(false);    // 内部已 syncViewBtns(null)，视角按钮同步熄灭
        if (frontCam) enableFront(false);
        autoFly = false; followSnap = false;
        if (flight) {
          pendingAutoRotate = true;        // 真有飞行动画在跑就等它走完，避免两套运镜抢相机
        } else {
          state.rotating = true;
          controls.autoRotate = true;
          $('btn-rotate').classList.add('active');
        }
        pushLog('推演结束，镜头开始自动旋转', 'info', state.t);
      }
    }
    refresh();
  }

  // 三维地球视图：暂停本地 WebGL 渲染与标签投影，避免两个上下文抢 GPU。
  // 终点镜头序列只属于 Three.js，这里清掉待旋转状态，免得切回来时误触发。
  if (state.engine === 'cesium') {
    pendingAutoRotate = false;
    return;
  }

  // 成片视角优先：迎面 > 洪水航拍 > 播放跟拍；三者互斥，互不抢相机。
  if (frontCam) updateFrontCamera(dt);
  else if (cineCam) updateCineCamera(dt);
  else if (autoFly && !flight) updateDisasterFollow(dt);
  // 洪水实景层：GPU 子步长推进（ping-pong 计算 pass）必须在主场景渲染之前；
  // 视距只改水面视觉放大系数，不改 KPI 数值
  if (flood && flood.enabled) {
    const dist = camera.position.distanceTo(controls.target);
    flood.setViewDistance(dist);
    // ?rig= 定点：视距参数已按当前相机更新，此刻再定位一次，
    // 保证「可见水头」用的是正确的水深放大系数（boot 里 peak 还是初始 1.0）
    if (rigPending) { rigPlaceInfo = placeRigAt(...rigPending); rigPending = null; }
    flood.update(dt, now);
  }

  hazardMat.uniforms.uTime.value = now / 1000;
  bankUniforms.uBankTime.value = now / 1000;
  // 态势叠加层按视距自适应：
  // 远景（>9 km）山脊会完全挡住谷底 → 关闭深度测试 + 沿法向加宽 + 全不透明；
  // 近景（<4 km）改用真实遮挡并淡出，否则几百米宽的叠加层会把口岸建筑与岸边糊住。
  const camDist = camera.position.distanceTo(controls.target);
  const nearK = clamp((9000 - camDist) / 5000, 0, 1);
  // 淹没范围（2026-11-14 用户要求）：只留线框，不要填充色。
  // 原来按视距给 4%~13% 的蓝色底膜，近景会把整条谷道糊成一片；
  // 这里每帧把 uFillA 钉为 0，防止别处再把它调回来。
  if (flood && flood.extentMat) flood.extentMat.uniforms.uFillA.value = 0;
  hazardShared.uWidthBoost.value = clamp((camDist - 9000) / 9000, 0, 1) * 110;
  // applyLayers 只在图层切换时调用，播放开始/结束不会触发，
  // 所以每帧统一同步一次「沉浸式跟拍」的可见性。
  const imm = immersiveCam();
  const fNow = computeFrame(state.t, state.vol);
  hazardMesh.visible = state.layers.hazard && !imm;
  hazardGlow.visible = state.layers.hazard && !imm;
  channelLine.visible = state.layers.channel && !imm;
  nodeGroup.visible = state.layers.nodes && !imm;
  // 前锋球在「跟拍」里保留（2026-11-15）：镜头现在就是跟着它走的，球是用户
  // 判断「前缘在哪」的参照物；只有洪水航拍（cine）与 ?rig= 定点验收才收起，
  // 因为那两种景别里它会被当成穿帮的浮点。
  // 扑面贴地近景里前缘球会挡在水墙正中穿帮，和洪水航拍一样收起；球的位置由水墙本身表达
  frontMarker.visible = state.layers.channel && !cineCam && !frontCam && !rigStatic && fNow.ratio < 0.999;
  lakeMesh.visible = state.layers.lake && !imm && lakeKVal > 0.01;
  impactRing.visible = state.layers.lake && !imm && lakeKVal > 0.01;
  impactFill.visible = state.layers.lake && !imm && lakeKVal > 0.01 && nearK < 0.55;
  // 跟拍模式压低「态势叠加层」，让真实水面 / 泡沫 / 碎冰成为画面主体；
  // 全景模式保留叠加层以便在 22 km 尺度上辨识沟道
  const overlayFade = state.layers.flood ? (imm ? 0.16 : 0.58) : 1;
  // 近景（nearK→1）真正淡出：原实现只切 depthTest，alpha 仍留约 0.19，
  // 手动拖画布退出跟拍后几百米宽的橙色态势带会整片盖住泥流与碎冰。
  // 全景（nearK→0）保持 0.58，22 km 尺度仍靠态势带辨识沟道。
  hazardShared.uAlpha.value = (1 - 0.68 * nearK) * overlayFade * (1 - 0.92 * nearK);
  const wantDepth = nearK > 0.35;
  if (wantDepth !== overlayDepth) {
    overlayDepth = wantDepth;
    [hazardMat, hazardGlowMat, impactFill.material, impactRing.material,
     channelLine.material, frontMarker.children[0].material,
     frontMarker.children[1].material].forEach(m => { m.depthTest = wantDepth; });
  }
  impactRing.material.opacity = 0.9 * lakeKVal * (1 - 0.55 * nearK);
  lakeMesh.material.opacity = 0.62 * lakeKVal * (1 - 0.35 * nearK);
  // 沟道细管半径 75 m 是为 22 km 全景定的；近景会变成一条亮青塑料带，
  // 压低透明度让着色器画的深青水面与白色泡沫湿边透出来。
  channelLine.material.opacity = (0.88 - 0.60 * nearK) *
    (imm ? 0.22 : state.layers.flood ? 0.62 : 1);
  if (frontMarker.children[1]) {
    frontMarker.children[1].scale.setScalar(1 + 0.16 * Math.sin(now / 320));
  }
  /* 前锋符号按视距等比缩放（2026-11-14）。必须放在**每帧**这里：放在 updateHazard
     里只能跟着时间轴变化重算，相机自己飞近飞远时缩放会停在旧值 —— 实测就出现过
     相机到 2.5 km、缩放还停在 22.5 km 对应的 2.16 倍，屏幕上成了一块半屏大的
     橙色盘子（非常像「一块土黄色」的假色块）。目标：屏幕直径恒定约 60 px。 */
  if (frontMarker.visible) {
    const dFm = camera.position.distanceTo(frontMarker.position);
    frontMarker.scale.setScalar(clamp(dFm / 2500, 0.08, 9) * 0.24);
  }
  updateFlight(now);
  // 终点那一刻若恰有飞行动画在跑，等它真正走完再开旋转（避免两套运镜抢相机）
  if (pendingAutoRotate && !flight) {
    pendingAutoRotate = false;
    state.rotating = true;
    controls.autoRotate = true;
    $('btn-rotate').classList.add('active');
  }
  // 必须把 dt 传给 update()：r160 才按真实时间算自动旋转角速度，
  // 否则 autoRotate 走「每帧固定角」分支，低帧率下慢到几乎不动（表现为按钮没用）。
  controls.update(dt);
  // 迎流时逐渐拓宽视野，退出后平滑恢复。
  {
    let targetFov = BASE_FOV;
    if (frontCam && state.engine === 'three') {
      const fv = computeFrame(state.t, state.vol).ratio;
      targetFov = BASE_FOV + (WALL_FOV_MAX - BASE_FOV) * smoothstep01(clamp(fv / 0.85, 0, 1));
    }
    if (Math.abs(camera.fov - targetFov) > 0.05) {
      camera.fov += (targetFov - camera.fov) * (1 - Math.exp(-dt * 2.5));
      camera.updateProjectionMatrix();
    }
  }
  /* 冲击机震（2026-11-15 v2）：幅度 18 → 46 场景单位、时长 0.45 → 0.95 s，
     并按 (t/0.95)^1.6 衰减 —— 比平方衰减稍慢，尾巴更明显，「震感」才留得住。
     1.1 km 冲击视距下 46 单位约 18~22 px，是「镜头被撞了一下」而不是「画面在发抖」。
     只加位置偏移、不动 controls.target，所以视线朝向与用户接管都不受影响；
     放在 controls.update 之后、地形钳制之前，最后那道防穿地照样生效。 */
  if (shakeT > 0) {
    shakeT = Math.max(0, shakeT - dt);
    const k = shakeT / SHAKE_DUR, amp = 46 * Math.pow(k, 1.6);
    camera.position.x += Math.sin(now * 0.093) * amp * 0.65;
    camera.position.y += Math.sin(now * 0.117 + 1.3) * amp;
    camera.position.z += Math.cos(now * 0.087 + 0.7) * amp * 0.65;
  }
  // 所有运镜算完之后再做地形安全钳制，这是防穿模的最后一道保险
  enforceCameraClearance();

  // 自适应分辨率：帧时间偏高先降像素，而不是掉帧
  if (avgFrame > 0.030 && dpr > 1) {
    dpr = Math.max(1, dpr - 0.25);
    renderer.setPixelRatio(dpr);
    avgFrame = 1 / 60;
  } else if (avgFrame < 0.013 && dpr < MAX_DPR) {
    dpr = Math.min(MAX_DPR, dpr + 0.25);
    renderer.setPixelRatio(dpr);
    avgFrame = 1 / 60;
  }

  // HTML 地名标签跟随真实沟道上的三维节点；源区附近节点密集，做贪心避让
  const w = renderer.domElement.clientWidth, h = renderer.domElement.clientHeight;
  const v = new THREE.Vector3();
  const cands = [];
  nodeMarks.forEach((m, i) => {
    const el = labelEls[i];
    if (!state.layers.labels || !state.layers.nodes || immersiveCam()) { el.style.display = 'none'; return; }
    v.copy(m.position).project(camera);
    if (v.z > 1 || v.z < -1) { el.style.display = 'none'; return; }
    cands.push({
      el,
      x: clamp((v.x * 0.5 + 0.5) * w, 110, w - 110),
      y: clamp((-v.y * 0.5 + 0.5) * h - 10, 26, h - 26),
    });
  });
  const placed = [];
  for (const c of cands) {
    let x = c.x, y = c.y, ok = false;
    for (let k = 0; k < 8 && !ok; k++) {
      ok = !placed.some(p => Math.abs(p.x - x) < 128 && Math.abs(p.y - y) < 19);
      if (!ok) {
        if (k % 2 === 0) y -= 21;
        else x += (k % 4 === 1 ? 140 : -140);
      }
    }
    if (!ok) { c.el.style.display = 'none'; continue; }
    placed.push({ x, y });
    c.el.style.display = '';
    c.el.style.left = `${clamp(x, 110, w - 110)}px`;
    c.el.style.top = `${clamp(y, 26, h - 26)}px`;
  }

  renderer.render(scene, camera);
}

function fatal(err) {
  console.error(err);
  const el = $('fatal');
  el.classList.remove('hidden');
  el.textContent = `场景初始化失败：${err && err.message ? err.message : err}。请确认通过 http 静态服务打开（不要直接双击 file:// 打开），且 data/ 与 lib/ 下文件齐全。`;
}

async function boot() {
  await loadAssets();
  initScene();
  // 程序化资产层：距离场先于地形材质编译
  buildBankField();
  buildTerrain();
  buildSkirt();
  await buildFlowField();
  buildHazardCenter();        // 先把中轴线居中，后面画线 / 定节点 / 烘机位都用它
  buildChannelLine();
  buildHazardStrip();
  buildGlacier();
  buildIceTrack();
  buildLakeAndImpact();
  buildNodes();
  buildFlood();
  // 锚点缺失直接 throw，不允许静默降级（医院孪生那条经验）
  assertAnchors(scene, [
    'anchor_terrain', 'anchor_contour', 'anchor_channel', 'anchor_hazard',
    'anchor_front', 'anchor_flow', 'anchor_glacier', 'anchor_lake', 'anchor_nodes',
  ]);
  buildUI();
  bindEvents();
  cesiumFrame = $('cesium-frame');
  window.addEventListener('message', onCesiumMessage);

  // 支持 ?t=<秒>&vol=<亿m³> 直接定位到指定时刻/情景，便于分享与截图验收
  const qs = new URLSearchParams(location.search);
  const qVol = parseFloat(qs.get('vol'));
  if (Number.isFinite(qVol)) {
    state.vol = clamp(qVol, VOL_UI_MIN, VOL_UI_MAX);
    $('vol-slider').value = String(state.vol);
    syncStageTimes();   // 用 URL 指定情景时，阶段刻度的时刻也要按该情景总历时重算
  }
  const initTotal = computeFrame(0, state.vol).total;
  const qT = parseFloat(qs.get('t'));
  if (Number.isFinite(qT)) state.t = clamp(qT, 0, initTotal);
  lastStageIdx = stageIndexAt(state.t / initTotal);
  applyLayers();
  drawSpark();
  refresh();
  // 就绪只报一行：网格尺寸等实现细节已写进「数据与说明」，不再刷满状态行
  pushLog(`实景三维就绪：真实 DEM + Esri 卫星影像 + 洪水演进层（GPU ${FLOOD_CONSTANTS.SW}×${FLOOD_CONSTANTS.SH}），左键旋转 · 滚轮按光标位置缩放。`, 'info', state.t);
  // ?engine=cesium 直接用三维地球视图打开（截图验收 / 分享指定帧）
  if (qs.get('engine') === 'cesium') setEngine('cesium');
  if (qs.get('cine') === '1' && qs.get('engine') !== 'cesium') enableCine(true);
  // ?follow=1 静态进入全链条跟拍（不自动播放时间），供多时刻构图验收
  if (qs.get('follow') === '1' && qs.get('engine') !== 'cesium') {
    state.playing = false; autoFly = true; followSnap = true;
  }
  /* 扑面视角（2026-12-18）：?cam=wall（也认 front）直接进入，停在当前 t 的水头前方。
     ?wallback=米 调机位在头前多远（150~2000）、?wallalt=米 调贴沟床抬高（20~600），
     兼容旧参数名 frback/fralt。微调须在 enableFront 触发烘焙前写回 RIG.front。 */
  const qFrBack = parseFloat(qs.get('wallback') || qs.get('frback'));
  const qFrAlt = parseFloat(qs.get('wallalt') || qs.get('fralt'));
  if (Number.isFinite(qFrBack) && qFrBack >= 150 && qFrBack <= 2000) RIG.front.back = qFrBack;
  if (Number.isFinite(qFrAlt) && qFrAlt >= 20 && qFrAlt <= 600) RIG.front.alt = qFrAlt;
  if ((qs.get('cam') === 'wall' || qs.get('cam') === 'front') && qs.get('engine') !== 'cesium') {
    state.playing = false;
    enableFront(true);
  }
  // ?rig=后退弧长,横向偏移,离水面高度,瞄准前移 —— 构图验收定点入口（不影响默认播放）
  const qRig = (qs.get('rig') || '').split(',').map(Number);
  if (qRig.length === 4 && qRig.every(Number.isFinite) && qs.get('engine') !== 'cesium') {
    rigStatic = true; rigPending = qRig;   // 延后一帧，等 flood 视距参数随相机稳定
  }
  window.__rigPlace = placeRigAt;
  window.__rigPlaceInfo = () => rigPlaceInfo;
  /* 前锋/水体体检（2026-11-14）：沿**居中中轴线**逐 100 m 采水深，
     报「真实湿头在哪、湿带纵向多长、落进画面的占多少」——
     这是「镜头有没有完整框住演进体」的直接判据，不依赖肉眼。
     同时给前锋球、机位锚点、湿头三者的里程，方便看口径是否对齐。 */
  window.__frontAudit = () => {
    const f = flood; if (!f || !f.channel) return null;
    const L = f.channel.lengthM, pk = Math.max(f.peak || 1, 1e-3);
    camera.updateMatrixWorld(true);
    camera.matrixWorldInverse.copy(camera.matrixWorld).invert();
    const pv = new THREE.Vector3();
    let first = -1, last = -1, wet = 0, n = 0, inView = 0;
    let y0 = 9, y1 = -9;
    const rows = [];
    for (let s = 0; s <= L; s += 100) {
      const c = cenAt(s), w = f.waterY(c.x, c.z, f.tField);
      const isWet = w.h / pk > 0.005;
      n++;
      if (isWet) {
        wet++;
        if (first < 0) first = s;
        last = s;
        pv.set(c.x, w.y, c.z).project(camera);
        const ok = !(pv.z > 1 || Math.abs(pv.x) > 1 || Math.abs(pv.y) > 1);
        if (ok) { inView++; y0 = Math.min(y0, pv.y); y1 = Math.max(y1, pv.y); }
        if (s % 500 === 0) {
          const sr = f.sampleSrc(c.x, c.z);
          rows.push({ s, T: +sr.T.toFixed(0), pot: +sr.pot.toFixed(2),
                      h: +(w.h / pk).toFixed(3), p: [Math.round(c.x), Math.round(w.y), Math.round(c.z)],
                      ndc: [+pv.x.toFixed(2), +pv.y.toFixed(2)], ok });
        }
      }
    }
    return {
      t: +state.t.toFixed(1), frontS: Math.round(f.frontS),
      ballS: Math.round(f.frontPathAt(f.tField / FLOOD_CONSTANTS.T_FIELD) * L),
      rigS: Math.round(rig.s),
      wetFirst: first, wetLast: last, wetSamples: wet, of: n,
      wetInView: inView,
      screenFill: +(Math.max(0, Math.min(y1, 1) - Math.max(y0, -1)) / 2).toFixed(2),
      rows,
    };
  };
  // 构图诊断：逐点输出 rigFill 的采样结果（相对水深 + 投影 NDC），
  // 用来定位「fill 恒为 0」到底是湿点判定没过、还是投影落到画面外。
  window.__rigFillDiag = (halfW = 90) => {
    const f = flood; if (!f || !f.chanAt) return null;
    const L = f.channel.lengthM, cs = v => Math.max(0, Math.min(L, v));
    const pk = Math.max(f.peak || 1, 1e-3);
    const pv = new THREE.Vector3();
    camera.updateMatrixWorld(true);
    camera.matrixWorldInverse.copy(camera.matrixWorld).invert();
    const pts = [];
    for (let i = 0; i <= 11; i++) {
      const s = cs(rig.s - i * 40), c = f.chanAt(s), t = rigTangent(s, f, L);
      for (const lat of [-halfW, halfW]) {
        const x = c.x - t.z * lat, z = c.z + t.x * lat;
        const w = f.waterY(x, z, f.tField);
        pv.set(x, w.y, z).project(camera);
        pts.push({ i, lat, hp: +(w.h / pk).toFixed(3),
                   ndc: [+pv.x.toFixed(2), +pv.y.toFixed(2), +pv.z.toFixed(2)],
                   inView: !(pv.z > 1 || Math.abs(pv.x) > 1 || Math.abs(pv.y) > 1) });
      }
    }
    return { s: Math.round(rig.s), halfW, peak: +pk.toFixed(1), fill: rig.fill,
             back: Math.round(rig.back), pts };
  };
  /* 构图评分（2026-11-14）：把机位沿烘焙轨迹平移 ds，沿沟道 ±2.4 km、横向 ±500 m
     取 5×24 个采样点，统计「有水且落进画面」的比例与占画高。
     这是「镜头有没有框住演进体」的可比较量，比肉眼看截图可靠。
     用法：__frameScore([-1600,-800,0,800]) */
  window.__frameScore = (dsList = [0]) => {
    const f = flood; if (!f || !f.channel) return null;
    const L = f.channel.lengthM, pk = Math.max(f.peak || 1, 1e-3);
    const cs = v => Math.max(0, Math.min(L, v));
    const pv = new THREE.Vector3(), out = [];
    const saveP = camera.position.clone(), saveT = controls.target.clone();
    for (const ds of dsList) {
      const s = cs((rig.s || 0) + ds);
      if (!rigSample(rig.mode || 'follow', s, rig.pos, rig.aim)) continue;
      camera.position.copy(rig.pos);
      controls.target.copy(rig.aim);
      camera.lookAt(controls.target);
      camera.updateMatrixWorld(true);
      camera.matrixWorldInverse.copy(camera.matrixWorld).invert();
      let wet = 0, inv = 0;
      let y0 = 9, y1 = -9, xw0 = 9, xw1 = -9;
      for (let i = 0; i < 24; i++) {
        const ss = cs(s - 2400 * i / 23);
        const c = cenAt(ss), tg = rigTangent(ss, f, L);
        for (const lat of [-500, -250, 0, 250, 500]) {
          const x = c.x - tg.z * lat, z = c.z + tg.x * lat;
          const w = f.waterY(x, z, f.tField);
          if (w.h / pk < 0.004) continue;
          wet++;
          pv.set(x, w.y, z).project(camera);
          if (pv.z > 1 || Math.abs(pv.x) > 1 || Math.abs(pv.y) > 1) continue;
          inv++;
          y0 = Math.min(y0, pv.y); y1 = Math.max(y1, pv.y);
          xw0 = Math.min(xw0, pv.x); xw1 = Math.max(xw1, pv.x);
        }
      }
      out.push({
        ds, s: Math.round(s), wet, inView: inv,
        pct: wet ? +(inv / wet).toFixed(2) : 0,
        fill: +(Math.max(0, Math.min(y1, 1) - Math.max(y0, -1)) / 2).toFixed(2),
        xspan: +Math.max(0, xw1 - xw0).toFixed(2),
      });
    }
    camera.position.copy(saveP); controls.target.copy(saveT);
    camera.lookAt(saveT); camera.updateMatrixWorld(true);
    return out;
  };
  /* 横断面湿边（2026-11-14）：沿沟道每 200 m 取 5 个横向点，报「几个点有水」。
     为什么不能只看中线：到达时间场是「最近沟道点 + 横向延迟」铺的，中线附近
     单点会有 ±150 s 的孤岛噪声（实测 s=12 000 m 处 T=290 s，两侧 151/158 s），
     单点判定会把湿边读偏 1~2 km。断面多数点有水才算湿，稳得多。 */
  window.__wetEdge = () => {
    const f = flood; if (!f || !f.channel) return null;
    const L = f.channel.lengthM, pk = Math.max(f.peak || 1, 1e-3);
    const cs = v => Math.max(0, Math.min(L, v));
    const s0 = cs(f.frontS || 0), rows = [];
    for (let s = cs(s0 - 3200); s <= cs(s0 + 600); s += 200) {
      const c = cenAt(s), tg = rigTangent(s, f, L);
      let wet = 0, hmax = 0;
      for (const lat of [-600, -300, 0, 300, 600]) {
        const w = f.waterY(c.x - tg.z * lat, c.z + tg.x * lat, f.tField);
        const hp = w.h / pk;
        if (hp > 0.004) wet++;
        hmax = Math.max(hmax, hp);
      }
      rows.push({ s: Math.round(s), wet, hmax: +hmax.toFixed(2) });
    }
    return { frontS: Math.round(s0), rows };
  };
  /* 前锋球体检：按时间顺序走一遍，看球是否单调前进、离可见水头多远。 */
  window.__ballAudit = () => {
    const f = window.__flood; if (!f) return null;
    const L = f.channel.lengthM, pk = Math.max(f.peak || 1, 1e-3), save = f.tField;
    const rows = [];
    for (const r of [0.05, 0.15, 0.3, 0.45, 0.6, 0.75, 0.9, 0.99]) {
      f.setFrame(r, 47.5, false);
      const s = visibleFrontS(f, r, L);
      const c = cenAt(s), n = cenAt(Math.min(L, s + 100));
      const dx = n.x - c.x, dz = n.z - c.z, d = Math.hypot(dx, dz) || 1;
      let mx = 0;
      for (const o of [-180, 0, 180]) {
        mx = Math.max(mx, f.waterY(c.x - dz / d * o, c.z + dx / d * o, f.tField).h / pk);
      }
      rows.push({ r, ball: Math.round(s), script: Math.round(f.frontS),
                  gap: Math.round(f.frontS - s), hAtBall: +mx.toFixed(2) });
    }
    f.setFrame(save / FLOOD_CONSTANTS.T_FIELD, 47.5, false);
    return rows;
  };
  window.__flood = flood;   // 诊断出口：供无头浏览器做分层性能与水文复算
  // 镜头诊断：验证「用户拖动后不再被抢回」与「相机离地余量恒为正」
  window.__cam = () => {
    const f = computeFrame(state.t, state.vol);
    // 诊断以「球的实际位置」为准，别再用剧本 f.path（球现在跟可见水头）
    const c = cenAt(markerS >= 0 ? markerS : f.path * channel.lengthM);
    const hz = new THREE.Vector3(c.x, c.y + 100, c.z);
    const wh = flood && flood.frontHint ? flood.frontHint() : null;
    const whv = wh ? new THREE.Vector3(wh.x, wh.y + 40, wh.z) : hz;
    camera.updateMatrixWorld();
    camera.matrixWorldInverse.copy(camera.matrixWorld).invert();
    const fr = new THREE.Frustum().setFromProjectionMatrix(
      new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix,
                                           camera.matrixWorldInverse));
    const g = groundAt(camera.position.x, camera.position.z);
    return {
      pos: camera.position.toArray().map(v => +v.toFixed(1)),
      target: controls.target.toArray().map(v => +v.toFixed(1)),
      cineCam, frontCam, autoFly, rotating: state.rotating, autoCam: !!state.autoCam,
      flight: !!flight,
      t: +state.t.toFixed(1),
      dist: +camera.position.distanceTo(controls.target).toFixed(1),
      minDistance: controls.minDistance,
      enablePan: controls.enablePan,
      screenSpacePanning: controls.screenSpacePanning,
      leftButton: controls.mouseButtons.LEFT,
      ground: +g.toFixed(1),
      clearance: +(camera.position.y - g).toFixed(1),
      // 机位烘焙状态：step>0 表示走的是查表路径；side 是全程固定的侧向
      rig: rig.dbg,
      // 灾害体是否在视锥内、以及轨道中心离灾害多远 —— 「看得到灾害」的定量判据
      hazard: { x: +c.x.toFixed(1), y: +c.y.toFixed(1), z: +c.z.toFixed(1),
                path: +f.path.toFixed(3) },
      hazardInView: fr.containsPoint(hz),
      targetToHazard: +controls.target.distanceTo(hz).toFixed(1),
      camToHazard: +camera.position.distanceTo(hz).toFixed(1),
      // 真实洪水水头：播放跟拍的锚点，也是「画面里看得到灾害」的判据
      waterHead: wh ? { x: +wh.x.toFixed(1), y: +wh.y.toFixed(1),
                        z: +wh.z.toFixed(1) } : null,
      waterHeadInView: fr.containsPoint(whv),
      targetToWaterHead: +controls.target.distanceTo(whv).toFixed(1),
      camToWaterHead: +camera.position.distanceTo(whv).toFixed(1),
      // 球（可见水头）与剖面到达时间等值线的水平差距
      frontGap: wh ? +Math.hypot(c.x - wh.x, c.z - wh.z).toFixed(1) : null,
      ballS: Math.round(markerS), scriptS: Math.round(f.path * channel.lengthM),
      rig: rig.dbg || null,
    };
  };
  /* ---------------- 镜头构图搜索（仅验收用，不参与正常播放） ----------------
     沿沟道弧长布置机位，扫描「后退弧长 / 横向偏移 / 离地高度 / 瞄准前移」，
     把真实水面点投影到画面里量出主体占画高、横向跨度与遮挡。
     上一轮实测的两条教训：机位沿直线后拉会在弯道切进侧壁（离地 −182 m），
     所以必须沿沟道走；俯角是几何的**结果**，不能手填常数再摆位置。 */
  window.__rigSearch = (opts = {}) => {
    const f = flood;
    if (!f || !f.chanAt) return { rows: [], err: 'no flood' };
    const L = f.channel.lengthM;
    const clampS = s => Math.max(0, Math.min(L, s));
    // 切线用 ±300 m 基线：沟道折线顶点间距中位数 63 m，±45 m 差分会让
    // 机位每经过一个顶点就跳一次方向，这是上一轮镜头晃动的物理来源。
    const smoothT = s => {
      const a = f.chanAt(clampS(s - 300)), b = f.chanAt(clampS(s + 300));
      const dx = b.x - a.x, dz = b.z - a.z, d = Math.hypot(dx, dz) || 1;
      return { x: dx / d, z: dz / d };
    };
    // frontS 是「到达时间 = 当前时刻」等值线，那里水深恰好 0；
    // 画面里真正能看见的水面在上游，按 50 m 步找第一个 h>2 的位置。
    let s0 = clampS(f.frontS || 0);
    const sFront = s0;
    for (let d = 0; d <= 1500; d += 50) {
      const s = clampS(s0 - d), c = f.chanAt(s);
      if (f.waterY(c.x, c.z, f.tField).h > 2) { s0 = s; break; }
    }
    const body = opts.body || 500, lead = opts.lead || 250, halfW = opts.halfW || 90;
    const pts = [], wetS = [];
    for (let i = 0; i <= 32; i++) {
      const s = clampS(s0 - body + (body + lead) * i / 32);
      const c = f.chanAt(s), t = smoothT(s);
      let hasWet = false;
      for (const lat of [-halfW, 0, halfW]) {
        const x = c.x - t.z * lat, z = c.z + t.x * lat;
        const w = f.waterY(x, z, f.tField);
        if (w.h > 1) hasWet = true;
        pts.push([x, w.y, z, w.h]);
      }
      if (hasWet) wetS.push(s);
    }
    const savePos = camera.position.clone(), saveTgt = controls.target.clone();
    const saveQ = camera.quaternion.clone();
    const backs = opts.backs || [600, 900, 1200, 1500];
    const lats = opts.lats || [-220, 0, 220];
    const hs = opts.hs || [160, 280, 420, 560];
    const aheads = opts.aheads || [0, 200, 400];
    const v = new THREE.Vector3(), dst = new THREE.Vector3();
    const headC = f.chanAt(s0), headW = f.waterY(headC.x, headC.z, f.tField);
    const wetPts = pts.filter(p => p[3] > 1).length;
    const rows = [];
    for (const back of backs) for (const lat of lats) for (const H of hs) for (const ahead of aheads) {
      const sc = clampS(s0 - back), c = f.chanAt(sc), t = smoothT(sc);
      const px = c.x - t.z * lat, pz = c.z + t.x * lat;
      const base = Math.max(f.waterY(px, pz, f.tField).y, groundAt(px, pz));
      const py = base + H;
      const aS = clampS(s0 + ahead), ac = f.chanAt(aS), aw = f.waterY(ac.x, ac.z, f.tField);
      const ax = ac.x, ay = aw.y + 20, az = ac.z;
      camera.position.set(px, py, pz);
      camera.lookAt(ax, ay, az);
      camera.updateMatrixWorld(true);
      camera.matrixWorldInverse.copy(camera.matrixWorld).invert();
      let x0 = 9, x1 = -9, y0 = 9, y1 = -9, inN = 0;
      // 湿点单独统计：主体点云里大部分是干沟道，把它们算进「水体占画高」
      // 会得到 70% 的假象，截图却是八成山坡 —— 上一轮就栽在这里。
      let wx0 = 9, wx1 = -9, wy0 = 9, wy1 = -9, wetIn = 0, wetVis = 0, wetVisT = 0;
      for (let i = 0; i < pts.length; i++) {
        const wet = pts[i][3] > 1;
        v.set(pts[i][0], pts[i][1], pts[i][2]).project(camera);
        const inView = !(v.z > 1 || Math.abs(v.x) > 1 || Math.abs(v.y) > 1);
        if (inView) {
          inN++;
          x0 = Math.min(x0, v.x); x1 = Math.max(x1, v.x);
          y0 = Math.min(y0, v.y); y1 = Math.max(y1, v.y);
          if (wet) {
            wetIn++;
            wx0 = Math.min(wx0, v.x); wx1 = Math.max(wx1, v.x);
            wy0 = Math.min(wy0, v.y); wy1 = Math.max(wy1, v.y);
          }
        }
        if (i % 10 || !wet) continue;
        wetVisT++;
        let blocked = false;
        for (let k = 1; k <= 7; k++) {
          const u = k / 8;
          if (groundAt(px + (pts[i][0] - px) * u, pz + (pts[i][2] - pz) * u) >
              py + (pts[i][1] - py) * u + 8) { blocked = true; break; }
        }
        if (!blocked) wetVis++;
      }
      v.set(headC.x, headW.y + 20, headC.z).project(camera);
      let headBlk = 0;
      for (let k = 1; k <= 12; k++) {
        const u = k / 13;
        if (groundAt(px + (headC.x - px) * u, pz + (headC.z - pz) * u) >
            py + (headW.y + 20 - py) * u) headBlk++;
      }
      const horiz = Math.hypot(px - ax, pz - az);
      rows.push({
        back, lat, H, ahead,
        dist: Math.round(camera.position.distanceTo(dst.set(ax, ay, az))),
        pitch: +(Math.atan2(py - ay, horiz) * 180 / Math.PI).toFixed(1),
        clear: Math.round(py - groundAt(px, pz)),
        // wH / wSpan 只算湿点；chanH 是整段沟道（含干坡），两者别混用
        wH: wetIn ? +((Math.min(wy1, 1) - Math.max(wy0, -1)) / 2 * 100).toFixed(1) : 0,
        wSpan: wetIn ? +(Math.min(wx1, 1) - Math.max(wx0, -1)).toFixed(2) : 0,
        wetInPct: wetPts ? Math.round(wetIn / wetPts * 100) : 0,
        chanH: inN ? +((Math.min(y1, 1) - Math.max(y0, -1)) / 2 * 100).toFixed(1) : 0,
        inPct: Math.round(inN / pts.length * 100),
        visPct: wetVisT ? Math.round(wetVis / wetVisT * 100) : null,
        headX: +v.x.toFixed(2), headY: +v.y.toFixed(2), headBlk,
      });
    }
    camera.position.copy(savePos); controls.target.copy(saveTgt); camera.quaternion.copy(saveQ);
    camera.updateMatrixWorld(true);
    return { sFront: Math.round(sFront), s0: Math.round(s0),
             sWet0: wetS.length ? Math.round(wetS[0]) : null,
             sWet1: wetS.length ? Math.round(wetS[wetS.length - 1]) : null,
             frontGap: Math.round(sFront - s0), pts: pts.length, wetPts, rows };
  };
  /* 洪水航拍 / 跟着推演镜头的构图与遮挡审计（2026-11-13 优化前基线）。
     按 RIG[mode] 的公式在多个时刻**复算**机位（不动真实相机、不动播放状态），
     输出俯角、斜距、离地、水头是否入画、视线被山体切断的采样点数、湿带占画高。
     用途：改参数前后各跑一次做 A/B —— 只看截图在 SwiftShader 下既慢又会漏判遮挡。 */
  window.__cineAudit = (mode = 'cine', ts = [60, 120, 180, 240, 300, 360, 420, 480]) => {
    const f = flood;
    if (!f || !f.chanAt) return { err: 'no flood' };
    const L = f.channel.lengthM, cs = v => Math.max(0, Math.min(L, v));
    const cfg = RIG[mode] || RIG.cine;
    const savePos = camera.position.clone(), saveTgt = controls.target.clone();
    const saveQ = camera.quaternion.clone();
    const saveRatio = f.tField / FLOOD_CONSTANTS.T_FIELD;
    const v = new THREE.Vector3(), tgtV = new THREE.Vector3();
    const rows = [];
    for (const T of ts) {
      const fr = computeFrame(T, state.vol);
      f.setFrame(clamp(T / fr.total, 0, 1), state.vol, true);
      const s = rigHead(f, L);
      const scRaw = s - cfg.back, sc = cs(scRaw), tan = rigTangent(sc, f, L);
      let px, pz;
      if (scRaw < 0) {
        const c0 = f.chanAt(0), over = -scRaw;
        px = c0.x - tan.x * over - tan.z * cfg.lat;
        pz = c0.z - tan.z * over + tan.x * cfg.lat;
      } else {
        const c = f.chanAt(sc);
        px = c.x - tan.z * cfg.lat;
        pz = c.z + tan.x * cfg.lat;
      }
      const aS = cs(s + cfg.ahead), ac = f.chanAt(aS), aw = f.waterY(ac.x, ac.z, f.tField);
      const horiz = Math.hypot(px - ac.x, pz - ac.z);
      const py = Math.max(cfg.alt ? aw.y + cfg.alt
                                 : aw.y + 20 + horiz * Math.tan(cfg.pitch * Math.PI / 180),
                          groundAt(px, pz) + CAM_AUTO_CLEAR);
      tgtV.set(ac.x, aw.y + 20, ac.z);
      camera.position.set(px, py, pz);
      camera.lookAt(tgtV);
      camera.updateMatrixWorld(true);
      camera.matrixWorldInverse.copy(camera.matrixWorld).invert();
      // 视线遮挡：相机 → 可见水头，16 步取地形（三角插值），越过视线即算被挡
      const hc = f.chanAt(s), hw = f.waterY(hc.x, hc.z, f.tField);
      let blk = 0, worst = 0;
      for (let k = 1; k < 16; k++) {
        const u = k / 16;
        const x = px + (hc.x - px) * u, z = pz + (hc.z - pz) * u;
        const lineY = py + (hw.y + 20 - py) * u;
        const g = terrainTriY(x, z);
        if (g > lineY - 8) { blk++; worst = Math.max(worst, g - lineY); }
      }
      v.set(hc.x, hw.y + 20, hc.z).project(camera);
      const inView = !(v.z > 1 || Math.abs(v.x) > 1 || Math.abs(v.y) > 1);
      rows.push({
        t: T, s: Math.round(s),
        dist: Math.round(camera.position.distanceTo(tgtV)),
        pitch: +(Math.atan2(py - (aw.y + 20), Math.max(horiz, 1)) * 180 / Math.PI).toFixed(1),
        clear: Math.round(py - groundAt(px, pz)),
        blocked: blk, worst: Math.round(worst),
        headInView: inView, headX: +v.x.toFixed(2), headY: +v.y.toFixed(2),
        fill: +rigFill(camera, f, s, L).toFixed(2),
      });
    }
    f.setFrame(saveRatio, state.vol, true);
    camera.position.copy(savePos); controls.target.copy(saveTgt);
    camera.quaternion.copy(saveQ); camera.updateMatrixWorld(true);
    return rows;
  };
  /* 航拍机位离线审计（2026-11-13）：不渲染、不依赖帧率 —— 沿烘焙轨迹按 20 m 采样，
     报「位移曲率 / 俯角 / 斜距 / 离地 / 视线遮挡 / 湿区是否在视锥内」。
     SwiftShader 只有 ~1 fps 时，用连续帧位移测抖动是假指标（4x 速下一帧位移 1.7 km），
     这套离线量才是「机位本身抖不抖、能不能看到水」的直接判据。 */
  window.__rigAudit = (mode = 'cine') => {
    const f = flood; if (!f || !f.chanAt) return { err: 'no flood' };
    RIG_PATH[mode] = null;
    const pth = bakeRig(mode);
    if (!pth) return { err: 'bake failed' };
    const L = f.channel.lengthM, ds = 20;
    const P = new THREE.Vector3(), T = new THREE.Vector3(), V = new THREE.Vector3();
    const pos = [], tgt = [], rows = [];
    for (let s = 0; s <= L; s += ds) {
      rigSample(mode, s, P, T); pos.push(P.clone()); tgt.push(T.clone());
    }
    const steps = [];
    for (let i = 1; i < pos.length; i++) steps.push(pos[i].distanceTo(pos[i - 1]));
    const curv = [];
    for (let i = 1; i < steps.length; i++) curv.push(Math.abs(steps[i] - steps[i - 1]));
    const mean = a => a.reduce((x, y) => x + y, 0) / Math.max(a.length, 1);
    camera.updateMatrixWorld(true);
    camera.matrixWorldInverse.copy(camera.matrixWorld).invert();
    const fr = new THREE.Frustum().setFromProjectionMatrix(
      new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    let blk = 0, inViewN = 0;
    const pitch = [];
    for (let k = 0; k < pos.length; k++) {
      const s = Math.min(k * ds, L), c = f.chanAt(s);
      const w = f.waterY(c.x, c.z, f.tField);
      const los = losPenalty(pos[k].x, pos[k].y, pos[k].z, tgt[k].x, tgt[k].y, tgt[k].z);
      if (los > 4) blk++;
      V.set(c.x, Math.max(w.y, c.y) + 10, c.z);
      if (fr.containsPoint(V)) inViewN++;
      const hz = Math.hypot(pos[k].x - tgt[k].x, pos[k].z - tgt[k].z);
      const pt = Math.atan2(pos[k].y - tgt[k].y, Math.max(hz, 1)) * 180 / Math.PI;
      pitch.push(pt);
      if (k % 25 === 0) rows.push({ s: Math.round(s), pitch: +pt.toFixed(1),
        dist: +pos[k].distanceTo(tgt[k]).toFixed(0),
        clear: +(pos[k].y - groundAt(pos[k].x, pos[k].z)).toFixed(0),
        los: Math.round(los), view: fr.containsPoint(V) ? 1 : 0 });
    }
    return { mode, step: pth.step, side: pth.side, nodes: pth.n,
             d1mean: +mean(steps).toFixed(2), d1max: +Math.max(...steps).toFixed(1),
             curveMean: +mean(curv).toFixed(3), curveMax: +Math.max(...curv).toFixed(2),
             blocked: blk, nodesTot: pos.length,
             inViewPct: +(100 * inViewN / pos.length).toFixed(0),
             pitchMin: +Math.min(...pitch).toFixed(1), pitchMax: +Math.max(...pitch).toFixed(1),
             pitchMean: +mean(pitch).toFixed(1), rows };
  };
  /* 参数扫查：改 cine 参数并强制重烘焙（一次启动比多组机位用）。 */
  window.__rigTune = (o = {}) => {
    Object.assign(RIG.cine, o);
    RIG_PATH.cine = null;
    rig.snap = true;
    return bakeRig('cine') ? { ok: 1, side: RIG_PATH.cine.side, n: RIG_PATH.cine.n } : { ok: 0 };
  };
  /* 真实跑一遍 cine 机位（含遮挡回避）：直接推 updateCineCamera 若干步让 lerp 收敛，
     不渲染、不动播放状态。用来验证「避让到底有没有把视线打通」——
     __cineAudit 只算基准机位，测不到换边/抬高/推近之后的结果。 */
  window.__cineRun = (ts = [60, 120, 180, 240, 300, 360, 420, 480]) => {
    const f = flood;
    if (!f || !f.chanAt) return { err: 'no flood' };
    const saveRatio = f.tField / FLOOD_CONSTANTS.T_FIELD;
    const saveCine = cineCam, saveMode = rig.mode;
    const savePos = camera.position.clone(), saveTgt = controls.target.clone();
    const rows = [];
    cineCam = true;
    for (const T of ts) {
      const fr = computeFrame(T, state.vol);
      f.setFrame(clamp(T / fr.total, 0, 1), state.vol, true);
      rig.snap = true; cineSnap = true;
      for (let i = 0; i < 90; i++) {
        updateCineCamera(0.05);
        // 摇臂过渡按墙钟计时，同步循环里几乎不动 —— 每步强制标记为「已过渡完」，
        // 否则相机永远停在 intro 起点（上一版就是这个原因，测出来还停在全景位）。
        rig.intro0 = performance.now() - 10000; rig.introT = 1;
      }
      const c = camera.position;
      const hpS = rigHead(f, f.channel.lengthM);
      const hp = f.chanAt(hpS), hw = f.waterY(hp.x, hp.z, f.tField);
      rows.push({
        t: T, s: rig.dbg && rig.dbg.s, pitch: rig.dbg && rig.dbg.pitch,
        fill: rig.dbg && rig.dbg.fill, clear: rig.dbg && rig.dbg.clear,
        fn: rig.fillN,
        los: rig.dbg && rig.dbg.los, avoid: rig.dbg && rig.dbg.avoid,
        losNow: Math.round(losPenalty(c.x, c.y, c.z, hp.x, hw.y + 20, hp.z)),
        dist: Math.round(c.distanceTo(new THREE.Vector3(hp.x, hw.y + 20, hp.z))),
        pos: c.toArray().map(v => Math.round(v)),
      });
    }
    f.setFrame(saveRatio, state.vol, true);
    camera.position.copy(savePos); controls.target.copy(saveTgt);
    cineCam = saveCine; rig.mode = saveMode; rig.snap = true;
    return rows;
  };
  // 首屏 = 打开系统时的默认斜侧机位（与「重置视角」一致）；俯视全景要点按钮
  if (!rigStatic) applyOverviewCam(false, DEFAULT_POSE);
  // 2026-11-14 用户：进入系统默认打开自动旋转。
  // 验收/定点链接（?t= / ?cine= / ?follow= / ?rig= / ?diag= / Cesium）不自动转，
  // 免得截图时相机漂移；已在航拍或跟拍时也不叠加旋转。
  // 用户一拖画布，onUserTakeover 会立刻把它关掉（用户操作永远优先）。
  const qs0 = new URLSearchParams(location.search);
  const diagMode = qs0.has('t') || qs0.has('cine') || qs0.has('follow') ||
                   qs0.has('rig') || qs0.has('diag') || qs0.get('cam') === 'front' ||
                   qs0.get('engine') === 'cesium';
  if (!rigStatic && !diagMode && !cineCam && !frontCam && !autoFly && state.engine === 'three') {
    state.rotating = true;
    controls.autoRotate = true;
    $('btn-rotate').classList.add('active');
  }
  // 沟道端点 / 场景尺寸：给「重置视角」取景与外部验收用（不是给页面用的）
  window.__chan = () => {
    const n = chanPts.length;
    const a = chanPts[0], b = chanPts[n - 1], m = chanPts[(n / 2) | 0];
    const R = arr => arr.map(v => Math.round(v));
    return {
      up: R([a.x, a.y, a.z]), port: R([b.x, b.y, b.z]), mid: R([m.x, m.y, m.z]),
      len: Math.round(channel.lengthM),
      size: R([meta.sizeMeters.x, meta.sizeMeters.z]),
      fov: camera.fov, aspect: +(camera.aspect.toFixed(3)),
      pos: R(camera.position.toArray()), tgt: R(controls.target.toArray()),
    };
  };
  // 冰崩源体：位置、屏幕归一化坐标、是否在视锥内 —— 源区取景验收用
  window.__glacier = () => {
    if (!glacierGroup) return null;
    const v = glacierGroup.position.clone();
    const pr = v.clone().project(camera);
    return { pos: [Math.round(v.x), Math.round(v.y), Math.round(v.z)],
             ndc: [+pr.x.toFixed(2), +pr.y.toFixed(2), +pr.z.toFixed(3)],
             inView: pr.z < 1 && Math.abs(pr.x) <= 1 && Math.abs(pr.y) <= 1,
             scale: +glacierGroup.scale.x.toFixed(2), visible: glacierGroup.visible,
             camDist: Math.round(camera.position.distanceTo(v)),
             kids: glacierGroup.children.length,
             parent: glacierGroup.parent ? glacierGroup.parent.type : 'NONE',
             inScene: scene.children.includes(glacierGroup),
             sceneKids: scene.children.length,
             tris: renderer.info.render.triangles,
             kid0: glacierGroup.children[0] ? (() => {
               const c0 = glacierGroup.children[0];
               const wp = c0.getWorldPosition(new THREE.Vector3());
               return { type: c0.type, vis: c0.visible,
                        wp: [Math.round(wp.x), Math.round(wp.y), Math.round(wp.z)],
                        verts: c0.geometry && c0.geometry.attributes.position
                               ? c0.geometry.attributes.position.count : 0,
                        col: c0.material && c0.material.color
                             ? c0.material.color.getHexString() : null };
             })() : null };
  };
  // 自由飞行：取景验收时直接摆机位，dur=0 即刻落位（不走插值，便于逐参数截图）
  window.__fly = (px, py, pz, tx, ty, tz, dur = 0) => {
    if (cineCam) enableCine(false);
    autoFly = false; state.rotating = false; controls.autoRotate = false;
    flyTo(new THREE.Vector3(tx, ty, tz), new THREE.Vector3(px, py, pz), dur);
    if (dur <= 0) {
      camera.position.set(px, py, pz);
      controls.target.set(tx, ty, tz);
      controls.update();
    }
    return 'ok';
  };
  // 全景取景评分：把整条沟道投影到候选机位里，返回「入画比例 / 未被地形挡住的比例 /
  // 画面占用宽高」。只做投影与 8 段视线穿地形判定，不渲染 —— 一次页面加载就能扫几百个
  // 候选机位，比逐个截图快两个数量级。occl 采样点与 __rigSearch 同一套口径。
  window.__frameTest = (camArr, tgtArr) => {
    const saveP = camera.position.clone(), saveT = controls.target.clone();
    const tv = new THREE.Vector3(tgtArr[0], tgtArr[1], tgtArr[2]);
    camera.position.set(camArr[0], camArr[1], camArr[2]);
    controls.target.copy(tv);
    camera.lookAt(tv);
    camera.updateMatrixWorld(true);
    camera.matrixWorldInverse.copy(camera.matrixWorld).invert();
    const dist = Math.round(camera.position.distanceTo(tv));
    const cx = camArr[0], cy = camArr[1], cz = camArr[2];
    const v = new THREE.Vector3();
    let x0 = 9, x1 = -9, y0 = 9, y1 = -9, inN = 0, vis = 0, tot = 0;
    for (let i = 0; i < chanPts.length; i += 3) {
      const p = chanPts[i]; tot++;
      v.set(p.x, p.y + 15, p.z).project(camera);
      if (v.z > 1 || Math.abs(v.x) > 1 || Math.abs(v.y) > 1) continue;
      inN++;
      x0 = Math.min(x0, v.x); x1 = Math.max(x1, v.x);
      y0 = Math.min(y0, v.y); y1 = Math.max(y1, v.y);
      let blocked = false;
      for (let k = 1; k <= 8; k++) {
        const u = k / 9;
        if (groundAt(cx + (p.x - cx) * u, cz + (p.z - cz) * u) >
            cy + (p.y + 15 - cy) * u + 6) { blocked = true; break; }
      }
      if (!blocked) vis++;
    }
    camera.position.copy(saveP); controls.target.copy(saveT);
    camera.lookAt(saveT); camera.updateMatrixWorld(true);
    return {
      inPct: Math.round(100 * inN / tot), visPct: Math.round(100 * vis / tot),
      w: +((Math.min(x1, 1) - Math.max(x0, -1)) / 2 * 100).toFixed(1),
      h: +((Math.min(y1, 1) - Math.max(y0, -1)) / 2 * 100).toFixed(1),
      dist,
    };
  };
  // 批量扫：围绕沟道包围盒中心，按 (方位, 俯角, 距离) 网格生成候选并打分
  window.__frameSweep = (opts = {}) => {
    let minX = 1e9, maxX = -1e9, minZ = 1e9, maxZ = -1e9, sumY = 0;
    for (const p of chanPts) {
      minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
      minZ = Math.min(minZ, p.z); maxZ = Math.max(maxZ, p.z); sumY += p.y;
    }
    const cx = (minX + maxX) / 2, cz = (minZ + maxZ) / 2, cy = sumY / chanPts.length;
    const azs = opts.azs || [0, 45, 90, 135, 180, 225, 270, 315];
    const pitches = opts.pitches || [35, 45, 55, 65, 75];
    const dists = opts.dists || [10000, 13000, 16000, 20000];
    const ty = opts.ty || cy + 150;
    const rows = [];
    for (const az of azs) for (const pt of pitches) for (const d of dists) {
      const a = az * Math.PI / 180, p = pt * Math.PI / 180;
      const hd = d * Math.cos(p), vy = d * Math.sin(p);
      const px = cx + hd * Math.sin(a), pz = cz + hd * Math.cos(a);
      const py = Math.max(vy + ty, groundAt(px, pz) + 300);
      const r = window.__frameTest([px, py, pz], [cx, ty, cz]);
      const ground = Math.round(groundAt(px, pz));
      rows.push({ az, pitch: pt, d, ...r, py: Math.round(py), ground,
                  clear: Math.round(py - ground) });
    }
    return { center: [Math.round(cx), Math.round(cy), Math.round(cz)], rows };
  };
  window.__ready = true;
  // 节奏补偿表体检：__pace() 返回 0~1 每 0.05 一档的 pace（验收用，不影响播放）
  window.__pace = () => {
    const out = [];
    for (let i = 0; i <= 20; i++) out.push(+paceAt(i / 20).toFixed(2));
    return out;
  };
  window.__dbg = () => ({
    ready: true,
    engine: state.engine, cesiumReady, cesiumErr,
    tCesium: +cesiumTime(computeFrame(state.t, state.vol)).toFixed(1),
    cesium: cesiumDiag,
    dem: `${meta.meshSize + 1}²`, imagery: `${texSat.image.width}×${texSat.image.height}`,
    channelKm: channel.lengthM / 1000,
    grid: GRID, flowGrid: `${FIELD_GX}×${FIELD_GY}`,
    bank: `${bankField.width}×${bankField.height}`, bankOn: bankUniforms.uBankOn.value,
    sculpts: diagnose(),
    widthBoost: +hazardShared.uWidthBoost.value.toFixed(1),
    hazardAlpha: +hazardShared.uAlpha.value.toFixed(3),
    t: Math.round(state.t), path: +computeFrame(state.t, state.vol).path.toFixed(3),
    hazardFront: +hazardMat.uniforms.uFront.value.toFixed(3),
    hazardVisible: hazardMesh.visible,
    // 前锋符号的实际缩放/距离 —— 「那个橙色大盘子有多大」的定量出口
    fm: { scale: +frontMarker.scale.x.toFixed(4), visible: frontMarker.visible,
          dist: Math.round(camera.position.distanceTo(frontMarker.position)),
          pos: [Math.round(frontMarker.position.x), Math.round(frontMarker.position.y),
                Math.round(frontMarker.position.z)],
          camPos: [Math.round(camera.position.x), Math.round(camera.position.y),
                   Math.round(camera.position.z)] },
    hazardDepthTest: hazardMat.depthTest,
    hazardVerts: hazardMesh.geometry.attributes.position.count,
    hazardYRange: (() => {
      const a = hazardMesh.geometry.attributes.position.array;
      let mn = 1e9, mx = -1e9;
      for (let i = 1; i < a.length; i += 3) { mn = Math.min(mn, a[i]); mx = Math.max(mx, a[i]); }
      return [Math.round(mn), Math.round(mx)];
    })(),
    triangles: renderer.info.render.triangles,
    cineCam, flood: flood ? flood.diagnose() : null,
    flowMeshVisible: flowMesh.visible,
    err: window.__err || '',
  });
  // 诊断出口：仅 ?diag=1 时把状态写进 DOM，供无头浏览器读取
  updateDiag();
  requestAnimationFrame(loop);
}
boot().catch(fatal);
window.addEventListener('error', e => { window.__err = String(e.message); fatal(e.error || e.message); });
