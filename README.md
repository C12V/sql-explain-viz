# sql-explain-viz

Visualizador estático e offline para planos de execução SQL de PostgreSQL e SQLite. Todo o parsing, diagnostico e renderizacao da árvore SVG ocorrem localmente no navegador, sem envio de dados e sem dependências externas.

## Como gerar os planos

### PostgreSQL

```sql
EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
SELECT o.id, c.name, o.created_at
FROM orders o
JOIN customers c ON c.id = o.customer_id
WHERE o.status = 'paid' AND o.region = 'BR-SP'
ORDER BY o.created_at DESC;
```

Copie o array JSON retornado pela consulta e cole na entrada do aplicativo (ou carregue via **Abrir arquivo**).

### SQLite

```sql
EXPLAIN QUERY PLAN
SELECT o.id, c.name
FROM orders o
JOIN customers c ON c.id = o.customer_id
ORDER BY o.created_at DESC;
```

Tanto o formato em árvore (`|--SCAN ...`, `` `--SEARCH ... ``) quanto o formato tabular separado por `|` ou espacos são aceitos.

## Como interpretar os gargalos

1. **Tempo exclusivo vs inclusivo:** no PostgreSQL, `Actual Total Time` e reportado por loop. O parser multiplica por `Actual Loops` para obter o tempo inclusivo e subtrai o tempo inclusivo dos nos filhos (limitado a zero) para isolar o tempo gasto pelo próprio operador.
2. **Escala de calor:** nos em vermelho consomem >= 40% do tempo exclusivo total; laranja entre 20% e 40%; amarelo entre 8% e 20%; verde abaixo de 8%.
3. **Fator de erro de estimativa:** compara `Plan Rows` com `Actual Rows`. Desvios acima de 10x indicam estatísticas desatualizadas (`ANALYZE`) ou colunas correlacionadas que se beneficiam de `CREATE STATISTICS`.
4. **Alertas automaticos:**
   - `Seq Scan` grande com muitas linhas retornadas ou descartadas por `Filter`.
   - `Sort` com `Sort Space Type = Disk` (sinal de `work_mem` insuficiente ou ausencia de índice na ordem do `ORDER BY`).
   - `Nested Loop` com alto volume de linhas ou loops elevados.
   - Uso de `Temp Read` / `Temp Written` blocks em agregacoes e joins.
   - `Temp B-Tree`, `AUTOMATIC COVERING INDEX` e `SCAN` completo no SQLite.
5. **Antes vs Depois:** use a aba de comparação para colar o plano original e o plano após criação de índices ou reescrita da query, visualizando o delta de tempo total, leitura de buffers em disco e alertas resolvidos.

## Planos de exemplo embutidos

A barra superior traz quatro planos prontos para inspecao imediata:

- Postgres: Gargalo (`Seq Scan` + `Nested Loop` + `Sort` em disco)
- Postgres: Otimizado (`Index Scan` + `Hash Join`)
- Postgres: Agregacao com spill em blocos temporarios
- SQLite: `SCAN` + `AUTOMATIC COVERING INDEX` + `CORRELATED SCALAR SUBQUERY` + `USE TEMP B-TREE`

## Execução local

Abra `index.html` diretamente no navegador ou sirva a pasta localmente:

```bash
python3 -m http.server 8000
```

## Publicacao na Vercel e GitHub Pages

O repositório já inclui `vercel.json` na raiz com Content Security Policy estrita (`default-src 'self'`, `script-src 'self'`, `style-src 'self'`), HSTS, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy`, `Permissions-Policy`, COOP e CORP prontos.

Para publicar na Vercel:

1. Importe o repositório no painel da Vercel (Framework Preset: `Other`, Output Directory: `.`).
2. Ou via CLI: `vercel --prod`.

Para GitHub Pages, ative Pages apontando para a branch principal e pasta raiz (`/`).

## Verificação

```bash
python3 tests/verify.py
```

## Licença

MIT License — Copyright (c) 2026 Carlos.
