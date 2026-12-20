<script setup>
/**
 * 功能页 —— 移植自 E:/testing 的 Vante（Craft in Motion）。
 *
 * 一条贴着镜头的 3D 纸带把六张功能图从远处甩到眼前，滚动到底后依次落进 3×2 的网格。
 * 原版卡片贴的是 R2 上的视频，这里换成 public/images/features/vante 下的六张功能图，
 * 纸带路径、姿态与滚动节奏原样保留；所有 DOM 查询改用模板 ref，样式限定在本组件根内，
 * 不再碰全局 html / body。
 */
import { onBeforeUnmount, onMounted, ref } from 'vue'
import * as THREE from 'three'

const IMG_DIR = import.meta.env.BASE_URL + 'images/features/vante/'

/* 顺序即网格顺序（3 列 × 2 行）：与演示文稿 01–06 一一对应 */
const WORK = [
  ['一键 ROOT', 'root.jpg'],
  ['离线 OTA 升级', 'ota.jpg'],
  ['RTOS 支持', 'rtos.jpg'],
  ['应用管理', 'appmanager.jpg'],
  ['9008 刷机', '9008.jpg'],
  ['Magisk 模块管理', 'magisk.jpg'],
]

const track = ref(null)
const stage = ref(null)
const gl = ref(null)
const l1 = ref(null)
const l2 = ref(null)
const cap = ref(null)
const glow = ref(null)
const cross = ref(null)
const rule = ref(null)
const hint = ref(null)
const pager = ref(null)
const nameEl = ref(null)

let teardown = null

onMounted(() => {
  const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x))
  const mix = (a, b, t) => a + (b - a) * t
  const ease = t => t * t * (3 - 2 * t)
  const out = t => 1 - (1 - t) ** 3
  const span = (p, a, b) => clamp((p - a) / (b - a))

  /* ---------- renderer ---------- */
  const canvas = gl.value
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true })
  renderer.setClearColor(0, 0)
  renderer.outputColorSpace = THREE.LinearSRGBColorSpace
  const scene = new THREE.Scene()
  const FOV = 35, camera = new THREE.PerspectiveCamera(FOV, 1, .1, 100)

  /* ---------- ribbon path ---------- */
  let path, PATH_L = 1
  const SAMPLES = 1200, pathP = [], pathT = []
  const PH0 = -1.5, PH1 = Math.PI * 2 + 1.35
  function buildPath() {
    const pts = []
    for (let i = 0; i <= 160; i++) {
      const t = i / 160, ph = mix(PH0, PH1, t), cs = Math.cos(ph), u = 2 * t - 1
      // a shallow arc close to the camera, then long runs far behind it
      const depth = cs > 0 ? 7.6 + 16.4 * cs ** .9 : 7.6 + 2.2 * cs
      const edge = .84 + .5 * span(.14 - t, 0, .14) + .8 * span(t, .84, 1)
      pts.push(new THREE.Vector3(edge * Math.sin(ph) * depth * .561, .5 * Math.sign(u) * Math.abs(u) ** 1.4 * depth * .63, -depth))
    }
    path = new THREE.CatmullRomCurve3(pts, false, 'centripetal')
    path.arcLengthDivisions = 1500
    PATH_L = path.getLength(); pathP.length = pathT.length = 0
    for (let i = 0; i <= SAMPLES; i++) { const u = i / SAMPLES; pathP.push(path.getPointAt(u)); pathT.push(path.getTangentAt(u)); }
  }
  const at = (s, op, ot) => {
    const f = clamp(s / PATH_L) * SAMPLES, i = Math.min(SAMPLES - 1, Math.floor(f)), k = f - i
    op.lerpVectors(pathP[i], pathP[i + 1], k); ot.lerpVectors(pathT[i], pathT[i + 1], k).normalize()
  }

  /* ---------- cards ---------- */
  /* 16:9 —— 与六张 1280×720 的幻灯片一致，图片不裁边 */
  const CARD_W = 2.1, CARD_H = 1.18125, GAP = .03, STEP = CARD_W + GAP, NX = 28, NY = 3
  const vs = `varying vec2 vUv;void main(){vUv=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`
  const fs = `uniform sampler2D map;uniform vec2 cover;uniform float aspect,ready,radius,hover;varying vec2 vUv;
    void main(){
      vec2 q=(abs(vUv-.5)-.5)*vec2(aspect,1.)+radius;
      float d=length(max(q,0.))+min(max(q.x,q.y),0.)-radius;
      float px=fwidth(d),a=1.-smoothstep(-px,px,d);
      if(a<.01)discard;
      vec2 uv=vUv;if(!gl_FrontFacing)uv.x=1.-uv.x;
      vec3 c=mix(vec3(.075),texture2D(map,(uv-.5)*cover+.5).rgb,ready);
      float edge=smoothstep(-.012-px,-.012,d);
      float glow=smoothstep(-.07-px,-.004,d);
      c=mix(c,vec3(1.),edge*mix(.1,.9,hover));
      c=mix(c,vec3(1.),glow*hover*.22);
      gl_FragColor=vec4(c,a);
    }`
  const loader = new THREE.TextureLoader()
  const cards = WORK.map(([title, file], i) => {
    const geo = new THREE.PlaneGeometry(1, 1, NX, NY)
    const tex = loader.load(IMG_DIR + file, (t) => {
      const va = t.image.width / t.image.height, ca = CARD_W / CARD_H
      mat.uniforms.cover.value.set(va > ca ? ca / va : 1, va > ca ? 1 : va / ca)
      mat.uniforms.ready.value = 1
    })
    tex.colorSpace = THREE.NoColorSpace; tex.minFilter = THREE.LinearFilter; tex.magFilter = THREE.LinearFilter; tex.generateMipmaps = false
    const mat = new THREE.ShaderMaterial({ vertexShader: vs, fragmentShader: fs, transparent: true, side: THREE.DoubleSide,
      uniforms: { map: { value: tex }, cover: { value: new THREE.Vector2(1, 1) }, aspect: { value: CARD_W / CARD_H }, ready: { value: 0 }, radius: { value: .018 }, hover: { value: 0 } } })
    const mesh = new THREE.Mesh(geo, mat); mesh.frustumCulled = false; scene.add(mesh)
    return { i, title, tex, geo, mat, mesh, rect: null, hover: 0, tgt: 0 }
  })

  /* ---------- layout ---------- */
  const GZ = 8
  let W = 1, H = 1, asp = 1, cols = 3, rows = 2, tanH = .3153
  function resize() {
    W = innerWidth; H = innerHeight; asp = W / H
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2)); renderer.setSize(W, H, false)
    camera.aspect = asp; camera.fov = asp < 16 / 9 ? Math.atan(.561 / asp) * 360 / Math.PI : FOV; camera.updateProjectionMatrix()
    tanH = Math.tan(camera.fov * Math.PI / 360)
    cols = asp < .9 ? 2 : 3; rows = asp < .9 ? 3 : 2
  }
  addEventListener('resize', onResize); resize(); buildPath()
  function grid(i) {
    const vh = 2 * GZ * tanH, vw = vh * asp, gw = vw * (cols === 3 ? .74 : .88), gap = gw * .017
    const cw = (gw - gap * (cols - 1)) / cols, ch = cw / (CARD_W / CARD_H), gh = ch * rows + gap * 1.6 * (rows - 1)
    const c = i % cols, r = Math.floor(i / cols)
    return { x: -gw / 2 + cw / 2 + c * (cw + gap), y: gh / 2 - ch / 2 - r * (ch + gap * 1.6), w: cw, h: ch, vw, vh, c, r }
  }


  /* ---------- pose ---------- */
  const op = new THREE.Vector3(), ot = new THREE.Vector3(), up = new THREE.Vector3(), Y = new THREE.Vector3(0, 1, 0), vp = new THREE.Vector3()
  function poseRibbon(c, head) {
    const pos = c.geo.attributes.position, centre = head - c.i * STEP
    for (let iy = 0; iy <= NY; iy++) for (let ix = 0; ix <= NX; ix++) {
      const k = iy * (NX + 1) + ix, lu = ix / NX - .5, lv = .5 - iy / NY
      at(centre + lu * CARD_W, op, ot)
      // keep the sheet upright, leaning a little into the turn
      up.copy(Y).addScaledVector(ot, -Y.dot(ot)).normalize()
      vp.copy(op).addScaledVector(up, lv * CARD_H)
      pos.setXYZ(k, vp.x, vp.y, vp.z)
    }
    pos.needsUpdate = true
  }
  function poseGrid(c, q) {
    const g = grid(c.i), pos = c.geo.attributes.position
    const dx = (g.c - (cols - 1) / 2) * 1.2 + (cols === 3 && g.c === 1 ? 0 : 0), dy = g.r < rows / 2 ? 1 : -1
    const ox = dx * g.vw * .62 * (1 - q), oy = dy * g.vh * (g.c === 1 ? .95 : .34) * (1 - q), tilt = (1 - q) * .22 * (g.c - 1 || .5) * dy
    const cs = Math.cos(tilt), sn = Math.sin(tilt)
    /* 悬浮：轻微放大 + 朝镜头抬 z（抬到其它卡前面） */
    const h = c.hover * q, sc = 1 + .045 * h, lift = .5 * h
    for (let iy = 0; iy <= NY; iy++) for (let ix = 0; ix <= NX; ix++) {
      const k = iy * (NX + 1) + ix, x = (ix / NX - .5) * g.w * sc, y = (.5 - iy / NY) * g.h * sc
      pos.setXYZ(k, g.x + ox + x * cs - y * sn, g.y + oy + x * sn + y * cs, -GZ - (1 - q) * .6 * Math.sin(ix / NX * Math.PI) + lift)
    }
    pos.needsUpdate = true
    c.rect = g
  }

  const RIB_A = .14, RIB_B = .63

  /* ---------- timeline ---------- */
  /* 进入页面自动播放一次，不再读滚动：整段 3.64 秒（原 5.2s 的 70%），视觉进度 p 从 0 走到 .86
   * （原版 p 的构成：0→.14 标题入场，.14→.63 图片队列飞入字前方 → 飞出字前方，.63→1 落进网格；
   *  .86 时卡片已全部落位、横线展开完毕，.86→1 没有新画面，所以终点取 .86，
   *  让视觉完成时刻与总时长对齐）。
   * 缓起 / 缓收覆盖整条视觉行程：t=0 就从低速起步，t=3.64 时减速到几乎停住；
   * 中段（u≈.471 ≈ 1.71s，卡片贴着镜头掠过标题字前方的那一刻）加子弹时间：高斯钟形把速度压到约 0.1×
   * （归一化后约 0.14×，持续约 1.4 秒），慢动作感明显；
   * 速度曲线数值积分归一化成 warp 表，warp(u) * V_END 就是 p。 */
  const TOTAL = 3.64, V_END = .86
  const WARP_N = 512
  const warp = new Float32Array(WARP_N + 1)
  {
    let acc = 0
    for (let i = 1; i <= WARP_N; i++) {
      const u = (i - .5) / WARP_N
      const rise = .2 + .8 * ease(clamp(u / .12))                 // 开头缓起（从 0.2× 升到 1×）
      const fall = .05 + .95 * (1 - ease(clamp((u - .88) / .12))) // 结尾缓收（降到 0.05×，平滑停住）
      const bullet = 1 - .9 * Math.exp(-(((u - .471) / .2) ** 2)) // 中段子弹时间（高斯钟形，中心约 0.1×，落在 u≈.471 ≈ 1.71s）
      acc += rise * fall * bullet
      warp[i] = acc
    }
    for (let i = 1; i <= WARP_N; i++) warp[i] /= acc
  }
  const warpAt = u => {
    const f = clamp(u) * WARP_N, i = Math.min(WARP_N - 1, Math.floor(f)), k = f - i
    return warp[i] + (warp[i + 1] - warp[i]) * k
  }
  let p = 0, raf = 0, startT = 0, done = false
  function progressAt(t) {
    if (t <= 0) return 0
    if (t >= TOTAL) return V_END
    return warpAt(t / TOTAL) * V_END
  }
  function onResize() { resize(); if (done) render() }

  function render() {
    for (const c of cards) {
      c.mat.uniforms.hover.value = c.hover
      c.mesh.renderOrder = c.hover > .01 ? 10 : 0
    }
    const pp = p
    // headline runs right across the page in opposite directions
    const rise = 1 - out(span(pp, 0, .12))
    const run = mix(-50, 76, span(pp, 0, .58))
    l1.value.style.transform = `translate3d(${run}vw,${rise * 34}vh,0)`
    l2.value.style.transform = `translate3d(${-run}vw,${rise * 34}vh,0)`
    const capA = 1 - span(pp, .52, .57)
    cap.value.style.opacity = capA; cap.value.style.transform = `translate(-50%,calc(-50% + ${rise * 34}vh))`
    const intro = 1 - span(pp, 0, .05)
    for (const el of [hint, pager, cross, glow]) el.value.style.opacity = intro
    rule.value.style.transform = `scaleX(${ease(span(pp, .72, .86))})`
    rule.value.style.top = '50%'
    // ribbon, then the grid
    const pr = span(pp, RIB_A, RIB_B), head = mix(0, PATH_L + cards.length * STEP, pr)
    for (const c of cards) {
      const s = head - c.i * STEP, end = PATH_L - CARD_W
      if (s < end) {
        c.mesh.visible = s > CARD_W; c.rect = null
        if (c.mesh.visible) poseRibbon(c, head)
      } else if (c.i < cols * rows) {
        // each card flies to its slot the moment it leaves the rail
        const st = mix(RIB_A, RIB_B, (end + c.i * STEP) / (PATH_L + cards.length * STEP)), q = out(span(pp, st, st + .13))
        c.mesh.visible = q > .001
        if (c.mesh.visible) poseGrid(c, q)
      } else { c.mesh.visible = false; c.rect = null }
    }
    renderer.render(scene, camera)
  }

  /* ---------- hover ---------- */
  const onPointerMove = e => {
    let hit = null
    if (p > .85) {
      const nx = (e.clientX / W - .5), ny = (.5 - e.clientY / H)
      for (const c of cards) { const g = c.rect; if (!g) continue; const x = nx * g.vw, y = ny * g.vh; if (Math.abs(x - g.x) < g.w / 2 && Math.abs(y - g.y) < g.h / 2) hit = c }
    }
    for (const c of cards) c.tgt = c === hit ? 1 : 0
    if (done) kick()
    const el = nameEl.value
    if (!el) return
    el.style.opacity = hit ? 1 : 0
    if (hit) { el.textContent = hit.title; el.style.transform = `translate(${e.clientX + 14}px,${e.clientY + 16}px)` }
  }
  const onPointerLeave = () => {
    for (const c of cards) c.tgt = 0
    if (done) kick()
    if (nameEl.value) nameEl.value.style.opacity = 0
  }
  stage.value.addEventListener('pointermove', onPointerMove)
  stage.value.addEventListener('pointerleave', onPointerLeave)

  /* ---------- loop ---------- */
  /* 动画结束后 rAF 不常驻：指针移动由 kick() 唤醒，做 hover 平滑插值，收敛即停帧 */
  let running = false
  function kick() {
    if (running) return
    running = true
    raf = requestAnimationFrame(loop)
  }
  function loop(ts) {
    running = false
    if (!startT) startT = ts
    const t = (ts - startT) / 1000
    if (t < TOTAL) {
      p = progressAt(t)
      render()
      running = true
      raf = requestAnimationFrame(loop)
      return
    }
    p = V_END
    done = true
    let moving = false
    for (const c of cards) {
      if (c.hover !== c.tgt) {
        const d = c.tgt - c.hover
        c.hover = Math.abs(d) < .002 ? c.tgt : c.hover + d * .16
        moving = true
      }
    }
    render()
    if (moving) { running = true; raf = requestAnimationFrame(loop) }
  }
  window.scrollTo(0, 0)
  kick()

  teardown = () => {
    cancelAnimationFrame(raf)
    removeEventListener('resize', onResize)
    stage.value?.removeEventListener('pointermove', onPointerMove)
    stage.value?.removeEventListener('pointerleave', onPointerLeave)
    for (const c of cards) { scene.remove(c.mesh); c.geo.dispose(); c.mat.dispose(); c.tex.dispose() }
    renderer.dispose()
    renderer.forceContextLoss()
  }
})

onBeforeUnmount(() => {
  teardown?.()
  teardown = null
})
</script>

<template>
  <div ref="track" id="track" class="vante-root">
    <main ref="stage" class="stage" id="stage">
      <h1 aria-label="Craft in motion">
        <div ref="l1" class="hl" id="l1" aria-hidden="true"><span>CRAFT IN</span></div>
        <div ref="l2" class="hl" id="l2" aria-hidden="true"><span>MOTION</span></div>
      </h1>
      <div ref="cap" id="cap">Exploring ideas through daily design practice.</div>
      <div ref="glow" id="glow"></div>
      <div ref="cross" id="cross"><i>+</i></div>
      <div ref="rule" id="rule"></div>
      <canvas ref="gl" id="gl"></canvas>
      <div ref="hint" id="hint">START A PROJECT &nbsp;→</div>
      <header class="top">
        <div class="logo"><svg viewBox="0 0 22 18"><path d="M11 0l11 18h-6.200L11 9.600 6.200 18H0z"/></svg>Features</div>
        <div ref="pager" id="pager"><span>←</span><span>→</span></div>
        <nav class="acts"><a href="#"><i></i>6 FEATURES</a><a href="#">SHOWREEL<b></b></a></nav>
      </header>
      <footer class="bot">
        <p>六大功能，一个工具</p>
        <div class="mid">ROOT<s>/</s>OTA<s>/</s>RTOS<s>/</s>APPS<s>/</s>9008<s>/</s>MODULES</div>
        <div class="r">VIEW FEATURES</div>
      </footer>
      <div ref="nameEl" id="name"></div>
    </main>
  </div>
</template>

<style scoped>
/* 原版 Vante 的样式原样保留；只做三处作用域化：
 * :root 变量挂到根容器、html/body 的全局规则收进根容器、* 收进根容器子树。
 * 其余选择器（#track / .stage / #l1 …）一字未改。 */
.vante-root{--bg:#0a0a0b;--ink:#f4f1ea;--mid:#8d8b86;--line:rgba(244,241,234,.14)}
.vante-root,.vante-root *,.vante-root *::before,.vante-root *::after{box-sizing:border-box;margin:0;padding:0}
.vante-root{font-family:'Inter Tight',system-ui,sans-serif;color:var(--ink);background:var(--bg);-webkit-font-smoothing:antialiased}
#track{height:100vh;height:100svh}
.stage{position:sticky;top:0;height:100vh;height:100svh;overflow:hidden;background:var(--bg)}
.hl{position:absolute;left:0;right:0;font-weight:400;font-size:clamp(40px,6.7vw,130px);line-height:1;letter-spacing:-.055em;white-space:nowrap;text-align:center}
#l1{top:calc(50% - .98em)}
#l2{top:calc(50% + .03em)}
#l1 span,#l2 span{display:inline-block}
#l1 span{margin-right:15vw}
#l2 span{margin-left:15vw}
#cap{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);width:15em;text-align:center;font-size:clamp(9px,.74vw,13px);font-weight:500;line-height:1.3;letter-spacing:.03em;text-transform:uppercase;color:var(--ink)}
#gl{position:absolute;inset:0;width:100%;height:100%;display:block}
.top{position:absolute;left:32px;right:32px;top:26px;display:flex;align-items:center;justify-content:space-between;pointer-events:none}
.top{justify-content:flex-start}.acts{margin-left:auto}
#pager{display:flex;margin:-26px 0 0 28px;pointer-events:auto}
#pager span{display:grid;place-items:center;width:44px;height:50px;border:1px solid var(--line);border-top:0;margin-left:-1px;font:400 11px 'IBM Plex Mono',monospace;color:var(--mid)}
#glow{position:absolute;left:0;right:0;top:0;height:42%;background:linear-gradient(rgba(244,241,234,.1),rgba(244,241,234,0))}
#cross{position:absolute;left:32px;right:32px;top:37.5%;height:1px;background:var(--line)}
#cross i{position:absolute;left:50%;top:-.62em;margin-left:-.3em;font:400 13px 'IBM Plex Mono',monospace;color:var(--mid);background:var(--bg);padding:0 .3em;line-height:1.2}
.logo{display:flex;align-items:center;gap:9px;font-size:19px;font-weight:600;letter-spacing:.09em}
.logo svg{width:22px;height:18px;fill:var(--ink)}
.acts{display:flex;align-items:center;gap:7px;pointer-events:auto}
.acts a{display:flex;align-items:center;gap:9px;height:32px;padding:0 15px;border:1px solid rgba(244,241,234,.55);border-radius:99px;color:var(--ink);text-decoration:none;font-size:12px;font-weight:500;letter-spacing:.06em;transition:background .2s,color .2s}
.acts a:hover{background:var(--ink);color:var(--bg)}
.acts a i{width:6px;height:6px;border-radius:50%;background:currentColor}
.acts a b{display:block;width:13px;height:7px;border-top:1px solid currentColor;border-bottom:1px solid currentColor}
/* 原版 hint 在 top:33px 居中，本站顶部居中压着 PillNav 胶囊，下移到胶囊之下避开 */
#hint{position:absolute;left:50%;top:84px;transform:translateX(-50%);font:400 11.5px 'IBM Plex Mono',monospace;letter-spacing:.06em;color:var(--ink);padding-bottom:6px;border-bottom:1px solid var(--line)}
.bot{position:absolute;left:32px;right:32px;bottom:26px;display:grid;grid-template-columns:1fr auto 1fr;align-items:end;font-size:12.5px;line-height:1.35;pointer-events:none}
.bot p{color:var(--ink);max-width:21em;font-weight:500}
.bot .mid{font:400 11.5px 'IBM Plex Mono',monospace;letter-spacing:.06em}
.bot .mid s{text-decoration:none;color:var(--mid);margin:0 .9em}
.bot .r{justify-self:end;display:flex;gap:12px;align-items:center;font:400 11.5px 'IBM Plex Mono',monospace;letter-spacing:.06em}
.bot .r:after{content:"";width:22px;height:1px;background:var(--ink)}
#rule{position:absolute;left:3.5vw;right:3.5vw;top:50%;height:1px;background:var(--line);transform-origin:left;transform:scaleX(0)}
#name{position:absolute;left:0;top:0;padding:6px 11px;background:var(--ink);color:var(--bg);border-radius:99px;font-size:11.5px;font-weight:600;letter-spacing:.04em;pointer-events:none;opacity:0;transition:opacity .16s;white-space:nowrap}
@media (max-width:760px){
  /* 本站窄屏：顶部是 PillNav 胶囊、左下角是竖排 dock，Vante 的顶栏与页脚让位 */
  .top{left:18px;right:18px;top:76px}.top .acts{display:none}
  .bot{left:76px;right:18px;bottom:18px;grid-template-columns:1fr auto}.bot .mid{display:none}
  #hint,#pager{display:none}.bot p{display:none}
}
</style>
