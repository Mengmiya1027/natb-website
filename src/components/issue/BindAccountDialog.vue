<script setup>
/**
 * 账号绑定：把当前身份和另一个平台的账号连成同一个身份。
 *
 * 两步走，不让一步到位：
 *   1. 授权 —— 证明「那个账号确实归你」，QQ 侧收验证码、GitHub 侧走设备授权
 *   2. 确认 —— 把要绑的两个账号和后果列清楚，点一下才真正写进去
 *
 * 授权环节拿到的凭据只存在这个组件的内存里，不写 localStorage：
 * 绑定不该改变当前登录的人是谁。
 */
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { toast } from 'vue-sonner'

import { useIssueStore } from '@/stores/issue'
import { startDeviceFlow, pollDeviceToken } from '@/api/oauth'
import { sendCode as sendQqCode, verifyCodeOnly } from '@/api/qqAuth'
import { bindAccounts } from '@/api/link'
import { DEFAULT_PROXY_BASE } from '@/config/github'
import { effectiveProxyBase } from '@/api/github'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  InputOTP,
  InputOTPGroup,
  InputOTPSeparator,
  InputOTPSlot,
} from '@/components/ui/input-otp'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@/components/ui/dialog'

import IconGitHub from '~icons/lucide/github'
import IconMail from '~icons/lucide/mail'
import IconLink from '~icons/lucide/link-2'
import IconShieldAlert from '~icons/lucide/shield-alert'
import IconCircleAlert from '~icons/lucide/circle-alert'
import IconLoader from '~icons/lucide/loader-circle'
import IconExternalLink from '~icons/lucide/external-link'
import IconCopy from '~icons/lucide/copy'
import IconCheck from '~icons/lucide/check'

const props = defineProps({
  open: Boolean,
  /** 'bind-qq'：当前是 GitHub 身份，要绑一个 QQ 邮箱；'bind-github'：反过来 */
  mode: { type: String, default: 'bind-github' },
})
const emit = defineEmits(['update:open'])

const store = useIssueStore()

const step = ref('auth')
const busy = ref(false)
const error = ref('')

/** 与登录面板同款：复制验证码后 1.5 秒把图标换回来 */
const copied = ref(false)
let copiedTimer = 0
async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text)
    copied.value = true
    window.clearTimeout(copiedTimer)
    copiedTimer = window.setTimeout(() => {
      copied.value = false
    }, 1500)
  } catch {
    toast.error('复制失败，请手动选中验证码')
  }
}

/* ---------------- GitHub 侧：设备授权 ---------------- */
/** 与登录面板同一个状态机：idle / requesting / waiting / success / error */
const ghFlow = ref(null)
const ghState = ref('idle')
const ghError = ref('')
const secondsLeft = ref(0)
const ghToken = ref('')
const ghAccount = ref(null)
let ghAbort = null
let countdownTimer = 0

/* ---------------- QQ 侧：邮箱验证码 ---------------- */
const qqEmail = ref('')
const qqCode = ref('')
/** 两步走：先填邮箱拿验证码（email），再输六位码（code）。与登录面板同一套 */
const qqStep = ref('email')
/** 这一轮已经发过验证码：第一页据此给出「返回输入」，免得手滑回来只能干等冷却 */
const qqSent = ref(false)
const qqSending = ref(false)
const qqCooldown = ref(0)
const qqVerifying = ref(false)
const qqError = ref('')
const qqAccount = ref(null)
let qqTimer = 0

/** 与登录面板同一套规则：@ 前面只认 5–11 位纯数字 QQ 号，同样只在发码时校验 */
const QQ_PREFIX_RE = /^\d{5,11}$/

const qqEmailIssue = computed(() => {
  const v = qqEmail.value.trim()
  if (!v) return '请先填写 QQ 邮箱'
  const at = v.indexOf('@')
  if (at < 0) return '邮箱要写全，例如 12345678@qq.com'
  if (!QQ_PREFIX_RE.test(v.slice(0, at))) return '为获取对应头像、昵称，仅支持纯数字 QQ 邮箱'
  if (!/^(qq|foxmail)\.com$/.test(v.slice(at + 1))) return '只支持 @qq.com 与 @foxmail.com'
  return ''
})

const qqEmailValid = computed(() => !qqEmailIssue.value)
// 格式不再参与禁用判定：格式错时按钮照样能点，点了才有地方说明错在哪
const qqCanSend = computed(() => qqCooldown.value === 0 && !qqSending.value)
// 不绑定 qqStep：第一步的「验证」也要能用——从第二步点「上一步」回来时，
// 已填的 6 位码还在（backToEmail 有意不清空），按钮却因为换了屏而变灰，
// 用户只能再点一次「返回输入」。有码就能验，和在哪一屏无关。
const qqCanVerify = computed(() => /^\d{6}$/.test(qqCode.value.trim()) && !qqVerifying.value)

/** 输入提示兼错误位：这一行始终占位，换行或报错都不会把按钮顶走 */
const qqHint = computed(() => {
  if (qqStep.value === 'email') return '验证码 10 分钟内有效，若未收到请检查垃圾邮件文件夹。'
  if ((qqCode.value || '').length === 6) return '已经填满，点下面的按钮验证。'
  return '填满 6 位数字后即可验证。'
})

/** 回第一步。已输入的码留着：上一步多半是手滑，回来应该接着填 */
function backToEmail() {
  qqStep.value = 'email'
  qqError.value = ''
}

const isBindGithub = computed(() => props.mode === 'bind-github')


/** 现在站在哪一侧 */
const mySide = computed(() =>
  isBindGithub.value
    ? { icon: 'qq', title: store.qqUser?.nick || 'QQ 用户', sub: store.qqUser?.masked || '' }
    : { icon: 'gh', title: store.user?.login || '', sub: 'GitHub 账号' },
)
const otherSide = computed(() =>
  isBindGithub.value
    ? { icon: 'gh', title: ghAccount.value?.login || '', sub: 'GitHub 账号' }
    : { icon: 'qq', title: qqAccount.value?.nick || 'QQ 用户', sub: qqAccount.value?.masked || '' },
)

function reset() {
  step.value = 'auth'
  busy.value = false
  error.value = ''
  ghFlow.value = null
  ghToken.value = ''
  ghAccount.value = null
  qqEmail.value = ''
  qqCode.value = ''
  qqAccount.value = null
  qqStep.value = 'email'
  qqSent.value = false
  qqError.value = ''
  qqVerifying.value = false
  qqCooldown.value = 0
  window.clearInterval(qqTimer)
  resetGhFlow()
  if (ghAbort) {
    ghAbort.abort()
    ghAbort = null
  }
}

watch(
  () => props.open,
  (open) => {
    if (open) reset()
  },
)

onBeforeUnmount(() => {
  resetGhFlow()
  window.clearInterval(qqTimer)
})

function close() {
  emit('update:open', false)
}

/* ---------------- 第一步：证明另一侧归你 ---------------- */

async function whoIsThisGh(token) {
  // 绑定接口只有中转提供
  const root = (effectiveProxyBase() || DEFAULT_PROXY_BASE || '').replace(/\/$/, '')
  const res = await fetch(root + '/gh/user', {
    headers: { Authorization: 'Bearer ' + token, Accept: 'application/vnd.github+json' },
  })
  if (!res.ok) return null
  const me = await res.json().catch(() => null)
  return me?.login ? { login: me.login, avatar: me.avatar_url || '' } : null
}

/** 与登录面板的 resetFlow 同构：把这一轮授权状态整体清干净 */
function resetGhFlow() {
  window.clearTimeout(copiedTimer)
  copied.value = false
  ghAbort?.abort()
  ghAbort = null
  window.clearInterval(countdownTimer)
  ghFlow.value = null
  ghState.value = 'idle'
  ghError.value = ''
  secondsLeft.value = 0
}

async function startGithubAuth() {
  resetGhFlow()
  ghState.value = 'requesting'
  let controller = null
  try {
    const data = await store.beginDeviceLogin()
    ghFlow.value = data
    ghState.value = 'waiting'
    secondsLeft.value = data.expiresIn
    countdownTimer = window.setInterval(() => {
      secondsLeft.value = Math.max(0, secondsLeft.value - 1)
    }, 1000)

    controller = new AbortController()
    ghAbort = controller
    await pollGithub(data, controller)
    // 成功由 pollGithub 内部落到 confirm 页，这里只负责收尾
  } catch (err) {
    // 用户主动取消：安静收场，不要把「已取消」当成错误弹出来
    if (controller?.signal.aborted) return
    ghState.value = 'error'
    ghError.value = err?.message || String(err)
  } finally {
    window.clearInterval(countdownTimer)
  }
}

async function pollGithub(flow, controller) {
  const deadline = Date.now() + flow.expiresIn * 1000
  let interval = flow.interval * 1000
  const fail = (message) => {
    ghState.value = 'error'
    ghError.value = message
  }
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, interval))
    if (controller.signal.aborted) return
    const res = await pollDeviceToken(flow.deviceCode)
    if (res.access_token) {
      const who = await whoIsThisGh(res.access_token)
      if (!who) {
        fail('拿不到这个 GitHub 账号的信息，请重新授权')
        return
      }
      ghToken.value = res.access_token
      ghAccount.value = who
      ghState.value = 'success'
      // 给一眼看清绑的是谁，再翻到确认页
      await new Promise((r) => setTimeout(r, 900))
      if (controller.signal.aborted) return
      step.value = 'confirm'
      return
    }
    if (res.error === 'authorization_pending') continue
    if (res.error === 'slow_down') {
      interval += 5000
      continue
    }
    if (res.error === 'expired_token') {
      fail('授权码已过期，请重新点击授权')
      return
    }
    if (res.error === 'access_denied') {
      fail('你取消了授权')
      return
    }
    fail(res.error_description || res.error || 'GitHub 授权失败')
    return
  }
  fail('授权码已过期，请重新点击授权')
}

function startQqCooldown() {
  qqCooldown.value = 60
  window.clearInterval(qqTimer)
  qqTimer = window.setInterval(() => {
    qqCooldown.value = Math.max(0, qqCooldown.value - 1)
    if (qqCooldown.value === 0) window.clearInterval(qqTimer)
  }, 1000)
}

async function sendQqMail() {
  if (!qqCanSend.value) return
  // 点击这一刻先校验：非数字前缀、域名不对都在这里拦下，不发请求
  const issue = qqEmailIssue.value
  if (issue) {
    qqError.value = issue
    return
  }
  qqSending.value = true
  qqError.value = ''
  try {
    const data = await sendQqCode(qqEmail.value.trim())
    qqCode.value = ''
    qqSent.value = true
    toast.success('验证码已发送，请查收邮箱（垃圾箱也看一眼）')
    // 服务端没配发信通道时会把码回在 debug 字段里，本地联调直接填上
    if (data?.debug && data?.code) {
      qqCode.value = data.code
      toast.info('开发模式：验证码已自动填入')
    }
    startQqCooldown()
    qqStep.value = 'code'
  } catch (err) {
    qqError.value = err?.message || String(err)
  } finally {
    qqSending.value = false
  }
}

async function verifyQq() {
  if (!qqCanVerify.value) return
  qqVerifying.value = true
  qqError.value = ''
  try {
    const data = await verifyCodeOnly(qqEmail.value.trim(), qqCode.value.trim())
    if (!data?.token) throw new Error('验证失败')
    qqAccount.value = { token: data.token, nick: data.user?.nick || 'QQ 用户', masked: data.user?.masked || '' }
    step.value = 'confirm'
  } catch (err) {
    qqError.value = err?.message || String(err)
  } finally {
    qqVerifying.value = false
  }
}

/* ---------------- 第二步：确认并写入 ---------------- */

async function confirmBind() {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    if (isBindGithub.value) {
      await bindAccounts({ ghToken: ghToken.value })
    } else {
      await bindAccounts({ qqToken: qqAccount.value?.token || '' })
    }
    toast.success('已绑定，正在按 GitHub 身份重新加载')
    emit('update:open', false)
    // 绑定改变了「我是谁」，整页重来一次最干净，不留半新半旧的内存状态
    setTimeout(() => window.location.reload(), 700)
  } catch (err) {
    error.value = err?.message || String(err)
    busy.value = false
  }
}
</script>

<template>
  <Dialog :open="open" @update:open="(v) => emit('update:open', v)">
    <!-- 宽度跟着步骤走：验证那一步照抄登录面板右栏的实际内容宽（820px 双栏里右栏占 0.92fr，
         扣掉 px-5 与 gap-5 后是 349.6px，等价单栏对话框 390px）；确认那一步要放下两个账号卡
         与四条清单，窄了会挤成三行，所以回到 480px。transition 让两档之间平滑过渡。 -->
    <DialogContent
      class="max-w-none gap-0 overflow-hidden p-0 transition-[width] duration-300 ease-[ease] sm:max-w-none"
      :class="step === 'auth' ? 'w-[min(390px,92vw)]' : 'w-[min(480px,92vw)]'"
    >
      <div class="border-border flex items-center gap-4 border-b px-5 pt-4 pb-3 pr-14">
        <div class="bg-muted grid size-9 shrink-0 place-items-center rounded-[10px]">
          <IconLink class="size-4" />
        </div>
        <div class="min-w-0 translate-y-px">
          <DialogTitle class="text-base leading-none">绑定账号</DialogTitle>
          <DialogDescription class="mt-0.5">
            绑定后两个账号视为同一个人，以 GitHub 身份为准。
          </DialogDescription>
        </div>
      </div>

      <!-- 内容区：与登录面板右栏同一套写法，说明在上、表单居中、按钮沉到栏底 -->
      <div class="px-5 py-4">
        <!-- 第一步：授权 -->
        <div v-if="step === 'auth'" class="flex min-h-[210px] flex-col gap-3">
          <!-- 当前是 QQ，绑 GitHub：与登录面板同一个四态机 -->
          <template v-if="isBindGithub">
            <div v-if="ghState === 'idle' || ghState === 'error'" class="flex flex-1 flex-col gap-3">
              <p class="text-muted-foreground text-sm leading-relaxed">
                点击下面的按钮，我们会给你一串 8 位验证码，在 GitHub 页面输入即可完成授权。
              </p>
              <div
                v-if="ghError"
                class="border-destructive/25 bg-destructive/5 text-destructive flex items-center gap-2 rounded-lg border px-3 py-2.5"
              >
                <IconCircleAlert class="size-3.5 shrink-0" />
                <p class="text-[12.5px] leading-relaxed">{{ ghError }}</p>
              </div>
              <Button class="mt-auto w-full gap-2" @click="startGithubAuth">
                <IconGitHub class="size-4" />
                生成验证码
              </Button>
            </div>

            <!-- 与成功态同构：图标块 + 标题 + 一句说明 -->
            <div
              v-else-if="ghState === 'requesting'"
              class="flex flex-1 flex-col items-center justify-center gap-3 text-center"
            >
              <div class="bg-muted grid size-12 place-items-center rounded-xl">
                <IconLoader class="size-5 animate-spin" />
              </div>
              <div class="flex flex-col gap-1">
                <p class="text-base font-semibold">正在申请验证码</p>
                <p class="text-muted-foreground max-w-[280px] text-xs leading-relaxed">
                  正在向 GitHub 申请授权码，通常只需要几秒钟。
                </p>
              </div>
            </div>

            <div v-else-if="ghState === 'waiting'" class="flex flex-1 flex-col gap-2">
              <p class="text-muted-foreground text-sm">在 GitHub 中输入下面这串验证码：</p>
              <div
                class="bg-muted/60 flex items-center justify-between gap-2 rounded-lg border border-dashed px-3 py-2.5"
              >
                <span class="font-mono text-xl font-semibold tracking-[0.14em]">{{ ghFlow.userCode }}</span>
                <Button
                  variant="ghost"
                  size="icon"
                  class="size-8"
                  :title="copied ? '已复制' : '复制验证码'"
                  @click="copyText(ghFlow.userCode)"
                >
                  <component
                    :is="copied ? IconCheck : IconCopy"
                    :key="copied ? 'check' : 'copy'"
                    class="copy-pop size-4"
                    :class="copied ? 'text-emerald-500' : ''"
                  />
                </Button>
              </div>
              <!-- flex-1 吃掉按钮上方的全部余量，把等待信息撑在这块空隙的垂直正中 -->
              <div class="text-muted-foreground flex flex-1 items-center justify-center gap-2 text-xs">
                <IconLoader class="size-3.5 animate-spin" />
                等待授权… 还剩 {{ secondsLeft }} 秒
              </div>
              <!-- 按钮组自然被挤到栏底 -->
              <Button as-child variant="outline" class="w-full gap-2">
                <a :href="ghFlow.verificationUri" target="_blank" rel="noopener">
                  <IconExternalLink class="size-4" />
                  打开 GitHub 验证页面
                </a>
              </Button>
              <Button variant="secondary" size="sm" class="w-full" @click="resetGhFlow">取消</Button>
            </div>

            <!-- 成功态不是一个字：图标块 + 标题 + 一句说明 -->
            <div
              v-else-if="ghState === 'success'"
              class="flex flex-1 flex-col items-center justify-center gap-3 text-center"
            >
              <div class="bg-muted grid size-12 place-items-center rounded-xl">
                <IconCheck class="size-5" />
              </div>
              <div class="flex flex-col gap-1">
                <p class="text-base font-semibold">授权成功</p>
                <p class="text-muted-foreground max-w-[280px] text-xs leading-relaxed">
                  已确认这个 GitHub 账号 @{{ ghAccount?.login || 'GitHub 用户' }} 归你，下面核对要绑的两个身份。
                </p>
              </div>
            </div>
          </template>

          <!-- 当前是 GitHub，绑 QQ：两步走，整块横向滑动 -->
          <template v-else>
            <div class="relative flex-1 overflow-hidden">
              <!-- 第一步：证明邮箱 -->
              <div
                class="absolute inset-0 flex flex-col gap-2 px-1 transition-[transform,translate,opacity] duration-300 ease-[ease]"
                :class="
                  qqStep === 'email'
                    ? 'translate-x-0 opacity-100'
                    : 'pointer-events-none -translate-x-full opacity-0'
                "
                :aria-hidden="qqStep !== 'email'"
              >
                <h3 class="text-[17px] font-bold tracking-tight">用 QQ 邮箱绑定</h3>
                <p class="text-muted-foreground text-xs leading-relaxed">
                  只收 @qq.com 与 @foxmail.com。验证只换一次性的绑定凭据，不动当前登录。
                </p>

                <div class="flex flex-col gap-1.5">
                  <Label for="bind-email" class="text-xs text-muted-foreground">QQ 邮箱</Label>
                  <div class="flex gap-2">
                    <Input
                      id="bind-email"
                      v-model="qqEmail"
                      placeholder="12345678@qq.com"
                      class="flex-1"
                      inputmode="email"
                      autocomplete="email"
                      @input="qqError = ''"
                      @keyup.enter="sendQqMail"
                    />
                    <Button
                      variant="outline"
                      class="shrink-0"
                      :disabled="!qqCanSend"
                      @click="sendQqMail"
                    >
                      {{ qqSending ? '发送中…' : qqCooldown > 0 ? qqCooldown + 's' : '获取验证码' }}
                    </Button>
                  </div>
                </div>

                <p
                  class="min-h-4 text-xs leading-4"
                  :class="qqError ? 'text-destructive' : 'text-muted-foreground'"
                >
                  {{ qqError || qqHint }}
                </p>

                <!-- 发过码之后才知道「返回输入」要有：没发过码时就只有一个占满宽度的按钮 -->
                <div class="mt-auto grid gap-2" :class="qqSent ? 'grid-cols-2' : 'grid-cols-1'">
                  <Button v-if="qqSent" variant="outline" class="w-full" @click="qqStep = 'code'">
                    返回输入
                  </Button>
                  <Button class="w-full gap-2" :disabled="!qqCanVerify" @click="verifyQq">
                    <IconMail class="size-4" />
                    {{ qqVerifying ? '验证中…' : '验证' }}
                  </Button>
                </div>
              </div>

              <!-- 第二步：输入验证码 -->
              <div
                class="absolute inset-0 flex flex-col gap-2 px-1 transition-[transform,translate,opacity] duration-300 ease-[ease]"
                :class="
                  qqStep === 'code'
                    ? 'translate-x-0 opacity-100'
                    : 'pointer-events-none translate-x-full opacity-0'
                "
                :aria-hidden="qqStep !== 'code'"
              >
                <h3 class="text-[17px] font-bold tracking-tight">输入验证码</h3>
                <!-- 这一行兼职错误位：出错时换成红字，不再额外占一行 -->
                <p
                  class="text-xs leading-relaxed"
                  :class="qqError ? 'text-destructive' : 'text-muted-foreground'"
                >
                  <template v-if="qqError">{{ qqError }}</template>
                  <template v-else>
                    验证码已发到 <span class="text-foreground font-medium">{{ qqEmail }}</span>，10 分钟内有效。
                  </template>
                </p>

                <!-- 六格均分整栏宽度：格子吃掉容器的剩余宽度，比默认的 36px 高一档 -->
                <InputOTP v-model="qqCode" :maxlength="6" class="w-full">
                  <InputOTPGroup class="flex-1">
                    <InputOTPSlot :index="0" class="h-12 w-auto flex-1 font-mono text-lg font-semibold tabular-nums" />
                    <InputOTPSlot :index="1" class="h-12 w-auto flex-1 font-mono text-lg font-semibold tabular-nums" />
                    <InputOTPSlot :index="2" class="h-12 w-auto flex-1 font-mono text-lg font-semibold tabular-nums" />
                  </InputOTPGroup>
                  <InputOTPSeparator />
                  <InputOTPGroup class="flex-1">
                    <InputOTPSlot :index="3" class="h-12 w-auto flex-1 font-mono text-lg font-semibold tabular-nums" />
                    <InputOTPSlot :index="4" class="h-12 w-auto flex-1 font-mono text-lg font-semibold tabular-nums" />
                    <InputOTPSlot :index="5" class="h-12 w-auto flex-1 font-mono text-lg font-semibold tabular-nums" />
                  </InputOTPGroup>
                </InputOTP>

                <!-- 与主按钮同高（都是 h-9），只靠描边区分主次 -->
                <Button variant="outline" class="mt-auto w-full" @click="backToEmail">
                  上一步
                </Button>
                <Button class="w-full gap-2" :disabled="!qqCanVerify" @click="verifyQq">
                  <IconMail class="size-4" />
                  {{ qqVerifying ? '验证中…' : '验证' }}
                </Button>
              </div>
            </div>
          </template>
        </div>

        <!-- 第二步：确认。两个账号并排，下面逐条列出后果 -->
        <div v-else class="flex min-h-[210px] flex-col gap-3">
          <div class="flex items-center justify-center gap-3">
            <div
              class="border-border flex min-w-0 flex-1 flex-col items-center gap-1 rounded-xl border px-3 py-3"
            >
              <component
                :is="mySide.icon === 'gh' ? IconGitHub : IconMail"
                class="text-muted-foreground size-4"
              />
              <p class="w-full truncate text-center text-xs font-medium">{{ mySide.title }}</p>
              <p class="text-muted-foreground w-full truncate text-center text-[10px]">{{ mySide.sub }}</p>
            </div>
            <IconLink class="text-muted-foreground size-4 shrink-0" />
            <div
              class="border-border flex min-w-0 flex-1 flex-col items-center gap-1 rounded-xl border px-3 py-3"
            >
              <component
                :is="otherSide.icon === 'gh' ? IconGitHub : IconMail"
                class="text-muted-foreground size-4"
              />
              <p class="w-full truncate text-center text-xs font-medium">{{ otherSide.title }}</p>
              <p class="text-muted-foreground w-full truncate text-center text-[10px]">{{ otherSide.sub }}</p>
            </div>
          </div>

          <div class="border-border bg-muted/40 flex flex-col gap-1.5 rounded-xl border px-3 py-2.5">
            <p class="flex items-center gap-1.5 text-xs font-medium">
              <IconShieldAlert class="size-3.5" />
              确认前请读完这几条
            </p>
            <ul class="text-muted-foreground flex list-disc flex-col gap-1 pl-4 text-[11px] leading-relaxed">
              <li>绑定后以 <span class="text-foreground font-medium">GitHub 账号</span> 为准：显示名、头像、权限都取它。</li>
              <li>以后用 QQ 登录，身份就是那个 GitHub 账号：权限、封禁、署名全按它算。</li>
              <li>用 QQ 登录照样能发帖、评论、打标签，不需要在这台设备上再登录一次 GitHub。</li>
              <li>任一账号被封禁，两个都算被封——所以才不允许绑已被封的账号。</li>
            </ul>
          </div>

          <div
            v-if="error"
            class="border-destructive/25 bg-destructive/5 text-destructive flex items-center gap-2 rounded-lg border px-3 py-2.5"
          >
            <IconCircleAlert class="size-3.5 shrink-0" />
            <p class="text-[12.5px] leading-relaxed">{{ error }}</p>
          </div>

          <div class="mt-auto grid grid-cols-2 gap-2">
            <Button variant="outline" class="w-full" @click="step = 'auth'">上一步</Button>
            <Button class="w-full gap-2" :disabled="busy" @click="confirmBind">
              <IconLoader v-if="busy" class="size-4 animate-spin" />
              {{ busy ? '绑定中…' : '确认绑定' }}
            </Button>
          </div>
        </div>
      </div>
    </DialogContent>
  </Dialog>
</template>

<style scoped>
/* 复制成功时图标换成对勾并弹一下，与登录面板里的验证码复制保持一致 */
.copy-pop {
  animation: copy-pop 220ms cubic-bezier(0.32, 0.72, 0, 1);
}

@keyframes copy-pop {
  from {
    transform: scale(0.45);
    opacity: 0;
  }
  to {
    transform: scale(1);
    opacity: 1;
  }
}
</style>
