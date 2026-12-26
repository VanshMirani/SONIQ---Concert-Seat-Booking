import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { Activity, Camera, CircleCheck, CircleX, RefreshCw, ScanLine, TicketCheck, X } from 'lucide-react'
import { api, eventDate, eventTime, Loading, useResource, useSession } from './shared.jsx'
import './admin.css'

// Turn the camera off on navigation, permission failure, or after one decode.
// Sampling a cropped frame at ~5 fps avoids decoding full HD on the UI thread.
function CameraReader({ onCode, onClose }) {
  const video = useRef(null)
  const receive = useEffectEvent(onCode)
  const finish = useEffectEvent(onClose)
  useEffect(() => {
    let stopped = false,
      timer,
      stream
    const element = video.current
    function stop() {
      stopped = true
      clearTimeout(timer)
      stream?.getTracks().forEach((track) => track.stop())
      if (element.srcObject === stream) element.srcObject = null
    }
    async function start() {
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: 'environment' } },
          audio: false,
        })
        if (stopped) return stop()
        element.srcObject = stream
        const [{ default: decode }] = await Promise.all([import('jsqr'), element.play()])
        if (stopped) return
        const canvas = document.createElement('canvas')
        const ctx = canvas.getContext('2d', { willReadFrequently: true })
        function read() {
          if (stopped) return
          try {
            if (element.readyState >= 2 && element.videoWidth) {
              const side = Math.min(element.videoWidth, element.videoHeight)
              const size = Math.min(side, 520)
              if (canvas.width !== size || canvas.height !== size) canvas.width = canvas.height = size
              ctx.drawImage(
                element,
                (element.videoWidth - side) / 2,
                (element.videoHeight - side) / 2,
                side,
                side,
                0,
                0,
                size,
                size,
              )
              const qr = decode(ctx.getImageData(0, 0, size, size).data, size, size)
              if (qr?.data?.trim()) {
                stop()
                receive(qr.data)
                return
              }
            }
            timer = setTimeout(read, 190)
          } catch {
            fail()
          }
        }
        read()
      } catch {
        fail()
      }
    }
    function fail() {
      if (stopped) return
      stop()
      finish('Camera unavailable. Allow camera access on HTTPS or enter the printed ticket code.')
    }
    function hide() {
      if (document.hidden) {
        stop()
        finish('')
      }
    }
    document.addEventListener('visibilitychange', hide)
    start()
    return () => {
      document.removeEventListener('visibilitychange', hide)
      stop()
    }
  }, [])
  return <video ref={video} playsInline muted autoPlay aria-label="Live camera preview" />
}

export default function Scanner() {
  const { user } = useSession()
  const request = useResource('/scanner/events')
  const [selected, setSelected] = useState('')
  if (!request.data) return <Loading {...request} />
  const event =
    request.data.find((item) => item.id === selected) ||
    request.data.find(
      (item) => item.status !== 'cancelled' && item.startsAt + item.durationMinutes * 60000 > Date.now(),
    ) ||
    request.data[0]
  return (
    <section className="container inner-page ops scanner">
      <div className="ops-lead">
        <div>
          <p className="ops-kicker">
            <Activity size={17} />
            Venue operations
          </p>
          <h1>Ticket scanner</h1>
        </div>
        {user.role === 'admin' && (
          <Link to="/admin" className="btn btn-outline">
            Box office
          </Link>
        )}
      </div>
      {event ? (
        <Entry key={event.id} event={event} events={request.data} setSelected={setSelected} />
      ) : (
        <p className="ops-state">No events are available for check-in.</p>
      )}
    </section>
  )
}

function Entry({ event, events, setSelected }) {
  const [code, setCode] = useState('')
  const [scanning, setScanning] = useState(false)
  const [cameraError, setCameraError] = useState('')
  const [progress, setProgress] = useState(false)
  const [result, setResult] = useState(null)
  const feedback = useRef(null)
  useEffect(() => {
    if (result) feedback.current?.scrollIntoView({ block: 'nearest' })
  }, [result])
  const pending = useRef(false)
  const attendance = useResource('/scanner/attendance?concertId=' + encodeURIComponent(event.id))
  const { data } = attendance
  function stop(message = '') {
    setScanning(false)
    setCameraError(message)
  }
  async function validate(value) {
    if (pending.current || !value.trim()) return
    stop()
    pending.current = true
    setProgress(true)
    setCode('')
    setResult(null)
    try {
      const ticket = await api('/scanner/check-in', {
        method: 'POST',
        body: { code: value.trim(), concertId: event.id },
      })
      setResult({ ticket })
      attendance.retry()
    } catch (err) {
      setResult({ error: err.message })
    } finally {
      pending.current = false
      setProgress(false)
    }
  }
  return (
    <div className="scan-layout">
      <section className="ops-panel">
        <label className="ops-field">
          Concert
          <select value={event.id} disabled={progress} onChange={(e) => setSelected(e.target.value)}>
            {events.map((item) => (
              <option value={item.id} key={item.id}>
                {item.name} · {eventDate(item.startsAt)}
                {item.status === 'cancelled' ? ' · Cancelled' : ''}
              </option>
            ))}
          </select>
        </label>
        <p className="ops-sub">
          {event.venue}, {event.city} · {eventTime(event.startsAt)} IST
        </p>
        <div className={'scan-frame' + (scanning ? ' active' : '')}>
          {scanning ? (
            <CameraReader onCode={validate} onClose={stop} />
          ) : (
            <>
              <ScanLine size={55} />
              <p>Scan one seat at a time</p>
            </>
          )}
          <div aria-hidden="true">
            <i />
            <i />
            <i />
            <i />
          </div>
        </div>
        <button
          type="button"
          disabled={progress}
          className="btn btn-outline"
          onClick={() => {
            if (scanning) stop()
            else {
              setResult(null)
              setCameraError('')
              setScanning(true)
            }
          }}
        >
          {scanning ? (
            <>
              <X />
              Stop camera
            </>
          ) : (
            <>
              <Camera />
              Start camera
            </>
          )}
        </button>
        {cameraError && <p role="alert">{cameraError}</p>}
        <form
          onSubmit={(e) => {
            e.preventDefault()
            validate(code)
          }}
        >
          <label className="ops-field">
            Ticket code
            <input
              value={code}
              autoComplete="off"
              spellCheck={false}
              autoCapitalize="off"
              disabled={progress || scanning}
              maxLength={120}
              onChange={(e) => {
                setResult(null)
                setCode(e.target.value)
              }}
              placeholder="Enter the code below the QR"
            />
          </label>
          <button className="btn btn-primary" disabled={!code.trim() || progress || scanning}>
            <TicketCheck />
            {progress ? 'Checking…' : 'Check in'}
          </button>
        </form>
        {result && (
          <div
            ref={feedback}
            role={result.error ? 'alert' : 'status'}
            className={'scan-result ' + (result.error ? 'invalid' : '')}
          >
            {result.error ? (
              <>
                <CircleX />
                <div>
                  <strong>Entry denied</strong>
                  <p>{result.error}</p>
                </div>
              </>
            ) : (
              <>
                <CircleCheck />
                <div>
                  <strong>Checked in · {result.ticket.seatId}</strong>
                  <p>
                    {result.ticket.attendee} · {result.ticket.category}
                  </p>
                </div>
              </>
            )}
          </div>
        )}
      </section>
      <section className="ops-panel scan-history">
        <div className="ops-title">
          <h2>Attendance</h2>
          <button aria-label="Refresh attendance" className="ops-icon" onClick={attendance.retry}>
            <RefreshCw size={17} />
          </button>
        </div>
        {data ? (
          <>
            <div className="scan-total">
              <strong>{data.checkedIn}</strong> of {data.sold} tickets checked in
            </div>
            <progress
              value={data.checkedIn}
              max={Math.max(1, data.sold, data.checkedIn)}
              aria-label="Attendance"
            />
            <h3>Latest admissions</h3>
            {!data.history.length && (
              <p className="ops-state">Ticket holders will appear here after check-in.</p>
            )}
            <ol>
              {data.history.map((item) => (
                <li key={item.bookingId + item.seatId}>
                  <b>{item.seatId}</b>
                  <div>
                    {item.attendee}
                    <small>Validated by {item.validator}</small>
                  </div>
                  <time>
                    {eventTime(item.checkedInAt)}
                    <small>{eventDate(item.checkedInAt)}</small>
                  </time>
                </li>
              ))}
            </ol>
          </>
        ) : (
          <p className="ops-state">{attendance.error?.message || 'Loading attendance…'}</p>
        )}
      </section>
    </div>
  )
}
