const dockedEvent = require('./docked-event')
const fsdjumpEvent = require('./fsdjump-event')
const locationEvent = require('./location-event')

module.exports = (payload) => {
  const rawEvent = payload?.message?.event
  if (typeof rawEvent !== 'string') return

  const eventName = rawEvent.toLowerCase()

  switch (eventName) {
    case 'docked':
      dockedEvent(payload)
      break
    case 'fsdjump':
      fsdjumpEvent(payload)
      break
    case 'location':
      locationEvent(payload)
      break
    default:
  }
}
