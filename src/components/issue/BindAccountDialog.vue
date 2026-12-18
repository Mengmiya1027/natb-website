<script setup>
/**
 * 绑定账号的窗口编排。
 *
 * 两个窗口各自是完整、独立的 Dialog：
 *   BindAccountAuth    —— 授权 / 验证码，证明「另一侧那个账号确实归你」
 *   BindAccountConfirm —— 二次确认，把两个账号与后果列清楚后才真正写入
 *
 * 交接是「先退场、再进场」：验证完把第一个关掉，等它的退场动画走完（220ms，
 * 与 DialogContent 的 duration-200 对齐）再打开第二个。两个窗口同时开着的话
 * 两套遮罩和缩放会叠在一起。
 *
 * 两个窗口组件常驻挂载、只切换 open，所以第一个窗口的状态不会因为关窗而丢失——
 * 从确认窗口点「上一步」回来时，验证码/授权进度还在。
 */
import { computed, onBeforeUnmount, ref, watch } from 'vue'

import BindAccountAuth from './BindAccountAuth.vue'
import BindAccountConfirm from './BindAccountConfirm.vue'

const props = defineProps({
  open: Boolean,
  /** 'bind-qq'：当前是 GitHub 身份，要绑一个 QQ 邮箱；'bind-github'：反过来 */
  mode: { type: String, default: 'bind-github' },
})
const emit = defineEmits(['update:open'])

/** 'auth' | 'confirm' | 'switching'（交接空档：两个窗口都关着） */
const step = ref('auth')
/** 验证窗口交出来的凭据：{ side, token, account } */
const verified = ref(null)
const authRef = ref(null)

const authOpen = computed(() => props.open && step.value === 'auth')
const confirmOpen = computed(() => props.open && step.value === 'confirm')

const SWITCH_GAP = 220
let switchTimer = 0

function switchTo(next) {
  window.clearTimeout(switchTimer)
  step.value = 'switching'
  switchTimer = window.setTimeout(() => {
    step.value = next
  }, SWITCH_GAP)
}

function onVerified(payload) {
  verified.value = payload
  switchTo('confirm')
}

function onBack() {
  switchTo('auth')
}

function onDone() {
  emit('update:open', false)
  // 绑定改变了权益关系（角色、绑定态），整页重来一次最干净，不留半新半旧的内存状态
  setTimeout(() => window.location.reload(), 700)
}

function onOpenChange(v) {
  emit('update:open', v)
}

watch(
  () => props.open,
  (open) => {
    window.clearTimeout(switchTimer)
    if (!open) {
      verified.value = null
      step.value = 'auth'
      return
    }
    // 每次重新进来都从第一步开始，第一个窗口的状态也清干净
    verified.value = null
    step.value = 'auth'
    authRef.value?.reset()
  },
  { flush: 'post' },
)

onBeforeUnmount(() => window.clearTimeout(switchTimer))
</script>

<template>
  <BindAccountAuth
    ref="authRef"
    :open="authOpen"
    :mode="mode"
    @update:open="onOpenChange"
    @verified="onVerified"
  />
  <BindAccountConfirm
    :open="confirmOpen"
    :mode="mode"
    :verified="verified"
    @update:open="onOpenChange"
    @back="onBack"
    @done="onDone"
  />
</template>
