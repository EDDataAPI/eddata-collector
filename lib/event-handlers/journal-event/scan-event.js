const { locationsDb, systemsDb } = require('../../db')
const { normalizeRingClass, normalizeReserveLevel } = require('./mining-utils')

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

const selectSystemCoordsStmt = systemsDb.prepare(
  'SELECT systemX, systemY, systemZ FROM systems WHERE systemAddress = ? LIMIT 1'
)

const insertRingsTx = locationsDb.transaction((rows) => {
  for (const row of rows) {
    upsertRingStmt.run(row)
  }
})

module.exports = (payload) => {
  const msg = payload?.message
  if (!msg || !Array.isArray(msg.Rings) || msg.Rings.length === 0) return

  const systemAddress = Number.isFinite(msg.SystemAddress) ? msg.SystemAddress : null
  const systemName = typeof msg.StarSystem === 'string' && msg.StarSystem.trim() ? msg.StarSystem.trim() : null
  if (!systemName) return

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

  const reserveLevel = normalizeReserveLevel(msg.ReserveLevel)
  const bodyId = Number.isFinite(msg.BodyID) ? msg.BodyID : null
  const bodyName = typeof msg.BodyName === 'string' ? msg.BodyName.trim() : null
  const distanceToArrival = Number.isFinite(msg.DistanceFromArrivalLS) ? msg.DistanceFromArrivalLS : null
  const updatedAt = typeof msg.timestamp === 'string' ? msg.timestamp : new Date().toISOString()

  const rows = []
  for (const ring of msg.Rings) {
    if (!ring || typeof ring.Name !== 'string' || !ring.Name.trim()) continue
    const ringName = ring.Name.trim()
    // Skip asteroid belts (only store planetary rings)
    if (/Belt$/i.test(ringName)) continue

    rows.push({
      ringName,
      systemAddress,
      systemName,
      systemX,
      systemY,
      systemZ,
      bodyId,
      bodyName,
      ringClass: normalizeRingClass(ring.RingClass),
      reserveLevel,
      innerRad: Number.isFinite(ring.InnerRad) ? ring.InnerRad : null,
      outerRad: Number.isFinite(ring.OuterRad) ? ring.OuterRad : null,
      massMT: Number.isFinite(ring.MassMT) ? ring.MassMT : null,
      distanceToArrival,
      updatedAt
    })
  }

  if (rows.length > 0) {
    insertRingsTx(rows)
  }
}
