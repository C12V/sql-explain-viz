(function (global) {
  'use strict';

  const ns = (global.SqlExplainViz = global.SqlExplainViz || {});

  function num(value, fallback) {
    return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  }

  function extractBuffers(raw) {
    const sharedHit = num(raw['Shared Hit Blocks'], 0);
    const sharedRead = num(raw['Shared Read Blocks'], 0);
    const sharedDirtied = num(raw['Shared Dirtied Blocks'], 0);
    const sharedWritten = num(raw['Shared Written Blocks'], 0);
    const tempRead = num(raw['Temp Read Blocks'], 0);
    const tempWritten = num(raw['Temp Written Blocks'], 0);
    const localHit = num(raw['Local Hit Blocks'], 0);
    const localRead = num(raw['Local Read Blocks'], 0);
    return {
      sharedHit,
      sharedRead,
      sharedDirtied,
      sharedWritten,
      tempRead,
      tempWritten,
      localHit,
      localRead,
      totalBlocks:
        sharedHit +
        sharedRead +
        sharedDirtied +
        sharedWritten +
        tempRead +
        tempWritten +
        localHit +
        localRead,
    };
  }

  function computeRowError(planRows, actualRows) {
    if (actualRows === null) {
      return { factor: null, direction: 'unknown' };
    }
    if (planRows === 0 && actualRows === 0) {
      return { factor: 1, direction: 'exact' };
    }
    if (planRows === 0 || actualRows === 0) {
      return {
        factor: Math.max(planRows, actualRows),
        direction: actualRows > planRows ? 'under' : 'over',
      };
    }
    const factor =
      actualRows >= planRows ? actualRows / planRows : planRows / actualRows;
    const direction =
      Math.abs(factor - 1) < 0.05
        ? 'exact'
        : actualRows > planRows
          ? 'under'
          : 'over';
    return { factor, direction };
  }

  function collectConditions(raw) {
    const keys = [
      ['Index Cond', 'Index Cond'],
      ['Filter', 'Filter'],
      ['Hash Cond', 'Hash Cond'],
      ['Merge Cond', 'Merge Cond'],
      ['Join Filter', 'Join Filter'],
      ['Recheck Cond', 'Recheck Cond'],
      ['Group Key', 'Group Key'],
      ['Sort Key', 'Sort Key'],
      ['One-Time Filter', 'One-Time Filter'],
    ];
    const items = [];
    for (let i = 0; i < keys.length; i += 1) {
      const [key, label] = keys[i];
      const val = raw[key];
      if (val !== undefined && val !== null && val !== '') {
        items.push({
          label,
          value: Array.isArray(val) ? val.join(', ') : String(val),
        });
      }
    }
    return items;
  }

  function parsePostgresPlan(input) {
    let parsed = input;
    if (typeof input === 'string') {
      const trimmed = input.trim();
      if (!trimmed) {
        throw new Error('Entrada vazia para plano PostgreSQL.');
      }
      try {
        parsed = JSON.parse(trimmed);
      } catch (err) {
        throw new Error('JSON invalido: ' + err.message);
      }
    }

    const envelope = Array.isArray(parsed) ? parsed[0] : parsed;
    if (!envelope || typeof envelope !== 'object' || !envelope.Plan) {
      throw new Error('Estrutura JSON nao contem a chave "Plan".');
    }

    const hasAnalyze = envelope.Plan['Actual Total Time'] !== undefined;
    const nodes = [];
    let nextId = 1;

    function visit(raw, depth, parentId) {
      const id = 'pg-' + nextId;
      nextId += 1;

      const nodeType = String(raw['Node Type'] || 'Unknown');
      const loops = num(raw['Actual Loops'], 1);
      const actualTotal = hasAnalyze ? num(raw['Actual Total Time'], 0) : null;
      const actualStartup = hasAnalyze ? num(raw['Actual Startup Time'], 0) : null;
      const actualRows = hasAnalyze ? num(raw['Actual Rows'], 0) : null;
      const planRows = num(raw['Plan Rows'], 0);
      const totalCost = num(raw['Total Cost'], 0);
      const startupCost = num(raw['Startup Cost'], 0);
      const relation = raw['Relation Name'] || null;
      const alias = raw['Alias'] || null;
      const indexName = raw['Index Name'] || null;
      const parentRel = raw['Parent Relationship'] || null;
      const subplanName = raw['Subplan Name'] || null;
      const sortMethod = raw['Sort Method'] || null;
      const sortSpaceType = raw['Sort Space Type'] || null;
      const sortSpaceUsed = num(raw['Sort Space Used'], null);
      const rowsRemovedByFilter = num(raw['Rows Removed by Filter'], 0);
      const rowsRemovedByJoin = num(raw['Rows Removed by Join Filter'], 0);
      const joinType = raw['Join Type'] || null;
      const workersPlanned = num(raw['Workers Planned'], 0);
      const workersLaunched = num(raw['Workers Launched'], 0);

      const childRaws = Array.isArray(raw.Plans) ? raw.Plans : [];
      const children = childRaws.map((child) => visit(child, depth + 1, id));

      // Actual Total Time in Postgres JSON is reported per loop.
      const inclusiveTimeMs = actualTotal !== null ? actualTotal * loops : null;
      let childrenInclusiveSum = 0;
      for (let i = 0; i < children.length; i += 1) {
        if (children[i].inclusiveTimeMs !== null) {
          childrenInclusiveSum += children[i].inclusiveTimeMs;
        }
      }

      // Clamping avoids negative exclusive times from parallel workers or timer jitter.
      const exclusiveTimeMs =
        inclusiveTimeMs !== null
          ? Math.max(0, inclusiveTimeMs - childrenInclusiveSum)
          : null;

      const rowError = computeRowError(planRows, actualRows);
      const buffers = extractBuffers(raw);

      const node = {
        id,
        parentId,
        depth,
        engine: 'postgres',
        nodeType,
        relation,
        alias,
        indexName,
        parentRel,
        subplanName,
        joinType,
        loops,
        startupCost,
        totalCost,
        planRows,
        actualRows,
        actualStartupMs: actualStartup,
        actualTotalMs: actualTotal,
        inclusiveTimeMs,
        exclusiveTimeMs,
        inclusivePct: 0,
        exclusivePct: 0,
        rowErrorFactor: rowError.factor,
        rowErrorDirection: rowError.direction,
        rowsRemovedByFilter,
        rowsRemovedByJoin,
        sortMethod,
        sortSpaceType,
        sortSpaceUsed,
        workersPlanned,
        workersLaunched,
        buffers,
        conditions: collectConditions(raw),
        children,
        detail: '',
        raw,
      };

      const parts = [];
      if (relation) {
        parts.push(alias && alias !== relation ? relation + ' (' + alias + ')' : relation);
      }
      if (indexName) {
        parts.push('via ' + indexName);
      }
      node.detail = parts.join(' ');

      nodes.push(node);
      return node;
    }

    const root = visit(envelope.Plan, 0, null);
    const planningTimeMs = num(envelope['Planning Time'], null);
    const executionTimeMs = num(
      envelope['Execution Time'],
      root.inclusiveTimeMs !== null ? root.inclusiveTimeMs : null
    );
    const totalRef =
      executionTimeMs && executionTimeMs > 0
        ? executionTimeMs
        : root.inclusiveTimeMs && root.inclusiveTimeMs > 0
          ? root.inclusiveTimeMs
          : 0;

    let maxExclusiveMs = 0;
    let totalSharedHit = 0;
    let totalSharedRead = 0;
    let totalTempRead = 0;
    let totalTempWritten = 0;
    let maxRowError = 1;
    let bottleneckNode = root;

    for (let i = 0; i < nodes.length; i += 1) {
      const n = nodes[i];
      if (totalRef > 0 && n.inclusiveTimeMs !== null) {
        n.inclusivePct = (n.inclusiveTimeMs / totalRef) * 100;
        n.exclusivePct = (n.exclusiveTimeMs / totalRef) * 100;
      }
      if (n.exclusiveTimeMs !== null && n.exclusiveTimeMs >= maxExclusiveMs) {
        maxExclusiveMs = n.exclusiveTimeMs;
        bottleneckNode = n;
      }
      if (n.rowErrorFactor !== null && n.rowErrorFactor > maxRowError) {
        maxRowError = n.rowErrorFactor;
      }
      totalSharedHit += n.buffers.sharedHit;
      totalSharedRead += n.buffers.sharedRead;
      totalTempRead += n.buffers.tempRead;
      totalTempWritten += n.buffers.tempWritten;
    }

    return {
      engine: 'postgres',
      hasAnalyze,
      planningTimeMs,
      executionTimeMs,
      totalTimeMs: totalRef,
      totalCost: root.totalCost,
      nodeCount: nodes.length,
      root,
      nodes,
      bottleneckNode,
      maxRowError,
      buffers: {
        sharedHit: totalSharedHit,
        sharedRead: totalSharedRead,
        tempRead: totalTempRead,
        tempWritten: totalTempWritten,
      },
    };
  }

  ns.parsePostgresPlan = parsePostgresPlan;
})(window);
