<script setup>
/**
 * 首页：花海（Lilac Arbor）满屏场景 + 居中的 NATB 首屏。
 *
 * 背景移植自 E:\testing 的 arbor 页：three.js 紫藤花海（@/components/arbor/ValleyCanvas）
 * 与飘落花瓣（PetalCanvas）。主按钮 #go 悬停时花海散开、花瓣被吹散，
 * 右下角声音按钮控制场景环境音。
 *
 * 仍然是一屏到底：需要展开的内容留在 dock 页里，首页不承担。
 * 视觉值走 src/styles/landing.css 的 token，花海场景样式在 src/styles/arbor.css。
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'

import SpecularButton from '@/components/vue-bits/SpecularButton.vue'
import ValleyCanvas from '@/components/arbor/ValleyCanvas.vue'
import PetalCanvas from '@/components/arbor/PetalCanvas.vue'
import IconVerified from '~icons/solar/verified-check-bold'
import { useAnimationStore } from '@/stores/animation'
import { useUpdateLog } from '@/utils/updateLog'
import { isValleyLoaded } from '@/arbor/loader.js'
import '@/styles/landing.css'
import '@/styles/arbor.css'

const QQ_URL = 'https://qm.qq.com/q/Cb2vLZtsZ4'

function openQQ() {
  window.open(QQ_URL, '_blank', 'noopener,noreferrer')
}

const anim = useAnimationStore()
const { latest } = useUpdateLog()

// 版本号跟着 public/json/UpdateLog.json 走；读不到时退回当前已知版本
const version = computed(() => latest.value?.version ?? 'v1.1.1')
const versionLabel = computed(() => `${version.value} 已发布`)

/* 场景首次加载时亮 loader、等 intro 把内容淡入；
 * 引擎已经加载过（从别的 dock 页切回首页）就不再重放一遍开场。 */
const warm = isValleyLoaded()
const loaderGone = ref(warm)
const uiOn = ref(warm)
const soundOn = ref(false)

const valleyRef = ref(null)

/* 内容层淡入的那一刻（花海引擎加载完成、镜头推进完毕）通知外壳：
 * 顶栏与左侧 dock 跟着一起入场。warm 时 uiOn 初始即 true，立即放行。 */
watch(
  uiOn,
  (on) => {
    if (on) anim.markHomeEntered()
  },
  { immediate: true },
)

function onReady() {
  loaderGone.value = true
}
function onIntro() {
  loaderGone.value = true
  uiOn.value = true
}

/* 场景引擎迟迟没有回调（WebGL 不可用等）时的兜底：内容不能一直被 loader 盖着 */
let fallbackTimer = 0
const FALLBACK_MS = 8000

function onGoEnter() {
  valleyRef.value?.startHover?.()
}
function onGoLeave() {
  valleyRef.value?.stopHover?.()
}
function toggleSound() {
  const on = valleyRef.value?.toggleSound?.()
  if (on !== null && on !== undefined) soundOn.value = on
}

onMounted(() => {
  anim.land()
  document.documentElement.classList.add('home-is-dark')
  if (!uiOn.value) {
    fallbackTimer = window.setTimeout(() => {
      loaderGone.value = true
      uiOn.value = true
    }, FALLBACK_MS)
  }
})

onBeforeUnmount(() => {
  window.clearTimeout(fallbackTimer)
  document.documentElement.classList.remove('home-is-dark')
})
</script>

<template>
  <div class="home lp arbor-home">
    <a class="lp-skip" href="#content">跳到正文</a>

    <div class="arbor-stage" aria-hidden="true">
      <ValleyCanvas ref="valleyRef" @ready="onReady" @intro="onIntro" />
      <PetalCanvas :active="uiOn" />
    </div>

    <main id="content" class="arbor-content">
      <div class="arbor-ui" :class="{ 'is-on': uiOn }">
        <p class="arbor-badge">
          <span class="arbor-badge__version">
            <IconVerified width="14" height="14" aria-hidden="true" />
            {{ versionLabel }}
          </span>
          <span class="arbor-badge__line" aria-hidden="true"></span>
          <span class="arbor-badge__text">小天才手表 ADB 工具箱</span>
        </p>

        <!-- 标题固定一行：字号按视口宽缩放，标题正文留给读屏与搜索 -->
        <h1 class="arbor-title">
          <span class="arbor-title__sr">New Android Tool Box</span>
          <span class="arbor-title__line" aria-hidden="true" data-text="New Android Tool Box">New Android Tool Box</span>
        </h1>

        <p class="arbor-tagline">小天才手表，一个窗口全部搞定。</p>
        <p class="arbor-lead">
          ROOT、离线 OTA、装应用、投屏四件事在同一个 Windows
          <br class="arbor-lead__br" />窗口里做完，不敲命令。
        </p>

        <div class="arbor-actions">
          <!-- 主行动：arbor-badge 同款磨砂底 + 白边框，底色掺白一档；
               扫光动效关闭（intensity / idle-intensity / glow 归零，只留 hair 白边）。
               悬停时触发花海散开与花瓣吹散（原版 #go 的 disperse） -->
          <SpecularButton
            id="go"
            size="md"
            :radius="999"
            tint="#ffffff"
            :tint-opacity="0.18"
            :blur="10"
            text-color="#f5f1e9"
            line-color="#ffffff"
            base-color="#ffffff"
            :intensity="0"
            :idle-intensity="0"
            :glow="0"
            :style="{ paddingInline: '18px', boxShadow: 'inset 0 1px 0 rgba(255, 255, 255, 0.08)' }"
            @click="openQQ"
            @pointerenter="onGoEnter"
            @pointerleave="onGoLeave"
            @focus="onGoEnter"
            @blur="onGoLeave"
          >
            <i-solar-download-minimalistic-bold width="18" height="18" aria-hidden="true" />
            <span>获取安装包</span>
          </SpecularButton>
        </div>
      </div>

      <!-- 右下角：品牌署名 + 场景环境音开关（移植自 arbor 的 .corner） -->
      <div class="arbor-corner">
        <span class="arbor-corner__text">NATB DEVELOPER GROUP</span>
        <i class="arbor-corner__line" aria-hidden="true"></i>
        <button
          class="arbor-sound"
          type="button"
          :aria-pressed="soundOn ? 'true' : 'false'"
          aria-label="环境音"
          @click="toggleSound"
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M4 9.5v5h3.5L12 18V6L7.5 9.5Z" />
            <path class="arbor-sound__wave" d="M15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11" />
            <path class="arbor-sound__mute" d="m16 10 4 4m0-4-4 4" />
          </svg>
        </button>
      </div>
    </main>

    <div class="arbor-loader" :class="{ 'is-gone': loaderGone }" aria-hidden="true"><span></span></div>
  </div>
</template>

<style scoped>
.home {
  /* 首页只有一屏：固定满屏，不产生滚动；展开内容在 dock 页里 */
  position: fixed;
  inset: 0;
  z-index: 0;
  overflow: hidden;
  background: #06040a;
  color: var(--lp-text-1);
  font-family: var(--lp-font);
  -webkit-font-smoothing: antialiased;
}

/* 内容层：垂直居中，给顶栏（约 70）与底角留出内边距 */
.arbor-content {
  position: relative;
  z-index: 2;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  box-sizing: border-box;
  width: 100%;
  height: 100%;
  padding: 96px var(--sp-400) 88px;
  text-align: center;
  pointer-events: none;
}

.arbor-ui {
  display: flex;
  flex-direction: column;
  align-items: center;
  width: 100%;
  max-width: 1200px;
  opacity: 0;
  translate: 0 14px;
  transition:
    opacity 1.2s ease,
    translate 1.2s var(--ease);
}

.arbor-ui.is-on {
  opacity: 1;
  translate: 0 0;
}

/* ── 版本徽章：沿用首页原样式，底色加厚一档以便压在花海上可读 ── */
.arbor-badge {
  display: inline-flex;
  align-items: center;
  gap: var(--sp-100);
  margin: 0;
  padding: var(--sp-50) var(--sp-200) var(--sp-50) var(--sp-50);
  border: 1px solid rgba(255, 255, 255, 0.14);
  border-radius: var(--r-full);
  background: rgba(10, 8, 16, 0.42);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.08);
  backdrop-filter: blur(10px);
  font-size: 12px;
  line-height: 16px;
  letter-spacing: 0.01em;
  color: rgba(240, 236, 228, 0.86);
  white-space: nowrap;
}

.arbor-badge__version {
  display: inline-flex;
  align-items: center;
  gap: var(--sp-50);
  padding: var(--sp-50) var(--sp-75);
  border-radius: var(--r-full);
  background: #ffffff;
  color: #0a0b0e;
  font-size: 12px;
  line-height: 16px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  box-shadow:
    inset 0 1px 0 #ffffff,
    0 1px 2px rgba(0, 0, 0, 0.45);
}

.arbor-badge__version svg {
  flex: none;
  display: block;
  width: 14px;
  height: 14px;
}

.arbor-badge__line {
  width: 1px;
  height: 10px;
  background: rgba(255, 255, 255, 0.16);
}

.arbor-badge__text {
  color: rgba(238, 234, 226, 0.62);
}

/* ── 标题：Antonio 大字，固定一行；字号比初版收小一档 ── */
.arbor-title {
  margin: var(--sp-300) 0 0;
  max-width: 100%;
  font-family: 'Antonio', var(--lp-font);
  font-size: clamp(1.75rem, 9.5vw, 7.5rem);
  font-weight: 400;
  line-height: 0.95;
  letter-spacing: -0.012em;
  white-space: nowrap;
}

/* 亚克力字：半透明填充让花海从笔画里透出来；
 * 上缘一条高光边、下缘柔影，模拟亚克力切面的折光。 */
.arbor-title__line {
  position: relative;
  z-index: 0;
  display: block;
  color: rgba(255, 251, 243, 0.56);
  -webkit-text-stroke: 1px rgba(255, 255, 255, 0.26);
  text-shadow:
    0 1px 0 rgba(255, 255, 255, 0.5),
    0 16px 40px rgba(0, 0, 0, 0.36);
}

/* 同字形的模糊层垫在字下面：把字的轮廓晕开成一层磨砂柔光（只作用在字上） */
.arbor-title__line::before {
  content: attr(data-text);
  position: absolute;
  inset: 0;
  z-index: -1;
  color: rgba(255, 250, 244, 0.55);
  -webkit-text-stroke: 0;
  text-shadow: none;
  filter: blur(18px);
  pointer-events: none;
}

/* 读屏与搜索用的标题正文 */
.arbor-title__sr {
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

.arbor-tagline {
  margin: var(--sp-100) 0 0;
  max-width: 680px;
  font-size: 20px;
  line-height: 28px;
  font-weight: 600;
  letter-spacing: 0.01em;
  color: rgba(245, 241, 233, 0.84);
  text-wrap: balance;
}

.arbor-lead {
  margin: var(--sp-75) 0 0;
  max-width: 560px;
  font-size: 16px;
  line-height: 24px;
  font-weight: 400;
  color: rgba(240, 235, 226, 0.64);
  text-wrap: pretty;
}

.arbor-lead__br {
  display: block;
}

/* ── 主按钮 ── */
.arbor-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: var(--sp-100);
  margin-top: var(--sp-400);
  pointer-events: auto;
}

/* ── 右下角：署名 + 环境音开关 ── */
.arbor-corner {
  position: absolute;
  right: var(--sp-400);
  bottom: var(--sp-300);
  z-index: 3;
  display: flex;
  align-items: center;
  gap: 14px;
  pointer-events: auto;
}

.arbor-corner__text {
  font-size: 12px;
  line-height: 16px;
  font-weight: 500;
  letter-spacing: 0.14em;
  color: rgba(245, 239, 226, 0.5);
  white-space: nowrap;
}

.arbor-corner__line {
  width: 1px;
  height: 22px;
  background: rgba(245, 239, 226, 0.32);
}

.arbor-sound {
  display: grid;
  place-items: center;
  width: 30px;
  height: 30px;
  padding: 0;
  border: 0;
  border-radius: var(--r-full);
  background: none;
  color: rgba(245, 239, 226, 0.78);
  cursor: pointer;
  transition: color 0.25s ease, background-color 0.25s ease;
}

.arbor-sound:hover {
  color: #f5efe2;
  background: rgba(255, 255, 255, 0.08);
}

.arbor-sound svg {
  width: 24px;
  height: 24px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.5;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.arbor-sound__wave,
.arbor-sound__mute {
  transition: opacity 0.3s ease;
}

.arbor-sound[aria-pressed='false'] .arbor-sound__wave {
  opacity: 0;
}

.arbor-sound[aria-pressed='true'] .arbor-sound__mute {
  opacity: 0;
}

/* ── 响应式 ── */
@media (max-width: 960px) {
  .arbor-content {
    padding: 92px var(--sp-300) 88px;
  }
}

@media (max-width: 820px) {
  .arbor-corner__text,
  .arbor-corner__line {
    display: none;
  }
}

@media (max-width: 720px) {
  .arbor-content {
    padding: 88px var(--sp-200) 96px;
  }

  .arbor-title {
    margin-top: var(--sp-200);
  }

  .arbor-tagline {
    margin-top: var(--sp-100);
    font-size: 18px;
    line-height: 28px;
  }

  .arbor-lead {
    max-width: 340px;
    font-size: 15px;
    line-height: 23px;
  }

  .arbor-lead__br {
    display: none;
  }

  .arbor-actions {
    margin-top: var(--sp-300);
  }

  .arbor-actions :deep(.specular-button) {
    padding: 10px 20px;
    font-size: 14px;
    line-height: 20px;
  }

  .arbor-corner {
    right: var(--sp-100);
    bottom: var(--sp-75);
  }
}

@media (max-width: 420px) {
  .arbor-badge {
    gap: var(--sp-75);
    padding: 0;
    border-color: transparent;
    background: transparent;
    box-shadow: none;
    backdrop-filter: none;
  }

  .arbor-badge__text,
  .arbor-badge__line {
    display: none;
  }
}

@media (max-height: 760px) and (min-width: 721px) {
  .arbor-content {
    padding-top: 84px;
    padding-bottom: 72px;
  }

  .arbor-title {
    margin-top: var(--sp-200);
  }

  .arbor-actions {
    margin-top: var(--sp-300);
  }
}

@media (prefers-reduced-motion: reduce) {
  .arbor-ui {
    transition: none;
  }
}
</style>
