const fsPromises = require('fs/promises')
const { Registry, Counter, Gauge, collectDefaultMetrics } = require('@prometheus-io/client')
const {
  EDDATA_SYSTEMS_DB,
  EDDATA_LOCATIONS_DB,
  EDDATA_STATIONS_DB,
  EDDATA_TRADE_DB,
  EDDATA_DATABASE_STATS
} = require('./consts')

const register = new Registry()
collectDefaultMetrics({
  register,
  prefix: 'eddata_collector_'
})

const eddnMessagesTotal = new Counter({
  name: 'eddata_collector_eddn_messages_total',
  help: 'Total live EDDN messages processed by schema',
  labelNames: ['schema'],
  registers: [register]
})

const eddnErrorsTotal = new Counter({
  name: 'eddata_collector_eddn_errors_total',
  help: 'Total EDDN message processing errors',
  labelNames: ['type'],
  registers: [register]
})

const eddnConnectedGauge = new Gauge({
  name: 'eddata_collector_eddn_connected',
  help: '1 if connected to the EDDN ZeroMQ relay, 0 otherwise',
  registers: [register]
})

const eddnReconnectsTotal = new Counter({
  name: 'eddata_collector_eddn_reconnects_total',
  help: 'Total EDDN ZeroMQ reconnects triggered by watchdog',
  registers: [register]
})

const dbSizeBytesGauge = new Gauge({
  name: 'eddata_collector_db_size_bytes',
  help: 'SQLite database file size in bytes (including WAL if present)',
  labelNames: ['database'],
  registers: [register]
})

const databaseStatsGauge = new Gauge({
  name: 'eddata_collector_database_records',
  help: 'Latest EDData database entity counts from database-stats.json',
  labelNames: ['entity'],
  registers: [register]
})

function normalizeSchemaLabel (schema) {
  if (!schema || typeof schema !== 'string') return 'other'
  if (schema.includes('/commodity/')) return 'commodity'
  if (schema.includes('/journal/')) return 'journal'
  if (schema.includes('/fssdiscoveryscan/')) return 'fssdiscoveryscan'
  if (schema.includes('/fssbodysignals/')) return 'fssbodysignals'
  if (schema.includes('/navroute/')) return 'navroute'
  if (schema.includes('/approachsettlement/')) return 'approachsettlement'
  if (schema.includes('/shipyard/')) return 'shipyard'
  if (schema.includes('/outfitting/')) return 'outfitting'
  return 'other'
}

async function refreshFileMetrics () {
  const dbFiles = [
    ['systems.db', EDDATA_SYSTEMS_DB],
    ['locations.db', EDDATA_LOCATIONS_DB],
    ['stations.db', EDDATA_STATIONS_DB],
    ['trade.db', EDDATA_TRADE_DB]
  ]

  await Promise.all(dbFiles.map(async ([name, filePath]) => {
    if (!filePath) return
    let total = 0
    for (const candidate of [filePath, `${filePath}-wal`]) {
      try {
        const st = await fsPromises.stat(candidate)
        total += st.size
      } catch {}
    }
    dbSizeBytesGauge.set({ database: name }, total)
  }))

  try {
    const raw = await fsPromises.readFile(EDDATA_DATABASE_STATS, 'utf8')
    const stats = JSON.parse(raw)
    if (typeof stats.systems === 'number') databaseStatsGauge.set({ entity: 'systems' }, stats.systems)
    if (typeof stats.pointsOfInterest === 'number') databaseStatsGauge.set({ entity: 'points_of_interest' }, stats.pointsOfInterest)
    if (typeof stats.stations?.stations === 'number') databaseStatsGauge.set({ entity: 'stations' }, stats.stations.stations)
    if (typeof stats.stations?.carriers === 'number') databaseStatsGauge.set({ entity: 'fleet_carriers' }, stats.stations.carriers)
    if (typeof stats.trade?.markets === 'number') databaseStatsGauge.set({ entity: 'markets' }, stats.trade.markets)
    if (typeof stats.trade?.orders === 'number') databaseStatsGauge.set({ entity: 'trade_orders' }, stats.trade.orders)
    if (typeof stats.trade?.uniqueCommodities === 'number') databaseStatsGauge.set({ entity: 'commodities' }, stats.trade.uniqueCommodities)
  } catch {
    // Stats file not yet generated
  }
}

function isPrivateIpAddress (ip) {
  if (!ip || typeof ip !== 'string') return false
  const normalized = ip.replace(/^::ffff:/, '')
  if (normalized === '127.0.0.1' || normalized === '::1') return true
  if (normalized.startsWith('10.') || normalized.startsWith('192.168.')) return true
  if (/^172\.(1[6-9]|2\d|3[0-1])\./.test(normalized)) return true
  if (normalized.startsWith('fc') || normalized.startsWith('fd') || normalized.startsWith('fe80:')) return true
  return false
}

function isInternalMetricsRequest (ctx) {
  if (ctx.headers['x-forwarded-for'] || ctx.headers['x-real-ip']) return false
  return isPrivateIpAddress(ctx.socket?.remoteAddress)
}

module.exports = {
  register,
  eddnMessagesTotal,
  eddnErrorsTotal,
  eddnConnectedGauge,
  eddnReconnectsTotal,
  normalizeSchemaLabel,
  refreshFileMetrics,
  isInternalMetricsRequest
}
