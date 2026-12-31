const Package = require('./package.json')
const logger = require('./lib/logger')

logger.info(`EDData Collector v${Package.version} starting`)

// Initialize default value for env vars before other imports
logger.info('Configuring environment …')
const {
  EDDN_SERVER,
  EDDN_IDLE_TIMEOUT_MS,
  EDDATA_ALLOWED_ORIGINS,
  EDDATA_ADMIN_TOKEN,
  EDDATA_BACKUP_LOG,
  EDDATA_DATABASE_STATS,
  EDDATA_COLLECTOR_LOCAL_PORT,
  EDDATA_COLLECTOR_DEFAULT_CACHE_CONTROL,
  EDDATA_DATA_DIR,
  EDDATA_CACHE_DIR,
  EDDATA_BACKUP_DIR,
  EDDATA_DOWNLOADS_DIR,
  MAINTENANCE_DAY_OF_WEEK,
  MAINTENANCE_WINDOW_START_HOUR,
  MAINTENANCE_WINDOW_END_HOUR,
  R2_DAILY_BACKUP
} = require('./lib/consts')
const { isR2Configured } = require('./lib/r2-upload')

// In development this can be used to capture real-world payload examples
const SAVE_PAYLOAD_EXAMPLES = false
const PAYLOAD_EXAMPLES_DIR = './tests/payload-examples'

console.log('Loading dependencies …')
const { spawn } = require('child_process')
const crypto = require('crypto')
const path = require('path')
const process = require('process')
const fs = require('fs')
const zmq = require('zeromq')
const zlib = require('zlib')
const cron = require('node-cron')
const Koa = require('koa')
const KoaRouter = require('@koa/router')
const cors = require('@koa/cors')
const helmet = require('koa-helmet')
const { LRUCache } = require('lru-cache')
const { RateLimiterMemory } = require('rate-limiter-flexible')

console.log('Ensuring required directories exist …')
const requiredDirectories = [EDDATA_DATA_DIR, EDDATA_CACHE_DIR, EDDATA_BACKUP_DIR, EDDATA_DOWNLOADS_DIR]
for (const dir of requiredDirectories) {
  if (!fs.existsSync(dir)) {
    try {
      fs.mkdirSync(dir, { recursive: true })
      console.log(`Created directory: ${dir}`)
    } catch (error) {
      console.error(`Failed to create directory ${dir}:`, error.message)
    }
  }
}

console.log('Connecting to databases …')
require('./lib/db')

console.log('Loading libraries …')
const startupMaintenance = require('./scripts/startup-maintenance')
const commodityEvent = require('./lib/event-handlers/commodity-event')
const discoveryScanEvent = require('./lib/event-handlers/discovery-scan-event')
const navRouteEvent = require('./lib/event-handlers/navroute-event')
const approachSettlementEvent = require('./lib/event-handlers/approach-settlement-event')
const journalEvent = require('./lib/event-handlers/journal-event')
const saaSignalsEvent = require('./lib/event-handlers/journal-event/saa-signals-event')
const shipyardEvent = require('./lib/event-handlers/shipyard-event')
const outfittingEvent = require('./lib/event-handlers/outfitting-event')
const { closeAllDatabaseConnections } = require('./lib/db')
const metrics = require('./lib/metrics')
const { renderStatusHtml } = require('./lib/status-page')

const startTime = performance.now()
const messageCache = new LRUCache({
  max: 50000,
  ttl: 1000 * 60 * 10 // 10 minutes
})
const MESSAGE_BUFFER_DRAIN_BATCH = 50
let messageCount = 0

// Maintenance & task status tracking
let maintenanceRunning = false
let maintenanceStartTime = null
let statsRunning = false
let backupRunning = false

// Standard rate limiters via rate-limiter-flexible
const globalRateLimiter = new RateLimiterMemory({ points: 60, duration: 60 })
const refreshStatsRateLimiter = new RateLimiterMemory({ points: 1, duration: 60 })
const backupNowRateLimiter = new RateLimiterMemory({ points: 1, duration: 300 })

// EDDN connection tracking
let eddnConnected = false
let lastEddnMessageAt = null
let eddnReconnectCount = 0

// Lifecycle references for graceful shutdown
let httpServer = null
let zmqSocket = null
let eddnWatchdogInterval = null
const scheduledTasks = []
let shuttingDown = false

function performanceMark (name) {
  performance.mark(name)
}

function getPerformanceDuration (startMark) {
  try {
    const endMark = `${startMark}-end`
    performance.mark(endMark)
    performance.measure(`${startMark}-duration`, startMark, endMark)
    const measure = performance.getEntriesByName(`${startMark}-duration`)[0]
    return measure ? measure.duration : 0
  } catch (e) {
    return Date.now() - startTime
  }
}

function getMemoryInfo () {
  const usage = process.memoryUsage()
  return {
    heapUsed: Math.round(usage.heapUsed / 1024 / 1024),
    heapTotal: Math.round(usage.heapTotal / 1024 / 1024)
  }
}

function isAuthorizedAdmin (ctx) {
  if (!EDDATA_ADMIN_TOKEN) return false

  const authHeader = ctx.get('Authorization')
  const bearerToken = authHeader && authHeader.startsWith('Bearer ')
    ? authHeader.slice(7).trim()
    : ''
  const headerToken = ctx.get('X-Admin-Token') || ''
  const provided = bearerToken || headerToken

  if (!provided) return false

  const expectedBuf = Buffer.from(EDDATA_ADMIN_TOKEN, 'utf8')
  const providedBuf = Buffer.from(provided, 'utf8')
  if (expectedBuf.length !== providedBuf.length) return false

  return crypto.timingSafeEqual(expectedBuf, providedBuf)
}

function runNodeScript (relativeScriptPath, args = []) {
  return new Promise((resolve, reject) => {
    const scriptPath = path.join(__dirname, relativeScriptPath)
    const child = spawn(process.execPath, [scriptPath, ...args], {
      stdio: 'inherit',
      shell: false
    })
    child.on('error', reject)
    child.on('close', (code) => {
      if (code === 0) {
        resolve()
      } else {
        reject(new Error(`node ${relativeScriptPath} ${args.join(' ')} exited with code ${code}`.trim()))
      }
    })
  })
}

async function runCollectorTask (taskName) {
  switch (taskName) {
    case 'stats':
      await runNodeScript('scripts/stats/database-stats.js')
      await runNodeScript('scripts/stats/commodity-stats.js')
      await runNodeScript('scripts/stats/galnet-news.js')
      return
    case 'stats:commodity':
      return runNodeScript('scripts/stats/commodity-stats.js')
    case 'maintenance:daily':
      return runNodeScript('scripts/maintenance.js', ['--mode=daily'])
    case 'maintenance:weekly':
      return runNodeScript('scripts/maintenance.js', ['--mode=weekly'])
    case 'backup':
      return runNodeScript('scripts/backup.js')
    case 'backup:compress':
      return runNodeScript('scripts/backup-compress.js')
    case 'backup:upload':
      return runNodeScript('scripts/backup-upload.js')
    default:
      throw new Error(`Unknown collector task: ${taskName}`)
  }
}

function triggerStatsGeneration (source = 'scheduled') {
  if (statsRunning) {
    console.log(`Skipping ${source} stats generation: already running`)
    return false
  }

  statsRunning = true
  logger.info(`Starting ${source} stats generation...`)

  runCollectorTask('stats')
    .then(() => {
      console.log(`${source} stats generation completed successfully`)
    })
    .catch((error) => {
      console.error(`${source} stats generation failed:`, error.message)
    })
    .finally(() => {
      statsRunning = false
    })

  return true
}

function triggerBackupAndUpload (source = 'scheduled') {
  if (backupRunning || maintenanceRunning) {
    console.log(`Skipping ${source} backup: another backup or maintenance task is already running`)
    return false
  }

  backupRunning = true
  logger.info(`Starting ${source} backup, compression & R2 upload...`)
  enableDatabaseWriteLock()

  runCollectorTask('backup')
    .then(() => {
      disableDatabaseWriteLock()
      return runCollectorTask('backup:compress')
    })
    .then(() => {
      console.log(`${source} backup & R2 sync completed successfully`)
    })
    .catch((error) => {
      console.error(`${source} backup & R2 sync failed:`, error.message)
    })
    .finally(() => {
      disableDatabaseWriteLock()
      backupRunning = false
    })

  return true
}

// Mark application start
performanceMark('app-start')

// When this is set don't write events to the database
let databaseWriteLocked = false
function enableDatabaseWriteLock () { databaseWriteLocked = true }
function disableDatabaseWriteLock () { databaseWriteLocked = false }

// Ensure payload example dir (and journal examples sub dir) exists
if (SAVE_PAYLOAD_EXAMPLES === true &&
    !fs.existsSync(`${PAYLOAD_EXAMPLES_DIR}/journal_1`)) {
  fs.mkdirSync(`${PAYLOAD_EXAMPLES_DIR}/journal_1`, { recursive: true })
}

;(async () => {
  // Start web service
  console.log('Starting web service')
  const app = new Koa()
  const router = new KoaRouter()

  // Security headers via koa-helmet & default cache headers
  app.use(helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"]
      }
    }
  }))
  app.use((ctx, next) => {
    ctx.set('Cache-Control', EDDATA_COLLECTOR_DEFAULT_CACHE_CONTROL)
    ctx.set('EDData-Collector-Version', `${Package.version}`)
    return next()
  })

  // Global IP rate limiting via rate-limiter-flexible (skip /health and /metrics)
  app.use(async (ctx, next) => {
    if (ctx.path !== '/health' && ctx.path !== '/metrics') {
      try {
        await globalRateLimiter.consume(ctx.ip)
      } catch (rateLimitErr) {
        ctx.set('Retry-After', String(Math.ceil((rateLimitErr.msBeforeNext || 1000) / 1000)))
        ctx.status = 429
        ctx.body = { status: 'rate_limited', message: 'Too many requests' }
        return
      }
    }
    await next()
  })

  // CORS middleware via @koa/cors (allow configured origins, default: https://eddata.app)
  app.use(cors({
    origin: (ctx) => {
      const origin = ctx.get('Origin')
      if (!origin) return ''
      if (EDDATA_ALLOWED_ORIGINS.includes('*') || EDDATA_ALLOWED_ORIGINS.includes(origin)) {
        return origin
      }
      return ''
    },
    allowMethods: ['GET', 'POST', 'OPTIONS'],
    allowHeaders: ['Content-Type', 'Authorization', 'X-Admin-Token']
  }))

  // API Routes (HTML HUD status page for browsers, plain text for curl/scripts or ?format=text)
  router.get('/', (ctx) => {
    const wantsHtml = ctx.get('Accept').includes('text/html') && ctx.query.format !== 'text'
    if (!wantsHtml) {
      ctx.type = 'text/plain; charset=utf-8'
      ctx.body = printStats()
      return
    }
    let stats = null
    try {
      if (fs.existsSync(EDDATA_DATABASE_STATS)) {
        stats = JSON.parse(fs.readFileSync(EDDATA_DATABASE_STATS, 'utf8'))
      }
    } catch {}
    ctx.set('Cache-Control', 'no-store')
    ctx.type = 'text/html; charset=utf-8'
    ctx.body = renderStatusHtml({
      version: Package.version,
      stats,
      uptimeSec: Math.round((performance.now() - startTime) / 1000),
      memoryInfo: getMemoryInfo(),
      cacheSize: messageCache.size,
      messageCount,
      eddnConnected,
      lastEddnMessageAt,
      eddnReconnectCount,
      nodeVersion: process.version
    })
  })

  // Internal-only Prometheus metrics endpoint
  router.get('/metrics', async (ctx) => {
    if (!metrics.isInternalMetricsRequest(ctx)) {
      ctx.status = 403
      ctx.body = { error: 'Forbidden' }
      return
    }
    metrics.eddnConnectedGauge.set(eddnConnected ? 1 : 0)
    await metrics.refreshFileMetrics()
    ctx.set('Cache-Control', 'no-store')
    ctx.type = metrics.register.contentType
    ctx.body = await metrics.register.metrics()
  })

  // Trigger stats regeneration manually (protected by EDDATA_ADMIN_TOKEN + in-flight lock + rate-limiter-flexible)
  router.post('/refresh-stats', async (ctx) => {
    ctx.set('Cache-Control', 'no-store')

    if (!EDDATA_ADMIN_TOKEN) {
      ctx.status = 503
      ctx.body = {
        status: 'disabled',
        message: 'Manual stats refresh is disabled because EDDATA_ADMIN_TOKEN is not configured'
      }
      return
    }

    if (!isAuthorizedAdmin(ctx)) {
      ctx.status = 401
      ctx.body = {
        status: 'unauthorized',
        message: 'Valid admin token required'
      }
      return
    }

    if (statsRunning) {
      ctx.status = 409
      ctx.body = {
        status: 'already_running',
        message: 'Stats generation is already in progress'
      }
      return
    }

    try {
      await refreshStatsRateLimiter.consume('refresh-stats')
    } catch (rateLimitErr) {
      const retryAfterSeconds = Math.ceil((rateLimitErr.msBeforeNext || 60000) / 1000)
      ctx.set('Retry-After', String(retryAfterSeconds))
      ctx.status = 429
      ctx.body = {
        status: 'rate_limited',
        message: `Please wait ${retryAfterSeconds}s before triggering another stats refresh`
      }
      return
    }

    triggerStatsGeneration('manual')

    ctx.status = 202
    ctx.body = {
      status: 'started',
      message: 'Stats generation has been triggered',
      timestamp: new Date().toISOString()
    }
  })

  // Trigger full backup + gzip + R2 upload manually (protected by EDDATA_ADMIN_TOKEN)
  router.post('/backup-now', async (ctx) => {
    ctx.set('Cache-Control', 'no-store')

    if (!EDDATA_ADMIN_TOKEN) {
      ctx.status = 503
      ctx.body = {
        status: 'disabled',
        message: 'Manual backup is disabled because EDDATA_ADMIN_TOKEN is not configured'
      }
      return
    }

    if (!isAuthorizedAdmin(ctx)) {
      ctx.status = 401
      ctx.body = {
        status: 'unauthorized',
        message: 'Valid admin token required'
      }
      return
    }

    if (backupRunning || maintenanceRunning) {
      ctx.status = 409
      ctx.body = {
        status: 'already_running',
        message: 'Backup or maintenance is already in progress'
      }
      return
    }

    try {
      await backupNowRateLimiter.consume('backup-now')
    } catch (rateLimitErr) {
      const retryAfterSeconds = Math.ceil((rateLimitErr.msBeforeNext || 300000) / 1000)
      ctx.set('Retry-After', String(retryAfterSeconds))
      ctx.status = 429
      ctx.body = {
        status: 'rate_limited',
        message: `Please wait ${retryAfterSeconds}s before triggering another backup`
      }
      return
    }

    triggerBackupAndUpload('manual')

    ctx.status = 202
    ctx.body = {
      status: 'started',
      r2Enabled: isR2Configured(),
      message: 'Backup, compression, and R2 upload triggered',
      timestamp: new Date().toISOString()
    }
  })

  // Health check endpoint for load balancers
  router.get('/health', (ctx) => {
    ctx.set('Cache-Control', 'no-store')
    const healthStatus = {
      status: 'healthy',
      timestamp: new Date().toISOString(),
      version: Package.version,
      uptime: Math.round((performance.now() - startTime) / 1000),
      eddn: {
        connected: eddnConnected,
        lastMessageAt: lastEddnMessageAt ? new Date(lastEddnMessageAt).toISOString() : null,
        reconnects: eddnReconnectCount
      },
      statsRunning,
      backupRunning,
      r2Enabled: isR2Configured()
    }

    if (maintenanceRunning) {
      healthStatus.maintenance = {
        running: true,
        duration: maintenanceStartTime ? Math.round((Date.now() - maintenanceStartTime) / 1000) : 0
      }
    }

    ctx.body = healthStatus
  })

  app.use(router.routes())
  app.use(router.allowedMethods())

  httpServer = app.listen(EDDATA_COLLECTOR_LOCAL_PORT)
  console.log(`Web service online on port ${EDDATA_COLLECTOR_LOCAL_PORT}`)

  console.log(`Connecting to EDDN ${EDDN_SERVER}…`)
  zmqSocket = new zmq.Subscriber({
    tcpKeepalive: 1,
    tcpKeepaliveIdle: 60,
    tcpKeepaliveInterval: 15,
    tcpKeepaliveCount: 4
  })
  zmqSocket.connect(EDDN_SERVER)
  zmqSocket.subscribe('')
  eddnConnected = true
  lastEddnMessageAt = Date.now()
  console.log('Connected to EDDN')

  // Watchdog: reconnect EDDN socket if no messages arrive for EDDN_IDLE_TIMEOUT_MS
  eddnWatchdogInterval = setInterval(() => {
    if (shuttingDown || !zmqSocket) return
    const idleMs = Date.now() - (lastEddnMessageAt || 0)
    if (idleMs > EDDN_IDLE_TIMEOUT_MS) {
      console.warn(`EDDN idle for ${Math.round(idleMs / 1000)}s — reconnecting to ${EDDN_SERVER}...`)
      try {
        zmqSocket.disconnect(EDDN_SERVER)
        zmqSocket.connect(EDDN_SERVER)
        eddnReconnectCount++
        lastEddnMessageAt = Date.now()
      } catch (error) {
        console.error('EDDN reconnect failed:', error.message)
      }
    }
  }, 60 * 1000)
  eddnWatchdogInterval.unref()

  // Run startup maintenance asynchronously in the background (non-blocking)
  console.log('Starting background maintenance tasks (non-blocking)...')
  maintenanceRunning = true
  maintenanceStartTime = Date.now()

  startupMaintenance()
    .then(() => {
      maintenanceRunning = false
      maintenanceStartTime = null
      console.log('Background maintenance completed')
    })
    .catch(err => {
      maintenanceRunning = false
      maintenanceStartTime = null
      console.error('Startup maintenance error:', err)
    })

  // If a backup log does not exist, create a new backup immediately
  if (!fs.existsSync(EDDATA_BACKUP_LOG)) {
    console.log('No backup log found, creating backup now')
    triggerBackupAndUpload('initial')
  } else {
    console.log('Confirmed existing backup log found')
  }

  // Daily gentle batched cleanup & incremental vacuum (03:30 UTC, zero downtime in WAL mode)
  scheduledTasks.push(cron.schedule('30 3 * * *', async () => {
    if (maintenanceRunning) {
      console.log('Skipping daily maintenance: maintenance already running')
      return
    }
    maintenanceRunning = true
    maintenanceStartTime = Date.now()
    try {
      await runCollectorTask('maintenance:daily')
    } catch (error) {
      console.error('Scheduled daily maintenance failed:', error.message)
    } finally {
      maintenanceRunning = false
      maintenanceStartTime = null
    }
  }))

  // Optional daily backup + Cloudflare R2 upload (04:00 UTC, right after daily maintenance)
  if (R2_DAILY_BACKUP) {
    scheduledTasks.push(cron.schedule('0 4 * * *', () => {
      triggerBackupAndUpload('daily')
    }))
    console.log('Daily backup & R2 upload scheduled at 04:00 UTC (R2_DAILY_BACKUP=true)')
  }

  // Weekly maintenance window (aligned with Elite Dangerous Thursday 07:00-09:00 UTC maintenance)
  scheduledTasks.push(cron.schedule(`0 0 ${MAINTENANCE_WINDOW_START_HOUR} * * ${MAINTENANCE_DAY_OF_WEEK}`, async () => {
    if (maintenanceRunning) {
      console.log('Skipping weekly maintenance: maintenance already running')
      return
    }
    maintenanceRunning = true
    maintenanceStartTime = Date.now()
    enableDatabaseWriteLock()

    try {
      await runCollectorTask('maintenance:weekly')
    } catch (error) {
      console.error('Scheduled weekly maintenance failed:', error.message)
    }

    try {
      await runCollectorTask('backup')
    } catch (error) {
      console.error('Scheduled backup failed:', error.message)
    } finally {
      disableDatabaseWriteLock()
      maintenanceRunning = false
      maintenanceStartTime = null
    }

    runCollectorTask('backup:compress')
      .catch(error => console.error('Scheduled backup:compress failed:', error.message))
  }))

  scheduledTasks.push(cron.schedule(`0 15 ${MAINTENANCE_WINDOW_END_HOUR} * * ${MAINTENANCE_DAY_OF_WEEK}`, () => {
    runCollectorTask('stats:commodity')
      .catch(error => console.error('Post-maintenance stats:commodity failed:', error.message))
  }))

  // Generate stats hourly (reuses snapshots if still fresh)
  scheduledTasks.push(cron.schedule('0 * * * *', () => {
    triggerStatsGeneration('hourly')
  }))

  console.log(printStats())
  console.log('EDData Collector ready!')

  performanceMark('message-processing-start')

  // Dead letter queue for buffering messages during DB locks
  const messageBuffer = []
  const MESSAGE_BUFFER_MAX_SIZE = 10000
  let processingBuffer = false

  function processMessageData (message) {
    const controller = new AbortController()
    const timeoutId = setTimeout(() => controller.abort(), 5000)

    zlib.inflate(message, (error, chunk) => {
      clearTimeout(timeoutId)
      if (error) {
        metrics.eddnErrorsTotal.inc({ type: 'inflate' })
        return console.error('zlib inflate error:', error.message)
      }
      if (controller.signal.aborted) return

      let payload
      try {
        payload = JSON.parse(chunk.toString('utf8'))
      } catch (parseError) {
        metrics.eddnErrorsTotal.inc({ type: 'json_parse' })
        console.error('Failed to parse EDDN JSON payload:', parseError.message)
        return
      }

      const schema = payload?.$schemaRef ?? 'SCHEMA_UNDEFINED'

      // Ignore messages that are not from the live version of the game
      const gameMajorVersion = Number(payload?.header?.gameversion?.split('.')?.[0] ?? 0)
      if (gameMajorVersion < 4 && !payload?.header?.gameversion?.startsWith('CAPI-Live-')) { return }

      // Deduplicate via LRUCache using Node.js 26 one-shot crypto.hash fast path
      const cacheKey = crypto.hash('sha1', chunk, 'hex')
      if (messageCache.has(cacheKey)) {
        return
      }
      messageCache.set(cacheKey, true)

      messageCount++
      if (messageCount % 1000 === 0) {
        const duration = getPerformanceDuration('message-processing-start')
        console.log(`Processed ${messageCount} messages in ${Math.round(duration)}ms (avg: ${Math.round(duration / 1000)}ms/msg)`)

        performance.clearMarks('message-processing-start')
        performance.clearMarks('message-processing-start-end')
        performance.clearMeasures('message-processing-start-duration')
        performanceMark('message-processing-start')
      }

      if (SAVE_PAYLOAD_EXAMPLES) {
        if (schema === 'https://eddn.edcd.io/schemas/journal/1' && payload?.message?.event) {
          const eventFile = `${PAYLOAD_EXAMPLES_DIR}/journal_1/${payload.message.event.toLowerCase()}.json`
          if (!fs.existsSync(eventFile)) {
            fs.writeFileSync(eventFile, JSON.stringify(payload, null, 2))
          }
        } else {
          const schemaFileName = schema.replace('https://eddn.edcd.io/schemas/', '').replaceAll('/', '_')
          const targetFile = `${PAYLOAD_EXAMPLES_DIR}/${schemaFileName}.json`
          if (!fs.existsSync(targetFile)) {
            fs.writeFileSync(targetFile, JSON.stringify(payload, null, 2))
          }
        }
      }

      try {
        metrics.eddnMessagesTotal.inc({ schema: metrics.normalizeSchemaLabel(schema) })
        switch (schema) {
          case 'https://eddn.edcd.io/schemas/commodity/3':
            commodityEvent(payload)
            break
          case 'https://eddn.edcd.io/schemas/fssdiscoveryscan/1':
            discoveryScanEvent(payload)
            break
          case 'https://eddn.edcd.io/schemas/navroute/1':
            navRouteEvent(payload)
            break
          case 'https://eddn.edcd.io/schemas/approachsettlement/1':
            approachSettlementEvent(payload)
            break
          case 'https://eddn.edcd.io/schemas/journal/1':
            journalEvent(payload)
            break
          case 'https://eddn.edcd.io/schemas/fssbodysignals/1':
            saaSignalsEvent(payload)
            break
          case 'https://eddn.edcd.io/schemas/shipyard/2':
            shipyardEvent(payload)
            break
          case 'https://eddn.edcd.io/schemas/outfitting/2':
            outfittingEvent(payload)
            break
        }
      } catch (handlerError) {
        metrics.eddnErrorsTotal.inc({ type: 'handler' })
        console.error(`Error handling ${schema}:`, handlerError.message)
      }
    })
  }

  async function drainMessageBuffer () {
    if (processingBuffer || messageBuffer.length === 0) return
    processingBuffer = true
    console.log(`Processing ${messageBuffer.length} buffered messages in batches of ${MESSAGE_BUFFER_DRAIN_BATCH}...`)

    try {
      while (messageBuffer.length > 0) {
        if (databaseWriteLocked || shuttingDown) break
        const batch = messageBuffer.splice(0, MESSAGE_BUFFER_DRAIN_BATCH)
        for (const bufferedMessage of batch) {
          try {
            processMessageData(bufferedMessage)
          } catch (error) {
            console.error('Error processing buffered message:', error.message)
          }
        }
        await new Promise(resolve => setImmediate(resolve))
      }
    } finally {
      processingBuffer = false
      console.log(`Buffered messages drain finished (${messageBuffer.length} remaining)`)
    }
  }

  ;(async () => {
    try {
      for await (const [message] of zmqSocket) {
        if (shuttingDown) break
        lastEddnMessageAt = Date.now()

        if (databaseWriteLocked === true) {
          if (messageBuffer.length < MESSAGE_BUFFER_MAX_SIZE) {
            messageBuffer.push(message)
          }
          if (messageBuffer.length % 100 === 0 && messageBuffer.length > 0) {
            console.log(`Buffered ${messageBuffer.length} messages during DB lock`)
          }
          await new Promise(setImmediate)
          continue
        }

        if (messageBuffer.length > 0 && !processingBuffer) {
          await drainMessageBuffer()
        }

        try {
          processMessageData(message)
        } catch (error) {
          console.error('Message processing error:', error.message)
        }
      }
    } catch (error) {
      if (!shuttingDown) {
        eddnConnected = false
        console.error('EDDN socket loop error:', error.message)
      }
    }
  })()
})()

function gracefulShutdown (signal) {
  if (shuttingDown) return
  shuttingDown = true
  eddnConnected = false
  console.log(`EDData Collector received ${signal} signal — shutting down gracefully`)

  if (eddnWatchdogInterval) clearInterval(eddnWatchdogInterval)

  for (const task of scheduledTasks) {
    try { task.stop() } catch {}
  }

  if (zmqSocket) {
    try { zmqSocket.close() } catch {}
  }

  const finalize = () => {
    closeAllDatabaseConnections()
    process.exit(0)
  }

  if (httpServer) {
    httpServer.close(finalize)
    setTimeout(finalize, 5000).unref()
  } else {
    finalize()
  }
}

process.on('SIGTERM', () => gracefulShutdown('SIGTERM'))
process.on('SIGINT', () => gracefulShutdown('SIGINT'))
process.on('uncaughtException', (e) => console.error('Uncaught exception:', e))
process.on('unhandledRejection', (reason) => console.error('Unhandled rejection:', reason))

function printStats () {
  let stats = null

  try {
    if (fs.existsSync(EDDATA_DATABASE_STATS)) {
      stats = JSON.parse(fs.readFileSync(EDDATA_DATABASE_STATS))
    }
  } catch (error) {
    console.log('Warning: Could not read database stats:', error.message)
  }

  const memoryInfo = getMemoryInfo()
  const uptime = Math.round((performance.now() - startTime) / 1000)

  try {
    return `EDData Collector v${Package.version} Online\n` +
      '--------------------------\n' +
      ((stats)
        ? 'Locations:\n' +
          `* Star systems: ${stats.systems.toLocaleString()}\n` +
          `* Points of interest: ${stats.pointsOfInterest.toLocaleString()}\n` +
          'Stations:\n' +
          `* Stations: ${stats.stations.stations.toLocaleString()}\n` +
          `* Fleet Carriers: ${stats.stations.carriers.toLocaleString()}\n` +
          `* Station updates in last 24 hours: ${stats.stations.updatedInLast24Hours.toLocaleString()}\n` +
          'Trade:\n' +
          `* Markets: ${stats.trade.markets.toLocaleString()}\n` +
          `* Trade orders: ${stats.trade.orders.toLocaleString()}\n` +
          `* Trade updates in last 24 hours: ${stats.trade.updatedInLast24Hours.toLocaleString()}\n` +
          `* Unique commodities: ${stats.trade.uniqueCommodities.toLocaleString()}\n` +
          `Stats last updated: ${stats.timestamp}\n`
        : 'Stats not generated yet\n') +
      '\nRuntime Performance:\n' +
      `* Runtime: ${uptime}s\n` +
      `* Memory Usage: ${memoryInfo.heapUsed}MB / ${memoryInfo.heapTotal}MB\n` +
      `* Cache Size: ${messageCache.size} items\n` +
      `* Messages Processed: ${messageCount}\n` +
      `* Node.js: ${process.version}`
  } catch (e) {
    console.error('Error rendering stats:', e.message, e.stack)
    return `Error: Could not load stats - ${e.message}`
  }
}
