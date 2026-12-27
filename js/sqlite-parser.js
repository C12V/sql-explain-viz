(function (global) {
  'use strict';

  const ns = (global.SqlExplainViz = global.SqlExplainViz || {});

  function classifyDetail(detail) {
    const upper = detail.toUpperCase();
    let nodeType = 'Plan Step';
    let relation = null;
    let indexName = null;
    let isCoveringIndex = upper.includes('COVERING INDEX');
    let usingTempBTree = upper.includes('TEMP B-TREE');
    let isFullScan = false;

    if (upper.startsWith('SCAN ')) {
      nodeType = 'SCAN';
      isFullScan = true;
      const match = detail.match(/^SCAN\s+(?:TABLE\s+)?([A-Za-z0-9_."`]+)/i);
      if (match) relation = match[1];
    } else if (upper.startsWith('SEARCH ')) {
      nodeType = 'SEARCH';
      const match = detail.match(/^SEARCH\s+(?:TABLE\s+)?([A-Za-z0-9_."`]+)/i);
      if (match) relation = match[1];
    } else if (upper.startsWith('USE TEMP B-TREE')) {
      nodeType = 'TEMP B-TREE';
      usingTempBTree = true;
    } else if (upper.startsWith('COMPOUND')) {
      nodeType = 'COMPOUND';
    } else if (upper.startsWith('MATERIALIZE')) {
      nodeType = 'MATERIALIZE';
    } else if (upper.startsWith('CO-ROUTINE')) {
      nodeType = 'CO-ROUTINE';
    } else if (upper.startsWith('MULTI-INDEX OR')) {
      nodeType = 'MULTI-INDEX OR';
    } else if (upper.startsWith('CORRELATED SCALAR SUBQUERY')) {
      nodeType = 'CORRELATED SUBQUERY';
    } else if (upper.startsWith('SCALAR SUBQUERY')) {
      nodeType = 'SCALAR SUBQUERY';
    } else if (upper.startsWith('LIST SUBQUERY')) {
      nodeType = 'LIST SUBQUERY';
    } else if (upper.startsWith('BLOOM FILTER')) {
      nodeType = 'BLOOM FILTER';
    }

    const idxMatch = detail.match(
      /USING\s+(?:AUTOMATIC\s+)?(?:COVERING\s+)?INDEX\s+([A-Za-z0-9_."`]+)/i
    );
    if (idxMatch) {
      indexName = idxMatch[1];
    }

    return {
      nodeType,
      relation,
      indexName,
      isCoveringIndex,
      usingTempBTree,
      isFullScan: isFullScan && !upper.includes('USING INDEX') && !upper.includes('USING COVERING INDEX'),
      isAutoIndex: upper.includes('AUTOMATIC COVERING INDEX') || upper.includes('AUTOMATIC INDEX'),
    };
  }

  function makeNode(id, depth, parentId, detail) {
    const meta = classifyDetail(detail);
    return {
      id,
      parentId,
      depth,
      engine: 'sqlite',
      nodeType: meta.nodeType,
      relation: meta.relation,
      alias: null,
      indexName: meta.indexName,
      parentRel: null,
      subplanName: null,
      joinType: null,
      loops: 1,
      startupCost: 0,
      totalCost: 0,
      planRows: null,
      actualRows: null,
      actualStartupMs: null,
      actualTotalMs: null,
      inclusiveTimeMs: null,
      exclusiveTimeMs: null,
      inclusivePct: 0,
      exclusivePct: 0,
      rowErrorFactor: null,
      rowErrorDirection: 'unknown',
      rowsRemovedByFilter: 0,
      rowsRemovedByJoin: 0,
      sortMethod: null,
      sortSpaceType: null,
      sortSpaceUsed: null,
      workersPlanned: 0,
      workersLaunched: 0,
      buffers: {
        sharedHit: 0,
        sharedRead: 0,
        sharedDirtied: 0,
        sharedWritten: 0,
        tempRead: 0,
        tempWritten: 0,
        localHit: 0,
        localRead: 0,
        totalBlocks: 0,
      },
      conditions: [{ label: 'Detail', value: detail }],
      children: [],
      detail,
      isCoveringIndex: meta.isCoveringIndex,
      usingTempBTree: meta.usingTempBTree,
      isFullScan: meta.isFullScan,
      isAutoIndex: meta.isAutoIndex,
    };
  }

  function parseTreeLines(lines) {
    const entries = [];
    for (let i = 0; i < lines.length; i += 1) {
      const raw = lines[i];
      const trimmed = raw.trim();
      if (!trimmed || trimmed.toUpperCase() === 'QUERY PLAN') continue;

      const markerMatch = raw.match(/^([\s|`]*(?:--|\|--|`--)\s*)(.+)$/);
      if (markerMatch) {
        const prefix = markerMatch[1];
        const depth = Math.max(0, Math.floor((prefix.length - 3) / 3));
        entries.push({ depth, detail: markerMatch[2].trim() });
      } else {
        const leadingSpaces = raw.match(/^(\s*)/)[1].length;
        entries.push({ depth: Math.floor(leadingSpaces / 2), detail: trimmed });
      }
    }
    return entries;
  }

  function parseTabularLines(lines) {
    const byId = new Map();
    const entries = [];
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i].trim();
      if (!line) continue;
      if (/^id\|parent\|notused\|detail/i.test(line)) continue;

      const pipeParts = line.split('|');
      let id;
      let parent;
      let detail;

      if (pipeParts.length >= 4 && /^\d+$/.test(pipeParts[0].trim())) {
        id = Number(pipeParts[0].trim());
        parent = Number(pipeParts[1].trim());
        detail = pipeParts.slice(3).join('|').trim();
      } else {
        const spaceMatch = line.match(/^(\d+)\s+(\d+)\s+\d+\s+(.+)$/);
        if (!spaceMatch) continue;
        id = Number(spaceMatch[1]);
        parent = Number(spaceMatch[2]);
        detail = spaceMatch[3].trim();
      }
      entries.push({ id, parent, detail });
    }
    if (entries.length === 0) return null;

    const root = makeNode('sqlite-root', 0, null, 'QUERY PLAN');
    const nodes = [root];
    byId.set(0, root);

    for (let i = 0; i < entries.length; i += 1) {
      const e = entries[i];
      const node = makeNode('sqlite-' + e.id, 1, null, e.detail);
      byId.set(e.id, node);
      nodes.push(node);
    }

    for (let i = 0; i < entries.length; i += 1) {
      const e = entries[i];
      const node = byId.get(e.id);
      const parentNode = byId.get(e.parent) || root;
      node.parentId = parentNode.id;
      node.depth = parentNode.depth + 1;
      parentNode.children.push(node);
    }

    return { root, nodes };
  }

  function parseSqlitePlan(text) {
    if (typeof text !== 'string' || !text.trim()) {
      throw new Error('Entrada vazia para plano SQLite.');
    }

    const lines = text.split(/\r?\n/);
    const looksTabular = lines.some((l) => {
      const t = l.trim();
      return /^\d+\|\d+\|\d+\|/.test(t) || /^\d+\s+\d+\s+\d+\s+\S/.test(t);
    });

    let root;
    let nodes;

    if (looksTabular) {
      const tab = parseTabularLines(lines);
      if (tab && tab.nodes.length > 1) {
        root = tab.root;
        nodes = tab.nodes;
      }
    }

    if (!root) {
      const entries = parseTreeLines(lines);
      if (entries.length === 0) {
        throw new Error('Nenhuma linha valida de EXPLAIN QUERY PLAN encontrada.');
      }

      root = makeNode('sqlite-root', 0, null, 'QUERY PLAN');
      nodes = [root];
      const stack = [{ depth: -1, node: root }];

      for (let i = 0; i < entries.length; i += 1) {
        const entry = entries[i];
        while (stack.length > 1 && stack[stack.length - 1].depth >= entry.depth) {
          stack.pop();
        }
        const parent = stack[stack.length - 1].node;
        const node = makeNode('sqlite-' + (i + 1), parent.depth + 1, parent.id, entry.detail);
        parent.children.push(node);
        nodes.push(node);
        stack.push({ depth: entry.depth, node });
      }
    }

    let weightTotal = 0;
    for (let i = 0; i < nodes.length; i += 1) {
      const n = nodes[i];
      if (n.id === 'sqlite-root') continue;
      let weight = 1;
      if (n.isFullScan) weight = 4;
      if (n.usingTempBTree) weight = 5;
      if (n.isAutoIndex) weight = 4;
      if (n.nodeType === 'CORRELATED SUBQUERY') weight = 5;
      n._weight = weight;
      weightTotal += weight;
    }

    let bottleneckNode = root;
    let maxWeight = 0;
    for (let i = 0; i < nodes.length; i += 1) {
      const n = nodes[i];
      if (n.id === 'sqlite-root') continue;
      n.exclusivePct = weightTotal > 0 ? (n._weight / weightTotal) * 100 : 0;
      n.inclusivePct = n.exclusivePct;
      if (n._weight > maxWeight) {
        maxWeight = n._weight;
        bottleneckNode = n;
      }
    }

    return {
      engine: 'sqlite',
      hasAnalyze: false,
      planningTimeMs: null,
      executionTimeMs: null,
      totalTimeMs: 0,
      totalCost: 0,
      nodeCount: nodes.length,
      root,
      nodes,
      bottleneckNode,
      maxRowError: null,
      buffers: {
        sharedHit: 0,
        sharedRead: 0,
        tempRead: 0,
        tempWritten: 0,
      },
    };
  }

  function detectAndParse(text) {
    const trimmed = String(text || '').trim();
    if (!trimmed) {
      throw new Error('Cole um plano PostgreSQL JSON ou SQLite EXPLAIN QUERY PLAN.');
    }
    if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
      return ns.parsePostgresPlan(trimmed);
    }
    return parseSqlitePlan(trimmed);
  }

  ns.parseSqlitePlan = parseSqlitePlan;
  ns.detectAndParse = detectAndParse;
})(window);
