const { systemsDb } = require('../db')
const { insertOrReplaceInto } = require('../sql-helper')
const { getSystemSector } = require('../system-sectors')

const selectSystemByAddress = systemsDb.prepare(`
  SELECT * FROM systems WHERE systemAddress = @systemAddress
`)

module.exports = (payload) => {
  const message = payload?.message
  const systemAddress = message?.SystemAddress
  if (!systemAddress || !message?.SystemName) return

  // Ignore systems submitted to EDDN without XYZ positions
  const starPos = message.StarPos
  if (!Array.isArray(starPos) || starPos.length < 3) return
  if ((starPos[0] ?? 0) === 0 &&
      (starPos[1] ?? 0) === 0 &&
      (starPos[2] ?? 0) === 0 &&
      (message.SystemName !== 'Sol')) { return }

  const system = selectSystemByAddress.get({ systemAddress })

  if (!system) {
    insertOrReplaceInto(systemsDb, 'systems', {
      systemAddress,
      systemName: message.SystemName,
      systemX: starPos[0],
      systemY: starPos[1],
      systemZ: starPos[2],
      systemSector: getSystemSector(starPos[0], starPos[1], starPos[2]),
      updatedAt: new Date().toISOString()
    })
  }
}
