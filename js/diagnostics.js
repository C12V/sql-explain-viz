(function (global) {
  'use strict';

  const ns = (global.SqlExplainViz = global.SqlExplainViz || {});

  function analyzePlan(plan) {
    const alerts = [];
    const severityOrder = { critical: 0, warning: 1, info: 2 };

    for (let i = 0; i < plan.nodes.length; i += 1) {
      const n = plan.nodes[i];
      if (n.engine === 'postgres') {
        const rows = n.actualRows !== null ? n.actualRows : n.planRows;

        if (n.nodeType === 'Seq Scan' && (rows >= 1000 || n.rowsRemovedByFilter >= 1000)) {
          const isLarge = rows >= 10000 || n.rowsRemovedByFilter >= 10000;
          alerts.push({
            nodeId: n.id,
            code: 'PG_SEQ_SCAN',
            severity: isLarge ? 'critical' : 'warning',
            title: 'Seq Scan grande em ' + (n.relation || 'tabela'),
            metric:
              formatInt(rows) +
              ' linhas retornadas' +
              (n.rowsRemovedByFilter > 0
                ? ' (' + formatInt(n.rowsRemovedByFilter) + ' filtradas)'
                : ''),
            hint: 'Crie um indice cobrindo as colunas do Filter ou reescreva o predicado para ser sargable.',
          });
        }

        if (n.nodeType === 'Sort' && n.sortSpaceType === 'Disk') {
          alerts.push({
            nodeId: n.id,
            code: 'PG_DISK_SORT',
            severity: 'critical',
            title: 'Sort transbordou para disco',
            metric:
              (n.sortMethod || 'external sort') +
              (n.sortSpaceUsed ? ' (' + formatInt(n.sortSpaceUsed) + ' kB)' : ''),
            hint: 'Aumente work_mem para a sessao ou adicione indice na ordem do ORDER BY.',
          });
        }

        if (n.nodeType === 'Nested Loop' && n.loops * (n.actualRows || 0) >= 5000) {
          alerts.push({
            nodeId: n.id,
            code: 'PG_NESTED_LOOP',
            severity: n.exclusivePct >= 25 || n.inclusivePct >= 60 ? 'critical' : 'warning',
            title: 'Nested Loop com alto volume',
            metric:
              formatInt(n.actualRows || 0) +
              ' linhas, ' +
              n.inclusivePct.toFixed(1) +
              '% do tempo',
            hint: 'Verifique indices na tabela interna ou avalie Hash Join / Merge Join atualizando estatisticas (ANALYZE).',
          });
        }

        if (n.loops >= 500 && n.nodeType !== 'Nested Loop') {
          alerts.push({
            nodeId: n.id,
            code: 'PG_HIGH_LOOPS',
            severity: n.loops >= 5000 ? 'critical' : 'warning',
            title: n.nodeType + ' executado ' + formatInt(n.loops) + ' vezes',
            metric: 'Tempo inclusivo: ' + formatMs(n.inclusiveTimeMs),
            hint: 'Considere reduzir o conjunto externo antes do join ou usar materializacao/indice composto.',
          });
        }

        if (n.buffers.tempRead + n.buffers.tempWritten > 0) {
          alerts.push({
            nodeId: n.id,
            code: 'PG_TEMP_SPILL',
            severity: 'warning',
            title: 'Uso de blocos temporarios em ' + n.nodeType,
            metric:
              formatInt(n.buffers.tempRead) +
              ' temp read / ' +
              formatInt(n.buffers.tempWritten) +
              ' temp written',
            hint: 'Operacao excedeu work_mem ou hash_mem_multiplier; revise agregacoes e sorts.',
          });
        }

        if (n.rowErrorFactor !== null && n.rowErrorFactor >= 10 && rows >= 100) {
          const dir = n.rowErrorDirection === 'under' ? 'subestimou' : 'superestimou';
          alerts.push({
            nodeId: n.id,
            code: 'PG_EST_DRIFT',
            severity: n.rowErrorFactor >= 100 ? 'critical' : 'warning',
            title: 'Estimativa de linhas fora em ' + n.rowErrorFactor.toFixed(1) + 'x',
            metric:
              'Planner ' +
              dir +
              ': est ' +
              formatInt(n.planRows) +
              ' vs real ' +
              formatInt(n.actualRows),
            hint: 'Execute ANALYZE na tabela ou crie estatisticas estendidas (CREATE STATISTICS) para colunas correlacionadas.',
          });
        }

        if (n.buffers.sharedRead > 1000) {
          alerts.push({
            nodeId: n.id,
            code: 'PG_DISK_READS',
            severity: n.buffers.sharedRead > 5000 ? 'warning' : 'info',
            title: 'Leitura fisica elevada em ' + n.nodeType,
            metric: formatInt(n.buffers.sharedRead) + ' blocos lidos do disco',
            hint: 'Reduza colunas selecionadas, aplique filtro seletivo mais cedo ou avalie shared_buffers/cache.',
          });
        }
      } else if (n.engine === 'sqlite' && n.id !== 'sqlite-root') {
        if (n.usingTempBTree) {
          alerts.push({
            nodeId: n.id,
            code: 'SQLITE_TEMP_BTREE',
            severity: 'warning',
            title: 'Uso de Temp B-Tree',
            metric: n.detail,
            hint: 'Adicione um indice que ja entregue as linhas na ordem de ORDER BY, GROUP BY ou DISTINCT.',
          });
        }

        if (n.isAutoIndex) {
          alerts.push({
            nodeId: n.id,
            code: 'SQLITE_AUTO_INDEX',
            severity: 'warning',
            title: 'Indice automatico criado em tempo de execucao',
            metric: n.detail,
            hint: 'Crie o indice explicitamente para evitar reconstrucao a cada consulta.',
          });
        }

        if (n.isFullScan) {
          alerts.push({
            nodeId: n.id,
            code: 'SQLITE_FULL_SCAN',
            severity: 'warning',
            title: 'Full Table Scan em ' + (n.relation || 'tabela'),
            metric: n.detail,
            hint: 'Verifique se a clausula WHERE usa coluna indexada sem funcoes que impecam o uso do indice.',
          });
        }

        if (n.nodeType === 'CORRELATED SUBQUERY') {
          alerts.push({
            nodeId: n.id,
            code: 'SQLITE_CORRELATED',
            severity: 'info',
            title: 'Subquery correlacionada detectada',
            metric: n.detail,
            hint: 'Avalie reescrever como JOIN ou CTE agregada se a tabela externa for grande.',
          });
        }
      }
    }

    alerts.sort((a, b) => severityOrder[a.severity] - severityOrder[b.severity]);
    return alerts;
  }

  function formatMs(ms) {
    if (ms === null || ms === undefined || Number.isNaN(ms)) return 'n/d';
    if (ms >= 1000) return (ms / 1000).toFixed(2) + ' s';
    if (ms >= 10) return ms.toFixed(1) + ' ms';
    return ms.toFixed(2) + ' ms';
  }

  function formatInt(n) {
    if (n === null || n === undefined || Number.isNaN(n)) return 'n/d';
    return Math.round(n).toLocaleString('pt-BR');
  }

  ns.analyzePlan = analyzePlan;
  ns.formatMs = formatMs;
  ns.formatInt = formatInt;
})(window);
