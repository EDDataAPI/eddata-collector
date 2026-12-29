const { systemsDb } = require('../../db')
const { insertOrReplaceInto, update } = require('../../sql-helper')
const { getSystemSector } = require('../../system-sectors')

const selectSystemByAddress = systemsDb.prepare(`
  SELECT systemAddress FROM systems WHERE systemAddress = @systemAddress
`)

module.exports = (payload) => {
  const { message } = payload

  if (!message?.SystemAddress || !message?.StarSystem) return

  const starPos = message.StarPos
  if (!Array.isArray(starPos) || starPos.length < 3) return

  const systemX = starPos[0]
  const systemY = starPos[1]
  const systemZ = starPos[2]
  if (!Number.isFinite(systemX) || !Number.isFinite(systemY) || !Number.isFinite(systemZ)) return
  if (systemX === 0 && systemY === 0 && systemZ === 0 && message.StarSystem !== 'Sol') return

  const parsedDate = message.timestamp ? new Date(message.timestamp) : new Date()
  const existing = selectSystemByAddress.get({ systemAddress: message.SystemAddress })

  const systemData = {
    systemAddress: message.SystemAddress,
    systemName: message.StarSystem,
    systemX,
    systemY,
    systemZ,
    systemSector: getSystemSector(systemX, systemY, systemZ),
    updatedAt: Number.isNaN(parsedDate.getTime()) ? new Date().toISOString() : parsedDate.toISOString()
  }

  // Capture Powerplay metadata from EDDN journal/1 Location (explicitly clear to NULL if absent)
  systemData.powerplayState = typeof message.PowerplayState === 'string' ? message.PowerplayState : null
  systemData.controllingPower = typeof message.ControllingPower === 'string' ? message.ControllingPower : null
  systemData.powers = Array.isArray(message.Powers) ? JSON.stringify(message.Powers) : null

  if (existing) {
    update(systemsDb, 'systems', systemData, 'systemAddress = @systemAddress')
  } else {
    insertOrReplaceInto(systemsDb, 'systems', systemData)
  }
}
