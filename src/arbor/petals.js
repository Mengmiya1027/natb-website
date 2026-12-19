/**
 * 飘落花瓣层（移植自 E:\testing\public\valley\petals.js）。
 *
 * 原版是全局 IIFE：rAF 永不停止、监听器不清、只认固定的 #petals / #ui / #go。
 * 首页挂在 HomeShell 的 dock 切换里，切到别的页会被卸载，所以改成
 * mountPetals(canvas, { isActive, go }) 返回 destroy：切页时循环与监听一起收掉，
 * 再切回首页可重新挂载。
 */

const COLS = [
  ['#c93a7c', '#ffc2de'],
  ['#d8466e', '#ffd0d9'],
  ['#7c4ad0', '#e0cbff'],
  ['#e2804a', '#ffdcb4'],
  ['#b0378f', '#ffb3e0'],
]
const BLURS = [0, 1.5, 4, 8]

function buildSprites() {
  return COLS.map(([a, b]) =>
    BLURS.map((bl) => {
      const s = 64
      const pad = 20
      const c = document.createElement('canvas')
      c.width = c.height = s + pad * 2
      const g = c.getContext('2d')
      g.filter = bl ? `blur(${bl}px)` : 'none'
      g.translate(pad + s / 2, pad + s / 2)
      const gr = g.createLinearGradient(0, -s * 0.45, 0, s * 0.45)
      gr.addColorStop(0, b)
      gr.addColorStop(1, a)
      g.fillStyle = gr
      g.beginPath()
      g.moveTo(0, s * 0.45)
      g.bezierCurveTo(s * 0.34, s * 0.25, s * 0.3, -s * 0.3, s * 0.04, -s * 0.44)
      g.lineTo(0, -s * 0.38)
      g.lineTo(-s * 0.04, -s * 0.44)
      g.bezierCurveTo(-s * 0.3, -s * 0.3, -s * 0.34, s * 0.25, 0, s * 0.45)
      g.fill()
      return c
    }),
  )
}

export function mountPetals(canvas, { isActive, go } = {}) {
  const ctx = canvas && canvas.getContext('2d')
  if (!ctx) return () => {}

  const sprites = buildSprites()
  let W = 0
  let H = 0
  let dpr = 1
  const P = []
  let mx = 0.5
  let my = 0.5
  let sx = 0
  let sy = 0
  let gust = 0
  let gustT = 0
  let alpha = 0
  let last = performance.now()
  let raf = 0

  const count = () => Math.round(Math.min(80, Math.max(30, (innerWidth * innerHeight) / 18000)))

  function make(p, top) {
    p.z = Math.random() // 0 远 .. 1 近
    p.size = 9 + Math.pow(p.z, 2) * 44
    p.x = Math.random() * W
    p.y = top ? -60 - Math.random() * H * 0.3 : Math.random() * H
    p.vy = 18 + p.z * 46 + Math.random() * 10
    p.sway = 14 + Math.random() * 30
    p.fs = 0.5 + Math.random() * 0.9
    p.ph = Math.random() * 6.28
    p.rot = Math.random() * 6.28
    p.vr = (Math.random() - 0.5) * 1.6
    p.flip = Math.random() * 6.28
    p.vf = 1.2 + Math.random() * 2.2
    p.c = (Math.random() * COLS.length) | 0
    p.gx = 0
    p.gy = 0
    return p
  }

  function resize() {
    dpr = Math.min(devicePixelRatio || 1, 2)
    W = innerWidth
    H = innerHeight
    canvas.width = W * dpr
    canvas.height = H * dpr
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    const n = count()
    while (P.length < n) P.push(make({}, false))
    P.length = n
  }

  const onPointerMove = (e) => {
    mx = e.clientX / W
    my = e.clientY / H
  }
  const onGoEnter = () => {
    gustT = 1
  }
  const onGoLeave = () => {
    gustT = 0
  }

  function frame(now) {
    const dt = Math.min(0.05, (now - last) / 1000)
    last = now
    alpha += ((isActive && isActive() ? 1 : 0) - alpha) * Math.min(1, dt * 1.2)
    gust += (gustT - gust) * Math.min(1, dt * 2.5)
    sx += (mx - 0.5 - sx) * Math.min(1, dt * 3)
    sy += (my - 0.5 - sy) * Math.min(1, dt * 3)
    ctx.clearRect(0, 0, W, H)
    if (alpha > 0.01) {
      for (const p of P) {
        const t = now / 1000
        p.y += p.vy * dt * (1 + gust * 0.6)
        p.rot += p.vr * dt
        p.flip += p.vf * dt
        // 主按钮悬停时花瓣向外吹散（原版 disperse 时刻）
        const dx = p.x - W / 2
        const dy = p.y - H / 2
        const dl = Math.hypot(dx, dy) || 1
        p.gx += ((dx / dl) * gust * 260 * (0.4 + p.z) - p.gx * 1.5) * dt * 1.8
        p.gy += ((dy / dl) * gust * 160 - p.gy * 1.5) * dt * 1.8
        p.x += p.gx * dt
        p.y += p.gy * dt
        if (p.y > H + 60 || p.x < -120 || p.x > W + 120) make(p, true)
        const px = p.x + Math.sin(t * p.fs + p.ph) * p.sway - sx * 60 * (0.2 + p.z)
        const py = p.y - sy * 34 * (0.2 + p.z)
        const bl = p.z > 0.88 ? 3 : p.z > 0.72 ? 2 : p.z < 0.12 ? 1 : 0
        const img = sprites[p.c][bl]
        const s = (p.size * img.width) / 64
        ctx.globalAlpha = alpha * (0.6 + p.z * 0.4) * (0.55 + 0.45 * Math.abs(Math.cos(p.flip)))
        ctx.setTransform(dpr, 0, 0, dpr, px * dpr, py * dpr)
        ctx.rotate(p.rot)
        ctx.scale(0.25 + 0.75 * Math.abs(Math.cos(p.flip)), 1)
        ctx.drawImage(img, -s / 2, -s / 2, s, s)
      }
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.globalAlpha = 1
    raf = requestAnimationFrame(frame)
  }

  addEventListener('resize', resize)
  addEventListener('pointermove', onPointerMove, { passive: true })
  if (go) {
    go.addEventListener('mouseenter', onGoEnter)
    go.addEventListener('mouseleave', onGoLeave)
  }
  resize()
  raf = requestAnimationFrame(frame)

  return () => {
    cancelAnimationFrame(raf)
    removeEventListener('resize', resize)
    removeEventListener('pointermove', onPointerMove)
    if (go) {
      go.removeEventListener('mouseenter', onGoEnter)
      go.removeEventListener('mouseleave', onGoLeave)
    }
    ctx.clearRect(0, 0, W, H)
  }
}
