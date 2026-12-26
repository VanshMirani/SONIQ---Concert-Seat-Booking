import { memo, useEffect, useRef } from 'react'
import * as THREE from 'three'
import './stage.css'

export default function Stage({ seat }) {
  const root = useRef(null)
  const view = useRef({ target: new THREE.Vector3(), refresh: null })
  const preview = Boolean(seat)
  // Keep the perspective within the correct tier even for a custom seating plan.
  const [front, back] = { VIP: [0, 1], Premium: [2, 4], Gold: [5, 7], Silver: [8, 9] }[seat?.category] || [
    0, 0,
  ]
  const rows = seat?.sectionRows || []
  const row = front + (back - front) * (rows.length > 1 ? rows.indexOf(seat.row) / (rows.length - 1) : 0.5)
  const width = seat?.rowWidth || 12
  const side = preview && width > 1 ? (2 * (seat.number - 1)) / (width - 1) - 1 : 0
  // The seat snapshot changes on every poll. Only move when its coordinates change.
  useEffect(() => {
    view.current.target.set(
      side * (8.5 + row * 0.14),
      2.35 + row * 0.42,
      18.5 + row * 1.65 - side * side * 0.55,
    )
    view.current.refresh?.()
  }, [row, side])

  useEffect(() => {
    const canvas = document.createElement('canvas')
    let context
    try {
      if (!window.WebGL2RenderingContext) return
      context = canvas.getContext('webgl2', {
        antialias: true,
        alpha: false,
        powerPreference: 'low-power',
      })
      if (!context) return
      return mountStage(root.current, canvas, context, preview ? view.current : null)
    } catch {
      // The CSS stage stays visible if the graphics driver rejects initialization.
      canvas.remove()
      context?.getExtension('WEBGL_lose_context')?.loseContext()
    }
  }, [preview])
  return (
    <div
      className={'live-stage' + (preview ? ' seat-perspective' : '')}
      style={
        preview
          ? {
              '--stage-yaw': -side * 24 + 'deg',
              '--stage-pitch': 5 - row * 1.45 + 'deg',
              '--stage-size': 1 - row * 0.041,
              '--crowd-height': 24 + row * 1.4 + '%',
              '--crowd-shift': -side * 6 + '%',
            }
          : undefined
      }
      ref={root}
      aria-hidden="true"
    >
      <div className="stage-fallback">
        <div className="stage-rig">
          <div className="stage-orbit" />
          <div className="stage-meter">
            {Array.from({ length: 32 }, (_, i) => (
              <i
                key={i}
                style={{ animationDelay: -((i * 143) % 720) + 'ms', height: 24 + ((i * 47) % 75) + '%' }}
              />
            ))}
          </div>
        </div>
        {preview && <FallbackCrowd />}
      </div>
    </div>
  )
}

const FallbackCrowd = memo(function FallbackCrowd() {
  return (
    <svg className="stage-crowd" viewBox="0 0 800 120" preserveAspectRatio="none">
      {[0, 1, 2].map((layer) => (
        <g
          key={layer}
          fill={['#311850', '#180e32', '#070619'][layer]}
          transform={`translate(${layer * 5} ${layer * 20})`}
        >
          {Array.from({ length: 57 }, (_, i) => (
            <g key={i} transform={`translate(${i * 15 - 20} ${40 + Math.sin(i * 4 + layer) * 7})`}>
              <circle r="7" />
              <path d="M-11 85V14Q-11 5 0 5T11 14V85Z" />
              {(i + layer) % 4 === 0 && <path d="M5 20L15 -24H20L12 20Z" />}
              {(i + layer) % 8 === 0 && <rect x="14" y="-29" width="6" height="9" rx="1" fill="#cea6ff" />}
            </g>
          ))}
        </g>
      ))}
    </svg>
  )
})

function mountStage(root, canvas, context, view) {
  const renderer = new THREE.WebGLRenderer({ canvas, context })
  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera(44, 1, 0.1, 100)
  const time = { value: 0 }
  const pointer = new THREE.Vector2()
  const offset = new THREE.Vector2()
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)')
  const { dust, noise } = haze(scene, time)
  buildRig(scene)
  addScreens(scene, time)
  const animateLights = lighting(scene, time, noise)
  const crowd = []
  const eye = view?.target.clone()
  if (view) {
    for (let i = 0; i < 5; i++) {
      crowd.push(audience(scene, 5 + i * 3, 38, ['#412169', '#301953', '#201142', '#130b2b', '#070616'][i]))
    }
  } else {
    audience(scene, 5.2, 43)
    audience(scene, 9.4, 32)
  }
  root.append(canvas)

  let frame,
    last,
    visible = true,
    lost = false
  const render = (stamp) => {
    if (!visible || lost) return
    if (!reduced.matches) frame = requestAnimationFrame(render)
    if (last !== undefined && stamp - last < 32) return
    const elapsed = last === undefined ? 0 : Math.min(0.1, (stamp - last) / 1000)
    time.value += elapsed
    last = stamp
    const t = time.value
    if (view) {
      eye.lerp(view.target, reduced.matches ? 1 : 1 - Math.exp(-elapsed * 9))
      const { x, y, z } = eye
      const sway = reduced.matches ? 0 : t
      camera.position.set(x + 0.22 * Math.sin(sway * 0.42), y + 0.065 * Math.sin(sway * 0.68), z)
      camera.lookAt(x * 0.14, 3.4, 0)
      // Keep several ranks of fans between the stage and each eye point.
      // The rake increases toward the rear rows, exposing more of the crowd.
      crowd.forEach((layer, i) => {
        const fraction = i / (crowd.length - 1)
        layer.position.z = 5 + fraction * (z - 10.5)
        layer.position.y = 0.12 + fraction * (y - 2.2) * 0.63
      })
    } else {
      offset.lerp(pointer, 0.095)
      camera.position.set(1.6 + offset.x * 1.5 + Math.sin(t * 0.26) * 0.85, 3.25 + offset.y * 0.64, 22)
      camera.lookAt(0, 3.85, 0)
    }
    dust.rotation.z = t * 0.014
    dust.position.y = Math.sin(t * 0.5) * 0.34
    animateLights(t)
    renderer.render(scene, camera)
    if (!root.classList.contains('ready')) root.classList.add('ready')
  }
  function resize() {
    cancelAnimationFrame(frame)
    const w = root.clientWidth,
      h = root.clientHeight
    if (!w || !h || lost) return
    const style = getComputedStyle(root)
    const cx = parseFloat(style.getPropertyValue('--cx')) / 100
    const cy = parseFloat(style.getPropertyValue('--cy')) / 100
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5, Math.sqrt(2100000 / (w * h))))
    renderer.setSize(w, h, false)
    // Move the vanishing point independently of the camera's gentle orbit.
    const worldWidth = view ? Math.max(34, (15 * w) / h) : Math.max(12.5 / (1 - cx), (15 * w) / h)
    camera.fov = THREE.MathUtils.radToDeg(2 * Math.atan((worldWidth * h) / w / 44))
    camera.setViewOffset(w, h, (0.5 - cx) * w, (0.5 - cy) * h, w, h)
    last = undefined
    render(performance.now())
  }
  function move(event) {
    pointer.set((event.clientX / window.innerWidth) * 2 - 1, 1 - (event.clientY / window.innerHeight) * 2)
  }
  function contextLost() {
    lost = true
    root.classList.remove('ready')
    cancelAnimationFrame(frame)
  }
  const observer = new ResizeObserver(resize)
  const viewport = new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting
    resize()
  })
  observer.observe(root)
  viewport.observe(root)
  reduced.addEventListener('change', resize)
  if (view)
    view.refresh = () => {
      if (reduced.matches) resize()
    }
  else window.addEventListener('pointermove', move)
  canvas.addEventListener('webglcontextlost', contextLost)
  resize()

  return () => {
    observer.disconnect()
    if (view) view.refresh = null
    viewport.disconnect()
    reduced.removeEventListener('change', resize)
    window.removeEventListener('pointermove', move)
    canvas.removeEventListener('webglcontextlost', contextLost)
    cancelAnimationFrame(frame)
    scene.traverse((item) => {
      item.geometry?.dispose()
      item.material?.map?.dispose()
      item.material?.dispose()
      if (item.isInstancedMesh) item.dispose()
    })
    noise.dispose()
    renderer.dispose()
    renderer.forceContextLoss()
    canvas.remove()
  }
}

// The LED art, speaker wings and EQ share the same clock. Drawing directly in
// screen colours avoids an extra framebuffer and bloom passes on mobile GPUs.
const vertex = `
  varying vec2 v;
  void main() {
    v = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.);
  }
`
const panel = `
  uniform float time;
  uniform int mode;
  varying vec2 v;
  const vec3 aqua = vec3(.09,.83,1.);
  const vec3 pink = vec3(1.,.16,.61);
  const vec3 violet = vec3(.35,.11,.96);
  float glow(float x, float width) {return width/(abs(x)+width);}
  void main() {
    vec2 p = (v-.5)*vec2(1.91,1.);
    vec3 col = vec3(.025,.012,.10);
    if (mode == 0) {
      float a = atan(p.y,p.x);
      float radius = length(p);
      float wave = sin(a*3. - time) + .8*sin(a*5.+time*1.6) + .4*cos(9.*a-time*2.);
      float r = radius + .025*wave;
      float t = time*.58;
      vec3 tint = mix(aqua, pink, .5+.5*cos(a-t));
      col += .65*violet*glow(r-.34,.11);
      // Interlocking, rippling rings on the central wall.
      for (int i = 0; i < 7; i++) {
        float f = float(i);
        float edge = .304 + .029*sin(a*4.+f*.38-t) + f*.009;
        col += tint * glow(r-edge,.0022)*.67;
      }
      col += tint * glow(r-.36,.023)*.58;
      float sweep = sin(35.*radius - 3.*time + 2.*wave);
      col += violet * smoothstep(.36,.79,radius)*(.13+.52*glow(sweep,.12));
      col += tint * .14 * glow(p.y-.017*sin(time*2.+p.x*7.), .012);
      // SONIQ's six rounded waveform strokes.
      float index = clamp(floor(p.x/.056+3.),0.,5.);
      vec2 stroke = vec2(p.x-(index-2.5)*.056,
        max(0., abs(p.y)-(.116-.033*abs(2.-index)+.009*sin(5.*time+index))));
      float d = length(stroke);
      vec3 logo = mix(aqua,pink,index/5.);
      col += logo * glow(d,.011) + (logo+.28) * (1.-smoothstep(.015,.021,d));
    } else if (mode == 1) {
      float y = fract(v.y*.9 - time*.24 + abs(v.x-.5)*.25);
      col += mix(violet,aqua,y)*(.24+.75*y*y) + pink*glow(y-.8,.09);
      col += vec3(.44,.2,.6)*smoothstep(.72,.94,fract(y*10.));
    } else {
      float x = floor(v.x*64.);
      float energy = .52+.18*sin(x*.26+4.*time)+.19*cos(x*.62+2.7*time)+.09*sin(24.*x+7.*time);
      float lit = step(v.y,energy)*step(.14,fract(v.x*64.))*step(.16,fract(v.y*13.));
      col += mix(aqua,pink,.5+.5*cos(time+v.x*4.)) * (.15 + lit);
    }
    gl_FragColor = vec4(col,1.);
  }
`

const beam = `
  varying vec2 v;
  uniform vec3 tint;
  uniform float focus;
  uniform float time;
  uniform sampler2D noise;
  void main() {
    float x = abs(v.x-.5)*2./(.025+.975*v.y);
    float haze = .74+.44*texture2D(noise,v*vec2(.09,.53)+time*vec2(.02,-.04)).r;
    float intensity = pow(max(0., 1.-x),focus)*(1.-v.y)*(1.-v.y);
    gl_FragColor = vec4(tint, intensity*haze);
  }
`

// Batch the deck, trusses, speaker cabinets and individual edge lights into
// one draw call. All dimensions are world units relative to the stage floor.
function buildRig(scene) {
  const boxes = []
  function box(x, y, z, w, h, d, color, angle = 0) {
    const matrix = new THREE.Matrix4().makeRotationZ(angle)
    matrix.scale(new THREE.Vector3(w, h, d)).setPosition(x, y, z)
    boxes.push([matrix, new THREE.Color(color)])
  }
  box(0, -0.03, 0, 22, 1.25, 5.6, 0x13122a)
  box(0, 0.6, 0, 22, 0.055, 5.6, 0x6255ae)
  box(0, -0.6, 2.4, 23, 0.6, 3, 0x110c1b)
  box(0, 0.23, 2.81, 21.86, 0.06, 0.05, 0xa181ff)
  box(0, -0.3, 3.91, 22.86, 0.05, 0.05, 0x2adff1)
  box(0, 4, -1.68, 12.45, 6.65, 0.4, 0x09071a)
  box(0, 1.29, 1.15, 7.5, 1.37, 1.2, 0x060617)
  box(0, 1.97, 1.15, 7.58, 0.045, 1.3, 0xee84ff)
  for (let i = -10; i <= 10; i++) {
    box(i, 7.83, -1, 0.07, 0.86, 0.08, 0x8775b7, i % 2 === 0 ? 0.87 : -0.87)
    box(i, 7.36, -0.85, 0.38, 0.16, 0.35, 0x17162c)
    box(i, 7.34, -0.65, 0.2, 0.045, 0.07, 0xd5caff)
    box(i, 0.76, 2.2, 0.3, 0.27, 0.32, 0x0a091a)
    box(i, 0.87, 2.37, 0.22, 0.035, 0.03, 0xc8ffff)
  }
  for (const y of [7.53, 8.13]) box(0, y, -1, 21.4, 0.085, 0.32, 0x6954a0)
  for (const side of [-1, 1]) {
    const accent = side === -1 ? 0x4de6ff : 0xff65ed
    for (let i = 0; i < 3; i++) {
      box(side * (6.77 + i * 0.93), 3.95 - i * 0.4, -1 + i * 0.62, 0.86, 6.56 - i * 0.8, 0.4, 0x080516)
    }
    for (const x of [9.55, 10.63]) box(side * x, 4.32, -0.96, 0.1, 7.65, 0.25, 0x6453a8)
    for (let i = 0; i < 9; i++) {
      box(side * 10.07, 1 + i * 0.82, -0.96, 0.1, 1.37, 0.1, 0x5c4d90, i % 2 === 0 ? 0.93 : -0.93)
    }
    for (let i = 0; i < 10; i++) {
      const y = 6.86 - i * 0.521
      const z = 1 - Math.max(0, i - 6) ** 2 * 0.05
      box(side * 9.91, y, z, 1.51, 0.486, 0.96, 0x090812)
      box(side * 9.91, y + 0.2, z + 0.49, 1.46, 0.04, 0.035, 0x514966)
      box(side * 10.5, y, z + 0.49, 0.064, 0.068, 0.024, accent)
    }
    for (let i = 0; i < 4; i++) {
      box(side * (8.63 + i * 0.63), 1.1, 1.5, 0.59, 0.81, 0.9, 0x080817)
      box(side * (8.63 + i * 0.63), 1.1, 1.96, 0.43, 0.62, 0.04, 0x201b37)
    }
    box(side * 10.88, 4.04, 0.01, 0.045, 6.68, 0.2, accent)
  }
  const rig = new THREE.InstancedMesh(new THREE.BoxGeometry(), new THREE.MeshLambertMaterial(), boxes.length)
  boxes.forEach(([matrix, color], i) => {
    rig.setMatrixAt(i, matrix)
    rig.setColorAt(i, color)
  })
  scene.add(rig, new THREE.HemisphereLight(0xf1eaff, 0x7967ed, 2.7))
  for (const side of [-1, 1]) {
    const rim = new THREE.PointLight(side < 0 ? 0x34caff : 0xf651e4, 68, 14)
    rim.position.set(side * 7, 4.2, 3.8)
    scene.add(rim)
  }
}

function addScreens(scene, time) {
  const plane = new THREE.PlaneGeometry()
  const panels = [0, 1, 2].map(
    (mode) =>
      new THREE.ShaderMaterial({
        vertexShader: vertex,
        fragmentShader: panel,
        uniforms: { time, mode: { value: mode } },
      }),
  )
  function screen(mode, x, y, z, w, h) {
    const mesh = new THREE.Mesh(plane, panels[mode])
    mesh.scale.set(w, h, 1)
    mesh.position.set(x, y, z)
    scene.add(mesh)
  }
  screen(0, 0, 4, -1.46, 12.24, 6.41)
  for (const side of [-1, 1]) {
    for (let i = 0; i < 3; i++)
      screen(1, side * (6.77 + i * 0.93), 3.95 - i * 0.4, -0.79 + i * 0.62, 0.71, 6.41 - i * 0.8)
  }
  screen(2, 0, 1.29, 1.76, 7.2, 1.08)
}

function lighting(scene, time, noise) {
  const fan = new THREE.PlaneGeometry().translate(0, 0.5, 0)
  const beams = []
  const glows = []
  const glow = new THREE.PlaneGeometry()
  const additive = { transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }
  function light(x, y, z, color, size) {
    const material = new THREE.ShaderMaterial({
      ...additive,
      vertexShader: vertex,
      uniforms: { tint: { value: new THREE.Vector3(...color) } },
      fragmentShader: `
        varying vec2 v;
        uniform vec3 tint;
        void main() {
          vec2 p = abs(v-.5);
          float d = length(p);
          float power = pow(max(0.,1.-d*2.),3.);
          float streak = exp(-p.y*135.)*max(0.,1.-p.x*2.);
          gl_FragColor = vec4(tint+vec3(1.3*exp(-d*44.)),min(1.,power+.62*streak));
        }
      `,
    })
    const lamp = new THREE.Mesh(glow, material)
    lamp.position.set(x, y, z)
    lamp.scale.setScalar(size)
    glows.push({ lamp, size })
    scene.add(lamp)
  }
  function ray(x, y, z, color, width, length, angle, swing) {
    const laser = new THREE.Mesh(
      fan,
      new THREE.ShaderMaterial({
        ...additive,
        vertexShader: vertex,
        fragmentShader: beam,
        uniforms: {
          tint: { value: new THREE.Vector3(...color) },
          focus: { value: width < 1 ? 0.7 : 1.8 },
          time,
          noise: { value: noise },
        },
      }),
    )
    laser.position.set(x, y, z)
    laser.scale.set(width, length, 1)
    beams.push({ laser, angle, swing })
    scene.add(laser)
  }
  const aqua = [0.12, 0.71, 1],
    violet = [0.57, 0.18, 1],
    pink = [1, 0.15, 0.59]
  for (const side of [-1, 1]) {
    const color = side === -1 ? aqua : pink
    for (let i = 0; i < 5; i++) {
      const x = side * (1 + 2 * i)
      const hue = i % 2 ? color : violet
      light(x, 7.45, -0.37, hue, 3.25)
      ray(x, 7.45, -0.56, hue, 3.8, 15, -side * (0.22 + i * 0.15), 0.46)
      if (i % 2) ray(x, 7.45, -0.56, hue, 2, 11, Math.PI + side * 0.4, 0.36)
    }
    for (let i = 0; i < 7; i++) {
      ray(8 * side, 0.91, 2.24, i % 2 ? color : violet, 0.11, 21, -side * (0.15 + i * 0.14), 0.23)
    }
    light(8 * side, 0.94, 2.47, color, 5.7)
    light(4 * side, 0.94, 2.47, violet, 3)
    ray(4 * side, 0.94, 2.24, color, 3, 16, -side * 0.62, 0.42)
  }
  return (t) => {
    beams.forEach(({ laser, angle, swing }, i) => {
      laser.rotation.z = angle + swing * Math.sin(0.67 * t + angle * 1.4 + i * 0.09)
      laser.rotation.x = 0.18 * Math.sin(0.52 * t + angle)
    })
    glows.forEach(({ lamp, size }, i) =>
      lamp.scale.setScalar(size * (1 + 0.11 * Math.sin(t * 2 + i) + 0.08 * Math.cos(t * 1.4 - i * 0.7))),
    )
  }
}

// Paint each audience layer once, including phone lights, then let the
// camera provide parallax.
function audience(scene, z, width, color) {
  const strip = document.createElement('canvas')
  strip.width = 2048
  strip.height = 256
  const ctx = strip.getContext('2d')
  const dot = (x, y, r) => {
    ctx.beginPath()
    ctx.arc(x, y, r, 0, Math.PI * 2)
    ctx.fill()
  }
  for (let x = -5; x <= 2050; x += 8 + Math.random() * 8) {
    const y = 88 + Math.random() * 24
    ctx.fillStyle = ctx.strokeStyle = color || (z < 8 ? '#190f35' : '#070616')
    dot(x, y, 8)
    dot(x, y + 24, 21)
    ctx.fillRect(x - 10, y + 18, 22, 150)
    if (Math.random() > 0.33) continue
    const dx = x + Math.random() * 36 - 18
    const dy = y - 6 - Math.random() * 37
    ctx.lineWidth = 5
    ctx.beginPath()
    ctx.moveTo(x, y + 21)
    ctx.lineTo(dx, dy)
    ctx.stroke()
    dot(dx, dy, 4)
    if (Math.random() > 0.6) {
      ctx.fillStyle = Math.random() > 0.5 ? '#e4c5ff' : '#6cdfff'
      ctx.shadowColor = ctx.fillStyle
      ctx.shadowBlur = 9
      ctx.fillRect(dx - 3, dy - 6, 6, 9)
      ctx.shadowBlur = 0
    }
  }
  const texture = new THREE.CanvasTexture(strip)
  texture.colorSpace = THREE.SRGBColorSpace
  texture.wrapS = THREE.MirroredRepeatWrapping
  texture.repeat.x = 3
  const layer = new THREE.Mesh(
    new THREE.PlaneGeometry(width * 3, width / 8),
    new THREE.MeshBasicMaterial({ map: texture, transparent: true, alphaTest: 0.15 }),
  )
  layer.position.set(0, -0.5, z)
  scene.add(layer)
  return layer
}

function haze(scene, time) {
  // A tiny shared noise tile breaks up the light shafts and backlights the mist.
  const pixels = Uint8Array.from({ length: 64 * 64 }, () => Math.random() * 256)
  const noise = new THREE.DataTexture(pixels, 64, 64, THREE.RedFormat)
  noise.wrapS = noise.wrapT = THREE.RepeatWrapping
  noise.minFilter = noise.magFilter = THREE.LinearFilter
  noise.needsUpdate = true
  const sky = new THREE.Mesh(
    new THREE.PlaneGeometry(240, 240),
    new THREE.ShaderMaterial({
      vertexShader: vertex,
      uniforms: { time, noise: { value: noise } },
      fragmentShader: `
      varying vec2 v;
      uniform float time;
      uniform sampler2D noise;
      void main() {
        vec2 p = (v-.5)*vec2(12.,15.);
        vec3 a = vec3(.12,.32,.81)*exp(-length(p+vec2(.78,.02))*1.9);
        vec3 b = vec3(.72,.11,.59)*exp(-length(p-vec2(.74,.08))*2.);
        vec3 c = vec3(.36,.07,.65)*exp(-length(p)*2.);
        float fog = .72 + .46 * texture2D(noise,p*.14+time*vec2(.008,-.013)).r
                         + .20 * texture2D(noise,p*.44-time*.007).r;
        vec3 sky = mix(vec3(.027,.024,.086), .025+(a+b+c)*fog, smoothstep(-.7,-.1,p.y));
        gl_FragColor = vec4(sky,1.);
      }
    `,
    }),
  )
  sky.position.set(0, 4, -14)
  scene.add(sky)
  const geometry = new THREE.BufferGeometry()
  const dust = []
  for (let i = 0; i < 720; i++)
    dust.push(Math.random() * 46 - 23, Math.random() * 15 - 2, Math.random() * 15 - 7)
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(dust, 3))
  const particles = new THREE.Points(
    geometry,
    new THREE.PointsMaterial({
      color: 0xecc7ff,
      size: 0.05,
      transparent: true,
      opacity: 0.58,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    }),
  )
  scene.add(particles)
  return { dust: particles, noise }
}
