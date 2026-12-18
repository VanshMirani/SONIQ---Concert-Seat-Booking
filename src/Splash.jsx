import { useEffect, useState } from 'react'
import { useLocation } from 'react-router-dom'
import { ChevronsRight } from 'lucide-react'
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
    const done = () => setShow(false)
    try {
      sessionStorage.setItem('soniq.intro', '1')
    } catch {
      done()
      return
    }
    const motion = matchMedia('(prefers-reduced-motion: reduce)')
    const timer = setTimeout(done, 1850)
    motion.addEventListener('change', done)
    window.addEventListener('keydown', done)
    return () => {
      clearTimeout(timer)
      motion.removeEventListener('change', done)
      window.removeEventListener('keydown', done)
    }
  }, [show])
  if (!show || pathname !== '/') return null
  return (
    <aside className="splash" aria-label="Welcome to SONIQ">
      <div className="intro-lights" aria-hidden="true" />
      <svg className="intro-ribbon" viewBox="0 0 1200 260" preserveAspectRatio="none" aria-hidden="true">
        <defs>
          <linearGradient id="intro-spectrum">
            <stop stopColor="#1ee5ff" />
            <stop offset=".5" stopColor="#8b5cf6" />
            <stop offset="1" stopColor="#e74dff" />
          </linearGradient>
        </defs>
        {Array.from({ length: 11 }, (_, i) => (
          <path
            key={i}
            stroke="url(#intro-spectrum)"
            opacity={i === 0 ? 0.9 : 0.28}
            d={`M-20 ${70 + i * 8} C180 ${310 - i * 11} 265 ${20 + i * 17} 600 145 S1040 ${-30 + i * 20} 1220 ${94 + i * 11}`}
          />
        ))}
      </svg>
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
      <button type="button" onClick={() => setShow(false)}>
        Skip intro <ChevronsRight size={16} />
      </button>
    </aside>
  )
}
