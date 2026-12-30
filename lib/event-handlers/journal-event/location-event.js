const { systemsDb } = require('../../db')
const { insertOrReplaceInto, update } = require('../../sql-helper')
const { getSystemSector } = require('../../system-sectors')

const selectSystemByAddress = systemsDb.prepare(`
  SELECT systemAddress, powerplayUpdatedAt, updatedAt FROM systems WHERE systemAddress = @systemAddress
`)

module.exports = (payload) => {
  const { message, header } = payload

  if (!message?.SystemAddress || !message?.StarSystem) return

  const starPos = message.StarPos
  if (!Array.isArray(starPos) || starPos.length < 3) return

  const systemX = starPos[0]
  const systemY = starPos[1]
  const systemZ = starPos[2]
  if (!Number.isFinite(systemX) || !Number.isFinite(systemY) || !Number.isFinite(systemZ)) return
  if (systemX === 0 && systemY === 0 && systemZ === 0 && message.StarSystem !== 'Sol') return

  const rawTimestamp = message.timestamp || header?.gatewayTimestamp
  const parsedDate = rawTimestamp ? new Date(rawTimestamp) : new Date()
  const messageIso = Number.isNaN(parsedDate.getTime()) ? new Date().toISOString() : parsedDate.toISOString()
  const incomingMs = Date.parse(messageIso)

  const existing = selectSystemByAddress.get({ systemAddress: message.SystemAddress })

  const existingUpdatedMs = existing?.updatedAt ? Date.parse(existing.updatedAt) : NaN
  const updatedAt = (!Number.isNaN(existingUpdatedMs) && existingUpdatedMs > incomingMs)
    ? existing.updatedAt
    : messageIso

  const systemData = {
    systemAddress: message.SystemAddress,
    systemName: message.StarSystem,
    systemX,
    systemY,
    systemZ,
    systemSector: getSystemSector(systemX, systemY, systemZ),
    updatedAt
  }

  // Capture Powerplay metadata & timestamp from EDDN journal/1 Location.
  // Update on every message (including unchanged or cleared values), but never overwrite newer data with an older message.
  const existingPpMs = existing?.powerplayUpdatedAt ? Date.parse(existing.powerplayUpdatedAt) : NaN
  const shouldUpdatePowerplay = !existing || Number.isNaN(existingPpMs) || incomingMs >= existingPpMs

  if (shouldUpdatePowerplay) {
    systemData.powerplayState = typeof message.PowerplayState === 'string' ? message.PowerplayState : null
    systemData.controllingPower = typeof message.ControllingPower === 'string' ? message.ControllingPower : null
    systemData.powers = Array.isArray(message.Powers) ? JSON.stringify(message.Powers) : null
    systemData.powerplayUpdatedAt = messageIso
  }

  if (existing) {
    update(systemsDb, 'systems', systemData, 'systemAddress = @systemAddress')
  } else {
    insertOrReplaceInto(systemsDb, 'systems', systemData)
  }
}
