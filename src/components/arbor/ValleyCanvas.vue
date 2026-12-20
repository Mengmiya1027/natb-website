<script setup>
/**
 * 花海 three.js 场景宿主（移植自 E:\testing\src\components\ValleyCanvas.vue）。
 *
 * Valley 引擎自己往 .js-canvas-container 里插 canvas、监听 resize/pointermove，
 * 并在构造时给 <html> 挂 homepage 类。
 *
 * 组件卸载（切到 dock 页 / /issue）时不销毁引擎，而是挂起：
 * 停 rAF、摘监听、把 canvas 从 DOM 摘下保留；再次挂载时接续同一份实例，
 * 不重建 WebGL、不重新加载资源、不重播入场镜头。见 @/arbor/loader.js。
 */
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { attachValley, detachValley, getValley, getAudioStore } from '@/arbor/loader.js'

const emit = defineEmits(['ready', 'intro'])

const hostRef = ref(null)

onMounted(() => {
  const wrapper = hostRef.value
  const host = wrapper?.querySelector('.js-canvas-container')
  if (!wrapper || !host) return
  attachValley(wrapper, host, {
    onReady: () => emit('ready'),
    onIntro: () => emit('intro'),
  }).catch((e) => {
    console.error('[arbor] valley engine failed', e)
    emit('ready')
    emit('intro')
  })
})

onBeforeUnmount(() => {
  try {
    detachValley()
  } catch (e) {
    console.error('[arbor] suspend failed', e)
  }
})

/** 指针停在主行动按钮上：花海向中心聚拢/散开（原版 startHoverTransition） */
function startHover() {
  getValley()?.startHoverTransition?.()
}
function stopHover() {
  getValley()?.stopHoverTransition?.()
}
/** 返回 true = 声音开着；false = 静音；null = 音频尚未初始化 */
function toggleSound() {
  const store = getAudioStore()
  const s = store && store()
  if (!s || !s.isInitialized) return null
  const muted = s.toggleMute()
  return !muted
}

defineExpose({ startHover, stopHover, toggleSound })
</script>

<template>
  <div id="valley" aria-hidden="true" ref="hostRef"><div class="js-canvas-container"></div></div>
</template>
