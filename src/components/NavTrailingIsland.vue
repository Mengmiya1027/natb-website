<script setup>
/**
 * 顶栏右端的灵动岛。
 *
 * 一镜到底：全程只有 .island 这**一个**元素。收起时它正是胶囊右端那颗圆
 * （44×44、圆角 22、背景就是胶囊的 --pn-surface）；点开后同一个元素一路变形到
 * 视口水平中心、顶栏下方，尺寸与圆角同步长成卡片。中间没有任何替换或交叉淡入。
 *
 * 为此它必须 teleport 到 body 并 position: fixed：
 *   - .dock 带 transform（入场翻入），会让 fixed 的包含块变成它自己；
 *   - 顶栏胶囊是 inline-flex，塞在里面的元素挪不出可视结构。
 * 收起态在胶囊里留一个同尺寸的占位，只为撑住 PillNav 的宽度计算
 * （PillNav.vue:602 量 trailing.offsetWidth）；展开时占位收归 0，
 * 胶囊因此变短，再由 .dock 的 flex 居中自动重新居中。
 *
 * 过渡算法照搬 FlClash 的弹出菜单（prism_ui/lib/popup.dart:104-119, 767-820）：
 * 不是整体缩放，而是「中心 / 宽 / 高 / 圆角」四路各自插值，配两组独立弹簧。
 *
 *   开门   stiffness 240, ratio 0.44
 *   抽角   stiffness 190, ratio 0.50   （滞后 12% 行程起步）
 */
import { nextTick, onBeforeUnmount, onMounted, ref } from 'vue'

defineOptions({ name: 'NavTrailingIsland' })

defineProps({
  label: { type: String, default: '快捷面板' },
  /** 收起态那颗圆里的图标 */
  icon: { type: String, default: '' }
})

const emit = defineEmits(['collapse'])

const OPEN_K = 180
const OPEN_Z = 0.66
const CLOSE_K = 200
const CLOSE_Z = 0.78

/* 顶栏收缩用独立弹簧，临界阻尼（ζ=1，零过冲）。
 * 它只负责把宽度从 44 平滑收到 0，不参与面板那三下回摆 ——
 * 共用面板曲线时，p 过冲再回落会把顶栏宽度在 0 和 2px 之间反复撑开，
 * 那就是「跟着鬼畜」的来源。
 * 刚度比面板高：顶栏只是让位，收完就停（约 0.7s），不必陪面板走满 0.85s。 */
const BAR_K = 220
const BAR_Z = 1

const CARD_RADIUS = 28
/* 面板里现在装的是横向播放条（封面 48 + 间距 + 曲目信息 + 5 个控制钮），
 * 320 太窄，凑到 376 才够让「曲名不截断、控制组不换行」。 */
/* 面板的目标宽度。只作为首帧兜底，实际以 .island__card 的实测为准 */
const CARD_WIDTH = 376
const GAP = 10
const FALLBACK_SIZE = 44
const FALLBACK_HEIGHT = 132

const open = ref(false)
const ready = ref(false)
const hostRef = ref(null)
const islandRef = ref(null)
const cardRef = ref(null)
const faceRef = ref(null)

let raf = 0
let last = 0
let progress = 0
let progressV = 0
let cardW = CARD_WIDTH
let cardH = FALLBACK_HEIGHT
let anchor = null
let barProgress = 0
let barV = 0
let lastEmitted = -1
let settleObserver = null
let trackTimer = 0
let cardObserver = null
let themeVars = {}

const reduceMotion = () =>
  typeof window !== 'undefined' &&
  window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v)

/** 三次贝塞尔：a 起点 → c1/c2 控制点 → b 终点，p 为该段进度 */
function bezier(a, c1, c2, b, p) {
  const c = clamp01(p)
  const u = 1 - c
  const k1 = 3 * u * u * c
  const k2 = 3 * u * c * c
  const k3 = c * c * c
  return {
    cx: u * u * u * a.cx + k1 * c1.cx + k2 * c2.cx + k3 * b.cx,
    cy: u * u * u * a.cy + k1 * c1.cy + k2 * c2.cy + k3 * b.cy
  }
}

/** 圆角：从触发圆的半径平滑收到卡片圆角，单调，绝不回头 */
function radiusOf(p) {
  const t = clamp01(p)
  const eased = t * t * (3 - 2 * t)
  return FALLBACK_SIZE / 2 + (CARD_RADIUS - FALLBACK_SIZE / 2) * eased
}

/** 收起态那颗圆在视口里的位置。展开时占位宽 0，退回到它的左边缘 */
/* 量那颗圆在视口里的位置。宽度由 render() 逐帧改写，所以尺寸一律取
 * 胶囊高度（--pn-h），不能拿 host 当宽度来源，否则自己改写自己、会自激。 */
function measure() {
  const rect = hostRef.value?.getBoundingClientRect?.()
  if (!rect) return anchor
  const size = rect.height || FALLBACK_SIZE
  /* host 左边缘固定，圆就贴在这条边上；宽度收缩时圆心不会漂 */
  return { size, cx: rect.left + size / 2, cy: rect.top + rect.height / 2 }
}

function render() {
  const el = islandRef.value
  const card = cardRef.value
  if (!el || !anchor) return

  const p = progress
  const size = anchor.size
  const w = size + (cardW - size) * p
  const h = size + (cardH - size) * p
  /* 轨迹是一条三次贝塞尔曲线：先向下沉，再向左甩到视口中心。
   * 两个控制点都放在触发圆那一列的下方，于是切线先朝下、后转左，
   * 全程 C1 连续，没有折角。 */
  const targetCx = window.innerWidth / 2
  const targetCy = anchor.cy + size / 2 + GAP + cardH / 2
  /* 控制点 1 压在触发圆正下方 → 起手几乎垂直向下；
   * 控制点 2 贴着终点左侧 → 收尾转为水平。两次转向都在曲线里完成。 */
  const c1 = { cx: anchor.cx, cy: targetCy - (targetCy - anchor.cy) * 0.15 }
  const c2 = { cx: targetCx + (anchor.cx - targetCx) * 0.25, cy: targetCy }
  const path = bezier(anchor, c1, c2, { cx: targetCx, cy: targetCy }, p)
  const cx = path.cx
  const cy = path.cy

  /* 圆角只由形变量 p 决定，是一条单调 smoothstep：
   * 起点 = 那颗圆的半径，终点 = 卡片圆角，中段平滑、两端斜率为 0。
   *
   * 原来写的是 min(w/2, ...) —— 让圆角跟着宽高走。但 w/h 本身在高速变化
   * （还带过冲回摆），圆角就成了它的函数，每帧抖动 3px 以上。
   * 阻尼再大也压不住，因为抖动源不是弹簧，是这个耦合。 */
  const radius = radiusOf(p)

  /* 同一个元素、同一个 transform：位置、尺寸、圆角一起走，没有第二层 */
  el.style.transform = `translate3d(${cx - w / 2}px, ${cy - h / 2}px, 0)`
  el.style.width = `${w}px`
  el.style.height = `${h}px`
  el.style.borderRadius = `${Math.max(0, radius)}px`

  /* 图标与内容交叉淡化，重心放在行程中段：
   * 图标先退（0.15~0.55），内容后进（0.45~0.85），两者在 0.5 附近交接，
   * 中间那一瞬容器还是圆/药丸，所以看不出「换过一次」。 */
  if (card) {
    const vis = clamp01((p - 0.45) / 0.4)
    card.style.opacity = `${vis}`
    card.style.pointerEvents = vis > 0.6 ? 'auto' : 'none'
  }
  const face = faceRef.value
  if (face) {
    face.style.opacity = `${1 - clamp01((p - 0.15) / 0.4)}`
  }
  /* 展开时占位收到 0 还不够：父级 inline-flex 的 gap 依然占着一份空隙，
   * 而左侧 logo 是紧贴内边距的，于是右端凭空多出约 9px、内容重心左移 4px。
   * 所以收到 0 之后再多吃掉一份 gap（width 不允许负值，用负 margin 实现）。 */
  const host = hostRef.value
  if (host) {
    const t = clamp01(barProgress)
    host.style.width = `${size * (1 - t)}px`
    host.style.marginRight = `${-10 * t}px`
    /* 顶栏的重心补偿必须跟着这个进度走，不能跟着 open 布尔走：
     * 布尔在点击瞬间就翻转，而占位要过一会儿才真的收缩完，
     * 提前补偿会让胶囊在没有任何位移理由的时候先跳一下。 */
    if (Math.abs(t - lastEmitted) > 0.004) {
      lastEmitted = t
      emit('collapse', t)
    }
  }

  /* 这一个元素自己就是按钮：什么时候都得可点，否则收起后那颗圆点不动 */
  el.style.pointerEvents = 'auto'
}

function step(now) {
  raf = 0
  const dt = last ? Math.min(0.05, (now - last) / 1000) : 1 / 60
  last = now

  const target = open.value ? 1 : 0
  const steps = Math.ceil(dt / (1 / 240))
  const h = dt / steps
  let busy = false

  /* 方向不对称：展开要猛（过冲明显），收起要软（别反向穿透、别拖）。
   * 同一组参数两头用会让收场那颗小圆反弹过头，看起来很廉价。 */
  const k = open.value ? OPEN_K : CLOSE_K
  const z = open.value ? OPEN_Z : CLOSE_Z
  for (let i = 0; i < steps; i++) {
    progressV += (-k * (progress - target) - 2 * z * Math.sqrt(k) * progressV) * h
    progress += progressV * h
  }

  /* 不做任何强制归位：让弹簧自己走完。
   * 之前这里有个「够近就钉死」的吸附，在速度还很高时就把它按停，
   * 观感就是「跑到一半突然定住」—— 那正是收尾发僵的原因。 */
  /* 顶栏追 progress，但用自己的临界阻尼：全程单调，不回摆 */
  for (let i = 0; i < steps; i++) {
    barV += (-BAR_K * (barProgress - target) - 2 * BAR_Z * Math.sqrt(BAR_K) * barV) * h
    barProgress += barV * h
  }

  if (Math.abs(progress - target) > 0.0005 || Math.abs(progressV) > 0.005) busy = true
  if (Math.abs(barProgress - target) > 0.0005 || Math.abs(barV) > 0.005) busy = true

  render()

  if (busy) {
    if (!document.hidden) raf = requestAnimationFrame(step)
    return
  }
  /* 收敛时不要再硬赋 progress = target：那会把残余位移一次性抹平，
   * 又制造一次「突然停」。阈值已经收到 0.0005，此刻本来就贴着目标。 */
  progressV = 0
  render()
}

function wake() {
  if (document.hidden) {
    progress = open.value ? 1 : 0
    progressV = 0
    barProgress = open.value ? 1 : 0
    barV = 0
      render()
    return
  }
  if (!raf) {
    last = 0
    raf = requestAnimationFrame(step)
  }
}

/* 主题变量写在 .pill-nav 上，teleport 到 body 后继承不到，抄一份 */
function readTheme() {
  const el = hostRef.value?.closest?.('.pill-nav') || document.documentElement
  const cs = getComputedStyle(el)
  const out = {}
  for (const key of ['--pn-surface', '--pn-solid', '--pn-shadow', '--pn-edge', '--pn-rim', '--pn-strong', '--pn-text']) {
    const v = cs.getPropertyValue(key).trim()
    if (v) out[key] = v
  }
  return out
}

async function toggle() {
  const next = !open.value
  if (next) {
    anchor = measure()
    themeVars = readTheme()
  }
  /* 收起不回量：此刻占位还卡在 width:0，要等顶栏弹簧把它撑回来，
   * 量到的是中间值，元素会从错的地方飞回。用展开时记下的那颗圆的坐标即可。 */
  open.value = next
  await nextTick()

  if (next) {
    /* 面板尺寸由内容决定，不写死。
     * 这里先量一次给动画起点用，之后由 ResizeObserver 持续跟。
     * 写死的话换一首歌、多一行错误提示，高度就对不上，内容会被裁。 */
    syncCardSize()
  }

  if (reduceMotion()) {
    progress = next ? 1 : 0
    progressV = 0
    barProgress = next ? 1 : 0
    barV = 0
      render()
    return
  }
  wake()
}

/** 量内容的真实尺寸。宽度同样不写死：面板本身由 CSS 定宽，这里读实际值 */
function syncCardSize() {
  const el = cardRef.value
  if (!el) return
  const w = el.offsetWidth
  const h = el.offsetHeight
  let changed = false
  if (w && Math.abs(w - cardW) > 0.5) {
    cardW = w
    changed = true
  }
  if (h && Math.abs(h - cardH) > 0.5) {
    cardH = h
    changed = true
  }
  /* 展开状态下内容变了要立刻重绘，否则面板停在旧尺寸 */
  if (changed && open.value) render()
}

/* 卡片内部的按钮（比如「管理歌单」）会在自己的 handler 里同步收起面板，
 * 事件随后冒泡到 .island 的点击处理上。若那里再按 open 判断一次，
 * 读到的已经是翻转后的 false，于是又把它打开一遍 —— 表现就是「点了不收」。
 * 所以这里按事件来源判定：来自卡片内部的一律不切换。 */
function onIslandClick(e) {
  if (cardRef.value?.contains(e.target)) return
  toggle()
}

function close() {
  if (open.value) toggle()
}

function onResize() {
  anchor = measure()
  render()
}

/* 收起态要一直跟着占位走：顶栏入场是 1.2s 的 3D 翻转，rAF 期间位置一直在变 */
/* 只在动画停稳之后校正：动画进行中 host 宽度正被 render() 改写，
 * 此刻重测会把中间值当成锚点。 */
function syncClosed() {
  if (raf) return
  if (open.value) return
  anchor = measure()
  render()
}

/* 收起过程中占位从 0 撑回 44px，胶囊同时在重新居中 —— 那颗圆的落点一直在动，
 * 所以收起时要每帧重量，而不是用展开时记下的静止坐标。 */
/* 收起时锚点必须冻结：展开时记下的那颗圆的位置就是它该回去的地方。
 * 中途重测会把「正在收缩的 host」当成新锚点，落点就会一路右移。 */


function onDocPointer(e) {
  if (!open.value) return
  if (islandRef.value?.contains(e.target) || hostRef.value?.contains(e.target)) return
  close()
}

function onKey(e) {
  if (e.key === 'Escape' && open.value) close()
}

onMounted(async () => {
  themeVars = readTheme()
  anchor = measure()
  ready.value = true
  /* 首帧就要把样式写上：否则收起态那颗圆停在默认尺寸和 0,0 */
  await nextTick()
  render()

  /* 内容一变面板就跟着变高变矮：换歌、切平台、冒出错误提示都会改高度，
   * 高度写死的话这些内容会被裁掉。
   * 观察器挂在 .island__card 上（它随外层 ready 一起渲染，始终存在）。 */
  cardObserver = new ResizeObserver(() => syncCardSize())
  if (cardRef.value) {
    cardObserver.observe(cardRef.value)
    /* 首帧就把真实尺寸记下来，否则动画起点用兜底值，一开就抽一下 */
    syncCardSize()
  }

  /* 顶栏入场是 1.2s 的 3D 翻转，期间 .dock 带 transform，
   * 会让 position:fixed 以它为基准，那颗圆会飘到视口外。
   * 用一个自驱循环跟住它，直到位置不再变化才停。 */
  let lastPos = ''
  const track = () => {
    if (!hostRef.value) return
    syncClosed()
    const r = hostRef.value.getBoundingClientRect()
    const pos = `${Math.round(r.left)},${Math.round(r.top)}`
    if (pos !== lastPos) {
      lastPos = pos
      trackTimer = requestAnimationFrame(track)
    } else {
      trackTimer = 0
    }
  }
  trackTimer = requestAnimationFrame(track)
  window.addEventListener('pointerdown', onDocPointer)
  window.addEventListener('keydown', onKey)
  window.addEventListener('resize', onResize)
  window.addEventListener('scroll', syncClosed, { passive: true })
  /* 顶栏入场是 1.2s 的 3D 翻转，NavBar 在 1400ms 时给 .navbar 落 is-settled
   * 并撤掉 transform。那一刻占位会跳到最终位置，必须跟着重算一次。 */
  const navbar = hostRef.value?.closest?.('.navbar')
  if (navbar) {
    settleObserver = new MutationObserver(syncClosed)
    settleObserver.observe(navbar, { attributes: true, attributeFilter: ['class'] })
  }
})

onBeforeUnmount(() => {
  if (raf) cancelAnimationFrame(raf)
  if (trackTimer) cancelAnimationFrame(trackTimer)
  cardObserver?.disconnect()
  cardObserver = null
  window.removeEventListener('pointerdown', onDocPointer)
  window.removeEventListener('keydown', onKey)
  window.removeEventListener('resize', onResize)
  window.removeEventListener('scroll', syncClosed)
  settleObserver?.disconnect()
  settleObserver = null
})
</script>

<template>
  <span ref="hostRef" class="island-host" :data-open="open ? '' : undefined" aria-hidden="true" />

  <button
    type="button"
    class="island-trigger"
    :aria-expanded="open ? 'true' : 'false'"
    :aria-label="label"
    :tabindex="open ? -1 : 0"
    @click="toggle"
  />

  <Teleport to="body">
    <!-- 唯一的那一个元素：从圆一路长成面板 -->
    <div
      v-if="ready"
      ref="islandRef"
      class="island"
      :class="{ 'is-open': open }"
      :style="themeVars"
      @click="onIslandClick"
    >
      <!-- 两层始终同时存在，透明度由进度逐帧驱动：
           用 v-if/v-else 会让图标和文字在 open 翻转的那一帧硬切，看着很脏。 -->
      <div ref="cardRef" class="island__card">
        <slot :close="close" />
      </div>
      <div ref="faceRef" class="island__face">
        <img :src="icon" alt="" draggable="false" />
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
/* 宽度不用 CSS transition：它必须和面板同一帧、同一条弹簧曲线收缩，
 * 否则胶囊变短和面板长大成了两件事，「一镜到底」就断了。
 * 这里只给收尾值，逐帧宽度由 render() 写入。 */
.island-host {
  display: block;
  flex: none;
  width: var(--pn-h, 44px);
  height: var(--pn-h, 44px);
}

/* 实测：左空隙 0、右空隙 9（gap 的残留），内容重心因此左移 4px。
 * host 宽度已被内联样式压到 0，负 margin 在 inline-flex 里抵消不掉那圈 gap，
 * 所以这里不再用 margin，交给 render() 按实际差值把胶囊整体右推。 */

/* 透明热区：盖在那颗圆上接管点击，本身不可见 */
.island-trigger {
  position: fixed;
  width: var(--pn-h, 44px);
  height: var(--pn-h, 44px);
  padding: 0;
  border: 0;
  background: transparent;
  cursor: pointer;
  -webkit-tap-highlight-color: transparent;
  opacity: 0;
  pointer-events: none;
}

/* ── 唯一的那一个元素 ──
 * 位置 / 尺寸 / 圆角全部由脚本每帧写内联，这里只给静态外观。 */
.island {
  position: fixed;
  top: 0;
  left: 0;
  z-index: 2147482010;
  display: block;
  box-sizing: border-box;
  /* 收起态必须是原来那颗占位圆的样子：半透明玻璃底，不是实色，
   * 否则看上去就是一颗黑圆。展开后由 .is-open 换成实色卡片。 */
  background: var(--pn-surface, rgba(38, 35, 46, 0.66));
  box-shadow: var(--pn-shadow, 0 22px 44px -20px rgba(0, 0, 0, 0.8));
  /* 形变途中把内容裁在里面：圆长成卡片时不会漏出边角 */
  overflow: hidden;
  /* 卡片是 absolute 且定宽，父级高度由脚本每帧写入，
   * 所以 offsetHeight 量的始终是卡片自身内容高度，不会被 44px 卡住 */
  cursor: pointer;
  /* 尺寸与圆角每帧变，都是不可合成属性，写 will-change 无效 */
}

/* 原来占位圆上的那圈内描边 + 内高光，换成伪元素挂在同一个盒子上 */
.island::after {
  content: '';
  position: absolute;
  inset: 0;
  border-radius: inherit;
  box-shadow:
    inset 0 0 0 1px var(--pn-edge, rgba(255, 255, 255, 0.08)),
    inset 0 1px 0 var(--pn-rim, rgba(255, 255, 255, 0.07));
  pointer-events: none;
}

.island.is-open {
  background: var(--pn-solid, #26232e);
  cursor: default;
}

.island.is-open::after {
  opacity: 0;
}

/* 卡片内容：铺满面板，不参与形变，也不能反过来撑大外框。
 * 宽高写死为末态尺寸 —— 若用 inset:0 跟随父级，
 * 量到的永远是形变中的当前尺寸，面板就永远长不大。
 * 透明度不写 transition：它由 render() 逐帧写入，交给 CSS 再过渡一次会拖影。 */
.island__card {
  position: absolute;
  top: 0;
  left: 0;
  /* 关键：高度必须由内容自己决定，不能继承父级（44px 的圆）的高度。
   * 父级高度是脚本逐帧写的，若卡片跟着走，收起时量到的就是被裁过的矮值，
   * 展开后再由 ResizeObserver 纠正 —— 表现就是「点开后突然长高一截」。 */
  height: max-content;
  /* 宽度只在这里定义一次：面板宽度由脚本按这个实测值写入，
   * 两处各写一个数字迟早会不同步 */
  width: var(--island-card-w, 376px);
  box-sizing: border-box;
  padding: 14px 16px;
  /* 不写 display:flex + gap：这个容器的子项是插槽内容，条数不可控。
   * 插槽里只要有 Teleport 之类的空锚点节点，flex 的 gap 会把它算成一项，
   * 凭空多出一段间距（实测就是面板底部多 10px）。
   * 插槽内容由 BGMusic 的 .np 自己排，这里只当一层带 padding 的壳。 */
  display: block;
  opacity: 0;
  /* 收起态不显示，但仍要有布局高度供 offsetHeight 量取 */
  pointer-events: none;
}

/* 收起态那颗圆里的图标。absolute + inset:0 让它精确铺满 44×44，
 * 不参与父级 grid 的轨道计算（否则会把圆撑大）。
 * 透明度同样由 render() 驱动，与卡片交叉淡化。 */
.island__face {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  opacity: 1;
  pointer-events: none;
}

.island__face img {
  display: block;
  width: calc(100% - 8px);
  height: calc(100% - 8px);
  border-radius: 999px;
  object-fit: cover;
}
</style>
