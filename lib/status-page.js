function escapeHtml (str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

function formatNum (val) {
  const n = Number(val)
  return Number.isFinite(n) ? n.toLocaleString('en-US') : '—'
}

function formatUptime (seconds) {
  const s = Math.max(0, Math.floor(seconds || 0))
  const d = Math.floor(s / 86400)
  const h = Math.floor((s % 86400) / 3600)
  const m = Math.floor((s % 3600) / 60)
  const rem = s % 60
  const parts = []
  if (d > 0) parts.push(`${d}d`)
  if (h > 0) parts.push(`${h}h`)
  if (m > 0) parts.push(`${m}m`)
  if (parts.length === 0) parts.push(`${rem}s`)
  return parts.join(' ')
}

function renderStatusHtml ({
  version,
  stats,
  uptimeSec,
  memoryInfo,
  cacheSize,
  messageCount,
  eddnConnected,
  lastEddnMessageAt,
  eddnReconnectCount,
  nodeVersion
}) {
  const eddnBadge = eddnConnected
    ? '<span class="badge badge--ok">● EDDN STREAM ONLINE</span>'
    : '<span class="badge badge--err">● EDDN DISCONNECTED</span>'

  const lastMsg = lastEddnMessageAt
    ? escapeHtml(new Date(lastEddnMessageAt).toISOString().replace('T', ' ').slice(0, 19) + ' UTC')
    : 'Waiting…'
  const statsUpdated = stats?.timestamp
    ? escapeHtml(new Date(stats.timestamp).toISOString().replace('T', ' ').slice(0, 19) + ' UTC')
    : 'Pending'

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta http-equiv="refresh" content="30" />
  <title>EDData Collector v${escapeHtml(version)} — Live EDDN Telemetry</title>
  <style>
    :root {
      --bg: #08090c;
      --panel: #10131a;
      --border: #2b2118;
      --accent: #ff7100;
      --accent-soft: rgba(255, 113, 0, 0.14);
      --cyan: #00d0ff;
      --ok: #22c55e;
      --err: #ef4444;
      --text: #e6e9ef;
      --muted: #8b95a5;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: 'Segoe UI', system-ui, -apple-system, sans-serif;
      background: radial-gradient(circle at top right, rgba(255,113,0,0.08), transparent 45%), var(--bg);
      color: var(--text);
      min-height: 100vh;
      padding: 2rem 1.25rem 3rem;
    }
    .wrap { max-width: 1040px; margin: 0 auto; }
    .header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      flex-wrap: wrap;
      gap: 1rem;
      padding-bottom: 1.25rem;
      border-bottom: 2px solid var(--accent);
      margin-bottom: 1.75rem;
    }
    .title h1 {
      margin: 0;
      font-size: 1.65rem;
      letter-spacing: 0.08em;
      text-transform: uppercase;
      color: var(--accent);
    }
    .title p { margin: 0.35rem 0 0; color: var(--muted); font-size: 0.92rem; }
    .badge {
      display: inline-block;
      padding: 0.45rem 0.9rem;
      border-radius: 999px;
      font-size: 0.82rem;
      font-weight: 700;
      letter-spacing: 0.06em;
    }
    .badge--ok { background: rgba(34,197,94,0.14); color: var(--ok); border: 1px solid rgba(34,197,94,0.4); }
    .badge--err { background: rgba(239,68,68,0.14); color: var(--err); border: 1px solid rgba(239,68,68,0.4); }
    .section-title {
      font-size: 0.82rem;
      letter-spacing: 0.14em;
      text-transform: uppercase;
      color: var(--accent);
      margin: 1.5rem 0 0.75rem;
    }
    .grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(210px, 1fr));
      gap: 0.9rem;
    }
    .card {
      background: var(--panel);
      border: 1px solid var(--border);
      border-left: 3px solid var(--accent);
      border-radius: 6px;
      padding: 1rem 1.1rem;
    }
    .card--cyan { border-left-color: var(--cyan); }
    .label { font-size: 0.76rem; text-transform: uppercase; letter-spacing: 0.08em; color: var(--muted); }
    .value { font-size: 1.55rem; font-weight: 700; margin-top: 0.3rem; color: var(--text); font-variant-numeric: tabular-nums; }
    .sub { font-size: 0.8rem; color: var(--muted); margin-top: 0.25rem; }
    .links {
      display: flex;
      flex-wrap: wrap;
      gap: 0.6rem;
      margin-top: 1.75rem;
    }
    .btn {
      text-decoration: none;
      color: var(--text);
      background: var(--accent-soft);
      border: 1px solid rgba(255,113,0,0.45);
      padding: 0.5rem 0.95rem;
      border-radius: 5px;
      font-size: 0.86rem;
      font-weight: 600;
      transition: background 0.15s ease;
    }
    .btn:hover { background: rgba(255,113,0,0.28); }
    .footer {
      margin-top: 2rem;
      padding-top: 1rem;
      border-top: 1px solid var(--border);
      display: flex;
      justify-content: space-between;
      flex-wrap: wrap;
      gap: 0.5rem;
      color: var(--muted);
      font-size: 0.8rem;
    }
    .footer a { color: var(--cyan); text-decoration: none; }
  </style>
</head>
<body>
  <div class="wrap">
    <div class="header">
      <div class="title">
        <h1>EDData Collector v${escapeHtml(version)}</h1>
        <p>Live Elite Dangerous Data Network (EDDN) Ingestion Node • Auto-refreshes every 30s</p>
      </div>
      <div>${eddnBadge}</div>
    </div>

    <div class="section-title">Galaxy &amp; Market Telemetry</div>
    <div class="grid">
      <div class="card">
        <div class="label">Star Systems</div>
        <div class="value">${formatNum(stats?.systems)}</div>
        <div class="sub">POIs: ${formatNum(stats?.pointsOfInterest)}</div>
      </div>
      <div class="card">
        <div class="label">Stations &amp; Carriers</div>
        <div class="value">${formatNum(stats?.stations?.stations)}</div>
        <div class="sub">Fleet Carriers: ${formatNum(stats?.stations?.carriers)}</div>
      </div>
      <div class="card">
        <div class="label">Active Markets</div>
        <div class="value">${formatNum(stats?.trade?.markets)}</div>
        <div class="sub">Commodities: ${formatNum(stats?.trade?.uniqueCommodities)}</div>
      </div>
      <div class="card">
        <div class="label">Trade Orders</div>
        <div class="value">${formatNum(stats?.trade?.orders)}</div>
        <div class="sub">24h updates: ${formatNum(stats?.trade?.updatedInLast24Hours)}</div>
      </div>
    </div>

    <div class="section-title">Runtime &amp; Ingestion Performance</div>
    <div class="grid">
      <div class="card card--cyan">
        <div class="label">Messages Processed</div>
        <div class="value">${formatNum(messageCount)}</div>
        <div class="sub">Last EDDN: ${lastMsg}</div>
      </div>
      <div class="card card--cyan">
        <div class="label">Uptime</div>
        <div class="value">${escapeHtml(formatUptime(uptimeSec))}</div>
        <div class="sub">Reconnects: ${formatNum(eddnReconnectCount)}</div>
      </div>
      <div class="card card--cyan">
        <div class="label">V8 Heap Memory</div>
        <div class="value">${escapeHtml(memoryInfo.heapUsed)} MB</div>
        <div class="sub">Allocated: ${escapeHtml(memoryInfo.heapTotal)} MB • Cache: ${formatNum(cacheSize)}</div>
      </div>
      <div class="card card--cyan">
        <div class="label">Runtime</div>
        <div class="value">${escapeHtml(nodeVersion)}</div>
        <div class="sub">Stats refreshed: ${statsUpdated}</div>
      </div>
    </div>

    <div class="links">
      <a class="btn" href="https://eddata.app" target="_blank" rel="noreferrer">EDData.app</a>
      <a class="btn" href="https://eddata.app/api-docs" target="_blank" rel="noreferrer">API Docs</a>
      <a class="btn" href="https://metrics.eddata.app" target="_blank" rel="noreferrer">Live Grafana Metrics</a>
      <a class="btn" href="https://status.eddata.app" target="_blank" rel="noreferrer">Uptime Status</a>
      <a class="btn" href="https://downloads.eddata.app/downloads.json" target="_blank" rel="noreferrer">DB Dumps (R2)</a>
      <a class="btn" href="/health">Health JSON</a>
      <a class="btn" href="/?format=text">Plain Text</a>
    </div>

    <div class="footer">
      <span>EDDataAPI • Open-Source Elite Dangerous Telemetry</span>
      <span><a href="https://github.com/EDDataAPI/eddata-collector" target="_blank" rel="noreferrer">GitHub Repository</a></span>
    </div>
  </div>
</body>
</html>`
}

module.exports = { renderStatusHtml }
