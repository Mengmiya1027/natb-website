<script setup>
/**
 * 花瓣画布：花瓣落在 three.js 花海之上、文字之下，主按钮悬停时被吹散。
 */
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { mountPetals } from '@/arbor/petals.js'

const props = defineProps({
  /** 内容层是否已入场：入场前花瓣不画，避免盖着 loader */
  active: Boolean,
})

const canvasRef = ref(null)
let destroy = null
let dead = false

onMounted(() => {
  if (dead) return
  destroy = mountPetals(canvasRef.value, {
    isActive: () => props.active,
    go: document.getElementById('go'),
  })
})

onBeforeUnmount(() => {
  dead = true
  destroy?.()
  destroy = null
})
</script>

<template>
  <canvas id="petals" aria-hidden="true" ref="canvasRef"></canvas>
</template>
