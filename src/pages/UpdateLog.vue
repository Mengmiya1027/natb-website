<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useAnimationStore } from '@/stores/animation'
import { useUpdateLog } from '@/utils/updateLog'
// 标签图标要按 kind 动态取，只能显式导入组件（模板里的 <i-xxx> 是静态解析的）
import IconSparkles from '~icons/lucide/sparkles'
import IconZap from '~icons/lucide/zap'
import IconWrench from '~icons/lucide/wrench'

/**
 * 更新记录：左侧是当前版本的文字清单，右侧是移植自 cards 页面的 3D 卡片堆。
 * 最新版排在最前，index 指向正在看的那版；卡片堆、左栏文字、页脚指示条共用同一个 index。
 * 版本日志本身不在这份文件里：整份清单来自 public/json/UpdateLog.json，
 * 「项目信息」页那行版本号读的是同一份清单的第一条（最新排在最前）。
 */
const { status: logStatus, releases, error: loadError } = useUpdateLog()

const STATE_TEXT = { unread: '未读', reading: '阅读中', read: '已读' }

// 新增最亮、优化次之、修复最轻，预告沿用火花
const KIND_ICON = { new: IconSparkles, opt: IconZap, fix: IconWrench, soon: IconSparkles }

// 正文里的官网地址要能点
const URL_RE = /(https?:\/\/[^\s，。；]+)/
const withParts = (item) => ({
  ...item,
  parts: item.text
    .split(URL_RE)
    .filter(Boolean)
    .map((piece) => (URL_RE.test(piece) ? { link: piece } : { text: piece })),
})

/* 头尾两张特殊卡：预告排在最前，收尾垫在最后，两张都不算版本。 */
const SOON = {
  version: 'Coming Soon~',
  dark: true,
  folio: 'next',
  count: '筹备中',
  items: [
    { kind: 'soon', tag: '预告', text: '下一版还在打磨，加紧制作中~' },
    { kind: 'soon', tag: '计划', text: '继续加厚机型兼容性与 ROOT 成功率' },
    { kind: 'soon', tag: '待定', text: '想加什么功能，去官网留言就行' },
  ],
}

const END = {
  version: 'No More~',
  dark: true,
  end: true,
  folio: 'end',
  sub: '——我也是有底线的——',
  count: '到此为止',
  items: [],
}

/* ===== 数据三态 ===== */
const ready = computed(() => logStatus.value === 'ready' && releases.value.length > 0)
const stateText = computed(() => {
  if (logStatus.value === 'error') return '版本数据加载失败'
  return logStatus.value === 'ready' ? '暂无更新记录' : '正在读取版本数据'
})
const stateSub = computed(() =>
  logStatus.value === 'error'
    ? '没能读到 public/json/UpdateLog.json' + (loadError.value ? '（' + loadError.value + '）' : '') + '，稍后刷新页面再试'
    : '版本清单来自 public/json/UpdateLog.json',
)

// 数据到了才把两张特殊卡夹上去：预告在最前、收尾垫最后，中间的版本一律按日期倒序
const CARDS = computed(() =>
  [SOON, ...releases.value, END].map((release) => ({ ...release, items: release.items.map(withParts) })),
)
const TOTAL = computed(() => CARDS.value.length)
const PUBLISHED = computed(() => CARDS.value.filter((card) => !card.dark))
const RELEASE_COUNT = computed(() => releases.value.length)
const METER_ITEMS = computed(() =>
  CARDS.value.map((card, i) => ({ card, i })).filter((entry) => !entry.card.dark),
)
// 页眉的横跨区间只算已发布的版本
const NEWEST = computed(() => PUBLISHED.value[0])
const OLDEST = computed(() => PUBLISHED.value[PUBLISHED.value.length - 1])

// index 即进度：0 是预告，末尾是收尾，开局停在第一个带版本号的
const index = ref(1)
const current = computed(() => CARDS.value[index.value] ?? null)
const isLong = (text) => (text?.length ?? 0) > 8

/* 每版一组主题色：卡面光斑取这两色。cards 原本的 7 段外部视频每个 20MB+，
 * 这里改成站点底图 + 渐变，离线可用，也不给首屏增加体积。 */
const TINTS = [
  ['#ffb347', '#ff5f1f'],
  ['#4f8bff', '#22d3ee'],
  ['#a78bfa', '#ec4899'],
  ['#34d399', '#0ea5e9'],
  ['#fbbf24', '#f43f5e'],
  ['#38bdf8', '#6366f1'],
  ['#f472b6', '#8b5cf6'],
  ['#94a3b8', '#334155'],
]

/* ===== 入场的时间表 =====
 * 与 Features 页同一套做法：阶梯只写这一份，注入成 --enter-* / --enter-dur 交给 CSS。
 * 开场还在演就先按住整页，字一落位再从零起跑；少动效时两个开关都不开，直接停在终态。 */
const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches ?? false
const anim = useAnimationStore()
const gated = ref(!reduceMotion && anim.isIntro)
const entering = ref(!reduceMotion && !anim.isIntro)
// 开场迟迟不落位也要放行：页面不能一直空着
const GATE_MAX = 5000
let enterTimer = 0
let enterGate = 0
let stopGate = null

const ENTER = { head: 0, panel: 140, cards: 220, cardStep: 70, foot: 720 }
const ENTER_DUR = 620
const CARD_STEP_MAX = computed(() => Math.max(...CARDS.value.map((_, i) => Math.abs(i - index.value))))
const ENTER_END = computed(() => ENTER.cards + ENTER.cardStep * CARD_STEP_MAX.value + ENTER_DUR + 40)
const ms = (v) => v + 'ms'
const enterVars = {
  '--enter-head': ms(ENTER.head),
  '--enter-panel': ms(ENTER.panel),
  '--enter-cards': ms(ENTER.cards),
  '--enter-card-step': ms(ENTER.cardStep),
  '--enter-foot': ms(ENTER.foot),
  '--enter-dur': ms(ENTER_DUR),
}

/** 收尾：动画整批撤掉，元素回落到的静态样式就是动画终态，交接不跳 */
function finishEntrance() {
  if (enterTimer) {
    clearTimeout(enterTimer)
    enterTimer = 0
  }
  if (!entering.value && !gated.value) return
  entering.value = false
  gated.value = false
}

/** 从「按住」切到「起跑」：同一帧里换类，各条时间轴都从 0% 开始 */
function openEntrance() {
  gated.value = false
  entering.value = true
  enterTimer = window.setTimeout(finishEntrance, ENTER_END.value)
}

/** 入场没收干净就要切版：先把它收干净，切换才是终态对终态的 */
function ensureSettled() {
  if (entering.value) finishEntrance()
}

// 卡片主题与入场错峰，只在 index / entering 变化时重算
const CARD_STYLES = computed(() =>
  CARDS.value.map((_, i) => {
    const [a, b] = TINTS[i % TINTS.length]
    const style = { '--tint': a, '--tint-2': b }
    if (entering.value) style['--enter-i'] = Math.abs(i - index.value)
    return style
  }),
)

// 正在看之前是已看过，之后是没看过
const stateOf = (i) => (i === index.value ? 'reading' : i < index.value ? 'read' : 'unread')
const STATES = computed(() => CARDS.value.map((_, i) => stateOf(i)))
const canPrev = computed(() => index.value < TOTAL.value - 1) // 还有没看过的（更早）
const canNext = computed(() => index.value > 0) // 还有已看过的（更新）

function goPrev() {
  ensureSettled()
  if (canPrev.value) index.value += 1
}
function goNext() {
  ensureSettled()
  if (canNext.value) index.value -= 1
}
/** 点堆里的卡、点页脚的指示条都走这里：直接跳到那一版，不逐版推进 */
function goTo(i) {
  if (i < 0 || i >= TOTAL.value || i === index.value) return
  ensureSettled()
  index.value = i
}

/* ===== 3D 卡片堆（移植自 cards 页面） =====
 * 原页面是 5 张卡循环、自动缓慢前进；这里不循环也不自动走：
 * 每张卡对应一版日志，停稳在正在看的那一版，切换时沿用同一套分段公式。
 * 正/背面、芯片、磁条、双圆、鼠标视差与透视参数都取自原页面。 */
const stageRef = ref(null)
const sceneRef = ref(null)
const cardNodes = []
function setCardRef(i, el) {
  cardNodes[i] = el || undefined
}

const PEEK = -55
const GAP = 36
const PERSPECTIVE = 1350
const metrics = { cw: 300, ch: 188, h: 620 }

let progress = index.value
let mouseX = 0
let mouseY = 0
let mouseTX = 0
let mouseTY = 0
let raf = 0
let lastFrame = 0

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v))

function applyCards(p) {
  const cardH = metrics.ch
  const viewH = metrics.h
  const D = PERSPECTIVE
  for (let i = 0; i < cardNodes.length; i++) {
    const card = cardNodes[i]
    if (!card) continue
    const offset = i - p
    const a = Math.abs(offset)
    const sign = Math.sign(offset)
    if (a > 3) {
      card.style.visibility = 'hidden'
      continue
    }
    card.style.visibility = 'visible'
    let y = 0
    let z = 0
    let rot = 0
    if (a <= 1) {
      const e1 = a * a * (3 - 2 * a)
      y = -sign * (e1 * (cardH + GAP))
      z = 400 + e1 * (220 - 400)
      rot = e1 * 132
    } else if (a <= 2) {
      const t = a - 1
      const e2 = t * t * (3 - 2 * t)
      const yS = cardH + GAP
      const zE = -60
      const sE = D / (D - zE)
      const yE = (viewH / 2 - PEEK) / sE - cardH / 2
      y = -sign * (yS + e2 * (yE - yS))
      z = 220 + e2 * (zE - 220)
      rot = 132 + e2 * (175 - 132)
    } else {
      const t3 = Math.min(a - 2, 1)
      const e3 = t3 * t3 * (3 - 2 * t3)
      const zS = -60
      const zE = -250
      const sE2 = D / (D - zS)
      const yE2 = (viewH / 2 - PEEK) / sE2 - cardH / 2
      const sE3 = D / (D - zE)
      const yE3 = (viewH / 2 + 100) / sE3 + cardH / 2
      y = -sign * (yE2 + e3 * (yE3 - yE2))
      z = zS + e3 * (zE - zS)
      rot = 175 + e3 * (195 - 175)
    }
    const cf = Math.max(0, 1 - a)
    const tx = -mouseY * 12 * cf
    const ty = mouseX * 15 * cf
    card.style.zIndex = String(Math.round(z))
    card.style.transform =
      'translateY(' + y.toFixed(2) + 'px) translateZ(' + z.toFixed(2) + 'px) ' +
      'rotateX(' + (-sign * rot + tx).toFixed(2) + 'deg) rotateY(' + ty.toFixed(2) + 'deg) rotateZ(-3deg)'
  }
}

function tick(now) {
  raf = 0
  const dt = Math.min(0.05, Math.max(0.001, (now - lastFrame) / 1000))
  lastFrame = now
  const goal = index.value
  let moving = false
  if (reduceMotion) {
    progress = goal
    mouseX = 0
    mouseY = 0
    mouseTX = 0
    mouseTY = 0
  } else {
    progress += (goal - progress) * Math.min(1, dt * 6)
    if (Math.abs(goal - progress) < 0.0006) progress = goal
    else moving = true
    mouseX += (mouseTX - mouseX) * 0.08
    mouseY += (mouseTY - mouseY) * 0.08
    if (Math.abs(mouseTX - mouseX) < 0.0006 && Math.abs(mouseTY - mouseY) < 0.0006) {
      mouseX = mouseTX
      mouseY = mouseTY
    } else {
      moving = true
    }
  }
  applyCards(progress)
  if (moving) raf = requestAnimationFrame(tick)
}

/** 只在真有东西要动时才起循环：停稳后自动收掉，静止时不占 CPU */
function kick() {
  if (raf) return
  lastFrame = performance.now()
  raf = requestAnimationFrame(tick)
}

/** 卡宽随右栏尺寸走，卡高按 cards 的 1.5925 比例（336×211） */
function measureCards() {
  const stage = stageRef.value
  if (!stage) return
  const w = stage.clientWidth
  const h = stage.clientHeight
  if (!w || !h) return
  metrics.cw = Math.round(clamp(Math.min(w * 0.74, 400, h * 0.46 * 1.5925), 148, 400))
  metrics.ch = Math.round(metrics.cw / 1.5925)
  metrics.h = h
  const scene = sceneRef.value
  if (scene) {
    scene.style.width = metrics.cw + 'px'
    scene.style.height = metrics.ch + 'px'
    scene.style.setProperty('--uc-cw', metrics.cw + 'px')
  }
  applyCards(progress)
}

watch(index, () => kick())

/* ===== 卡片区的交互：滚轮、鼠标视差、点击（点击走模板上的 goTo） ===== */
let lastWheel = 0

function onWheel(event) {
  ensureSettled()
  if (event.ctrlKey) return
  // 窄屏是单列滚动页面，滚轮让给页面滚动
  if (window.matchMedia?.('(max-width: 999px)')?.matches) return
  const dy = event.deltaMode === 1 ? event.deltaY * 40 : event.deltaMode === 2 ? event.deltaY * 800 : event.deltaY
  if (Math.abs(dy) < 4) return
  const older = dy > 0
  if (older ? !canPrev.value : !canNext.value) return
  event.preventDefault()
  const now = performance.now()
  if (now - lastWheel < 260) return
  lastWheel = now
  if (older) goPrev()
  else goNext()
}

function onPointerMove(event) {
  const stage = stageRef.value
  if (!stage) return
  const r = stage.getBoundingClientRect()
  if (!r.width || !r.height) return
  mouseTX = clamp((event.clientX - r.left - r.width / 2) / (r.width / 2), -1, 1)
  mouseTY = clamp((event.clientY - r.top - r.height / 2) / (r.height / 2), -1, 1)
  kick()
}

function onPointerLeave() {
  mouseTX = 0
  mouseTY = 0
  kick()
}

function onKeydown(event) {
  if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return
  const target = event.target
  if (target instanceof HTMLElement && (target.isContentEditable || /^(input|textarea|select)$/i.test(target.tagName))) return
  // 方向键与左栏按钮同向：左边是更新，右边是更早
  if (event.key === 'ArrowLeft') {
    if (!canNext.value) return
    event.preventDefault()
    goNext()
  } else if (event.key === 'ArrowRight') {
    if (!canPrev.value) return
    event.preventDefault()
    goPrev()
  }
}

/* ===== 舞台的绑定与解绑 =====
 * 卡片堆要等数据到位（ready）才渲染，元素一出现就接上，一撤就摘干净。 */
let bound = null
let measureFrame = 0

/** 尺寸变化密集（拖窗口会连着来几十次），按帧合并成一次测量 */
function scheduleMeasure() {
  if (measureFrame) return
  measureFrame = requestAnimationFrame(() => {
    measureFrame = 0
    measureCards()
  })
}

function bindStage() {
  const stage = stageRef.value
  if (!stage || stage === bound) return
  unbindStage()
  bound = stage
  // 非被动才能在切换时拦掉页面滚动
  stage.addEventListener('wheel', onWheel, { passive: false })
  stage.addEventListener('mousemove', onPointerMove)
  stage.addEventListener('mouseleave', onPointerLeave)
  measureCards()
  measureFolio()
}

function unbindStage() {
  if (!bound) return
  bound.removeEventListener('wheel', onWheel)
  bound.removeEventListener('mousemove', onPointerMove)
  bound.removeEventListener('mouseleave', onPointerLeave)
  bound = null
}

/* ===== 巨幅版本底纹 =====
 * 底纹的墨迹重心补偿：等宽栈里各数字的右留白并不一样，一个固定值喂不饱所有版本号，
 * 所以每换一版就照当前字符串实测算一次，写进 --folio-nudge。 */
const folio = computed(() => {
  if (!ready.value) return ''
  const card = CARDS.value[index.value]
  if (!card) return ''
  // 特殊卡没有版本号，底纹用它自己的占位词
  return card.folio ?? card.version.slice(1)
})

const folioRef = ref(null)
const folioNudge = ref(0.024)

let folioCtx
let folioCtxProbed = false
const folioNudgeCache = new Map()

function folioContext() {
  if (folioCtxProbed) return folioCtx
  folioCtxProbed = true
  if (typeof document === 'undefined') return (folioCtx = null)
  const ctx = document.createElement('canvas').getContext('2d')
  // 老引擎没有 canvas letterSpacing，量不了就退回兜底值
  folioCtx = ctx && typeof ctx.letterSpacing === 'string' ? ctx : null
  return folioCtx
}

let folioFontCache = null

function folioMetrics(el) {
  if (folioFontCache) return folioFontCache
  const cs = getComputedStyle(el)
  const px = parseFloat(cs.fontSize)
  if (!px) return null
  folioFontCache = {
    px,
    font: cs.fontWeight + ' ' + cs.fontSize + ' ' + cs.fontFamily,
    spacing: cs.letterSpacing,
  }
  return folioFontCache
}

function measureFolio() {
  const el = folioRef.value
  const ctx = folioContext()
  if (!el || !ctx) return
  const m2 = folioMetrics(el)
  if (!m2) return
  const { px, font, spacing } = m2
  const text = folio.value
  const key = font + '|' + spacing + '|' + text
  const hit = folioNudgeCache.get(key)
  if (hit !== undefined) {
    folioNudge.value = hit
    return
  }
  ctx.font = font
  ctx.letterSpacing = spacing
  const m = ctx.measureText(text)
  const inkCenter = (-m.actualBoundingBoxLeft + m.actualBoundingBoxRight) / 2
  const nudge = (inkCenter - m.width / 2) / px
  folioNudgeCache.set(key, nudge)
  folioNudge.value = nudge
}

watch(folio, measureFolio)

const stamp = (d) => (d ?? '').replace(/-/g, '.')
const zhStamp = (d) => {
  const [y, m, day] = d.split('-')
  return y + '年' + Number(m) + '月' + Number(day) + '日'
}

const announce = computed(() => {
  const card = CARDS.value[index.value]
  // 数据还没到（loading / error）时没有牌堆可播报，占位文案自己带 role="status"
  if (!card) return ''
  const when = card.date ? zhStamp(card.date) : '没有日期'
  const what = card.count ?? card.items.length + ' 项更新'
  return '正在看 ' + card.version + '，' + when + '，' + what + '；已看过 ' + index.value + ' 版，没看过 ' + (TOTAL.value - 1 - index.value) + ' 版'
})

// 数据一到位卡片堆才挂上去，绑定与首测都跟着这一刻走
watch(ready, (on) => {
  if (!on) {
    unbindStage()
    return
  }
  nextTick(() => {
    progress = index.value
    bindStage()
    // 卡数也是这一刻才定下的：入场还有多久收尾，得按真实卡数重排一次定时器
    if (entering.value) {
      clearTimeout(enterTimer)
      enterTimer = window.setTimeout(finishEntrance, ENTER_END.value)
    }
  })
})

onMounted(() => {
  progress = index.value
  bindStage()
  measureFolio()
  // 字体到位后卡宽可能变，底纹的墨迹补偿也要按真字体重算
  document.fonts?.ready?.then(() => {
    measureCards()
    folioNudgeCache.clear()
    measureFolio()
  })
  window.addEventListener('resize', scheduleMeasure)
  window.addEventListener('keydown', onKeydown)

  /* ===== 入场 =====
   * 首屏渲染时类就挂上了，动画此刻已在跑，这里只负责按时间表收尾；
   * 若开场还在演，则先等它落位（最多 GATE_MAX），门一开再从 0% 起跑。
   */
  if (entering.value) {
    enterTimer = window.setTimeout(finishEntrance, ENTER_END.value)
  } else if (gated.value) {
    stopGate = watch(
      () => anim.isLanded,
      (landed) => {
        if (!landed) return
        stopGate?.()
        stopGate = null
        clearTimeout(enterGate)
        enterGate = 0
        openEntrance()
      },
    )
    enterGate = window.setTimeout(() => {
      stopGate?.()
      stopGate = null
      enterGate = 0
      openEntrance()
    }, GATE_MAX)
  }
})

onBeforeUnmount(() => {
  if (raf) cancelAnimationFrame(raf)
  raf = 0
  if (measureFrame) cancelAnimationFrame(measureFrame)
  measureFrame = 0
  unbindStage()
  if (enterTimer) clearTimeout(enterTimer)
  if (enterGate) clearTimeout(enterGate)
  stopGate?.()
  window.removeEventListener('resize', scheduleMeasure)
  window.removeEventListener('keydown', onKeydown)
})

const backdrop = import.meta.env.BASE_URL + 'images/update-log-bg.webp'
</script>

<template>
  <!-- 入场开关挂在根上：整套动画只认 .is-entering，收尾时撤掉它即回到终态 -->
  <div class="log-page" :class="{ 'is-entering': entering, 'is-gated': gated }" :style="enterVars">
    <!-- 背景：public 里的图 + 压暗层 + 巨型版本底纹 -->
    <div class="log-backdrop" aria-hidden="true">
      <div class="log-backdrop__img" :style="{ backgroundImage: 'url(' + backdrop + ')' }"></div>
      <div class="log-backdrop__scrim"></div>
      <p
        ref="folioRef"
        class="log-folio"
        :style="{ '--folio-nudge': folioNudge.toFixed(4) + 'em' }"
      >{{ folio }}</p>
    </div>

    <div class="log-inner">
      <header class="log-head">
        <div>
          <p class="log-kicker">NATB / CHANGELOG</p>
          <h1 class="log-title">更新日志</h1>
        </div>
        <!-- 数量与区间都由数据算出来，数据没到位时整块不出现，免得先亮两个空数字 -->
        <dl v-if="ready" class="log-head__meta">
          <div>
            <dt>横跨</dt>
            <dd>{{ stamp(OLDEST?.date) }} — {{ stamp(NEWEST?.date) }}</dd>
          </div>
          <div>
            <dt>共</dt>
            <dd>{{ RELEASE_COUNT }}<small>版本</small></dd>
          </div>
        </dl>
      </header>

      <main v-if="ready" class="log-main">
        <!-- 左栏：当前版本的文字清单 -->
        <section class="log-panel" aria-label="版本更新内容">
          <div :key="index" class="log-panel__body">
            <p class="log-panel__meta">
              <span class="log-panel__state">
                <i class="log-panel__signal" aria-hidden="true"></i>{{ STATE_TEXT[STATES[index]] }}
              </span>
              <time v-if="current?.date" class="log-panel__date" :datetime="current.date">{{ stamp(current.date) }}</time>
              <span class="log-panel__count">{{ current?.count ?? (current?.items?.length ?? 0) + ' 项更新' }}</span>
            </p>
            <h2 class="log-panel__version" :class="{ 'is-long': isLong(current?.version) }">{{ current?.version }}</h2>

            <ul v-if="current?.items?.length" class="log-list">
              <li v-for="(item, k) in current.items" :key="k" class="log-item">
                <span class="log-item__tag" :data-kind="item.kind">
                  <component
                    :is="KIND_ICON[item.kind] ?? KIND_ICON.new"
                    class="log-item__glyph"
                    width="13"
                    height="13"
                    aria-hidden="true"
                  />
                  {{ item.tag }}
                </span>
                <span class="log-item__text">
                  <template v-for="(piece, p) in item.parts" :key="p">
                    <a
                      v-if="piece.link"
                      class="log-link"
                      :href="piece.link"
                      target="_blank"
                      rel="noopener noreferrer"
                    >{{ piece.link }}</a>
                    <template v-else>{{ piece.text }}</template>
                  </template>
                </span>
              </li>
            </ul>

            <!-- 收尾卡没有条目，只留一句台词 -->
            <p v-else class="log-panel__end">{{ current?.sub }}</p>
          </div>

          <div class="log-panel__nav">
            <button class="log-nav" type="button" :disabled="!canNext" aria-label="回到更新的版本" @click="goNext">
              <i-lucide-chevron-left width="18" height="18" aria-hidden="true" />
              <span>更新</span>
            </button>
            <button class="log-nav" type="button" :disabled="!canPrev" aria-label="查看更早的版本" @click="goPrev">
              <span>更早</span>
              <i-lucide-chevron-right width="18" height="18" aria-hidden="true" />
            </button>
          </div>
        </section>

        <!-- 右栏：cards 页面的 3D 卡片堆，每张卡对应一版 -->
        <section ref="stageRef" class="uc-stage" aria-label="版本卡片">
          <div ref="sceneRef" class="uc-scene">
            <article
              v-for="(card, i) in CARDS"
              :key="card.version"
              :ref="(el) => setCardRef(i, el)"
              class="uc-card"
              :class="{ 'uc-card--end': card.end }"
              :data-state="STATES[i]"
              :style="CARD_STYLES[i]"
              :aria-current="i === index ? 'true' : undefined"
              @click="goTo(i)"
            >
              <!-- 正面：底图 + 主题光斑 + 芯片 / 品牌 / 版本号 / 双圆 -->
              <div class="uc-face uc-face--front">
                <div class="uc-face__bg" :style="{ backgroundImage: 'url(' + backdrop + ')' }"></div>
                <div class="uc-face__tint"></div>
                <span class="uc-brand" aria-hidden="true">NATB</span>
                <svg class="uc-chip" viewBox="0 0 60 60" fill="none" aria-hidden="true">
                  <path
                    fill-rule="evenodd"
                    clip-rule="evenodd"
                    d="M20 8H40V14C40.0016 14.5299 40.2128 15.0377 40.5875 15.4125C40.9623 15.7872 41.4701 15.9984 42 16H59V24H42C41.4701 24.0016 40.9623 24.2128 40.5875 24.5875C40.2128 24.9623 40.0016 25.4701 40 26V52H20V8ZM18 8H8.00039C4.47435 8 1.56576 10.6083 1.08 14H18V8ZM1 16V24V26V34V36V44H18V36H1V34H18V26H1V24H18V16H1ZM1.08 46C1.56576 49.3917 4.47435 52 8.00039 52H18V46H1.08ZM42 14V8H52.0004C55.5264 8 58.4342 10.6084 58.92 14H42ZM59 26H42V34H59V26ZM59 36H42V44H59V36ZM52.0004 52H42V46H58.92C58.4342 49.3916 55.5264 52 52.0004 52Z"
                    :fill="'url(#uc-chip-g' + i + ')'"
                  />
                  <path
                    fill-rule="evenodd"
                    clip-rule="evenodd"
                    d="M1.02453 14.4146C1.00608 14.609 0.998061 14.8045 1.00039 15C1.00039 14.8028 1.00854 14.6076 1.02453 14.4146ZM1.00039 45C0.998061 45.1955 1.00608 45.391 1.02453 45.5854C1.00854 45.3924 1.00039 45.1972 1.00039 45ZM59.0004 15C59.0026 14.8176 58.9955 14.6353 58.9794 14.4538C58.9933 14.634 59.0004 14.8162 59.0004 15ZM59.0004 45C59.0004 45.1838 58.9933 45.366 58.9794 45.5462C58.9955 45.3647 59.0026 45.1824 59.0004 45Z"
                    fill="#B7B7B7"
                  />
                  <defs>
                    <linearGradient :id="'uc-chip-g' + i" x1="30" y1="8" x2="30" y2="52" gradientUnits="userSpaceOnUse">
                      <stop stop-color="white" />
                      <stop offset="1" stop-color="#999999" />
                    </linearGradient>
                  </defs>
                </svg>
                <div class="uc-face__foot">
                  <div class="uc-face__title">
                    <span class="uc-version" :class="{ 'is-long': isLong(card.version) }">{{ card.version }}</span>
                    <span class="uc-sub">{{ card.date ? stamp(card.date) : card.end ? 'THE END' : 'COMING SOON' }}</span>
                  </div>
                  <span class="uc-circles" aria-hidden="true"><i></i><i></i></span>
                </div>
              </div>

              <!-- 背面：模糊底图 + 磁条 + 版本信息（原 cards 的卡号 / 姓名 / CVV 位置） -->
              <div class="uc-face uc-face--back">
                <div class="uc-back__bg" :style="{ backgroundImage: 'url(' + backdrop + ')' }"></div>
                <div class="uc-stripe"></div>
                <div class="uc-info">
                  <span class="uc-info__num">{{ card.version }}</span>
                  <span class="uc-info__meta">
                    <span>{{ card.date ? stamp(card.date) : '—' }}</span>
                    <span class="uc-dot">•</span>
                    <span>{{ card.count ?? card.items.length + ' 项更新' }}</span>
                  </span>
                </div>
              </div>
            </article>
          </div>
        </section>
      </main>

      <div v-else class="log-state" role="status">
        <!-- 数据还没到、或压根没读到：卡片区换一张占位。
             这一块自己带 role="status"，读屏用户同样听得到当前处于哪一态。 -->
        <p class="log-state__mark" aria-hidden="true">{{ logStatus === 'error' ? '!' : '···' }}</p>
        <p class="log-state__text">{{ stateText }}</p>
        <p class="log-state__sub">{{ stateSub }}</p>
      </div>

      <footer v-if="ready" class="log-foot">
        <p class="log-ordinal">
          <b>{{ String(index).padStart(2, '0') }}</b> / {{ String(RELEASE_COUNT).padStart(2, '0') }}
        </p>
        <!-- 每一段都能点：点了直接跳到那一版 -->
        <ul class="log-meter" aria-label="版本导航">
          <li v-for="({ card, i }, k) in METER_ITEMS" :key="card.version" :style="{ '--m-i': k }">
            <button
              type="button"
              class="log-meter__piece"
              :data-state="STATES[i]"
              :aria-current="i === index ? 'true' : undefined"
              :aria-label="'查看 ' + card.version"
              @click="goTo(i)"
            ></button>
          </li>
        </ul>
        <p class="log-hint">MADE BY NATB DEVELOPER GROUP</p>
      </footer>

      <p class="log-sr" aria-live="polite">{{ announce }}</p>
    </div>
  </div>
</template>

<style scoped>
.log-page {
  /* 三色令牌：玻璃白字、发丝线、一个强调蓝 */
  --on-glass: #f7f8fa;
  --on-glass-2: rgba(247, 248, 250, 0.78);
  --line: rgba(255, 255, 255, 0.16);
  --line-soft: rgba(255, 255, 255, 0.1);
  --accent: #7aa7ff;
  --accent-deep: #d3e2ff;
  --glass: rgba(10, 12, 16, 0.74);
  --mono: ui-monospace, SFMono-Regular, 'JetBrains Mono', Consolas, monospace;
  --ease: cubic-bezier(0.22, 1, 0.36, 1);
  --enter-dur: 620ms;

  position: relative;
  height: 100dvh;
  min-height: 600px;
  box-sizing: border-box;
  overflow: hidden;
  color: var(--on-glass);
}

/* ===== 背景：图 + 压暗 + 版本底纹 ===== */
.log-backdrop {
  position: fixed;
  inset: 0;
  z-index: 0;
  pointer-events: none;
}

.log-backdrop__img {
  position: absolute;
  inset: 0;
  background-color: #14161a; /* 图没到位时的兜底 */
  background-position: center;
  background-size: cover;
  background-repeat: no-repeat;
}

.log-backdrop__scrim {
  position: absolute;
  inset: 0;
  background:
    radial-gradient(118% 88% at 50% 42%, rgba(6, 8, 12, 0.18), rgba(6, 8, 12, 0.74) 78%),
    linear-gradient(180deg, rgba(6, 8, 12, 0.68), rgba(6, 8, 12, 0.24) 38%, rgba(6, 8, 12, 0.72));
}

/* 巨型版本号当底纹，只提供质感，不参与阅读 */
.log-folio {
  /* 回补墨迹重心偏心：具体数值由脚本按当前版本的字符串实测后写在元素上 */
  --folio-nudge: 0.024em;
  position: absolute;
  left: 50%;
  bottom: 2vh;
  translate: calc(-50% - var(--folio-nudge)) 0;
  margin: 0;
  font-family: var(--mono);
  font-size: clamp(112px, 24vw, 300px);
  font-weight: 700;
  line-height: 0.78;
  letter-spacing: -0.05em;
  color: rgba(255, 255, 255, 0.1);
  transition: opacity 300ms ease;
}

.log-inner {
  position: relative;
  z-index: 1;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  gap: clamp(10px, 2.2vh, 24px);
  height: 100%;
  padding: clamp(18px, 4vh, 40px) clamp(16px, 4vw, 56px) clamp(14px, 3vh, 28px);
}

/* 左侧导航坞占住视口中部：宽屏时内容整体让出这条槽位 */
@media (min-width: 720px) {
  .log-inner {
    padding-left: max(clamp(24px, 4vw, 56px), calc(var(--dock-gutter, 0px) + 84px));
  }
}

/* 开场还没落位：整页先按住（visibility 连底图一起藏） */
.log-page.is-gated .log-inner {
  visibility: hidden;
}

/* ===== 页眉 ===== */
.log-head {
  /* 卡片层永远压在 UI 之下：页眉、左栏文字、页脚都在它上面 */
  position: relative;
  z-index: 2;
  display: flex;
  flex: none;
  flex-wrap: wrap;
  align-items: flex-end;
  justify-content: space-between;
  gap: 16px 32px;
  padding-bottom: clamp(10px, 1.6vh, 18px);
  border-bottom: 1px solid rgba(255, 255, 255, 0.16);
}

.log-kicker {
  margin: 0 0 8px;
  font-family: var(--mono);
  font-size: 11px;
  font-weight: 500;
  letter-spacing: 0.24em;
  text-transform: uppercase;
  color: var(--on-glass-2);
}

.log-title {
  margin: 0;
  font-size: clamp(30px, 3.4vw, 48px);
  font-weight: 700;
  line-height: 1;
  letter-spacing: -0.02em;
}

/* 小字标签 + 大字数值：两组各自是一段行内短语，整体压在页眉右侧 */
.log-head__meta {
  display: flex;
  align-items: baseline;
  gap: clamp(18px, 3vw, 44px);
  margin: 0;
}

.log-head__meta > div {
  display: flex;
  align-items: baseline;
  gap: 8px;
}

.log-head__meta dt {
  font-size: 11px;
  font-weight: 500;
  letter-spacing: 0.1em;
  color: var(--on-glass-2);
}

.log-head__meta dd {
  margin: 0;
  font-size: clamp(25px, 2.15vw, 38px);
  font-weight: 800;
  font-variant-numeric: tabular-nums;
  letter-spacing: 0.02em;
  color: var(--on-glass);
}

.log-head__meta dd small {
  margin-left: 5px;
  font-size: 11px;
  font-weight: 500;
  letter-spacing: 0.1em;
  color: var(--on-glass-2);
}

/* ===== 主体：左文字 / 右卡片 ===== */
.log-main {
  position: relative;
  z-index: 1;
  flex: 1 1 auto;
  min-height: 0;
  display: grid;
  grid-template-columns: minmax(0, 0.94fr) minmax(0, 1.06fr);
  gap: clamp(18px, 3vw, 56px);
  align-items: stretch;
}

/* ----- 左栏：当前版本的文字清单 ----- */
.log-panel {
  position: relative;
  z-index: 2;
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  padding-top: clamp(4px, 1.2vh, 14px);
}

.log-panel__body {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  animation: panel-swap 340ms var(--ease) both;
}

@keyframes panel-swap {
  from {
    opacity: 0;
    translate: 0 14px;
  }
  to {
    opacity: 1;
    translate: 0 0;
  }
}

.log-panel__meta {
  display: flex;
  align-items: center;
  gap: 14px;
  margin: 0 0 clamp(10px, 1.6vh, 16px);
  font-family: var(--mono);
  font-size: 12.5px;
  letter-spacing: 0.16em;
  color: var(--on-glass-2);
}

.log-panel__state {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

.log-panel__signal {
  width: 9px;
  height: 9px;
  border-radius: 50%;
  border: 1.5px solid var(--accent);
  background: var(--accent);
  box-shadow: 0 0 0 3px rgba(122, 167, 255, 0.18);
}

.log-panel__date {
  color: var(--on-glass);
  font-weight: 600;
}

.log-panel__count {
  margin-left: auto;
}

.log-panel__version {
  margin: 0 0 clamp(10px, 1.8vh, 20px);
  font-size: clamp(38px, 5vw, 74px);
  font-weight: 800;
  line-height: 0.95;
  letter-spacing: -0.04em;
  color: #fff;
}

.log-panel__version.is-long {
  font-size: clamp(28px, 3.6vw, 52px);
  letter-spacing: -0.02em;
}

.log-list {
  flex: 1 1 auto;
  min-height: 0;
  margin: 0;
  padding: 4px 12px 0 0;
  border-top: 1px solid var(--line);
  list-style: none;
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-width: thin;
  scrollbar-color: rgba(255, 255, 255, 0.24) transparent;
}

/* 条目之间用发丝线分，比单纯堆 gap 更像一份清单 */
.log-item {
  display: grid;
  grid-template-columns: auto 1fr;
  gap: 10px;
  align-items: start;
  padding: clamp(8px, 1.3vh, 11px) 0;
}

.log-item + .log-item {
  border-top: 1px solid var(--line-soft);
}

.log-item:first-child {
  padding-top: 8px;
}

.log-item:last-child {
  padding-bottom: 2px;
}

/* 标签：统一胶囊形状，按 kind 分三档强度 */
.log-item__tag {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  margin-top: 1px;
  padding: 3.5px 10px;
  border-radius: 999px;
  font-size: 11.5px;
  font-weight: 600;
  letter-spacing: 0.01em;
  line-height: 1.4;
  white-space: nowrap;
  color: rgba(247, 248, 250, 0.82);
  background: rgba(255, 255, 255, 0.1); /* 默认就是「修复」那一档 */
}

.log-item__glyph {
  display: block;
  flex: none;
}

/* 新增：全页唯一实心强调色，最亮的一档 */
.log-item__tag[data-kind='new'] {
  background: #0a59f7;
  color: #fff;
}

/* 优化：同色系淡底，比新增轻一档 */
.log-item__tag[data-kind='opt'] {
  background: rgba(122, 167, 255, 0.16);
  color: var(--accent-deep);
}

.log-item__text {
  font-family: HarmonyOS Sans SC, system-ui;
  font-weight: 600;
  font-size: clamp(15px, 1.02vw, 17px);
  line-height: 1.65;
  color: var(--on-glass);
}

.log-link {
  color: var(--accent);
  text-decoration: underline;
  text-underline-offset: 2px;
  word-break: break-all;
}

.log-link:focus-visible {
  border-radius: 2px;
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

/* 收尾卡没有条目：只留一句台词 */
.log-panel__end {
  margin: clamp(10px, 2vh, 22px) 0 0;
  font-size: clamp(15px, 1.3vw, 19px);
  letter-spacing: 0.08em;
  color: var(--on-glass-2);
}

/* 左栏底部的切换按钮 */
.log-panel__nav {
  display: flex;
  flex: none;
  align-items: center;
  gap: 10px;
  padding-top: clamp(12px, 2vh, 22px);
}

.log-nav {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 42px;
  padding: 0 16px;
  border: 1px solid rgba(255, 255, 255, 0.24);
  border-radius: 999px;
  background: var(--glass);
  color: var(--on-glass);
  font-family: inherit;
  font-size: 13px;
  font-weight: 500;
  letter-spacing: 0.08em;
  cursor: pointer;
  user-select: none;
  transition: background-color 0.2s ease, scale 0.2s var(--ease), opacity 0.2s ease;
}

.log-nav:hover:not(:disabled) {
  background: rgba(10, 12, 16, 0.92);
}

.log-nav:active:not(:disabled) {
  scale: 0.96;
}

.log-nav:disabled {
  opacity: 0.34;
  cursor: not-allowed;
}

.log-nav svg {
  display: block;
}

.log-nav:focus-visible {
  outline: 2px solid #fff;
  outline-offset: 3px;
}

/* ===== 右栏：3D 卡片堆 =====
 * 透视挂在 .uc-stage，.uc-scene 端坐正中，每张卡的位移/翻转由脚本逐帧写 transform。
 * 尺寸都按 --uc-cw（脚本实测的卡宽）缩放，卡面元素不会随栏宽变形。 */
.uc-stage {
  position: relative;
  /* 自成一个层叠上下文：卡片内部的 z-index 只在卡片区里比，
     整块卡片区压在文字 / 页眉 / 页脚这些 UI 之下。overflow 必须保留：
     卡片旋转时超出右栏的部分由它裁掉，不能漏到左栏或页面上。 */
  z-index: 0;
  min-width: 0;
  min-height: 0;
  perspective: 1350px;
  perspective-origin: 50% 50%;
  overflow: hidden;
}

.uc-scene {
  --uc-cw: 300px;
  position: absolute;
  left: 50%;
  top: 50%;
  width: 300px;
  height: 188px;
  transform: translate(-50%, -50%);
  transform-style: preserve-3d;
}

.uc-card {
  position: absolute;
  inset: 0;
  transform-style: preserve-3d;
  cursor: pointer;
  user-select: none;
  -webkit-user-select: none;
}

.uc-card[aria-current='true'] {
  cursor: default;
}

.uc-face {
  position: absolute;
  inset: 0;
  border-radius: 16px;
  overflow: hidden;
  border: 1px solid rgba(255, 255, 255, 0.16);
  background: #07090f;
  backface-visibility: hidden;
  -webkit-backface-visibility: hidden;
  pointer-events: none;
}

.uc-face--front {
  transform: translateZ(1.5px);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.18);
}

.uc-face--back {
  transform: translateZ(-1.5px) rotateX(180deg);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.1);
}

/* 卡面底图：站点背景图 + 按版本换色的两团光斑 + 压暗 */
.uc-face__bg {
  position: absolute;
  inset: 0;
  background-color: #0a0d16;
  background-position: center;
  background-size: cover;
  background-repeat: no-repeat;
  opacity: 0.9;
}

.uc-face__tint {
  position: absolute;
  inset: 0;
  background:
    radial-gradient(120% 130% at 86% 8%, color-mix(in srgb, var(--tint-2) 78%, transparent), transparent 60%),
    radial-gradient(120% 130% at 10% 96%, color-mix(in srgb, var(--tint) 76%, transparent), transparent 62%),
    linear-gradient(160deg, rgba(6, 8, 14, 0.12), rgba(6, 8, 14, 0.72));
}

/* 品牌字样（原 cards 的 wavebank 位置） */
.uc-brand {
  position: absolute;
  right: calc(var(--uc-cw) * 0.075);
  top: calc(var(--uc-cw) * 0.062);
  font-family: var(--mono);
  font-size: calc(var(--uc-cw) * 0.062);
  font-weight: 700;
  letter-spacing: 0.22em;
  color: rgba(255, 255, 255, 0.95);
  text-shadow: 0 1px 8px rgba(0, 0, 0, 0.25);
}

/* 芯片：原 cards 的芯片，左侧垂直居中 */
.uc-chip {
  position: absolute;
  left: calc(var(--uc-cw) * 0.075);
  top: 50%;
  translate: 0 -50%;
  width: calc(var(--uc-cw) * 0.086);
  height: auto;
  opacity: 0.95;
}

/* 卡面下沿：版本号 + 日期在左，双圆在右 */
.uc-face__foot {
  position: absolute;
  left: calc(var(--uc-cw) * 0.075);
  right: calc(var(--uc-cw) * 0.075);
  bottom: calc(var(--uc-cw) * 0.068);
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 10px;
}

.uc-face__title {
  display: flex;
  flex-direction: column;
  gap: calc(var(--uc-cw) * 0.012);
  min-width: 0;
}

.uc-version {
  font-family: var(--mono);
  font-size: calc(var(--uc-cw) * 0.142);
  font-weight: 700;
  line-height: 1;
  letter-spacing: -0.03em;
  color: #fff;
  white-space: nowrap;
  text-shadow: 0 1px 14px rgba(0, 0, 0, 0.35);
}

.uc-version.is-long {
  font-size: calc(var(--uc-cw) * 0.096);
  letter-spacing: -0.01em;
}

.uc-sub {
  font-family: var(--mono);
  font-size: calc(var(--uc-cw) * 0.034);
  font-weight: 500;
  letter-spacing: 0.2em;
  color: rgba(255, 255, 255, 0.78);
}

.uc-circles {
  display: flex;
  flex: none;
  align-items: center;
}

.uc-circles i {
  display: block;
  width: calc(var(--uc-cw) * 0.075);
  height: calc(var(--uc-cw) * 0.075);
  border-radius: 50%;
  border: 1px solid rgba(255, 255, 255, 0.12);
}

.uc-circles i:first-child {
  background: rgba(255, 255, 255, 0.22);
}

.uc-circles i:last-child {
  background: rgba(255, 255, 255, 0.38);
  margin-left: calc(var(--uc-cw) * -0.045);
}

/* 背面：模糊底图 + 磁条 + 版本信息（原 cards 的卡号 / 姓名 / CVV 位置） */
.uc-back__bg {
  position: absolute;
  inset: -14%;
  background-color: #0a0d16;
  background-position: center;
  background-size: cover;
  background-repeat: no-repeat;
  filter: blur(10px) saturate(1.1);
  transform: scale(1.14);
  opacity: 0.82;
}

.uc-stripe {
  position: absolute;
  left: 0;
  right: 0;
  top: calc(var(--uc-cw) * 0.068);
  height: calc(var(--uc-cw) * 0.105);
  background: rgba(0, 0, 0, 0.82);
}

.uc-info {
  position: absolute;
  left: calc(var(--uc-cw) * 0.075);
  right: calc(var(--uc-cw) * 0.075);
  bottom: calc(var(--uc-cw) * 0.068);
  display: flex;
  flex-direction: column;
  gap: calc(var(--uc-cw) * 0.008);
  font-family: var(--mono);
  text-align: left;
}

.uc-info__num {
  font-size: calc(var(--uc-cw) * 0.06);
  font-weight: 600;
  letter-spacing: 0.16em;
  color: #fff;
  white-space: nowrap;
}

.uc-info__meta {
  display: flex;
  align-items: center;
  gap: 0.6em;
  font-size: calc(var(--uc-cw) * 0.034);
  font-weight: 500;
  letter-spacing: 0.04em;
  color: rgba(255, 255, 255, 0.72);
}

.uc-dot {
  color: rgba(255, 255, 255, 0.4);
}

/* ===== 数据占位 =====
 * 卡片还没摆上来（或没摆成）时站的这一格：等高、居中、一句话。 */
.log-state {
  flex: 1 1 auto;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  padding: 0 16px;
  text-align: center;
}

.log-state__mark {
  margin: 0;
  font-family: var(--mono);
  font-size: clamp(26px, 3.6vw, 40px);
  font-weight: 600;
  letter-spacing: 0.18em;
  color: rgba(255, 255, 255, 0.3);
}

.log-state__text {
  margin: 0;
  font-size: clamp(14px, 1.5vw, 17px);
  font-weight: 600;
  letter-spacing: 0.08em;
  color: var(--on-glass);
}

.log-state__sub {
  margin: 0;
  max-width: 44ch;
  font-family: var(--mono);
  font-size: 11.5px;
  line-height: 1.7;
  letter-spacing: 0.04em;
  color: var(--on-glass-2);
  overflow-wrap: anywhere;
}

/* ===== 页脚 ===== */
/* 三段等分：两侧各占掉同样多的弹性宽度，中间的指示条就严格落在屏幕中线上 */
.log-foot {
  position: relative;
  z-index: 2;
  display: grid;
  grid-template-columns: 1fr auto 1fr;
  flex: none;
  align-items: center;
  gap: 16px;
  padding-top: clamp(10px, 1.6vh, 18px);
  border-top: 1px solid rgba(255, 255, 255, 0.16);
}

.log-ordinal {
  justify-self: start;
  margin: 0;
  font-family: var(--mono);
  font-size: 12px;
  letter-spacing: 0.14em;
  color: var(--on-glass-2);
}

.log-ordinal b {
  color: var(--on-glass);
  font-weight: 600;
}

/* 渐变里的两个色标要能过渡，就必须注册成 <color>：
   background-image 本身在 CSS 里不可插值，切换时会整段跳过去； */
@property --meter-a {
  syntax: '<color>';
  inherits: false;
  initial-value: rgba(255, 255, 255, 0.3);
}

@property --meter-b {
  syntax: '<color>';
  inherits: false;
  initial-value: rgba(255, 255, 255, 0.3);
}

.log-meter {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.log-meter > li {
  display: flex;
}

.log-meter__piece {
  position: relative;
  display: block;
  box-sizing: border-box;
  width: clamp(18px, 2.4vw, 34px);
  height: 4px;
  padding: 0;
  border: 0;
  appearance: none;
  border-radius: 999px;
  --meter-a: rgba(255, 255, 255, 0.3);
  --meter-b: rgba(255, 255, 255, 0.3);
  background: linear-gradient(90deg, var(--meter-a), var(--meter-b) 64%);
  cursor: pointer;
  transition:
    width 340ms var(--ease),
    height 180ms ease,
    --meter-a 320ms ease,
    --meter-b 320ms ease,
    box-shadow 300ms ease;
}

/* 条本身只有 4px 高，点击热区靠伪元素撑开（左右各 3px，正好不越过 6px 的缝） */
.log-meter__piece::before {
  content: '';
  position: absolute;
  inset: -11px -3px;
}

.log-meter__piece[data-state='read'] {
  --meter-a: rgba(255, 255, 255, 0.62);
  --meter-b: rgba(255, 255, 255, 0.62);
}

/* 正在看的那段：比别的长一截，并用渐变收口 */
.log-meter__piece[data-state='reading'] {
  width: clamp(28px, 3.6vw, 50px);
  --meter-a: rgba(122, 167, 255, 0.92);
  --meter-b: #fff;
  box-shadow: 0 0 0 3px rgba(255, 255, 255, 0.18);
}

.log-meter__piece:hover,
.log-meter__piece:focus-visible {
  height: 6px;
  --meter-a: rgba(255, 255, 255, 0.84);
  --meter-b: rgba(255, 255, 255, 0.84);
}

.log-meter__piece[data-state='reading']:hover,
.log-meter__piece[data-state='reading']:focus-visible {
  --meter-a: #aac7ff;
  --meter-b: #fff;
}

.log-meter__piece:focus-visible {
  outline: 2px solid #fff;
  outline-offset: 3px;
}

.log-hint {
  justify-self: end;
  margin: 0;
  font-size: 12px;
  letter-spacing: 0.08em;
  color: var(--on-glass-2);
}

.log-sr {
  position: absolute;
  width: 1px;
  height: 1px;
  margin: -1px;
  padding: 0;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
  border: 0;
}

/* ===== 入场 =====
 * 只动 opacity 与独立 translate 属性：卡片根元素的 transform 归脚本逐帧写，两者互不干扰。 */
@keyframes log-rise {
  from {
    opacity: 0;
    translate: 0 18px;
  }
  to {
    opacity: 1;
    translate: 0 0;
  }
}

@keyframes uc-rise {
  from {
    opacity: 0;
    translate: 0 26px;
  }
  to {
    opacity: 1;
    translate: 0 0;
  }
}

.log-page.is-entering .log-head {
  animation: log-rise var(--enter-dur) var(--ease) var(--enter-head) both;
}

.log-page.is-entering .log-panel {
  animation: log-rise var(--enter-dur) var(--ease) var(--enter-panel) both;
}

.log-page.is-entering .log-foot {
  animation: log-rise var(--enter-dur) var(--ease) var(--enter-foot) both;
}

.log-page.is-entering .uc-card {
  animation: uc-rise var(--enter-dur) var(--ease) both;
  animation-delay: calc(var(--enter-cards) + var(--enter-i, 0) * var(--enter-card-step));
}

/* ===== 响应式 ===== */
@media (min-width: 1000px) {
  .log-folio {
    left: 50%;
    top: 50%;
    bottom: auto;
    translate: calc(-50% - var(--folio-nudge)) -50%;
    font-size: clamp(240px, 40vw, 600px);
  }
}

/* 窄屏：单列，文字在上、卡片在下，页面自然滚动 */
@media (max-width: 999px) {
  .log-page {
    height: auto;
    min-height: 100dvh;
    overflow: visible;
  }

  .log-inner {
    height: auto;
    min-height: 100dvh;
  }

  .log-main {
    grid-template-columns: minmax(0, 1fr);
    grid-template-rows: auto minmax(320px, 46vh);
    gap: 18px;
  }

  .log-panel__body {
    flex: none;
  }

  .log-panel__version {
    font-size: clamp(34px, 9vw, 56px);
  }

  .log-panel__version.is-long {
    font-size: clamp(26px, 7vw, 42px);
  }

  .log-list {
    overflow: visible;
    padding-right: 0;
  }

  .uc-stage {
    min-height: clamp(320px, 46vh, 460px);
  }
}

@media (max-width: 900px) {
  .log-head__meta {
    display: none;
  }
}

/* 顶栏胶囊居中、宽度随视口收窄而压到内容上：窄屏时页眉从它下方开始，别被压住 */
@media (max-width: 959px) {
  .log-inner {
    padding-top: 76px;
  }
}

/* 导航坞在窄屏挪到左下角（宽约 45px + 12px 边距）：切换按钮往右让一格，别被它盖住 */
@media (max-width: 719px) {
  .log-panel__nav {
    padding-left: 52px;
  }
}

@media (max-width: 760px) {
  .log-head {
    align-items: flex-start;
  }

  .log-nav {
    height: 40px;
    padding: 0 14px;
  }

  .log-hint {
    display: none;
  }
}

@media (max-width: 420px) {
  .log-kicker {
    letter-spacing: 0.16em;
  }

  .log-foot {
    gap: 12px;
  }
}
</style>
