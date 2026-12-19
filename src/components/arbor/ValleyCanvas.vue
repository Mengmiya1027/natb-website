<script setup>
/**
 * 花海 three.js 场景宿主（移植自 E:\testing\src\components\ValleyCanvas.vue）。
 *
 * Valley 引擎自己往 .js-canvas-container 里插 canvas、监听 resize/pointermove，
 * 并在构造时给 <html> 挂 homepage 类。组件卸载时调 destroy() 把 WebGL 与监听收掉——
 * 首页挂在 HomeShell 的 dock 切换里，切走就是卸载，不收会漏一份渲染循环。
 */
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { loadValleyEngine } from '@/arbor/loader.js'

const emit = defineEmits(['ready', 'intro'])

const hostRef = ref(null)
let valley = null
let audioStore = null
let dead = false

onMounted(async () => {
  try {
    const engine = await loadValleyEngine()
    if (dead) return
    audioStore = engine.audioStore
    const store = audioStore && audioStore()
    if (store && store.initAudio) store.initAudio()
    valley = new engine.Valley(
      hostRef.value,
      () => emit('ready'),
      () => emit('intro'),
    )
  } catch (e) {
    console.error('[arbor] valley engine failed', e)
    emit('ready')
    emit('intro')
  }
})

onBeforeUnmount(() => {
  dead = true
  try {
    valley?.destroy?.()
    const store = audioStore && audioStore()
    store?.stopBackgroundMusic?.()
  } catch (e) {
    console.error('[arbor] cleanup failed', e)
  }
  valley = null
  audioStore = null
})

/** 指针停在主行动按钮上：花海向中心聚拢/散开（原版 startHoverTransition） */
function startHover() {
  valley?.startHoverTransition?.()
}
function stopHover() {
  valley?.stopHoverTransition?.()
}
/** 返回 true = 声音开着；false = 静音；null = 音频尚未初始化 */
function toggleSound() {
  const s = audioStore && audioStore()
  if (!s || !s.isInitialized) return null
  const muted = s.toggleMute()
  return !muted
}

defineExpose({ startHover, stopHover, toggleSound })
</script>

<template>
  <div id="valley" aria-hidden="true" ref="hostRef"><div class="js-canvas-container"></div></div>
</template>
