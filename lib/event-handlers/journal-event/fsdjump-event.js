const { systemsDb } = require('../../db')
const { insertOrReplaceInto } = require('../../sql-helper')
const { getSystemSector } = require('../../system-sectors')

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

  const systemData = {
    systemAddress: message.SystemAddress,
    systemName: message.StarSystem,
    systemX,
    systemY,
    systemZ,
    systemSector: getSystemSector(systemX, systemY, systemZ),
    updatedAt: Number.isNaN(parsedDate.getTime()) ? new Date().toISOString() : parsedDate.toISOString()
  }

  insertOrReplaceInto(systemsDb, 'systems', systemData)
}
