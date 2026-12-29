const { locationsDb, systemsDb } = require('../../db')
const { isRingBodyName, normalizeHotspotCommodity } = require('./mining-utils')

const ensureRingStubStmt = locationsDb.prepare(`
  INSERT OR IGNORE INTO rings (
    ringName, systemAddress, systemName, systemX, systemY, systemZ,
    bodyId, bodyName, updatedAt
  ) VALUES (
    @ringName, @systemAddress, @systemName, @systemX, @systemY, @systemZ,
    @bodyId, @bodyName, @updatedAt
  )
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

const selectSystemCoordsStmt = systemsDb.prepare(
  'SELECT systemX, systemY, systemZ FROM systems WHERE systemAddress = ? LIMIT 1'
)

const saveHotspotsTx = locationsDb.transaction((ringStub, hotspots) => {
  ensureRingStubStmt.run(ringStub)
  for (const h of hotspots) {
    upsertHotspotStmt.run(h)
  }
})

module.exports = (payload) => {
  const msg = payload?.message
  if (!msg || !Array.isArray(msg.Signals) || msg.Signals.length === 0) return

  const bodyName = typeof msg.BodyName === 'string' ? msg.BodyName.trim() : ''
  if (!isRingBodyName(bodyName)) return

  const systemAddress = Number.isFinite(msg.SystemAddress) ? msg.SystemAddress : null
  const systemName = typeof msg.StarSystem === 'string' && msg.StarSystem.trim() ? msg.StarSystem.trim() : null
  if (!systemName) return

  const updatedAt = typeof msg.timestamp === 'string' ? msg.timestamp : new Date().toISOString()

  const hotspots = []
  for (const sig of msg.Signals) {
    if (!sig || typeof sig.Type !== 'string') continue
    const commodity = normalizeHotspotCommodity(sig.Type)
    if (!commodity) continue
    const count = Number.isFinite(sig.Count) && sig.Count > 0 ? Math.floor(sig.Count) : 1
    hotspots.push({
      ringName: bodyName,
      commodity,
      systemAddress,
      systemName,
      hotspotCount: count,
      updatedAt
    })
  }

  if (hotspots.length === 0) return

  let systemX = null
  let systemY = null
  let systemZ = null
  if (Array.isArray(msg.StarPos) && msg.StarPos.length === 3) {
    systemX = Number(msg.StarPos[0])
    systemY = Number(msg.StarPos[1])
    systemZ = Number(msg.StarPos[2])
  } else if (systemAddress !== null) {
    const sys = selectSystemCoordsStmt.get(systemAddress)
    if (sys) {
      systemX = sys.systemX
      systemY = sys.systemY
      systemZ = sys.systemZ
    }
  }

  const parentBodyName = bodyName.replace(/\s+[A-Z]\s+Ring$/i, '').trim()
  saveHotspotsTx({
    ringName: bodyName,
    systemAddress,
    systemName,
    systemX,
    systemY,
    systemZ,
    bodyId: Number.isFinite(msg.BodyID) ? msg.BodyID : null,
    bodyName: parentBodyName || bodyName,
    updatedAt
  }, hotspots)
}
