import { useEffect, useState } from 'react'
import { useLocation } from 'react-router-dom'
import './splash.css'

export default function Splash() {
  const { pathname } = useLocation()
  const [show, setShow] = useState(() => {
    if (pathname !== '/' || matchMedia('(prefers-reduced-motion: reduce)').matches) return false
    try {
      return !sessionStorage.getItem('soniq.intro')
    } catch {
      return false
    }
  })
  useEffect(() => {
    if (!show) return
    sessionStorage.setItem('soniq.intro', '1')
    const done = () => setShow(false)
    const timer = setTimeout(done, 1850)
    window.addEventListener('keydown', done)
    return () => {
      clearTimeout(timer)
      window.removeEventListener('keydown', done)
    }
  }, [show])
  if (!show || pathname !== '/') return null
  return (
    <aside className="splash" aria-label="Welcome to SONIQ">
      <div className="lights" />
      <div className="intro-wave" aria-hidden="true">
        {Array.from({ length: 27 }, (_, i) => (
          <i
            key={i}
            style={{
              height: 12 + Math.abs(Math.sin(i * 0.48)) * 62 + '%',
              animationDelay: -(i % 9) * 86 + 'ms',
            }}
          />
        ))}
      </div>
      <div className="intro-logo">SONIQ</div>
      <p>Feel the music. Own your seat.</p>
      <button onClick={() => setShow(false)}>Skip intro</button>
    </aside>
  )
}
