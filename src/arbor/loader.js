/**
 * 花海场景引擎加载器（移植自 E:\testing\src\valley\loader.js）。
 *
 * chunks.js 是自带的 three.js 场景包（约 8MB），放在 public/valley 下由
 * <script> 按需加载：不进 Vite 打包图，也不拖首屏主包。
 * 路径拼 BASE_URL，GitHub Pages 子路径部署时也能取到。
 *
 * 引擎实例在整个站点生命周期内只构造一次：
 * 首页卸载（切到 dock 页或 /issue）时挂起 —— 停 rAF、摘掉 window 监听、
 * 把 canvas 从 DOM 摘下保留引用；再次挂载时接续 —— 把 canvas 插回新容器、
 * 恢复监听与渲染循环，不重建 WebGL、不重新加载资源、不重播入场镜头。
 */
let enginePromise = null

export function loadValleyEngine() {
  if (enginePromise) return enginePromise
  enginePromise = new Promise((resolve, reject) => {
    const s = document.createElement('script')
    s.src = `${import.meta.env.BASE_URL}valley/chunks.js`
    s.async = true
    s.onload = () => {
      try {
        window.webpackChunk_N_E = window.webpackChunk_N_E || []
        window.webpackChunk_N_E.push([[90001], {}, function (r) { window.__req = r }])
        window.__req(889)
        resolve({ Valley: window.__GE.et(), audioStore: window.__GE.Y() })
      } catch (e) {
        enginePromise = null
        reject(e)
      }
    }
    s.onerror = () => {
      enginePromise = null
      s.remove()
      reject(new Error('failed to load valley/chunks.js'))
    }
    document.head.appendChild(s)
  })
  return enginePromise
}

/** 引擎脚本是否已经加载过：用来决定再次进入首页时还要不要亮 loader */
export function isValleyLoaded() {
  return enginePromise !== null
}

/* ── 运行时：单例实例的挂起 / 接续 ───────────────────────────────── */

let instance = null
let canvasEl = null
let audioStore = null
/** 当前挂载方的回调（onReady / onIntro）；挂起时为 null */
let sink = null
/** 挂起态：引擎已构造但当前不在首页 */
let suspended = false
/** 挂载令牌：快速切页时只允许最新一次挂载完成构造 */
let generation = 0

export function getValley() {
  return instance
}

export function getAudioStore() {
  return audioStore
}

/* 音频上下文：挂起时 suspend（音频线程不再解码/输出），接续时 resume（从暂停处继续） */
function suspendAudio() {
  const ctx = audioStore && audioStore()?.audioManager?.audioContext
  if (!ctx || ctx.state !== 'running') return
  ctx.suspend().catch(() => {})
}

function resumeAudio() {
  const ctx = audioStore && audioStore()?.audioManager?.audioContext
  if (!ctx || ctx.state !== 'suspended') return
  ctx.resume().catch(() => {})
}

/**
 * 挂载（首次构造或接续）。
 * @param wrapper  #valley 元素（引擎用作 scroller 的宿主）
 * @param host     .js-canvas-container 元素（canvas 插入点）
 * @param callbacks { onReady, onIntro }
 */
export async function attachValley(wrapper, host, callbacks = {}) {
  sink = callbacks
  const token = ++generation

  if (instance) {
    resumeValley(host)
    return instance
  }

  const engine = await loadValleyEngine()
  /* 等待脚本/加载期间组件已卸载（或又有新的挂载发起）：放弃这次构造 */
  if (token !== generation || !sink) return null

  audioStore = engine.audioStore
  const store = audioStore && audioStore()
  if (store && store.initAudio) store.initAudio()

  instance = new engine.Valley(
    wrapper,
    () => {
      /* 资源加载完成时若组件已切走（挂起中），不要回调、也不要让渲染循环跑起来；
       * 等下次挂载时由 resumeValley 接续 */
      if (suspended) return
      sink?.onReady?.()
    },
    () => {
      if (suspended) return
      sink?.onIntro?.()
    },
  )
  canvasEl = instance.canvas || instance.renderer?.domElement || null
  suspended = false

  /* 包一层 onFrame：挂起期间即使引擎自己拉起了 rAF，下一帧也会立刻停住，
   * 不会在场景尚未构建完成（valleyReady=false）时进入 onFrame 抛错把循环打断 */
  const rawOnFrame = instance.onFrame
  instance.onFrame = () => {
    if (suspended) {
      instance.rafID = null
      return
    }
    rawOnFrame()
  }

  return instance
}

/** 把已构造的引擎接回新容器并恢复渲染循环 */
function resumeValley(host) {
  if (!instance) return
  suspended = false
  if (canvasEl && canvasEl.parentElement !== host) host.prepend(canvasEl)
  resumeAudio()
  document.documentElement.classList.add('homepage')
  window.addEventListener('resize', instance.resize)
  window.addEventListener('pointermove', instance.onMouseMove)
  /* 资源还没加载完（valleyReady=false）时什么都不碰：
   * 等引擎自己的 startRenderValley → startRender 拉起 rAF 与 onLoaded 回调 */
  if (!instance.valleyReady) return
  /* 挂起期间窗口尺寸可能变过：按当前视口重算一次 */
  instance.resize()
  /* 丢掉挂起期间累积的时钟差，避免恢复首帧出现大跳变 */
  instance.clock?.getDelta?.()
  instance.valleyScene?.onFrameStart?.()
  if (!instance.rafID) instance.rafID = window.requestAnimationFrame(instance.onFrame)
}

/** 挂起：停 rAF、停 scroller、摘监听、把 canvas 从 DOM 摘下（保留 WebGL 上下文与资源） */
export function detachValley() {
  sink = null
  generation++
  if (!instance) return
  suspended = true
  window.cancelAnimationFrame(instance.rafID)
  instance.rafID = null
  instance.valleyScene?.onFramePause?.()
  window.removeEventListener('resize', instance.resize)
  window.removeEventListener('pointermove', instance.onMouseMove)
  /* 清掉 resize 里挂的一次性 setTimeout，挂起期间不再跑 updateSize */
  window.clearTimeout(instance.resizeTimeout)
  window.clearTimeout(instance.valleyScene?.resizeTimeout)
  /* 背景音乐随音频上下文一起暂停，恢复时接续 */
  suspendAudio()
  document.documentElement.classList.remove('homepage')
  canvasEl?.remove()
}
