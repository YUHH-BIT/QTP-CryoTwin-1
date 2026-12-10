/**
 * 灾害事件详情弹窗布局自检（2026-12-08 重构后验收）
 *
 * 目的：用真实数据渲染弹窗，量布局是否溢出、字段是否渲染完整、展开交互是否正常。
 * 做法：CDP 连 headless Chrome → 打开 query.html → 调 disasterLayerManager
 *       直接加载图层并 showDisasterPopup(指定要素)，不依赖模拟地图点击。
 *
 * 用法：node research/pipeline/validate/system/check_disaster_popup.mjs
 *       （需 5099 端口已起 Flask：run.ps1 -Port 5099 -NoBrowser）
 *       也可用 POP_BASE=http://127.0.0.1:5000 指向已在运行的其他实例。
 */
import { spawn } from 'node:child_process';
import { writeFileSync, mkdtempSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import http from 'node:http';

const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PORT = 9337;
const BASE = process.env.POP_BASE || 'http://127.0.0.1:5099';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const OUT = path.join(ROOT, 'research', 'pipeline', 'validate', 'system', 'shots');

mkdirSync(OUT, { recursive: true });

process.on('uncaughtException', (e) => {
  try {
    writeFileSync(path.join(OUT, 'popup_error.txt'), String((e && e.stack) || e), 'utf8');
  } catch (_) { /* ignore */ }
  process.exit(1);
});
process.on('unhandledRejection', (e) => {
  try {
    writeFileSync(path.join(OUT, 'popup_error.txt'), String((e && e.stack) || e), 'utf8');
  } catch (_) { /* ignore */ }
  process.exit(1);
});
const profile = mkdtempSync(path.join(tmpdir(), 'cdp-pop-'));

const chrome = spawn(CHROME, [
  '--headless=new', '--disable-gpu', '--hide-scrollbars', '--no-first-run',
  `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`,
  '--window-size=1600,900', 'about:blank'
], { stdio: 'ignore' });

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

function getJSON(url) {
  return new Promise((resolve, reject) => {
    http.get(url, (res) => {
      let d = '';
      res.on('data', c => d += c);
      res.on('end', () => { try { resolve(JSON.parse(d)); } catch (e) { reject(e); } });
    }).on('error', reject);
  });
}

async function pageTarget() {
  for (let i = 0; i < 60; i++) {
    try {
      const list = await getJSON(`http://127.0.0.1:${PORT}/json/list`);
      const p = list.find(t => t.type === 'page');
      if (p && p.webSocketDebuggerUrl) return p;
    } catch (e) { /* waiting */ }
    await sleep(250);
  }
  throw new Error('Chrome 调试端口未就绪');
}

const target = await pageTarget();
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });

let seq = 0;
const pending = new Map();
const consoleErrors = [];
ws.onmessage = (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.method === 'Runtime.exceptionThrown') {
    consoleErrors.push(msg.params.exceptionDetails.text || 'exception');
  }
  if (msg.id && pending.has(msg.id)) {
    const { res, rej } = pending.get(msg.id);
    pending.delete(msg.id);
    msg.error ? rej(new Error(JSON.stringify(msg.error))) : res(msg.result);
  }
};
function send(method, params = {}) {
  const id = ++seq;
  return new Promise((res, rej) => {
    pending.set(id, { res, rej });
    ws.send(JSON.stringify({ id, method, params }));
  });
}

async function evaluate(expression) {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + ' :: ' + (r.exceptionDetails.exception?.description || ''));
  return r.result.value;
}

async function shot(name) {
  // 直接截整屏：clip 用页面坐标，弹窗被 autoPan 移动后视口坐标会错位，
  // 整屏截图最稳，也方便看弹窗与地图的相对位置。
  const r = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(path.join(OUT, name), Buffer.from(r.data, 'base64'));
}

const MEASURE = `(() => {
  const box = document.querySelector('.disaster-popup-container');
  if (!box) return { error: 'no popup element' };
  const r = box.getBoundingClientRect();
  const cs = getComputedStyle(box);
  const inner = box.querySelector('.disaster-popup');
  const sections = [...box.querySelectorAll('.popup-section')].map(s => ({
    t: ((s.querySelector('h4') || {}).textContent || '').trim(),
    kv: s.querySelectorAll('.kv').length
  }));
  const rest = box.querySelector('.ev-rest');
  const tiles = [...box.querySelectorAll('.ps-tile')].map(t => ({
    k: ((t.querySelector('.pt-key') || {}).textContent || '').trim(),
    v: ((t.querySelector('.pt-val') || {}).textContent || '').trim()
  }));
  // 每个胶囊的顶坐标：前三个同值即表示它们处于同一行（坐标已提到第三位）。
  const tileRowTops = [...box.querySelectorAll('.ps-tile')]
    .map(t => Math.round(t.getBoundingClientRect().top));
  return {
    title: ((box.querySelector('h3') || {}).textContent || '').trim(),
    w: Math.round(r.width), h: Math.round(r.height),
    top: Math.round(r.top), left: Math.round(r.left),
    maxW: cs.maxWidth, maxH: cs.maxHeight,
    tiles,
    tileKeys: tiles.map(t => t.k).join(','),
    tileRowTops,
    sectionTitles: sections.map(s => s.t).join(' > '),
    evRows: [...box.querySelectorAll('.ev-item')].slice(0, 2)
      .map(it => (it.innerText || '').replace(/\s+/g, ' ').trim()),
    kvTotal: box.querySelectorAll('.kv').length,
    sections,
    evItems: box.querySelectorAll('.ev-item').length,
    // 2026-12-09：事件记录默认整体折叠（.ev-body），点标题才展开
    evBodyDisplay: (() => {
      const el = box.querySelector('.ev-body');
      return el ? getComputedStyle(el).display : null;
    })(),
    evVisible: (() => {
      const l = box.querySelector('.ev-body .ev-list');
      return l ? l.querySelectorAll('.ev-item').length : 0;
    })(),
    // 2026-12-10：事件不再拆「前 3 条 / .ev-rest 其余」两个兄弟容器——两容器之间没有 gap，
    // 会让第 3→4 条少一档间距。这里记录是否残留旧结构，断言要求为 0。
    evRestCount: (() => {
      const l = box.querySelector('.ev-rest');
      return l ? l.querySelectorAll('.ev-item').length : 0;
    })(),
    evListBlocks: box.querySelectorAll('.ev-body .ev-list').length,
    // 相邻事件卡片的实际纵向间距是否一致（容差 1px）。旧实现里第 3→4 条少一档，
    // 这会把「前三一直走、后面不对」变成可回归的硬指标。
    evGapUniform: (() => {
      const items = [...box.querySelectorAll('.ev-body .ev-item')];
      if (items.length < 3) return true;
      const gaps = [];
      for (let i = 1; i < items.length; i++) {
        const a = items[i - 1].getBoundingClientRect();
        const b2 = items[i].getBoundingClientRect();
        gaps.push(Math.round((b2.top - a.bottom) * 100) / 100);
      }
      const min = Math.min(...gaps), max = Math.max(...gaps);
      return (max - min) <= 1;
    })(),
    evTotalText: ((box.querySelector('.section-events .sec-count') || {}).textContent || ''),
    hasExpand: !!box.querySelector('.events-head.is-toggleable'),
    toggleRotated: (() => {
      const t = box.querySelector('.ev-toggle');
      return t ? getComputedStyle(t).transform : null;
    })(),
    // 数据来源折叠状态
    srcHeadToggleable: !!box.querySelector('.sources-head.is-toggleable'),
    srcListDisplay: (() => {
      const l = box.querySelector('.src-list');
      return l ? getComputedStyle(l).display : null;
    })(),
    srcCount: [...box.querySelectorAll('.src-list p')].length,
    // 每条来源正文（去掉序号角标），用于判定「同一文献仅差尾部标点」的重复
    srcTexts: [...box.querySelectorAll('.src-list p')].map(p =>
      (p.textContent || '').replace(/^\s*\d+\s*/, '').trim()),
    // 事实属性网格：>3 项时启用
    factGridBlocks: box.querySelectorAll('.ev-facts-grid').length,
    factCells: box.querySelectorAll('.ev-fact').length,
    // 分布 / 编目模板：胶囊（类型/年代/区域）+ 说明 + 可折叠的属性区
    // 2026-12-10：性质徽章改成胶囊后，从 .ps-tile[data-key="类型"] 取值。
    dsKind: (() => {
      const t = box.querySelector('.popup-dataset .ps-tile[data-key="类型"] .pt-val');
      return t ? (t.textContent || '').trim() : '';
    })(),
    dsTiles: [...box.querySelectorAll('.popup-dataset .ps-tile')]
      .map(t => ((t.querySelector('.pt-key') || {}).textContent || '').trim()).join(','),
    dsNote: ((box.querySelector('.pd-note') || {}).textContent || '').trim(),
    // 2026-12-10：说明小字已按用户要求删除，此处记录其是否存在（断言要求为 false）
    dsNoteExists: !!box.querySelector('.pd-note'),
    dsSection: !!box.querySelector('.section-dataset'),
    // 属性区折叠状态：默认折叠，点标题可展开
    dsHeadToggleable: !!box.querySelector('.dataset-head.is-toggleable'),
    dsBodyDisplay: (() => {
      const el = box.querySelector('.ds-body');
      return el ? getComputedStyle(el).display : null;
    })(),
    dsText: ((box.querySelector('.section-dataset') || {}).innerText || '')
      .replace(/\s+/g, ' ').trim(),
    restDisplay: rest ? getComputedStyle(rest).display : null,
    restScrollH: rest ? rest.scrollHeight : null,
    restClientH: rest ? rest.clientHeight : null,
    innerScrollW: inner ? inner.scrollWidth : null,
    innerClientW: inner ? inner.clientWidth : null,
    innerScrollH: inner ? inner.scrollHeight : null,
    innerClientH: inner ? inner.clientHeight : null,
    hOverflow: inner ? inner.scrollWidth > inner.clientWidth + 1 : null,
    vOverflow: inner ? inner.scrollHeight > inner.clientHeight + 1 : null,
    inViewport: r.top >= 0 && r.left >= 0 && r.bottom <= 900 && r.right <= 1600,
    emptySections: sections.filter(s => s.kv === 0).length,
    // 2026-12-09：灾害影响区域改为「滚动区之外的底部固定工具条」，
    // 仍须 4 个距离按钮 + 清除 + 标签齐全（有效信息不能少），且高度受控。
    bufBar: Array.from(box.children).some(c => c.classList.contains('disaster-buffer-controls')),
    bufBtns: box.querySelectorAll('.disaster-buffer-controls .buffer-btn').length,
    bufClear: !!box.querySelector('.disaster-buffer-controls .buffer-btn-clear'),
    bufLabel: ((box.querySelector('.buf-label') || {}).textContent || '').trim(),
    bufHeight: (() => {
      const el = box.querySelector('.disaster-buffer-controls');
      return el ? Math.round(el.getBoundingClientRect().height) : null;
    })(),
    // 2026-12-10：标题下改为「随文字宽度的 3px 蓝短线」（h3::after），不再是整条边框；
    // 工具条上保留 1px 分割线 + 四边独立框；事件卡片虚线挂在 .ev-content.has-meta。
    noLines: (() => {
      const w = (sel, prop) => {
        const el = box.querySelector(sel);
        return el ? getComputedStyle(el)[prop] : null;
      };
      const h4 = box.querySelector('.popup-section h4');
      const h3 = box.querySelector('.popup-header h3');
      const h3a = h3 ? getComputedStyle(h3, '::after') : null;
      // 每条事件卡片：有元信息行就该有正文块，有正文块就该有虚线，二者必须一致
      const items = [...box.querySelectorAll('.ev-body .ev-item')];
      const metaAndBodyMismatch = items.filter(it => {
        const hasMeta = !!it.querySelector('.ev-line');
        const body = it.querySelector('.ev-content');
        if (!body) return false;                       // 无正文（「暂无」）不参与
        const hasLine = getComputedStyle(body).borderTopWidth !== '0px';
        return hasMeta !== hasLine;                    // 有元信息无虚线 / 无元信息却有线
      }).length;
      return {
        header: w('.popup-header', 'borderBottomWidth'),
        titleLine: h3a ? h3a.height : null,
        titleLineW: h3 && h3.getBoundingClientRect ? Math.round(h3.getBoundingClientRect().width) : null,
        headerW: Math.round(box.getBoundingClientRect().width),
        contentLine: w('.ev-content.has-meta', 'borderTopWidth'),
        facts: w('.ev-facts', 'borderTopWidth'),
        bar: w('.disaster-buffer-controls', 'borderTopWidth'),
        h4bar: h4 ? getComputedStyle(h4, '::before').content : null,
        evBodyMismatch: metaAndBodyMismatch
      };
    })(),
    // 2026-12-09 popup48：折叠标题行统一控件（唯一状态源 aria-expanded）
    heads: (() => {
      const pick = (sel) => {
        const h = box.querySelector(sel);
        if (!h) return null;
        const t = h.querySelector('.sec-toggle');
        const c = h.querySelector('.sec-count');
        const ctrl = h.getAttribute('aria-controls');
        return {
          expanded: h.getAttribute('aria-expanded'),
          role: h.getAttribute('role'),
          tabindex: h.getAttribute('tabindex'),
          title: h.getAttribute('title'),
          controls: ctrl,
          controlsExists: !!ctrl && !!document.getElementById(ctrl),
          toggleLeft: t ? t.getBoundingClientRect().left : null,
          countText: c ? (c.textContent || '').trim() : null
        };
      };
      return {
        ev: pick('.section-events h4.is-toggleable'),
        src: pick('.section-sources h4.is-toggleable')
      };
    })()
  };
})()`;

await send('Page.enable');
await send('Runtime.enable');
await send('Network.enable');
await send('Network.setCacheDisabled', { cacheDisabled: true });

await send('Page.navigate', { url: `${BASE}/query.html` });
for (let i = 0; i < 60; i++) {
  const ready = await evaluate('!!(window.map && window.disasterLayerManager)').catch(() => false);
  if (ready) break;
  await sleep(300);
}
await sleep(600);

// 打开灾害侧边栏（不影响弹窗渲染，但截图要能看出上下文）
await evaluate(`(() => {
  const sb = document.getElementById('disaster-sidebar');
  if (sb) sb.classList.add('active');
  document.querySelectorAll('.disaster-category-sidebar').forEach(x => x.style.display = 'block');
  return true;
})()`);
await sleep(200);

const SCENARIOS = [
  {
    id: 'multi61', layer: 'glacial_lake_floods', pick: 'maxEvents', expect: '61 次事件的大点位',
    desc: '事件最多的点位，检验默认 5 条 + 展开'
  },
  {
    id: 'single', layer: 'glacier_collapse', pick: 'anyEvents', expect: '少事件点位',
    desc: '事件少的图层，检验无展开按钮时布局'
  },
  {
    id: 'polygon', layer: 'avalanche_hazard', pick: 'polygon', expect: '雪崩危害范围面',
    desc: '雪崩面要素：面积归到事件记录区，概要网格不再有面积'
  },
  {
    id: 'blizzard', layer: 'blizzard_hazard', pick: 'polygon', expect: '风吹雪危害范围面',
    desc: '风吹雪面要素：与雪崩面同款布局，面积在事件记录区'
  },
  {
    id: 'rts7', layer: 'rts_qtp', pick: 'seven', expect: '7 次滑塌点位',
    desc: '热融滑塌事件层：只含新编目点，仍走事件模板'
  },
  {
    id: 'rtsdist', layer: 'rts_qtp_distribution', pick: 'polygon', expect: '热融滑塌分布面',
    desc: '2026-12-09 拆出的分布图层：只含旧范围面，走分布模板，不套事件记录'
  },
  {
    id: 'surge', layer: 'glacier_surging', pick: 'maxFacts', expect: '跃动冰川 9–11 项属性',
    desc: '跃动冰川多属性：>3 项走双列网格，来源多时默认收起'
  },
  // 2026-12-09 按原始 Excel 细分的新类型：验证能从 processed GeoJSON 正常加载并弹窗
  {
    id: 'mixed', layer: 'mixed_floods', pick: 'anyEvents', expect: '混合型洪水',
    desc: '新建类型：冰川混合型洪水 49 起'
  },
  {
    id: 'slab', layer: 'slab_avalanche', pick: 'anyEvents', expect: '板状雪崩',
    desc: '新建类型：板状雪崩 365 起（原合并进雪崩危害）'
  },
  {
    id: 'iceav', layer: 'ice_avalanche', pick: 'anyEvents', expect: '冰崩',
    desc: '新建类型：冰崩 36 起（原合并进雪崩危害）'
  },
  {
    id: 'debris', layer: 'debris_flow', pick: 'anyEvents', expect: '泥石流',
    desc: '新建类型：泥石流 12 起（原合并进冰川泥石流）'
  },
  {
    id: 'legacy_pt', layer: 'rainfall_floods', pick: 'first', expect: '旧点数据',
    desc: '旧降雨洪水点：时间/地点/来源是否补齐'
  },
  {
    id: 'legacy_sf', layer: 'snowmelt_floods', pick: 'legacyPoint', expect: '旧融雪洪水点',
    desc: '旧点数据：losses 段落文本 → 事件灾害影响'
  },
  {
    id: 'legacy_glof', layer: 'glacial_lake_floods', pick: 'legacyPoint', expect: '旧冰湖溃决点',
    desc: '旧点数据：只有时间与海拔，检验字段分区与来源兜底'
  }
];

const PICK_JS = {
  maxEvents: `feats.filter(f => (f.get('events')||[]).length)
      .sort((a,b) => (b.get('event_count')||0) - (a.get('event_count')||0))[0]`,
  anyEvents: `feats.filter(f => (f.get('events')||[]).length)[0]`,
  polygon: `feats.find(f => f.getGeometry().getType() !== 'Point')`,
  seven: `feats.filter(f => f.get('event_count') === 7)[0] || feats.filter(f => (f.get('events')||[]).length)[0]`,
  // 取 fact 属性最多的要素，验证 >3 项时的网格排版
  maxFacts: `feats.slice().sort((a,b) => {
      const cnt = f => Math.max(0, ...(f.get('events')||[]).map(e =>
        (e.details||[]).filter(d => d && d.role === 'fact').length));
      return cnt(b) - cnt(a);
    })[0]`,
  first: `feats[0]`,
  // 旧数据里优先挑「事件带有灾害影响文本」的要素，用来检验 losses 段落渲染
  legacyPoint: `feats.find(f => f.get('dataset') === 'legacy' && (f.get('events')||[]).some(e => e && e.scale)) \
      || feats.find(f => f.get('dataset') === 'legacy' && (f.get('events')||[]).length) \
      || feats.find(f => f.get('dataset') === 'legacy') || feats[0]`
};

// 页面级一致性：侧边栏每个灾害复选框都必须对应后端真实存在的类型。
// 防止再出现「共 * 起」这类假占位——点击后 API 404 弹「加载失败」。
const uiCheck = await evaluate(`(async () => {
  const boxes = [...document.querySelectorAll('input.disaster-layer-checkbox-sidebar')];
  const slugs = boxes.map(c => c.id.replace('sidebar-layer-', '').replace(/-/g, '_'));
  const r = await fetch('/api/disaster/types');
  const types = await r.json();
  const ids = new Set(types.map(t => t.id));
  const names = {};
  boxes.forEach(c => {
    const lab = document.querySelector('label[for="' + c.id + '"] .disaster-layer-name');
    names[c.id.replace('sidebar-layer-', '').replace(/-/g, '_')] = lab ? lab.textContent.trim() : '';
  });
  return { slugs, ids: [...ids], orphan: slugs.filter(s => !ids.has(s)),
           names, metaCount: document.querySelectorAll('.disaster-layer-meta').length };
})()`);

const report = [];
for (const sc of SCENARIOS) {
  const info = await evaluate(`(async () => {
    const mgr = window.disasterLayerManager;
    await mgr.loadLayer('${sc.layer}');
    const layer = mgr.layers['${sc.layer}'];
    if (!layer) return { error: 'layer not loaded' };
    const feats = layer.getSource().getFeatures();
    const f = (${PICK_JS[sc.pick]});
    if (!f) return { error: 'no matching feature', total: feats.length };
    mgr.showDisasterPopup(f);
    return { total: feats.length, eventCount: f.get('event_count') || 0,
             geometry: f.getGeometry().getType() };
  })()`);

  await sleep(500);
  const before = await evaluate(MEASURE);
  await shot(`popup_${sc.id}.png`);

  let after = null;
  if (before && before.hasExpand) {
    await evaluate(`(() => {
      const h = document.querySelector('.disaster-popup .events-head.is-toggleable');
      if (h) h.click();
      return true;
    })()`);
    await sleep(300);
    after = await evaluate(MEASURE);
    await shot(`popup_${sc.id}_expanded.png`);
  }

  // 数据来源折叠：多来源时点标题展开，验证能打开且无横向溢出
  let srcAfter = null;
  if (before && before.srcHeadToggleable) {
    srcAfter = await evaluate(`(() => {
      const h = document.querySelector('.disaster-popup .sources-head.is-toggleable');
      if (h) h.click();
      const l = document.querySelector('.disaster-popup .src-list');
      return {
        display: l ? getComputedStyle(l).display : null,
        expanded: h ? h.getAttribute('aria-expanded') : null
      };
    })()`);
  }

  // 重开弹窗应回到默认折叠（每个点位独立重置）；此处仅记录、不参与断言
  let reopen = null;
  if (sc.id === 'multi61') {
    reopen = await evaluate(`(() => {
      const mgr = window.disasterLayerManager;
      const layer = mgr.layers['${sc.layer}'];
      const f = layer.getSource().getFeatures()
        .filter(x => (x.get('events')||[]).length)
        .sort((a,b) => (b.get('event_count')||0) - (a.get('event_count')||0))[0];
      mgr.showDisasterPopup(f);
      const rest = document.querySelector('.disaster-popup .ev-rest');
      const tg = document.querySelector('.ev-toggle');
      return {
        restDisplay: rest ? getComputedStyle(rest).display : null,
        toggleClass: tg ? tg.className : null
      };
    })()`);
    console.log('  重开后展开状态:', JSON.stringify(reopen));
  }

  report.push({ scenario: sc.id, layer: sc.layer, desc: sc.desc, load: info, before, after, srcAfter, reopen });
  console.log(`=== ${sc.id} (${sc.desc})`);
  console.log(`  layer=${sc.layer} 要素=${info.total} 该点位事件数=${info.eventCount} 几何=${info.geometry}`);
  if (before && !before.error) {
    console.log(`  弹窗 ${before.w}x${before.h}  标题="${before.title}"`);
    console.log(`  四框: ${before.tiles.map(t => t.k + '=' + t.v).join(' | ')}`);
    console.log(`  字段 kv=${before.kvTotal}  事件可见=${before.evVisible}/折叠${before.evRestCount}/共${before.evTotalText}  可展开=${before.hasExpand}`);
    console.log(`  分区: ${before.sectionTitles}`);
    console.log(`  事件行: ${JSON.stringify(before.evRows)}`);
    console.log(`  横向溢出=${before.hOverflow} 纵向溢出=${before.vOverflow} 视口内=${before.inViewport} 空分区=${before.emptySections}`);
  } else {
    console.log('  ' + JSON.stringify(before));
  }
  if (after && !after.error) {
    console.log(`  展开后: 事件条数=${after.evItems} 弹窗高=${after.h} 内层 scrollH/clientH=${after.innerScrollH}/${after.innerClientH} 横溢出=${after.hOverflow}`);
  }
}

writeFileSync(path.join(OUT, 'popup_report.json'), JSON.stringify(report, null, 2));

// ---- 新旧数据弹窗结构一致性检查 -------------------------------------------
// 判据只有四条：四框标签相同、事件记录居首、数据来源收尾、无横向溢出。
// 旧数据归一化若失效（events 没生成、原始列被分区平铺），这几条会直接挂。
// 2026-12-10：坐标提前到第三位，与事件、时间同排；地点（长串）排在最右自然换行。
// 胶囊标签由「跨度」改为「时间」：单次事件/同一年时值就是单一年份，叫跨度不符实。
const pointTiles = '事件,时间,坐标,地点';
const checks = [];
for (const r of report) {
  const b = r.before;
  if (!b || b.error) {
    checks.push([`${r.scenario} 弹窗渲染`, false, JSON.stringify(b)]);
    continue;
  }
  const isPoint = r.load && r.load.geometry === 'Point';
  const hasEvents = (r.load && r.load.eventCount) > 0;
  const titles = String(b.sectionTitles || '').split(' > ');
  const isDataset = b.dsSection === true;

  if (isDataset) {
    // 分布 / 编目数据：前面是「类型 / 时间 / 区域」三胶囊（与事件模板同一套胶囊样式），
    // 后面属性区可折叠，默认收起；标题与右侧栏一致。
    checks.push([`${r.scenario} 分布模板三胶囊`, b.dsTiles === '类型,时间,区域', b.dsTiles]);
    // 2026-12-10：badge 统一为「分布数据 / 编目数据」，与右侧栏、标题同口径
    checks.push([`${r.scenario} 类型胶囊值`, /^(分布数据|编目数据)$/.test(b.dsKind || ''), b.dsKind]);
    // 2026-12-10：说明小字按用户要求删除，这里断言它确实不存在（回归保护）
    checks.push([`${r.scenario} 无说明小字`, b.dsNoteExists === false, String(b.dsNoteExists)]);
    // 折叠头里含「详细信息 + N 项」计数，用前缀匹配（与事件记录居首同处理）
    checks.push([`${r.scenario} 属性区居首`,
                 /^详细信息/.test(titles[0] || ''), b.sectionTitles]);
    checks.push([`${r.scenario} 不出现事件记录区`,
                 !/事件记录/.test(b.sectionTitles || ''), b.sectionTitles]);
    // 2026-12-10：属性区与事件记录同构，默认折叠、可点开
    checks.push([`${r.scenario} 属性区默认折叠`,
                 b.dsHeadToggleable === true && b.dsBodyDisplay === 'none',
                 `toggle=${b.dsHeadToggleable} body=${b.dsBodyDisplay}`]);
    // 2026-12-10：弹窗标题必须与右侧栏图层名一字不差（同一图层四处只允许一套叫法）
    const wantTitle = {
      polygon: '雪崩分布', blizzard: '风吹雪分布',
      rtsdist: '热融滑塌分布', surge: '跃动冰川编目'
    }[r.scenario];
    checks.push([`${r.scenario} 标题与侧栏一致`,
                 !!wantTitle && b.title === wantTitle, `${b.title} vs ${wantTitle}`]);
  } else {
    // 面积已移到事件记录区，事件类弹窗概要网格都只有固定四框
    checks.push([`${r.scenario} 四框标签(无面积网格)`, b.tileKeys === pointTiles, b.tileKeys]);
    // 2026-12-10：坐标必须在第三位，与事件、时间同处第一行；地点排最后自然换行。
    checks.push([`${r.scenario} 坐标与事件时间同排`,
                 !!(b.tileRowTops && b.tileRowTops[0] === b.tileRowTops[1] &&
                    b.tileRowTops[1] === b.tileRowTops[2]),
                 JSON.stringify(b.tileRowTops)]);
    if (hasEvents) {
      checks.push([`${r.scenario} 事件记录居首`, String(titles[0] || '').startsWith('事件记录'), b.sectionTitles]);
      // 默认折叠：只留标题 + 箭头，事件条目仍在 DOM 里，点标题能整块展开
      checks.push([`${r.scenario} 事件记录默认折叠`,
                   b.hasExpand === true && b.evBodyDisplay === 'none',
                   `expand=${b.hasExpand} body=${b.evBodyDisplay}`]);
      checks.push([`${r.scenario} 点标题可展开事件`,
                   !!(r.after && r.after.evBodyDisplay === 'block'),
                   `after=${r.after && r.after.evBodyDisplay}`]);
      // 2026-12-10：所有事件必须在同一个 .ev-list 内（旧实现拆 .ev-rest 兄弟容器，
      // gap 不跨容器生效，导致第 3→4 条少一档间距）。展开态实测各条目纵向间距应一致。
      if (r.after) {
        checks.push([`${r.scenario} 事件条目单一列表`,
                     r.after.evRestCount === 0 && r.after.evListBlocks === 1,
                     `rest=${r.after.evRestCount} blocks=${r.after.evListBlocks}`]);
        checks.push([`${r.scenario} 事件行距均匀`,
                     r.after.evGapUniform === true, String(r.after.evGapUniform)]);
      }
    }
  }
  // 来源标题可能带「N 条」角标（多来源时），故用前缀匹配而非精确相等
  checks.push([`${r.scenario} 数据来源收尾`,
               String(titles[titles.length - 1] || '').startsWith('数据来源'), b.sectionTitles]);
  checks.push([`${r.scenario} 无横向溢出`, b.hOverflow === false, String(b.hOverflow)]);
  // 重排后的硬约束：工具条独立、按钮齐全、不占高，且不靠线分组
  checks.push([`${r.scenario} 底部工具条独立且按钮齐全`,
               b.bufBar === true && b.bufBtns === 4 && b.bufClear === true &&
               b.bufLabel === '灾害影响区域',
               `bar=${b.bufBar} btns=${b.bufBtns} clear=${b.bufClear} label=${b.bufLabel}`]);
  checks.push([`${r.scenario} 工具条高度受控`,
               b.bufHeight !== null && b.bufHeight <= 48, `h=${b.bufHeight}`]);
  // 2026-12-10：标题下改为随文字宽度的 3px 蓝短线（不再是横贯整条的边框）；
  // 工具条上仍有 1px 分割线；事件卡片内保留虚线与小标题竖条。
  checks.push([`${r.scenario} 标题蓝短线不横贯`,
               !!b.noLines && b.noLines.header === '0px' &&
               b.noLines.titleLine === '3px' &&
               b.noLines.titleLineW !== null && b.noLines.titleLineW < b.noLines.headerW - 20,
               JSON.stringify({ h: b.noLines && b.noLines.titleLine, w: b.noLines && b.noLines.titleLineW, box: b.noLines && b.noLines.headerW })]);
  checks.push([`${r.scenario} 工具条分割线`,
               !!b.noLines && b.noLines.bar === '1px', JSON.stringify(b.noLines)]);
  checks.push([`${r.scenario} 卡片内虚线与小标题竖条`,
               !!b.noLines &&
               b.noLines.h4bar !== 'none' && b.noLines.h4bar !== null,
               JSON.stringify(b.noLines)]);
  // 2026-12-10：虚线一致性——凡有元信息行并有正文的卡片，都必须恰好一条虚线；
  // 不允许「有的卡片有、有的没有」（旧实现挂在事实属性行，仅 2/18 图层有该元素）。
  checks.push([`${r.scenario} 事件卡片虚线一致`,
               !!b.noLines && b.noLines.evBodyMismatch === 0,
               `mismatch=${b.noLines && b.noLines.evBodyMismatch}`]);
  // 2026-12-09：事件级 srcs 与点位级 Reference 同源，曾被并列收集成两条
  // 完全一样的文献（只差切分时被剥掉的末尾句点）。按「去尾部标点」归一后
  // 不允许出现重复条目，防止同源来源再次被列两次。
  const srcNorms = (b.srcTexts || []).map(s =>
    String(s || '').replace(/[.,;:。；，、\s]+$/g, '').trim()).filter(Boolean);
  checks.push([`${r.scenario} 数据来源无同源重复`,
               srcNorms.length === new Set(srcNorms).size,
               JSON.stringify(b.srcTexts || [])]);
  if (r.scenario === 'legacy_pt') {
    // 该点位原始数据只有一篇文献，修复后不应再出现「2 条一模一样」
    checks.push([`${r.scenario} 单篇文献只列 1 条`, b.srcCount === 1, String(b.srcCount)]);
  }
  if (r.scenario.startsWith('legacy') && !isDataset) {
    // 旧事件数据的关键回归点：归一化后必须和新数据一样有事件条目
    checks.push([`${r.scenario} 旧数据有事件条目`, b.evItems >= 1, String(b.evItems)]);
  }
  // 雪崩/风吹雪面：面积必须出现在「分布信息」区，且该区非空
  if (r.scenario === 'polygon' || r.scenario === 'blizzard') {
    const dsText = String(b.dsText || '');
    checks.push([`${r.scenario} 面积在分布信息区`, /面积/.test(dsText) && /km²/.test(dsText), dsText]);
    checks.push([`${r.scenario} 分布信息非空`, dsText.trim().length > 0, String(b.factCells)]);
  }
  // 2026-12-09 新细分类型：必须能加载、有事件、弹窗标题与类型名一致
  const newTypeNames = {
    mixed_floods: '混合型洪水', slab_avalanche: '板状雪崩',
    ice_avalanche: '冰崩', debris_flow: '泥石流'
  };
  if (newTypeNames[r.layer]) {
    checks.push([`${r.scenario} 新类型有事件`, b.evItems >= 1, String(b.evItems)]);
    checks.push([`${r.scenario} 新类型标题正确`,
                 b.title === newTypeNames[r.layer], b.title]);
  }
  // 跃动冰川：>3 项事实走双列网格，每格都有「键 值」，且不横向溢出
  if (r.scenario === 'surge') {
    checks.push([`${r.scenario} 多属性启用网格`, b.factGridBlocks >= 1 && b.factCells > 3,
                 `blocks=${b.factGridBlocks} cells=${b.factCells}`]);
    const gridText = String(b.dsText || '');
    checks.push([`${r.scenario} 网格含键值`, /面积/.test(gridText) && /坡度/.test(gridText), gridText.slice(0, 160)]);
    checks.push([`${r.scenario} 标明为编目数据`, b.dsKind === '编目数据', String(b.dsKind)]);
  }
  // 数据来源一律默认折叠（含单条来源），点标题可展开
  checks.push([`${r.scenario} 数据来源默认折叠`,
               b.srcHeadToggleable === true && b.srcListDisplay === 'none',
               `toggle=${b.srcHeadToggleable} display=${b.srcListDisplay}`]);
  checks.push([`${r.scenario} 点标题可展开来源`,
               !!(r.srcAfter && r.srcAfter.display === 'block'), JSON.stringify(r.srcAfter)]);

  // 2026-12-09 popup48：统一折叠控件新增判据（纯新增，不改旧断言）
  const evHead = b.heads && b.heads.ev;
  const srcHead = b.heads && b.heads.src;
  if (evHead) {
    checks.push([`${r.scenario} 事件行初始 aria-expanded=false`,
                 evHead.expanded === 'false', String(evHead.expanded)]);
    checks.push([`${r.scenario} 事件行点击后 aria-expanded=true`,
                 !!(r.after && r.after.heads && r.after.heads.ev && r.after.heads.ev.expanded === 'true'),
                 String(r.after && r.after.heads && r.after.heads.ev && r.after.heads.ev.expanded)]);
    checks.push([`${r.scenario} 事件行 role/tabindex/无title`,
                 evHead.role === 'button' && evHead.tabindex === '0' && evHead.title === null,
                 `role=${evHead.role} tabindex=${evHead.tabindex} title=${evHead.title}`]);
    checks.push([`${r.scenario} 事件行 aria-controls 指向存在的正文`,
                 evHead.controls === 'pop-ev-body' && evHead.controlsExists === true,
                 `controls=${evHead.controls} exists=${evHead.controlsExists}`]);
    checks.push([`${r.scenario} 事件行计数为 N 次`,
                 /^\d+ 次$/.test(evHead.countText || ''), String(evHead.countText)]);
  }
  if (srcHead) {
    checks.push([`${r.scenario} 来源行初始 aria-expanded=false`,
                 srcHead.expanded === 'false', String(srcHead.expanded)]);
    checks.push([`${r.scenario} 来源行点击后 aria-expanded=true`,
                 !!(r.srcAfter && r.srcAfter.expanded === 'true'),
                 String(r.srcAfter && r.srcAfter.expanded)]);
    checks.push([`${r.scenario} 来源行 role/tabindex/无title`,
                 srcHead.role === 'button' && srcHead.tabindex === '0' && srcHead.title === null,
                 `role=${srcHead.role} tabindex=${srcHead.tabindex} title=${srcHead.title}`]);
    checks.push([`${r.scenario} 来源行 aria-controls 指向存在的正文`,
                 srcHead.controls === 'pop-src-list' && srcHead.controlsExists === true,
                 `controls=${srcHead.controls} exists=${srcHead.controlsExists}`]);
    checks.push([`${r.scenario} 来源行计数为 N 条`,
                 /^\d+ 条$/.test(srcHead.countText || ''), String(srcHead.countText)]);
  }
  // 用户原始诉求：两行箭头都紧贴标题，x 坐标差 ≤1px
  if (evHead && srcHead && evHead.toggleLeft !== null && srcHead.toggleLeft !== null) {
    const dx = Math.abs(evHead.toggleLeft - srcHead.toggleLeft);
    checks.push([`${r.scenario} 两行箭头 x 对齐(≤1px)`, dx <= 1,
                 `ev=${evHead.toggleLeft.toFixed(2)} src=${srcHead.toggleLeft.toFixed(2)} d=${dx.toFixed(2)}`]);
  }
}
checks.push(['所有图层复选框都有后端数据', (uiCheck.orphan || []).length === 0,
             `orphan=${JSON.stringify(uiCheck.orphan || [])}`]);
// 2026-12-09：右侧栏只改图层名标注数据性质，不额外加说明小字；
// 热融滑塌拆成「热融滑塌」（事件）与「热融滑塌分布」（分布）两个独立开关。
const kindNames = {
  avalanche_hazard: '雪崩分布', blizzard_hazard: '风吹雪分布',
  glacier_surging: '跃动冰川编目', rts_qtp_distribution: '热融滑塌分布',
  rts_qtp: '热融滑塌'
};
for (const [k, want] of Object.entries(kindNames)) {
  const name = String((uiCheck.names || {})[k] || '');
  checks.push([`右侧栏 ${k} 图层名为「${want}」`, name === want, name]);
}
checks.push(['右侧栏无图层说明小字', (uiCheck.metaCount || 0) === 0,
             `metaCount=${uiCheck.metaCount}`]);
for (const r of report) {
  if (r.scenario === 'rts7') {
    checks.push(['热融滑塌事件层只含点位、走事件模板',
                 r.load && r.load.geometry === 'Point' && r.before && !r.before.dsSection,
                 `geom=${r.load && r.load.geometry} ds=${r.before && r.before.dsSection}`]);
  }
  if (r.scenario === 'rtsdist') {
    checks.push(['热融滑塌分布层只含范围面、走分布模板',
                 r.load && r.load.geometry !== 'Point' && r.before && r.before.dsSection === true,
                 `geom=${r.load && r.load.geometry} ds=${r.before && r.before.dsSection}`]);
  }
}

console.log('\n=== 新旧数据一致性检查 ===');
for (const [n, ok, d] of checks) console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${n}  [${d}]`);
const failed = checks.filter(c => !c[1]).length;
console.log(`  合计 ${checks.length} 项，失败 ${failed} 项`);
report.checks = checks.map(([n, ok, d]) => ({ name: n, pass: ok, detail: d }));
writeFileSync(path.join(OUT, 'popup_report.json'), JSON.stringify(report, null, 2));
if (failed) process.exitCode = 2;

if (consoleErrors.length) {
  console.log('\nJS 异常:', consoleErrors.slice(0, 5));
}
console.log('\n截图输出:', OUT);
ws.close();
chrome.kill();
