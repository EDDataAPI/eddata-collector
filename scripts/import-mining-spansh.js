#!/usr/bin/env node
/**
 * Streaming Spansh Mining Seed Importer for EDData Collector
 * Streams Spansh galaxy_populated.json.gz (or a local .json.gz file) line-by-line
 * with minimal RAM footprint (<60 MB) and seeds `rings` and `ring_hotspots` in locations.db.
 *
 * Usage:
 *   node scripts/import-mining-spansh.js
 *   node scripts/import-mining-spansh.js https://downloads.spansh.co.uk/galaxy_populated.json.gz
 *   node scripts/import-mining-spansh.js /path/to/galaxy_populated.json.gz
 */
const fs = require('fs')
const zlib = require('zlib')
const readline = require('readline')
const { Readable } = require('stream')
const { locationsDb, closeAllDatabaseConnections } = require('../lib/db')
const {
  normalizeRingClass,
  normalizeReserveLevel,
  normalizeHotspotCommodity
} = require('../lib/event-handlers/journal-event/mining-utils')

const DEFAULT_SPANSH_URL = 'https://downloads.spansh.co.uk/galaxy_populated.json.gz'
const BATCH_SIZE = 2500

const upsertRingStmt = locationsDb.prepare(`
  INSERT INTO rings (
    ringName, systemAddress, systemName, systemX, systemY, systemZ,
    bodyId, bodyName, ringClass, reserveLevel, innerRad, outerRad, massMT,
    distanceToArrival, updatedAt
  ) VALUES (
    @ringName, @systemAddress, @systemName, @systemX, @systemY, @systemZ,
    @bodyId, @bodyName, @ringClass, @reserveLevel, @innerRad, @outerRad, @massMT,
    @distanceToArrival, @updatedAt
  )
  ON CONFLICT(ringName) DO UPDATE SET
    systemAddress = COALESCE(excluded.systemAddress, rings.systemAddress),
    systemName = COALESCE(excluded.systemName, rings.systemName),
    systemX = COALESCE(excluded.systemX, rings.systemX),
    systemY = COALESCE(excluded.systemY, rings.systemY),
    systemZ = COALESCE(excluded.systemZ, rings.systemZ),
    bodyId = COALESCE(excluded.bodyId, rings.bodyId),
    bodyName = COALESCE(excluded.bodyName, rings.bodyName),
    ringClass = COALESCE(excluded.ringClass, rings.ringClass),
    reserveLevel = COALESCE(excluded.reserveLevel, rings.reserveLevel),
    innerRad = COALESCE(excluded.innerRad, rings.innerRad),
    outerRad = COALESCE(excluded.outerRad, rings.outerRad),
    massMT = COALESCE(excluded.massMT, rings.massMT),
    distanceToArrival = COALESCE(excluded.distanceToArrival, rings.distanceToArrival),
    updatedAt = CASE
      WHEN rings.updatedAt IS NULL OR excluded.updatedAt >= rings.updatedAt THEN excluded.updatedAt
      ELSE rings.updatedAt
    END
`)

const upsertHotspotStmt = locationsDb.prepare(`
  INSERT INTO ring_hotspots (
    ringName, commodity, systemAddress, systemName, hotspotCount, updatedAt
  ) VALUES (
    @ringName, @commodity, @systemAddress, @systemName, @hotspotCount, @updatedAt
  )
  ON CONFLICT(ringName, commodity) DO UPDATE SET
    systemAddress = COALESCE(excluded.systemAddress, ring_hotspots.systemAddress),
    systemName = COALESCE(excluded.systemName, ring_hotspots.systemName),
    hotspotCount = CASE
      WHEN ring_hotspots.updatedAt IS NULL OR excluded.updatedAt >= ring_hotspots.updatedAt THEN excluded.hotspotCount
      ELSE ring_hotspots.hotspotCount
    END,
    updatedAt = CASE
      WHEN ring_hotspots.updatedAt IS NULL OR excluded.updatedAt >= ring_hotspots.updatedAt THEN excluded.updatedAt
      ELSE ring_hotspots.updatedAt
    END
`)

const flushBatch = locationsDb.transaction((ringRows, hotspotRows) => {
  for (const r of ringRows) upsertRingStmt.run(r)
  for (const h of hotspotRows) upsertHotspotStmt.run(h)
})

async function openInputStream (source) {
  if (/^https?:\/\//i.test(source)) {
    console.log(`Downloading stream from ${source}...`)
    const res = await fetch(source, {
      headers: { 'User-Agent': 'EDData-Collector-MiningSeed/1.6' }
    })
    if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${source}`)
    const nodeStream = Readable.fromWeb(res.body)
    return source.endsWith('.gz') ? nodeStream.pipe(zlib.createGunzip()) : nodeStream
  }

  console.log(`Reading local file ${source}...`)
  const fileStream = fs.createReadStream(source)
  return source.endsWith('.gz') ? fileStream.pipe(zlib.createGunzip()) : fileStream
}

async function run () {
  const source = process.argv[2] || DEFAULT_SPANSH_URL
  const startedAt = Date.now()
  const stream = await openInputStream(source)
  const rl = readline.createInterface({ input: stream, crlfDelay: Infinity })

  let systemsScanned = 0
  let totalRings = 0
  let totalHotspots = 0
  let ringBatch = []
  let hotspotBatch = []

  for await (const rawLine of rl) {
    const line = rawLine.trim().replace(/,$/, '')
    if (!line || line === '[' || line === ']') continue

    let sys
    try {
      sys = JSON.parse(line)
    } catch {
      continue
    }

    systemsScanned++
    if (!Array.isArray(sys.bodies) || sys.bodies.length === 0) continue

    const systemAddress = Number.isFinite(sys.id64) ? sys.id64 : null
    const systemName = typeof sys.name === 'string' ? sys.name.trim() : null
    if (!systemName) continue

    const coords = sys.coords || {}
    const systemX = Number.isFinite(coords.x) ? coords.x : null
    const systemY = Number.isFinite(coords.y) ? coords.y : null
    const systemZ = Number.isFinite(coords.z) ? coords.z : null
    const sysUpdatedAt = sys.date ? new Date(sys.date).toISOString() : new Date().toISOString()

    for (const body of sys.bodies) {
      if (!Array.isArray(body.rings) || body.rings.length === 0) continue
      const reserveLevel = normalizeReserveLevel(body.reserveLevel)
      const bodyId = Number.isFinite(body.bodyId) ? body.bodyId : null
      const bodyName = typeof body.name === 'string' ? body.name.trim() : null
      const distanceToArrival = Number.isFinite(body.distanceToArrival) ? body.distanceToArrival : null
      const bodyUpdatedAt = body.updateTime ? new Date(body.updateTime).toISOString() : sysUpdatedAt

      for (const ring of body.rings) {
        if (!ring || typeof ring.name !== 'string' || !ring.name.trim()) continue
        const ringName = ring.name.trim()
        if (/Belt$/i.test(ringName)) continue

        ringBatch.push({
          ringName,
          systemAddress,
          systemName,
          systemX,
          systemY,
          systemZ,
          bodyId,
          bodyName,
          ringClass: normalizeRingClass(ring.type),
          reserveLevel,
          innerRad: Number.isFinite(ring.innerRadius) ? ring.innerRadius : null,
          outerRad: Number.isFinite(ring.outerRadius) ? ring.outerRadius : null,
          massMT: Number.isFinite(ring.mass) ? ring.mass : null,
          distanceToArrival,
          updatedAt: bodyUpdatedAt
        })
        totalRings++

        const signals = ring.signals?.signals
        if (signals && typeof signals === 'object') {
          const sigUpdatedAt = ring.signals.updateTime
            ? new Date(ring.signals.updateTime).toISOString()
            : bodyUpdatedAt
          for (const [rawCommodity, count] of Object.entries(signals)) {
            const commodity = normalizeHotspotCommodity(rawCommodity)
            if (!commodity) continue
            const hotspotCount = Number.isFinite(count) && count > 0 ? Math.floor(count) : 1
            hotspotBatch.push({
              ringName,
              commodity,
              systemAddress,
              systemName,
              hotspotCount,
              updatedAt: sigUpdatedAt
            })
            totalHotspots++
          }
        }
      }
    }

    if (ringBatch.length >= BATCH_SIZE || hotspotBatch.length >= BATCH_SIZE) {
      flushBatch(ringBatch, hotspotBatch)
      ringBatch = []
      hotspotBatch = []
      if (systemsScanned % 5000 === 0) {
        console.log(`Scanned ${systemsScanned.toLocaleString()} systems → ${totalRings.toLocaleString()} rings, ${totalHotspots.toLocaleString()} hotspots...`)
      }
    }
  }

  if (ringBatch.length > 0 || hotspotBatch.length > 0) {
    flushBatch(ringBatch, hotspotBatch)
  }

  const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(1)
  console.log(`Done in ${elapsedSec}s: scanned ${systemsScanned.toLocaleString()} systems → imported ${totalRings.toLocaleString()} rings and ${totalHotspots.toLocaleString()} hotspots.`)
  closeAllDatabaseConnections()
}

run().catch(err => {
  console.error('Mining Spansh import failed:', err)
  closeAllDatabaseConnections()
  process.exit(1)
})
