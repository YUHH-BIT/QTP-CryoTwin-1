/* 首页、查询、模拟、风险评估和决策页面共用的气象水文查询窗口。 */
(function () {
  'use strict';

  // 变量元信息：label=中文 radio 文案；html 中用 radio value 存变量 ID
  const DIRS = {
    snow: {
      checkboxId: 'layer-snow-data', panelId: 'meteo-snow-subpanel',
      name: 'meteo-snow-var', startId: 'meteo-snow-start', endId: 'meteo-snow-end',
      btnId: 'meteo-snow-query', tableId: 'meteo-snow-table',
      options: [
        { value: 'snow_depth', label: '积雪深度' },
        { value: 'snow_cover', label: '积雪覆盖率' }
      ]
    },
    temperature: {
      checkboxId: 'layer-temperature',
      panelId: 'meteo-temperature-subpanel',
      name: 'meteo-temp-var',
      startId: 'meteo-temp-start',
      endId: 'meteo-temp-end',
      btnId: 'meteo-temp-query',
      tableId: 'meteo-temp-table',
      options: [
        { value: 'temperature_2m', label: '日平均气温' },
        { value: 'temperature_2m_max', label: '日最高气温' }
      ]
    },
    precipitation: {
      checkboxId: 'layer-precipitation',
      panelId: 'meteo-precip-subpanel',
      name: 'meteo-precip-var',
      startId: 'meteo-precip-start',
      endId: 'meteo-precip-end',
      btnId: 'meteo-precip-query',
      tableId: 'meteo-precip-table',
      options: [
        { value: 'total_precipitation_sum', label: '日累计降水量' },
        { value: 'total_precipitation_max', label: '日最大降水量' }
      ]
    }
  };

  // 变量 ID → 展示单位/键（用于结果列；mean 值由后端算好返回）
  const UNIT_BY_VAR = {
    temperature_2m: '℃',
    temperature_2m_max: '℃',
    total_precipitation_sum: 'mm',
    total_precipitation_max: 'mm'
  };

  // 记录每分类当前上图图层（单选展示：再加载一张会替换旧图）
  const activeLayer = { temperature: null, precipitation: null };

  function $(id) { return document.getElementById(id); }
  function toast(msg, type) { if (window.UI && UI.toast) UI.toast(msg, type || 'info'); }

  function createWindow() {
    const box = document.createElement('section');
    box.id = 'meteo-window';
    box.hidden = true;
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-labelledby', 'meteo-title');
    box.innerHTML = `
      <div class="meteo-head">
        <i class="fa fa-sliders" aria-hidden="true"></i><strong id="meteo-title"></strong>
        <button type="button" aria-label="关闭查询">×</button>
      </div>`;
    for (const cfg of Object.values(DIRS)) {
      const panel = document.createElement('div');
      panel.className = 'meteo-subpanel';
      panel.id = cfg.panelId;
      panel.hidden = true;
      const unit = UNIT_BY_VAR[cfg.options[0].value];
      const radios = cfg.options.map(({value, label}, i) =>
        `<label class="meteo-radio"><input type="radio" name="${cfg.name}" value="${value}" ${i ? '' : 'checked'}><span>${label}</span></label>`
      ).join('');
      panel.innerHTML = `
        <fieldset>
          <legend>查询指标</legend>
          <div class="meteo-options">${radios}</div>
        </fieldset>
        <div class="meteo-dates">
          <label>开始日期<input type="date" id="${cfg.startId}" value="2024-06-01"></label>
          <label>结束日期<input type="date" id="${cfg.endId}" value="2024-06-07"></label>
        </div>
        <div class="meteo-hint" role="status"></div>
        <div class="meteo-actions">
          <button type="button" class="meteo-btn" id="${cfg.btnId}"><i class="fa fa-search" aria-hidden="true"></i> 查询数据</button>
        </div>
        <div class="meteo-results">
          <table class="meteo-result-table" id="${cfg.tableId}">
            <thead><tr><th>日期</th><th>区域均值${unit ? '（' + unit + '）' : ''}</th><th>地图</th></tr></thead>
            <tbody></tbody>
          </table>
        </div>`;
      box.append(panel);
    }
    document.body.append(box);
    return box;
  }

  // ============ 初始化 ============
  function initMeteoQuery() {
    if (window.__meteoQueryInitialized) return;
    window.__meteoQueryInitialized = true;

    const box = createWindow();
    const head = box.querySelector('.meteo-head');
    head.querySelector('button').onclick = () => closePanel(current);
    document.addEventListener('keydown', e => {
      if (current && e.key === 'Escape') closePanel(current);
    });
    head.onpointerdown = e => {
      if (e.button || e.target.closest('button')) return;
      head.setPointerCapture(e.pointerId);
      const dx = e.clientX - box.offsetLeft, dy = e.clientY - box.offsetTop;
      head.onpointermove = move => position(move.clientX - dx, move.clientY - dy);
    };
    head.onlostpointercapture = () => { head.onpointermove = null; };
    const fit = () => { if (current) position(box.offsetLeft, box.offsetTop); };
    window.addEventListener('resize', fit);
    new ResizeObserver(fit).observe(box);
    Object.keys(DIRS).forEach(dir => bindDir(dir));

    // 变量切换：重查一次（保留旧日期，刷新范围可用性即可）
    Object.keys(DIRS).forEach(dir => {
      const radios = document.querySelectorAll(`input[name="${DIRS[dir].name}"]`);
      radios.forEach(r => r.addEventListener('change', () => refreshRangeHint(dir)));
    });
  }

  let current;
  function position(x, y) {
    const box = $('meteo-window');
    box.style.left = Math.max(8, Math.min(x, innerWidth - box.offsetWidth - 8)) + 'px';
    box.style.top = Math.max(8, Math.min(y, innerHeight - box.offsetHeight - 8)) + 'px';
  }

  function closePanel(dir) {
    if (current !== dir) return;
    $('meteo-window').hidden = true;
    $(DIRS[dir].panelId).hidden = true;
    current = null;
  }

  function openPanel(dir) {
    const box = $('meteo-window');
    const side = document.querySelector('.sidepanel').getBoundingClientRect();
    if (current) $(DIRS[current].panelId).hidden = true;
    $('meteo-title').textContent = $(DIRS[dir].checkboxId).labels[0].textContent.trim() + '查询';
    $(DIRS[dir].panelId).hidden = false;
    box.hidden = false;
    if (!current) position(side.right + 12, side.top);
    current = dir;
    refreshRangeHint(dir);
  }

  function bindDir(dir) {
    const cfg = DIRS[dir];
    const cb = $(cfg.checkboxId);
    const panel = $(cfg.panelId);
    const btn = $(cfg.btnId);
    if (!cb || !panel) return;

    const gear = document.createElement('button');
    gear.type = 'button';
    gear.className = 'meteo-gear';
    gear.innerHTML = '<i class="fa fa-cog" aria-hidden="true"></i>';
    gear.title = cb.labels[0].textContent.trim() + '查询';
    gear.setAttribute('aria-label', gear.title);
    gear.setAttribute('aria-controls', 'meteo-window');
    cb.parentElement.append(gear);
    gear.onclick = event => {
      event.stopPropagation();
      if (cb.checked) openPanel(dir);
      else cb.click();
    };
    cb.addEventListener('change', () => {
      if (cb.checked) openPanel(dir);
      else {
        closePanel(dir);
        removeActiveLayer(dir);
      }
    });
    if (cb.checked) openPanel(dir);
    panel.addEventListener('change', () => {
      $(cfg.tableId).querySelector('tbody').replaceChildren();
    });
    const reset = document.createElement('button');
    reset.type = 'button';
    reset.className = 'meteo-reset';
    reset.textContent = '重置条件';
    reset.onclick = () => {
      panel.querySelectorAll('input').forEach(input => {
        if (input.type === 'radio') input.checked = input.defaultChecked;
        else input.value = input.defaultValue;
      });
      $(cfg.tableId).querySelector('tbody').replaceChildren();
      refreshRangeHint(dir);
    };
    btn.before(reset);

    if (btn) {
      btn.addEventListener('click', () => runQuery(dir));
    }
  }

  // ============ 范围提示：/api/query/range ============
  async function refreshRangeHint(dir) {
    const cfg = DIRS[dir];
    const varKey = currentVar(dir);
    const startInput = $(cfg.startId);
    const endInput = $(cfg.endId);
    if (!varKey || !startInput || !endInput) return;
    const hint = $(cfg.panelId).querySelector('.meteo-hint');
    if (dir === 'snow') {
      $(cfg.btnId).disabled = true;
      hint.textContent = '正在检查积雪数据…';
    }
    try {
      const res = await fetch(`/api/query/range?variable=${encodeURIComponent(varKey)}`);
      if (!res.ok) throw new Error();
      const j = await res.json();
      if (currentVar(dir) !== varKey) return;
      if (dir === 'snow') {
        if (j.status !== 'success') throw new Error();
        $(cfg.btnId).disabled = !j.available;
        hint.textContent = j.available ? '' : '该指标暂无数据，请选择其他指标。';
      }
      if (j.status === 'success' && j.available) {
        hint.textContent = `可用日期　${j.min_date} 至 ${j.max_date}`;
        startInput.min = j.min_date;
        endInput.max = j.max_date;
        if (!startInput.value) startInput.value = j.min_date;
        if (!endInput.value) endInput.value = j.max_date;
      }
    } catch (e) { if (dir === 'snow' && currentVar(dir) === varKey) hint.textContent = '检查失败，请重新打开查询'; }
  }

  function currentVar(dir) {
    const sel = document.querySelector(`input[name="${DIRS[dir].name}"]:checked`);
    return sel ? sel.value : null;
  }

  // ============ 主查询：/api/query/list ============
  async function runQuery(dir) {
    const cfg = DIRS[dir];
    const varKey = currentVar(dir);
    const start = $(cfg.startId).value;
    const end = $(cfg.endId).value;
    if (!varKey) { toast('请先选择变量', 'warning'); return; }
    if (!start || !end) { toast('请填写起止日期', 'warning'); return; }
    if (start > end) { toast('开始日期不能晚于结束日期', 'warning'); return; }

    const btn = $(cfg.btnId);
    if (btn) btn.disabled = true;
    if (window.showLoading) window.showLoading(true, '查询中…');
    try {
      const url = `/api/query/list?variable=${encodeURIComponent(varKey)}` +
                  `&start_date=${start}&end_date=${end}&calculate_mean=true`;
      const res = await fetch(url);
      const j = await res.json();
      if (j.status !== 'success') throw new Error(j.message || '查询失败');
      if (currentVar(dir) === varKey && start === $(cfg.startId).value && end === $(cfg.endId).value)
        renderResult(dir, varKey, j.data || []);
    } catch (e) {
      console.error('[meteo-query] 查询失败:', e);
      toast('查询失败：' + e.message, 'error');
    } finally {
      if (window.showLoading) window.showLoading(false);
      if (btn) btn.disabled = false;
    }
  }

  // ============ 结果表渲染 ============
  function renderResult(dir, varKey, rows) {
    const cfg = DIRS[dir];
    const tbody = $(cfg.tableId).querySelector('tbody');

    tbody.innerHTML = '';
    if (!rows.length) {
      toast('该日期范围内无数据', 'warning');
      return;
    }
    rows.forEach(r => {
      const tr = document.createElement('tr');
      const mean = r.mean_value == null ? '—' : Number(r.mean_value).toFixed(2);
      tr.innerHTML = `
        <td>${r.date || ''}</td>
        <td>${mean}</td>
        <td><button type="button" class="meteo-load-btn"
             data-var="${varKey}" data-date="${r.date || ''}"
             data-url="${escapeAttr(r.file_path || '')}">显示图层</button></td>`;
      tbody.appendChild(tr);
    });
    tbody.querySelectorAll('.meteo-load-btn').forEach(b => {
      b.addEventListener('click', () => {
        if (b.disabled) return;
        loadToMap(dir, b.dataset.var, b.dataset.date, b.dataset.url, b);
      });
    });
    toast(`查询到 ${rows.length} 条数据`, 'success');
  }

  function escapeAttr(s) {
    return String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
  }

  // ============ 上图：renderGeoTiffLayer ============
  async function loadToMap(dir, varKey, date, relPath, btn) {
    if (!relPath) { toast('缺少文件路径', 'error'); return; }
    const fileUrl = relPath.startsWith('/') ? relPath : `/tif/${relPath}`;
    if (typeof window.renderGeoTiffLayer !== 'function') {
      toast('栅格渲染模块未加载', 'error');
      return;
    }
    btn.disabled = true;
    btn.textContent = '加载中…';
    try {
      // 单选展示：先移除该分类上一次的图层
      removeActiveLayer(dir, true);
      const layer = await window.renderGeoTiffLayer(fileUrl, varKey, date);
      if (!$(DIRS[dir].checkboxId).checked) {
        window.removeGeoTiffLayer(layer);
        return;
      }
      activeLayer[dir] = layer;
      closePanel(dir);
      toast('图层已显示在地图上', 'success');
      btn.textContent = '已显示';
    } catch (e) {
      console.error('[meteo-query] 上图失败:', e);
      toast('上图失败：' + e.message, 'error');
      btn.disabled = false;
      btn.textContent = '显示图层';
    }
  }

  function removeActiveLayer(dir, silent) {
    if (activeLayer[dir]) {
      window.removeGeoTiffLayer && window.removeGeoTiffLayer(activeLayer[dir]);
      activeLayer[dir] = null;
    }
    if (!silent) {
      // 复位该分类下所有"加载"按钮
      const tbody = $(DIRS[dir].tableId);
      if (tbody) tbody.querySelectorAll('.meteo-load-btn').forEach(b => {
        b.disabled = false; b.textContent = '显示图层';
      });
    }
  }

  // 暴露给页面以便调试 / 其它模块调用
  window.meteoQuery = {
    runQuery, removeActiveLayer
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initMeteoQuery);
  } else {
    initMeteoQuery();
  }
})();
