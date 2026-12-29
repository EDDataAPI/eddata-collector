const { systemsDb } = require('../db')
const { insertOrReplaceInto } = require('../sql-helper')
const { getSystemSector } = require('../system-sectors')

const selectSystemByAddress = systemsDb.prepare(`
  SELECT * FROM systems WHERE systemAddress = @systemAddress
`)

const upsertRouteSystems = systemsDb.transaction((route) => {
  const updatedAt = new Date().toISOString()
  for (const system of route) {
    const starPos = system?.StarPos
    const systemAddress = system?.SystemAddress
    const systemName = system?.StarSystem

    if (!systemAddress || !systemName || !Array.isArray(starPos) || starPos.length < 3) continue

    // Ignore systems submitted without valid positions.
    // This should never happen.
    if ((starPos[0] ?? 0) === 0 &&
        (starPos[1] ?? 0) === 0 &&
        (starPos[2] ?? 0) === 0 &&
        (systemName !== 'Sol')) { continue }

    if (!selectSystemByAddress.get({ systemAddress })) {
      insertOrReplaceInto(systemsDb, 'systems', {
        systemAddress,
        systemName,
        systemX: starPos[0],
        systemY: starPos[1],
        systemZ: starPos[2],
        systemSector: getSystemSector(starPos[0], starPos[1], starPos[2]),
        updatedAt
      })
    }
  }
})

module.exports = (payload) => {
  const route = payload?.message?.Route
  if (!Array.isArray(route) || route.length === 0) return

  upsertRouteSystems(route)
}
