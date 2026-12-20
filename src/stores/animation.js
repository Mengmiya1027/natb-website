import { computed, reactive, ref } from 'vue'

/**
 * 开场动画阶段：idle 未开始 → starfield 星空 → morphing 汇聚成字
 * → reveal 静态字渐显 → fading 渐隐 → done 粒子收尾
 * → flying 飞向窗口标题 → landed 结束。
 */
function setupAnimation() {
  const current = ref('idle')
  const playing = ref(false)
  const hasPlayed = ref(false)

  const isDone = computed(() => current.value === 'done')
  const isFlying = computed(() => current.value === 'flying')
  const isLanded = computed(() => current.value === 'landed')
  const isIntro = computed(() => playing.value)

  /* 首页花海入场是否已完成：顶栏与左侧 dock 等它变为 true 才跟着一起入场。
   * 进入 / 时由 HomeShell 重置、HomePage 在内容层淡入（uiOn）时置位；
   * 不在 / 的页面（如 /issue）顶栏不等这个信号。 */
  const homeEntered = ref(false)

  function markHomeEntered() {
    homeEntered.value = true
  }

  function resetHomeEntered() {
    homeEntered.value = false
  }

  function setStage(stage) {
    current.value = stage
    // idle 与 landed 才算停下，done 之后那 1s 还在演
    playing.value = stage !== 'idle' && stage !== 'landed'
  }

  function begin(stage = 'starfield') {
    hasPlayed.value = true
    setStage(stage)
  }

  // 粒子收尾，字还在台上等落位
  function finish() {
    setStage('done')
  }

  // 字已就位，整场开场结束
  function land() {
    setStage('landed')
  }

  function reset() {
    current.value = 'idle'
    playing.value = false
  }

  return {
    current,
    playing,
    hasPlayed,
    isDone,
    isFlying,
    isLanded,
    isIntro,
    homeEntered,
    markHomeEntered,
    resetHomeEntered,
    setStage,
    begin,
    finish,
    land,
    reset,
  }
}

/* Pinia 已移除。pinia 的 setup store 内部就是 reactive(setup())，所以这里用同一种
 * 结构接替：state 形状、ref 解包、computed 取值方式都与原来一致，调用方无感知。
 *
 * 必须保持单例：HomePage / HomeShell / NavBar / ParticleField / UpdateLog / Issues
 * 共享同一份开场进度，各自 new 一份会出现「粒子场已在 morphing、顶栏还以为 idle」。 */
let instance = null
export function useAnimationStore() {
  if (!instance) instance = reactive(setupAnimation())
  return instance
}
