const { systemsDb } = require('../../db')
const { insertOrReplaceInto } = require('../../sql-helper')
const { getSystemSector } = require('../../system-sectors')

module.exports = (payload) => {
  const { message } = payload

  if (!message?.SystemAddress) {
    console.error('Location Event Missing System Address', message)
    return
  }

  const systemX = message.StarPos?.[0] ?? null
  const systemY = message.StarPos?.[1] ?? null
  const systemZ = message.StarPos?.[2] ?? null
  const hasCoords = systemX !== null && systemY !== null && systemZ !== null
  const parsedDate = message.timestamp ? new Date(message.timestamp) : new Date()

  const systemData = {
    systemAddress: message.SystemAddress,
    systemName: message.StarSystem,
    systemX,
    systemY,
    systemZ,
    systemSector: hasCoords ? getSystemSector(systemX, systemY, systemZ) : null,
    updatedAt: Number.isNaN(parsedDate.getTime()) ? new Date().toISOString() : parsedDate.toISOString()
  }

  insertOrReplaceInto(systemsDb, 'systems', systemData)
}
