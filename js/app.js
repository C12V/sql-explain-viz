(function () {
  'use strict';

  const ns = window.SqlExplainViz;
  const MAX_FILE_BYTES = 5 * 1024 * 1024;

  const state = {
    mode: 'single',
    singlePlan: null,
    singleAlerts: [],
    beforePlan: null,
    beforeAlerts: [],
    afterPlan: null,
    afterAlerts: [],
  };

  const els = {
    modeSingleBtn: document.getElementById('mode-single'),
    modeCompareBtn: document.getElementById('mode-compare'),
    sampleSelect: document.getElementById('sample-select'),
    singleView: document.getElementById('single-view'),
    compareView: document.getElementById('compare-view'),
    planInput: document.getElementById('plan-input'),
    parseBtn: document.getElementById('parse-btn'),
    clearBtn: document.getElementById('clear-btn'),
    fileInput: document.getElementById('plan-file'),
    errorBanner: document.getElementById('error-banner'),
    kpiStrip: document.getElementById('kpi-strip'),
    treeCanvas: document.getElementById('tree-canvas'),
    zoomInBtn: document.getElementById('zoom-in'),
    zoomOutBtn: document.getElementById('zoom-out'),
    zoomFitBtn: document.getElementById('zoom-fit'),
    inspectorBody: document.getElementById('inspector-body'),
    alertsList: document.getElementById('alerts-list'),
    alertsCount: document.getElementById('alerts-count'),
    beforeInput: document.getElementById('before-input'),
    afterInput: document.getElementById('after-input'),
    compareRunBtn: document.getElementById('compare-run-btn'),
    compareLoadSamplesBtn: document.getElementById('compare-load-samples'),
    compareSummary: document.getElementById('compare-summary'),
    compareError: document.getElementById('compare-error'),
    beforeCanvas: document.getElementById('before-canvas'),
    afterCanvas: document.getElementById('after-canvas'),
    beforeFitBtn: document.getElementById('before-fit'),
    afterFitBtn: document.getElementById('after-fit'),
  };

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function showError(target, msg) {
    if (!msg) {
      target.textContent = '';
      target.hidden = true;
      return;
    }
    target.textContent = msg;
    target.hidden = false;
  }

  const singleViewer = ns.createTreeViewer(els.treeCanvas, {
    onSelect: (node) => renderInspector(node, state.singleAlerts),
  });

  const beforeViewer = ns.createTreeViewer(els.beforeCanvas, {
    onSelect: () => {},
  });

  const afterViewer = ns.createTreeViewer(els.afterCanvas, {
    onSelect: () => {},
  });

  function renderKpis(plan, alerts) {
    const items = [];
    items.push({
      label: 'Motor',
      value: plan.engine === 'postgres' ? 'PostgreSQL' : 'SQLite',
      sub: plan.nodeCount + ' nos',
    });

    if (plan.engine === 'postgres') {
      items.push({
        label: 'Execucao',
        value: ns.formatMs(plan.executionTimeMs),
        sub:
          plan.planningTimeMs !== null
            ? 'Planejamento: ' + ns.formatMs(plan.planningTimeMs)
            : 'Sem Planning Time',
      });
      items.push({
        label: 'Buffers (Hit / Read)',
        value:
          ns.formatInt(plan.buffers.sharedHit) +
          ' / ' +
          ns.formatInt(plan.buffers.sharedRead),
        sub:
          plan.buffers.tempRead + plan.buffers.tempWritten > 0
            ? 'Temp W: ' + ns.formatInt(plan.buffers.tempWritten)
            : 'Sem spill temp',
      });
      items.push({
        label: 'Maior Erro Est.',
        value:
          plan.maxRowError !== null ? plan.maxRowError.toFixed(1) + 'x' : 'n/d',
        sub: plan.bottleneckNode ? plan.bottleneckNode.nodeType : '—',
      });
    } else {
      const scans = plan.nodes.filter((n) => n.isFullScan).length;
      const temps = plan.nodes.filter((n) => n.usingTempBTree).length;
      items.push({
        label: 'Full Scans',
        value: String(scans),
        sub: scans > 0 ? 'Avalie indices' : 'Nenhum scan total',
      });
      items.push({
        label: 'Temp B-Tree',
        value: String(temps),
        sub: temps > 0 ? 'Ordenacao/agrupamento em disco' : 'Sem ordenacao extra',
      });
    }

    const criticalCount = alerts.filter((a) => a.severity === 'critical').length;
    items.push({
      label: 'Alertas',
      value: String(alerts.length),
      sub: criticalCount > 0 ? criticalCount + ' critico(s)' : 'Nenhum critico',
      tone: criticalCount > 0 ? 'critical' : alerts.length > 0 ? 'warning' : 'ok',
    });

    const nodes = items.map((item) => {
      const card = el('div', 'kpi-card' + (item.tone ? ' tone-' + item.tone : ''));
      card.appendChild(el('span', 'kpi-label', item.label));
      card.appendChild(el('strong', 'kpi-value', item.value));
      card.appendChild(el('span', 'kpi-sub', item.sub));
      return card;
    });
    els.kpiStrip.replaceChildren(...nodes);
  }

  function appendMetricRow(parent, label, value, tone) {
    const row = el('div', 'metric-row');
    row.appendChild(el('span', 'metric-label', label));
    const valEl = el('span', 'metric-value' + (tone ? ' tone-' + tone : ''), value);
    row.appendChild(valEl);
    parent.appendChild(row);
  }

  function renderInspector(node, alerts) {
    if (!node) {
      els.inspectorBody.replaceChildren(
        el('p', 'empty-note', 'Clique em um no da arvore para ver os detalhes.')
      );
      return;
    }

    const frag = document.createDocumentFragment();
    const header = el('div', 'inspector-head');
    header.appendChild(el('span', 'node-badge', node.engine.toUpperCase()));
    header.appendChild(el('h3', 'inspector-title', node.nodeType));
    if (node.detail) {
      header.appendChild(el('p', 'inspector-detail', node.detail));
    }
    frag.appendChild(header);

    const grid = el('div', 'metrics-list');
    if (node.engine === 'postgres') {
      appendMetricRow(
        grid,
        'Tempo exclusivo',
        node.exclusiveTimeMs !== null
          ? ns.formatMs(node.exclusiveTimeMs) + ' (' + node.exclusivePct.toFixed(1) + '%)'
          : 'n/d',
        node.exclusivePct >= 30 ? 'critical' : node.exclusivePct >= 15 ? 'warning' : ''
      );
      appendMetricRow(
        grid,
        'Tempo inclusivo',
        node.inclusiveTimeMs !== null
          ? ns.formatMs(node.inclusiveTimeMs) + ' (' + node.inclusivePct.toFixed(1) + '%)'
          : 'n/d'
      );
      appendMetricRow(grid, 'Loops', ns.formatInt(node.loops));
      appendMetricRow(grid, 'Linhas estimadas', ns.formatInt(node.planRows));
      appendMetricRow(grid, 'Linhas reais', ns.formatInt(node.actualRows));
      if (node.rowErrorFactor !== null) {
        appendMetricRow(
          grid,
          'Fator de erro (est vs real)',
          node.rowErrorFactor.toFixed(2) + 'x (' + node.rowErrorDirection + ')',
          node.rowErrorFactor >= 10 ? 'critical' : node.rowErrorFactor >= 3 ? 'warning' : 'ok'
        );
      }
      appendMetricRow(grid, 'Custo', node.startupCost.toFixed(1) + ' .. ' + node.totalCost.toFixed(1));
      if (node.rowsRemovedByFilter > 0) {
        appendMetricRow(grid, 'Filtradas (Filter)', ns.formatInt(node.rowsRemovedByFilter), 'warning');
      }
      if (node.sortMethod) {
        appendMetricRow(
          grid,
          'Sort',
          node.sortMethod +
            (node.sortSpaceType ? ' / ' + node.sortSpaceType : '') +
            (node.sortSpaceUsed ? ' (' + ns.formatInt(node.sortSpaceUsed) + ' kB)' : ''),
          node.sortSpaceType === 'Disk' ? 'critical' : ''
        );
      }
      if (node.buffers.totalBlocks > 0) {
        appendMetricRow(
          grid,
          'Shared Hit / Read',
          ns.formatInt(node.buffers.sharedHit) + ' / ' + ns.formatInt(node.buffers.sharedRead)
        );
        if (node.buffers.tempRead + node.buffers.tempWritten > 0) {
          appendMetricRow(
            grid,
            'Temp Read / Written',
            ns.formatInt(node.buffers.tempRead) + ' / ' + ns.formatInt(node.buffers.tempWritten),
            'warning'
          );
        }
      }
    } else {
      appendMetricRow(grid, 'Etapa', node.nodeType);
      if (node.relation) appendMetricRow(grid, 'Tabela', node.relation);
      if (node.indexName) appendMetricRow(grid, 'Indice', node.indexName);
      appendMetricRow(grid, 'Full Scan', node.isFullScan ? 'Sim' : 'Nao', node.isFullScan ? 'warning' : 'ok');
      appendMetricRow(grid, 'Covering Index', node.isCoveringIndex ? 'Sim' : 'Nao', node.isCoveringIndex ? 'ok' : '');
      appendMetricRow(grid, 'Temp B-Tree', node.usingTempBTree ? 'Sim' : 'Nao', node.usingTempBTree ? 'warning' : '');
    }
    frag.appendChild(grid);

    if (node.conditions && node.conditions.length > 0) {
      const condWrap = el('div', 'cond-block');
      condWrap.appendChild(el('h4', 'section-mini', 'Condicoes e filtros'));
      for (let i = 0; i < node.conditions.length; i += 1) {
        const c = node.conditions[i];
        const card = el('div', 'cond-item');
        card.appendChild(el('span', 'cond-label', c.label));
        card.appendChild(el('code', 'cond-code', c.value));
        condWrap.appendChild(card);
      }
      frag.appendChild(condWrap);
    }

    const nodeAlerts = alerts.filter((a) => a.nodeId === node.id);
    if (nodeAlerts.length > 0) {
      const alertBox = el('div', 'node-alerts-box');
      alertBox.appendChild(el('h4', 'section-mini', 'Alertas deste no'));
      for (let i = 0; i < nodeAlerts.length; i += 1) {
        const a = nodeAlerts[i];
        const item = el('div', 'mini-alert sev-' + a.severity);
        item.appendChild(el('strong', '', a.title));
        item.appendChild(el('p', '', a.hint));
        alertBox.appendChild(item);
      }
      frag.appendChild(alertBox);
    }

    els.inspectorBody.replaceChildren(frag);
  }

  function renderAlerts(alerts) {
    els.alertsCount.textContent = String(alerts.length);
    if (alerts.length === 0) {
      els.alertsList.replaceChildren(
        el('p', 'empty-note', 'Nenhum gargalo obvio detectado neste plano.')
      );
      return;
    }

    const nodes = alerts.map((a) => {
      const btn = el('button', 'alert-item sev-' + a.severity);
      btn.type = 'button';
      const top = el('div', 'alert-top');
      top.appendChild(el('span', 'sev-dot', a.severity.toUpperCase()));
      top.appendChild(el('strong', 'alert-title', a.title));
      btn.appendChild(top);
      btn.appendChild(el('div', 'alert-metric', a.metric));
      btn.appendChild(el('p', 'alert-hint', a.hint));
      btn.addEventListener('click', () => {
        if (!state.singlePlan) return;
        const found = state.singlePlan.nodes.find((n) => n.id === a.nodeId);
        if (found) {
          singleViewer.select(found.id);
          renderInspector(found, state.singleAlerts);
        }
      });
      return btn;
    });
    els.alertsList.replaceChildren(...nodes);
  }

  function runSingleAnalysis() {
    showError(els.errorBanner, '');
    try {
      const plan = ns.detectAndParse(els.planInput.value);
      const alerts = ns.analyzePlan(plan);
      state.singlePlan = plan;
      state.singleAlerts = alerts;
      renderKpis(plan, alerts);
      renderAlerts(alerts);
      const initial = plan.bottleneckNode || plan.root;
      singleViewer.render(plan, alerts, initial.id);
      renderInspector(initial, alerts);
    } catch (err) {
      showError(els.errorBanner, err.message);
    }
  }

  function renderCompareSummary(beforePlan, beforeAlerts, afterPlan, afterAlerts) {
    const cards = [];

    if (beforePlan.engine === 'postgres' && afterPlan.engine === 'postgres') {
      const t1 = beforePlan.totalTimeMs || 0;
      const t2 = afterPlan.totalTimeMs || 0;
      const deltaPct = t1 > 0 ? ((t2 - t1) / t1) * 100 : 0;
      const speedup = t2 > 0 ? t1 / t2 : 0;

      cards.push({
        label: 'Tempo Total',
        value: ns.formatMs(t1) + ' -> ' + ns.formatMs(t2),
        sub:
          deltaPct <= 0
            ? deltaPct.toFixed(1) + '% (' + speedup.toFixed(1) + 'x mais rapido)'
            : '+' + deltaPct.toFixed(1) + '% mais lento',
        tone: deltaPct < -5 ? 'ok' : deltaPct > 5 ? 'critical' : '',
      });

      const r1 = beforePlan.buffers.sharedRead;
      const r2 = afterPlan.buffers.sharedRead;
      cards.push({
        label: 'Buffers Read (Disco)',
        value: ns.formatInt(r1) + ' -> ' + ns.formatInt(r2),
        sub: r1 > 0 ? (((r2 - r1) / r1) * 100).toFixed(1) + '% delta' : '—',
        tone: r2 < r1 ? 'ok' : r2 > r1 ? 'warning' : '',
      });
    } else {
      cards.push({
        label: 'Nos no Plano',
        value: beforePlan.nodeCount + ' -> ' + afterPlan.nodeCount,
        sub: beforePlan.engine + ' vs ' + afterPlan.engine,
        tone: '',
      });
    }

    cards.push({
      label: 'Alertas',
      value: beforeAlerts.length + ' -> ' + afterAlerts.length,
      sub:
        afterAlerts.length < beforeAlerts.length
          ? beforeAlerts.length - afterAlerts.length + ' alerta(s) resolvido(s)'
          : afterAlerts.length === beforeAlerts.length
            ? 'Sem variacao'
            : afterAlerts.length - beforeAlerts.length + ' novo(s) alerta(s)',
      tone:
        afterAlerts.length < beforeAlerts.length
          ? 'ok'
          : afterAlerts.length > beforeAlerts.length
            ? 'warning'
            : '',
    });

    const nodes = cards.map((c) => {
      const card = el('div', 'kpi-card' + (c.tone ? ' tone-' + c.tone : ''));
      card.appendChild(el('span', 'kpi-label', c.label));
      card.appendChild(el('strong', 'kpi-value', c.value));
      card.appendChild(el('span', 'kpi-sub', c.sub));
      return card;
    });
    els.compareSummary.replaceChildren(...nodes);
  }

  function runCompareAnalysis() {
    showError(els.compareError, '');
    try {
      const beforePlan = ns.detectAndParse(els.beforeInput.value);
      const afterPlan = ns.detectAndParse(els.afterInput.value);
      const beforeAlerts = ns.analyzePlan(beforePlan);
      const afterAlerts = ns.analyzePlan(afterPlan);
      state.beforePlan = beforePlan;
      state.beforeAlerts = beforeAlerts;
      state.afterPlan = afterPlan;
      state.afterAlerts = afterAlerts;
      renderCompareSummary(beforePlan, beforeAlerts, afterPlan, afterAlerts);
      beforeViewer.render(beforePlan, beforeAlerts, beforePlan.bottleneckNode.id);
      afterViewer.render(afterPlan, afterAlerts, afterPlan.bottleneckNode.id);
    } catch (err) {
      showError(els.compareError, err.message);
    }
  }

  function switchMode(mode) {
    state.mode = mode;
    const isSingle = mode === 'single';
    els.singleView.hidden = !isSingle;
    els.compareView.hidden = isSingle;
    els.modeSingleBtn.classList.toggle('is-active', isSingle);
    els.modeCompareBtn.classList.toggle('is-active', !isSingle);
    if (!isSingle && !state.beforePlan) {
      runCompareAnalysis();
    } else if (!isSingle) {
      beforeViewer.fit();
      afterViewer.fit();
    } else if (state.singlePlan) {
      singleViewer.fit();
    }
  }

  function populateSamples() {
    const opts = ns.SAMPLES.map((s) => {
      const o = el('option', '', s.label);
      o.value = s.id;
      return o;
    });
    els.sampleSelect.replaceChildren(...opts);
    els.planInput.value = ns.SAMPLES[0].content;
    els.beforeInput.value = ns.SAMPLES[0].content;
    els.afterInput.value = ns.SAMPLES[1].content;
  }

  function handleFileRead(file) {
    if (!file) return;
    if (file.size > MAX_FILE_BYTES) {
      showError(els.errorBanner, 'Arquivo excede o limite de 5 MB.');
      return;
    }
    const reader = new FileReader();
    reader.addEventListener('load', () => {
      els.planInput.value = String(reader.result || '');
      runSingleAnalysis();
    });
    reader.addEventListener('error', () => {
      showError(els.errorBanner, 'Falha ao ler arquivo local.');
    });
    reader.readAsText(file);
  }

  els.modeSingleBtn.addEventListener('click', () => switchMode('single'));
  els.modeCompareBtn.addEventListener('click', () => switchMode('compare'));
  els.parseBtn.addEventListener('click', runSingleAnalysis);
  els.clearBtn.addEventListener('click', () => {
    els.planInput.value = '';
    showError(els.errorBanner, '');
  });
  els.sampleSelect.addEventListener('change', () => {
    const selected = ns.SAMPLES.find((s) => s.id === els.sampleSelect.value);
    if (selected) {
      els.planInput.value = selected.content;
      runSingleAnalysis();
    }
  });
  els.fileInput.addEventListener('change', () => {
    handleFileRead(els.fileInput.files && els.fileInput.files[0]);
    els.fileInput.value = '';
  });

  els.zoomInBtn.addEventListener('click', () => singleViewer.zoomIn());
  els.zoomOutBtn.addEventListener('click', () => singleViewer.zoomOut());
  els.zoomFitBtn.addEventListener('click', () => singleViewer.fit());
  els.compareRunBtn.addEventListener('click', runCompareAnalysis);
  els.compareLoadSamplesBtn.addEventListener('click', () => {
    els.beforeInput.value = ns.SAMPLES[0].content;
    els.afterInput.value = ns.SAMPLES[1].content;
    runCompareAnalysis();
  });
  els.beforeFitBtn.addEventListener('click', () => beforeViewer.fit());
  els.afterFitBtn.addEventListener('click', () => afterViewer.fit());

  populateSamples();
  runSingleAnalysis();
})();
