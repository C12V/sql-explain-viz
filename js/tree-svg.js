(function (global) {
  'use strict';

  const ns = (global.SqlExplainViz = global.SqlExplainViz || {});
  const SVG_NS = 'http://www.w3.org/2000/svg';

  const NODE_W = 228;
  const NODE_H = 88;
  const GAP_X = 36;
  const GAP_Y = 64;

  function el(tag, attrs, text) {
    const node = document.createElementNS(SVG_NS, tag);
    if (attrs) {
      const keys = Object.keys(attrs);
      for (let i = 0; i < keys.length; i += 1) {
        node.setAttribute(keys[i], String(attrs[keys[i]]));
      }
    }
    if (text !== undefined && text !== null) {
      node.textContent = String(text);
    }
    return node;
  }

  function truncate(str, max) {
    const s = String(str || '');
    return s.length > max ? s.slice(0, max - 1) + '…' : s;
  }

  function heatColor(node, alertCount) {
    if (node.engine === 'sqlite') {
      if (node.id === 'sqlite-root') {
        return { stroke: '#3d4756', bar: '#58a6ff', badge: '#1f324a' };
      }
      if (node.usingTempBTree || node.isFullScan || node.isAutoIndex) {
        return { stroke: '#d29922', bar: '#f0883e', badge: '#422914' };
      }
      if (node.isCoveringIndex) {
        return { stroke: '#2ea043', bar: '#3fb950', badge: '#163522' };
      }
      return { stroke: '#388bfd', bar: '#58a6ff', badge: '#19304d' };
    }

    const pct = node.exclusivePct || 0;
    if (pct >= 40) return { stroke: '#f85149', bar: '#f85149', badge: '#4a1b1b' };
    if (pct >= 20) return { stroke: '#f0883e', bar: '#f0883e', badge: '#452814' };
    if (pct >= 8) return { stroke: '#d29922', bar: '#e3b341', badge: '#3e3214' };
    if (alertCount > 0) return { stroke: '#d29922', bar: '#e3b341', badge: '#3e3214' };
    return { stroke: '#2ea043', bar: '#3fb950', badge: '#163522' };
  }

  function layoutTree(root) {
    const positions = new Map();
    let nextLeafX = 0;

    function assign(node, depth) {
      const y = depth * (NODE_H + GAP_Y) + 32;
      if (!node.children || node.children.length === 0) {
        const x = nextLeafX * (NODE_W + GAP_X) + 32;
        nextLeafX += 1;
        positions.set(node.id, { x, y });
        return x;
      }
      const childXs = node.children.map((c) => assign(c, depth + 1));
      const x = (childXs[0] + childXs[childXs.length - 1]) / 2;
      positions.set(node.id, { x, y });
      return x;
    }

    assign(root, 0);

    let maxX = 0;
    let maxY = 0;
    positions.forEach((pos) => {
      if (pos.x + NODE_W + 32 > maxX) maxX = pos.x + NODE_W + 32;
      if (pos.y + NODE_H + 32 > maxY) maxY = pos.y + NODE_H + 32;
    });

    return { positions, width: Math.max(maxX, 320), height: Math.max(maxY, 200) };
  }

  function createTreeViewer(container, options) {
    const opts = options || {};
    const onSelect = opts.onSelect || function () {};
    let state = {
      x: 0,
      y: 0,
      scale: 1,
      selectedId: null,
      width: 600,
      height: 360,
    };
    let dragging = false;
    let dragStartX = 0;
    let dragStartY = 0;
    let originX = 0;
    let originY = 0;
    let viewport = null;
    let svgEl = null;
    let nodeGroups = new Map();

    function applyTransform() {
      if (!viewport) return;
      viewport.setAttribute(
        'transform',
        'translate(' + state.x.toFixed(1) + ',' + state.y.toFixed(1) + ') scale(' + state.scale.toFixed(3) + ')'
      );
    }

    function fit() {
      if (!svgEl) return;
      const rect = container.getBoundingClientRect();
      const cw = Math.max(rect.width, 200);
      const ch = Math.max(rect.height, 180);
      const scaleX = (cw - 24) / state.width;
      const scaleY = (ch - 24) / state.height;
      state.scale = Math.max(0.35, Math.min(1.15, Math.min(scaleX, scaleY)));
      state.x = (cw - state.width * state.scale) / 2;
      state.y = Math.max(12, (ch - state.height * state.scale) / 2);
      applyTransform();
    }

    function zoomBy(factor) {
      const rect = container.getBoundingClientRect();
      const cx = rect.width / 2;
      const cy = rect.height / 2;
      const nextScale = Math.max(0.25, Math.min(2.6, state.scale * factor));
      const ratio = nextScale / state.scale;
      state.x = cx - (cx - state.x) * ratio;
      state.y = cy - (cy - state.y) * ratio;
      state.scale = nextScale;
      applyTransform();
    }

    function highlightSelection(nodeId) {
      state.selectedId = nodeId;
      nodeGroups.forEach((group, id) => {
        if (id === nodeId) {
          group.classList.add('is-selected');
        } else {
          group.classList.remove('is-selected');
        }
      });
    }

    function render(plan, alerts, selectedId) {
      const alertCountByNode = new Map();
      for (let i = 0; i < alerts.length; i += 1) {
        const nid = alerts[i].nodeId;
        alertCountByNode.set(nid, (alertCountByNode.get(nid) || 0) + 1);
      }

      const layout = layoutTree(plan.root);
      state.width = layout.width;
      state.height = layout.height;
      state.selectedId = selectedId || plan.root.id;
      nodeGroups = new Map();

      svgEl = el('svg', {
        class: 'plan-svg',
        role: 'img',
        'aria-label': 'Arvore de execucao SQL',
      });

      const defs = el('defs');
      const arrow = el('marker', {
        id: 'arrow-' + Math.random().toString(36).slice(2, 8),
        viewBox: '0 0 10 10',
        refX: '8',
        refY: '5',
        markerWidth: '6',
        markerHeight: '6',
        orient: 'auto-start-reverse',
      });
      arrow.appendChild(el('path', { d: 'M 0 0 L 10 5 L 0 10 z', fill: '#4b5563' }));
      defs.appendChild(arrow);
      svgEl.appendChild(defs);

      viewport = el('g', { class: 'svg-viewport' });
      const edgesLayer = el('g', { class: 'svg-edges' });
      const nodesLayer = el('g', { class: 'svg-nodes' });

      for (let i = 0; i < plan.nodes.length; i += 1) {
        const parent = plan.nodes[i];
        const pPos = layout.positions.get(parent.id);
        for (let j = 0; j < parent.children.length; j += 1) {
          const child = parent.children[j];
          const cPos = layout.positions.get(child.id);
          const x1 = pPos.x + NODE_W / 2;
          const y1 = pPos.y + NODE_H;
          const x2 = cPos.x + NODE_W / 2;
          const y2 = cPos.y;
          const midY = (y1 + y2) / 2;
          const d =
            'M ' +
            x1 +
            ' ' +
            y1 +
            ' C ' +
            x1 +
            ' ' +
            midY +
            ', ' +
            x2 +
            ' ' +
            midY +
            ', ' +
            x2 +
            ' ' +
            y2;
          edgesLayer.appendChild(
            el('path', {
              d,
              class: 'plan-edge',
              'stroke-width': child.exclusivePct >= 25 ? '2.6' : '1.6',
              'marker-end': 'url(#' + arrow.getAttribute('id') + ')',
            })
          );
        }
      }

      for (let i = 0; i < plan.nodes.length; i += 1) {
        const n = plan.nodes[i];
        const pos = layout.positions.get(n.id);
        const aCount = alertCountByNode.get(n.id) || 0;
        const colors = heatColor(n, aCount);

        const g = el('g', {
          class: 'plan-node' + (n.id === state.selectedId ? ' is-selected' : ''),
          transform: 'translate(' + pos.x + ',' + pos.y + ')',
          tabindex: '0',
          role: 'button',
          'aria-label': n.nodeType + ' ' + (n.relation || n.detail || ''),
        });

        g.appendChild(
          el('rect', {
            class: 'node-card',
            width: NODE_W,
            height: NODE_H,
            rx: 8,
            ry: 8,
            stroke: colors.stroke,
          })
        );

        g.appendChild(
          el('rect', {
            x: 0,
            y: 0,
            width: NODE_W,
            height: 5,
            rx: 3,
            fill: colors.bar,
            opacity: '0.88',
          })
        );

        const barWidth = Math.max(4, Math.min(NODE_W - 24, ((n.exclusivePct || 0) / 100) * (NODE_W - 24)));
        g.appendChild(
          el('rect', {
            x: 12,
            y: NODE_H - 11,
            width: NODE_W - 24,
            height: 4,
            rx: 2,
            fill: '#232a35',
          })
        );
        g.appendChild(
          el('rect', {
            x: 12,
            y: NODE_H - 11,
            width: barWidth,
            height: 4,
            rx: 2,
            fill: colors.bar,
          })
        );

        g.appendChild(
          el(
            'text',
            { x: 12, y: 24, class: 'node-title' },
            truncate(n.nodeType, aCount > 0 ? 19 : 23)
          )
        );

        if (aCount > 0) {
          g.appendChild(
            el('rect', {
              x: NODE_W - 34,
              y: 11,
              width: 24,
              height: 17,
              rx: 8,
              fill: '#f85149',
            })
          );
          g.appendChild(
            el(
              'text',
              {
                x: NODE_W - 22,
                y: 23,
                class: 'node-alert-count',
                'text-anchor': 'middle',
              },
              aCount
            )
          );
        }

        const subtitle =
          n.engine === 'postgres'
            ? n.detail || '—'
            : n.id === 'sqlite-root'
              ? 'Raiz do plano SQLite'
              : n.detail;

        g.appendChild(
          el('text', { x: 12, y: 42, class: 'node-sub' }, truncate(subtitle, 31))
        );

        let metricLine = '';
        if (n.engine === 'postgres') {
          if (n.exclusiveTimeMs !== null) {
            metricLine =
              ns.formatMs(n.exclusiveTimeMs) +
              ' excl (' +
              n.exclusivePct.toFixed(0) +
              '%)';
          } else {
            metricLine = 'Custo: ' + n.totalCost.toFixed(1);
          }
        } else if (n.id === 'sqlite-root') {
          metricLine = (plan.nodeCount - 1) + ' etapas';
        } else {
          metricLine = n.isCoveringIndex
            ? 'Covering index'
            : n.usingTempBTree
              ? 'Temp B-Tree'
              : n.isFullScan
                ? 'Full scan'
                : 'Index / lookup';
        }

        g.appendChild(el('text', { x: 12, y: 63, class: 'node-metric' }, metricLine));

        if (n.engine === 'postgres' && n.rowErrorFactor !== null && n.rowErrorFactor >= 5) {
          g.appendChild(
            el(
              'text',
              {
                x: NODE_W - 12,
                y: 63,
                class: 'node-drift',
                'text-anchor': 'end',
              },
              n.rowErrorFactor.toFixed(0) + 'x est'
            )
          );
        }

        g.addEventListener('click', (ev) => {
          ev.stopPropagation();
          highlightSelection(n.id);
          onSelect(n);
        });
        g.addEventListener('keydown', (ev) => {
          if (ev.key === 'Enter' || ev.key === ' ') {
            ev.preventDefault();
            highlightSelection(n.id);
            onSelect(n);
          }
        });

        nodeGroups.set(n.id, g);
        nodesLayer.appendChild(g);
      }

      viewport.appendChild(edgesLayer);
      viewport.appendChild(nodesLayer);
      svgEl.appendChild(viewport);
      container.replaceChildren(svgEl);

      svgEl.addEventListener('mousedown', (ev) => {
        if (ev.button !== 0) return;
        dragging = true;
        dragStartX = ev.clientX;
        dragStartY = ev.clientY;
        originX = state.x;
        originY = state.y;
        container.classList.add('is-dragging');
      });

      svgEl.addEventListener(
        'wheel',
        (ev) => {
          ev.preventDefault();
          const factor = ev.deltaY < 0 ? 1.12 : 0.89;
          zoomBy(factor);
        },
        { passive: false }
      );

      fit();
    }

    global.addEventListener('mousemove', (ev) => {
      if (!dragging) return;
      state.x = originX + (ev.clientX - dragStartX);
      state.y = originY + (ev.clientY - dragStartY);
      applyTransform();
    });

    global.addEventListener('mouseup', () => {
      if (!dragging) return;
      dragging = false;
      container.classList.remove('is-dragging');
    });

    return {
      render,
      fit,
      zoomIn: () => zoomBy(1.2),
      zoomOut: () => zoomBy(0.82),
      select: highlightSelection,
    };
  }

  ns.createTreeViewer = createTreeViewer;
})(window);
