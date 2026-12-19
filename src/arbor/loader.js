/**
 * 花海场景引擎加载器（移植自 E:\testing\src\valley\loader.js）。
 *
 * chunks.js 是自带的 three.js 场景包（约 8MB），放在 public/valley 下由
 * <script> 按需加载：不进 Vite 打包图，也不拖首屏主包。
 * 路径拼 BASE_URL，GitHub Pages 子路径部署时也能取到。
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
