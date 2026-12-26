import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

// Book additional examples through the real HTTP flow in the disposable fixture.
export async function exampleBooking(app, context, concertId, seatIds) {
  async function post(path, data) {
    const response = await context.request.post(app.origin + '/api/' + path, { data })
    assert.ok(response.ok(), path + ' ' + response.status())
    return response.json()
  }
  const hold = await post('holds', { concertId, seatIds })
  return post('payments/confirm', {
    holdId: hold.id,
    amount: hold.total,
    method: 'card',
    outcome: 'success',
    idempotencyKey: randomUUID(),
  })
}

// Feed the issued QR into the actual browser scanner. Never open a physical camera.
export async function useTicketCamera(page, qr, delay = 0) {
  await page.evaluate(
    async ({ svg, delay }) => {
      const image = new Image()
      image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg)
      await image.decode()
      Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
        configurable: true,
        value: async () => {
          const canvas = document.createElement('canvas')
          canvas.width = canvas.height = 512
          const ctx = canvas.getContext('2d')
          ctx.fillStyle = '#10101a'
          ctx.fillRect(0, 0, 512, 512)
          const stream = canvas.captureStream(10)
          const start = performance.now()
          const draw = () => {
            if (stream.getVideoTracks()[0].readyState === 'ended') return
            if (performance.now() - start >= delay) {
              ctx.fillStyle = '#fff'
              ctx.fillRect(0, 0, 512, 512)
              ctx.drawImage(image, 52, 52, 408, 408)
            }
            setTimeout(draw, 70)
          }
          draw()
          return stream
        },
      })
    },
    { svg: qr, delay },
  )
}
