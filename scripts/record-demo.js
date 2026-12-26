// Capture the real production bundle. Only the cursor and titles are overlays.
// Pass FFMPEG if the encoder is outside PATH. All video frames are local.
import { browserFixture } from './browser-fixture.js'
import { exampleBooking, useTicketCamera } from './showcase-data.js'
import { once } from 'node:events'
import { spawn } from 'node:child_process'
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import assert from 'node:assert/strict'

const temp = mkdtempSync(join(tmpdir(), 'soniq-filming-'))
const frames = []
let beginning, session
const time = () => (beginning ? Date.now() - beginning : 0)
async function film(page) {
  await page.bringToFront()
  session = await page.context().newCDPSession(page)
  const connection = session
  session.on('Page.screencastFrame', ({ data, sessionId, metadata }) => {
    connection.send('Page.screencastFrameAck', { sessionId }).catch(() => {})
    if (connection !== session) return
    const stamp = metadata.timestamp * 1000
    if (!beginning) beginning = stamp
    const at = stamp - beginning
    if (at - frames.at(-1)?.at < 32) return
    const path = join(temp, frames.length + '.jpg')
    writeFileSync(path, Buffer.from(data, 'base64'))
    frames.push({ at, path })
  })
  await session.send('Page.startScreencast', {
    format: 'jpeg',
    quality: 88,
    maxWidth: 1920,
    maxHeight: 1080,
    everyNthFrame: 1,
  })
}
async function cut() {
  await session.send('Page.stopScreencast')
  await session.detach()
  session = null
}
function studio() {
  const add = (css) => {
    const el = document.createElement('div')
    el.popover = 'manual'
    el.style.cssText =
      'border:none;position:fixed;inset:auto;margin:0;pointer-events:none;overflow:visible;padding:0;background:transparent;' +
      css
    document.body.append(el)
    el.showPopover()
    return el
  }
  const label = add(
    'left:50%;bottom:32px;transform:translate(-50%,8px);opacity:0;color:#fff;background:linear-gradient(115deg,#211936f7,#0c0a18fa);border:1px solid #bc9dff75;padding:15px 30px;box-shadow:0 12px 40px #0009;border-radius:40px;font:600 27px/1.24 Inter,system-ui;letter-spacing:-.02em;white-space:nowrap;transition:opacity .25s,transform .25s',
  )
  const pointer = add(
    'left:0;top:0;width:22px;height:30px;opacity:0;transform:translate(1060px,530px);transition:transform .44s cubic-bezier(.4,0,.2,1),opacity .2s;filter:drop-shadow(0 2px 3px #08051a)',
  )
  pointer.innerHTML =
    '<svg viewBox="0 0 22 30"><path d="M2 2L20 18L12 18L16 26L12 28L8 20L2 26Z" fill="white" stroke="#291859" stroke-width="1.5" stroke-linejoin="round"/></svg>'
  window.titleCard = (text) => {
    for (const el of [label, pointer]) {
      el.hidePopover()
      el.showPopover()
    }
    label.textContent = text
    label.style.opacity = text ? '1' : '0'
    label.style.transform = 'translate(-50%,0)'
  }
  window.pointAt = (x, y) => {
    pointer.style.opacity = x ? '1' : '0'
    if (x) pointer.style.transform = 'translate(' + x + 'px,' + y + 'px)'
  }
  window.ripple = () => {
    const mark = document.createElement('i')
    mark.style.cssText =
      'position:absolute;left:-20px;top:-20px;width:44px;height:44px;border-radius:50%;background:#c4b5fd65;border:2px solid #e6e3ff;'
    pointer.append(mark)
    mark
      .animate([{ transform: 'scale(.2)' }, { transform: 'scale(1.5)', opacity: 0 }], { duration: 380 })
      .finished.then(() => mark.remove())
  }
  window.shade = () => {
    const fade = add('inset:0;width:100vw;height:100vh;background:#07070c')
    fade.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 360, fill: 'forwards' })
  }
}
async function title(page, caption) {
  console.log(Math.round(time() / 1000), caption)
  await page.evaluate(() => window.titleCard(''))
  await pause(240)
  await page.evaluate((text) => window.titleCard(text), caption)
}
async function press(page, target) {
  const control = typeof target === 'string' ? page.locator(target).first() : target
  await control.waitFor()
  const box = await control.boundingBox()
  if (box.y < 82 || box.y + box.height > 985) {
    await control.evaluate((el) => el.scrollIntoView({ behavior: 'smooth', block: 'center' }))
    await pause(820)
  }
  const { x, y, width, height } = await control.boundingBox()
  await page.evaluate(([x, y]) => window.pointAt(x, y), [x + width * 0.53, y + height * 0.55])
  await pause(490)
  await page.evaluate(() => window.ripple())
  await control.click()
  await pause(380)
}
async function fade(page) {
  await page.evaluate(() => window.shade())
  await pause(500)
  await cut()
}
async function record() {
  const app = await browserFixture()
  try {
    const { page, context } = await app.account()
    const admin = await app.account('admin')
    const staff = admin.page
    for (const tab of [page, staff]) tab.setDefaultTimeout(16000)
    await exampleBooking(app, admin.context, 'neon-nights', ['B3', 'B4', 'D10', 'F8', 'F9'])
    await exampleBooking(app, context, 'echoes-unplugged', ['F1', 'F2'])
    await exampleBooking(app, context, 'bass-republic', ['D7'])
    await staff.goto(app.origin + '/admin')
    await staff.locator('.ops-chart').waitFor()
    await staff.evaluate(studio)
    await page.setContent('<body style="background:#07070c"></body>')
    await film(page)
    await page.goto(app.origin + '/')
    await page.locator('.hero').waitFor()
    await page.evaluate(studio)
    await pause(2230)
    await title(page, 'SONIQ   ·   Find your next live show')
    await pause(1800)
    await press(page, '.stage-toggle')
    await page.locator('.live-stage canvas').waitFor()
    await pause(2250)
    await press(page, '.hero-actions .btn-outline')
    await title(page, 'Explore concerts by city, genre and budget')
    await pause(1300)
    await press(page, '.search-field input')
    await page.locator('.search-field input').pressSequentially('neon', { delay: 150 })
    await pause(900)
    await press(page, '.concert-card h3 a')
    await title(page, 'See the lineup, venue and ticket tiers')
    await pause(1900)
    await press(page, '.detail-cta a')
    await title(page, 'Live availability   ·   Find seats together')
    await pause(1250)
    await press(page, '.sm-finder summary')
    await press(page, '[name=budget]')
    await page.locator('[name=budget]').pressSequentially('6500', { delay: 130 })
    await press(page, '.sm-finder button')
    await pause(1100)
    await press(page, '.sm-finder summary')
    await press(page, '.sm-desktop-summary .seat-preview-trigger')
    await page.locator('.seat-preview canvas').waitFor()
    await title(page, 'Compare illustrative 3D views from your seats')
    await pause(1700)
    await press(page, '[aria-label="Preview seat C7"]')
    await pause(1450)
    await press(page, '[aria-label="Close preview"]')
    await press(page, '.sm-desktop-summary .sm-summary-actions button')
    await page.locator('.countdown').waitFor()
    await title(page, 'Seats held for five minutes   ·   Timed by the server')
    await pause(1450)
    await press(page, '.methods button:nth-child(2)')
    await title(page, 'Simulated checkout   ·   No real charges')
    await pause(1500)
    await press(page, '.pay-buttons .btn-primary')
    await page.locator('.confirm-message').waitFor()
    await title(page, 'One QR ticket for each seat')
    const qr = await page.evaluate(() =>
      new XMLSerializer().serializeToString(document.querySelector('.ticket-qr')),
    )
    await pause(1900)
    await page.evaluate(() => window.scrollTo({ top: document.body.scrollHeight, behavior: 'smooth' }))
    await pause(1600)
    await press(page, '.ticket-actions a')
    await title(page, 'My Bookings   ·   Tickets and payment history')
    await pause(1900)
    await press(page, page.locator('.history-actions .btn-primary').last())
    await press(page, '.ticket-policy button')
    await title(page, 'Review the refund before cancelling')
    await pause(1300)
    await press(page, '.cancel-controls .btn-primary')
    await page.getByText('Booking cancelled', { exact: true }).first().waitFor()
    await pause(1400)
    await fade(page)
    await film(staff)
    await title(staff, 'Admin   ·   Sales, capacity and attendance')
    await pause(1150)
    await press(staff, '.ops-switch button:last-child')
    await pause(1200)
    await press(staff, '.ops-nav a[href="/admin/events"]')
    await title(staff, 'Manage shows, pricing and seating layouts')
    await pause(1500)
    await press(staff, '[aria-label="Edit Neon Nights"]')
    await staff.locator('.ops-editor').waitFor()
    await pause(1200)
    await staff.evaluate(() => window.scrollTo({ top: document.body.scrollHeight, behavior: 'smooth' }))
    await pause(1600)
    await press(staff, 'a[href="/scanner"]')
    await staff.locator('main select').first().selectOption('neon-nights')
    await title(staff, 'Scan a test ticket   ·   Simulated camera feed')
    await useTicketCamera(staff, qr, 1300)
    await pause(850)
    await press(staff, '.scan-layout .btn-outline')
    await staff.getByText('Checked in · C6', { exact: true }).waitFor()
    await title(staff, 'Check in once   ·   Record attendance instantly')
    await pause(2500)
    await fade(staff)
    await page.goto(app.origin + '/')
    await page.locator('.hero').waitFor()
    await page.evaluate(studio)
    await film(page)
    await title(page, 'soniq-concerts.onrender.com   ·   Original live demo')
    await pause(3300)
    await fade(page)
    return time()
  } finally {
    await app.close()
  }
}
async function encode(duration) {
  assert.ok(frames.length > 100, 'Screencast did not record enough frames')
  const fps = 24,
    seconds = 76
  console.log('Encoding', frames.length, 'screens in', Math.round(duration / 1000), 'seconds of footage')
  const ffmpeg = spawn(
    process.env.FFMPEG || 'ffmpeg',
    [
      '-loglevel',
      'error',
      '-y',
      '-f',
      'image2pipe',
      '-framerate',
      String(fps),
      '-vcodec',
      'mjpeg',
      '-i',
      'pipe:0',
      '-an',
      '-vf',
      'scale=1920:1080:flags=lanczos,format=yuv420p',
      '-c:v',
      'libx264',
      '-threads',
      '3',
      '-preset',
      'veryfast',
      '-crf',
      '19',
      '-movflags',
      '+faststart',
      'docs/SONIQ_Project_Demo.mp4',
    ],
    { stdio: ['pipe', 'ignore', 'inherit'] },
  )
  const result = once(ffmpeg, 'exit')
  let index = 0
  for (let i = 0; i < fps * seconds; i++) {
    const target = (i * duration) / (fps * seconds)
    while (frames[index + 1]?.at <= target) index++
    if (!ffmpeg.stdin.write(readFileSync(frames[index].path))) await once(ffmpeg.stdin, 'drain')
  }
  ffmpeg.stdin.end()
  assert.equal((await result)[0], 0)
}
try {
  await encode(await record())
} finally {
  rmSync(temp, { recursive: true, force: true })
}
