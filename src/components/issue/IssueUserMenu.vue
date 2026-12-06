<script setup>
/**
 * 顶栏右侧的用户区：用户菜单 + 登录面板 + 连接设置。
 *
 * 面板开关由宿主 Issues.vue 持有（v-model:auth-open / v-model:settings-open）。
 * 登录优先 Device Flow；GitHub 的授权端点不允许浏览器跨域，因此只有配置了加速中转时
 * 才启用账号登录，否则引导到 Personal Access Token。
 */
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { toast } from 'vue-sonner'

import { useIssueStore } from '@/stores/issue'
import QqProfileSetupDialog from '@/components/issue/QqProfileSetupDialog.vue'
import {
  ISSUE_REPO_URL,
  PAT_CREATE_URL,
  DEFAULT_PROXY_BASE,
  SERVER_NODES,
  CONNECTION_MODES,
} from '@/config/github'
import { probeConnection } from '@/api/github'
import { isDeviceFlowAvailable } from '@/api/oauth'
import { sendCode as sendQqCodeMail, verifyCode as verifyQqCodeMail } from '@/api/qqAuth'

import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Input } from '@/components/ui/input'
import {
  InputOTP,
  InputOTPGroup,
  InputOTPSeparator,
  InputOTPSlot,
} from '@/components/ui/input-otp'
import { Label } from '@/components/ui/label'
import { Separator } from '@/components/ui/separator'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import AccountCenterDialog from './AccountCenterDialog.vue'
import QqBanDialog from './QqBanDialog.vue'

import IconGitHub from '~icons/simple-icons/github'
import IconLogOut from '~icons/lucide/log-out'
import IconSettings from '~icons/lucide/settings'
import IconCopy from '~icons/lucide/copy'
import IconCheck from '~icons/lucide/check'
import IconExternalLink from '~icons/lucide/external-link'
import IconLoader from '~icons/lucide/loader-circle'
import IconWifi from '~icons/lucide/wifi'
import IconWifiOff from '~icons/lucide/wifi-off'
import IconKey from '~icons/lucide/key-round'
import IconCircleAlert from '~icons/lucide/circle-alert'
import IconQQ from '~icons/simple-icons/qq'
import IconUserRound from '~icons/lucide/user-round'
import IconCircleHelp from '~icons/lucide/circle-help'
import IconBookMarked from '~icons/lucide/book-marked'
import IconLogIn from '~icons/lucide/log-in'
import IconActivity from '~icons/lucide/activity'
import IconSave from '~icons/lucide/save'

const props = defineProps({
  authOpen: { type: Boolean, default: false },
  settingsOpen: { type: Boolean, default: false },
})
const emit = defineEmits(['update:authOpen', 'update:settingsOpen'])

const store = useIssueStore()

const authOpenModel = computed({
  get: () => props.authOpen,
  set: (v) => emit('update:authOpen', v),
})
const settingsOpenModel = computed({
  get: () => props.settingsOpen,
  set: (v) => emit('update:settingsOpen', v),
})

/* ---------------- Device Flow ---------------- */

const flow = ref(null)
const flowState = ref('idle')
const flowError = ref('')
const secondsLeft = ref(0)
let pollAbort = null
let countdownTimer = 0

const deviceFlowReady = computed(() => isDeviceFlowAvailable())
const authTab = ref('device')

function resetFlow() {
  window.clearTimeout(copiedTimer)
  copied.value = false
  pollAbort?.abort()
  pollAbort = null
  window.clearInterval(countdownTimer)
  flow.value = null
  flowState.value = 'idle'
  flowError.value = ''
  secondsLeft.value = 0
}

async function startDeviceFlowLogin() {
  resetFlow()
  flowState.value = 'requesting'
  let controller = null
  try {
    const data = await store.beginDeviceLogin()
    flow.value = data
    flowState.value = 'waiting'
    secondsLeft.value = data.expiresIn
    countdownTimer = window.setInterval(() => {
      secondsLeft.value = Math.max(0, secondsLeft.value - 1)
    }, 1000)

    controller = new AbortController()
    pollAbort = controller
    await store.completeDeviceLogin(data, { signal: controller.signal })
    flowState.value = 'success'
    toast.success(`欢迎回来，${store.user?.login || 'GitHub 用户'}`)
    // 结果页要让人看清楚是谁登录了，700ms 只够看见一闪
    window.setTimeout(() => {
      authOpenModel.value = false
      resetFlow()
    }, 1300)
  } catch (err) {
    // 用户主动取消：安静收场，不要把「已取消」当成错误弹出来
    if (controller?.signal.aborted) return
    flowState.value = 'error'
    flowError.value = err?.message || String(err)
  } finally {
    window.clearInterval(countdownTimer)
  }
}

/* ---------------- QQ 邮箱登录 ---------------- */

const qqEmail = ref('')
const qqCode = ref('')
/** 两步走：先填邮箱拿验证码（email），再输六位码登录（code） */
const qqStep = ref('email')
/** 这一轮已经发过验证码：第一页据此给出「返回输入」，免得手滑回来只能干等冷却 */
const qqSent = ref(false)
const qqSending = ref(false)
const qqCooldown = ref(0)
const qqVerifying = ref(false)
const qqError = ref('')
let qqTimer = 0

/** QQ 号是纯数字、5–11 位。输入框不拦字符，只在点「获取验证码」时校验 */
const QQ_PREFIX_RE = /^\d{5,11}$/

/** 逐条给出原因，而不是一个「格式错误」——点按钮时才校验，用户得知道错在哪 */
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
// 不绑定 qqStep：第一步的「登录」也要能用——从第二步点「上一步」回来时，
// 已填的 6 位码还在（backToEmail 有意不清空），按钮却因为换了屏而变灰，
// 用户只能再点一次「返回输入」。有码就能登，和在哪一屏无关。
const qqCanVerify = computed(() => /^\d{6}$/.test(qqCode.value.trim()) && !qqVerifying.value)

function startQqCooldown() {
  qqCooldown.value = 60
  window.clearInterval(qqTimer)
  qqTimer = window.setInterval(() => {
    qqCooldown.value = Math.max(0, qqCooldown.value - 1)
    if (qqCooldown.value === 0) window.clearInterval(qqTimer)
  }, 1000)
}

async function sendQqCode() {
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
    const data = await sendQqCodeMail(qqEmail.value.trim())
    qqCode.value = ''
    qqSent.value = true
    toast.success('验证码已发送，请查收邮箱（垃圾箱也看一眼）')
    // 服务端没配发信通道时会把码回在 debug 字段里，本地联调直接填上
    if (data?.debug && data.code) {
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

async function verifyQqCode() {
  if (!qqCanVerify.value) return
  qqVerifying.value = true
  qqError.value = ''
  try {
    const data = await verifyQqCodeMail(qqEmail.value.trim(), qqCode.value.trim())
    store.setQqSession(data.user, data.token)
    store.applyQqRole(data.role)
    store.applyLink(data.linkedGh)
    authOpenModel.value = false
    // 第一次登录（后端建档时 setupAt 还是 0）且没绑定 GitHub，问一次头像和昵称。
    // 关掉不选也没事：建档那一步已经写好默认值了。
    if (data.isNew && !data.linkedGh) {
      qqSetupProfile.value = data.profile || data.user || null
      qqSetupOpen.value = true
    }
    qqCode.value = ''
    qqStep.value = 'email'
    qqSent.value = false

    // 封禁不拦登录，只在登录后弹一次说明；写操作由服务端每次拦
    if (data.banned) {
      store.applyBanState({ banned: true, until: data.until, reason: data.reason })
      banOpen.value = true
      return
    }
    toast.success('欢迎，' + (data.user?.nick || 'QQ 用户'))
  } catch (err) {
    qqError.value = err?.message || String(err)
  } finally {
    qqVerifying.value = false
  }
}

/** 输入提示兼错误位：这一行始终占位，换行或报错都不会把按钮顶走 */
const qqHint = computed(() => {
  if (qqStep.value === 'email') return '验证码 10 分钟内有效，若未收到请检查垃圾邮件文件夹。'
  if ((qqCode.value || '').length === 6) return '已经填满，点下面的按钮登录。'
  return '填满 6 位数字后即可登录。'
})

/** 回第一步。已输入的码留着：上一步多半是手滑，回来应该接着填 */
function backToEmail() {
  qqStep.value = 'email'
  qqError.value = ''
}

/** 关掉登录面板就回到第一步，下次打开不会停在上次的验证码页 */
watch(authOpenModel, (open) => {
  if (open) return
  qqStep.value = 'email'
  qqSent.value = false
  qqCode.value = ''
  qqError.value = ''
})

const copied = ref(false)
let copiedTimer = 0

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text)
    // 图标换成对勾并弹一下就是全部反馈，不再额外弹 toast
    copied.value = true
    window.clearTimeout(copiedTimer)
    copiedTimer = window.setTimeout(() => {
      copied.value = false
    }, 1600)
  } catch {
    toast.error('复制失败，请手动选择文本')
  }
}

/* ---------------- PAT ---------------- */

const patValue = ref('')
const patLoading = ref(false)

async function submitPat() {
  if (!patValue.value.trim()) return
  patLoading.value = true
  try {
    await store.loginWithToken(patValue.value)
    toast.success(`欢迎回来，${store.user?.login || ''}`)
    patValue.value = ''
    authOpenModel.value = false
  } catch (err) {
    toast.error(err?.message || '登录失败')
  } finally {
    patLoading.value = false
  }
}

/* ---------------- 连接设置 ---------------- */

/** 连接方式：node（选节点）/ custom（自定义加速服务）/ direct（直连） */
const connMode = ref(store.connectionMode)
/**
 * 切直连时的补登窗格。
 * 直连下 OAuth 重新授权这条路断了（端点不返回 CORS 头），但已到手的凭据照样能用。
 * 所以这不是登出确认，而是：先把连接方式落盘，再引导换一枚 PAT 让直连自洽。
 */
const directPatOpen = ref(false)
const directPatLoading = ref(false)

/** 节点模式下选中的地址；也是自定义模式那台地址的来源 */
const nodeValue = ref(store.proxyBase || DEFAULT_PROXY_BASE)
/** 自定义模式独立存一份，和节点选择互不覆盖 */
const customInput = ref('')
const proxyTesting = ref(false)
/** 保存过程中：保存按钮同样要转圈，避免连点写两次 */
const proxySaving = ref(false)
const proxyResult = ref(null)

watch(
  () => props.settingsOpen,
  (open) => {
    if (!open) return
    connMode.value = store.connectionMode
    nodeValue.value = SERVER_NODES.some((n) => n.value === store.proxyBase)
      ? store.proxyBase
      : DEFAULT_PROXY_BASE
    // 存量地址不在节点列表里，说明它本来就是自定义的
    customInput.value = SERVER_NODES.some((n) => n.value === store.proxyBase)
      ? ''
      : store.proxyBase || ''
    proxyResult.value = null
    // 匿名不允许偏离节点：打开面板时直接把存量状态纠正回来
    if (!store.isLoggedIn) resetToNode(true)
  },
)

/**
 * 「当前」这一行说的是已经生效的连接，与 tab 上还没保存的选择无关。
 * 之前这里混用了 store 和 connMode 两个来源：proxyOn 读 store、文案读 tab，
 * 于是保存成节点后切到直连 tab，"当前" 会显示成节点、再切自定义又变成自定义——
 * 一个没保存的选择把生效状态改写了一遍。
 */
/** Tab 下方那行说明；为空的模式（比如直连）整行不渲染 */
const modeNote = computed(() =>
  canChooseMode.value
    ? CONNECTION_MODES.find((m) => m.value === connMode.value)?.note || ''
    : 'QQ 邮箱身份依赖中转，连接方式固定为服务器节点',
)

const savedModeLabel = computed(() => {
  if (store.connectionMode === 'direct') return '直连'
  if (store.connectionMode === 'custom') return '自定义加速'
  return '服务器节点'
})
const proxyOn = computed(() => store.connectionMode !== 'direct')

/** 这次要测/要存的地址：直连为空串，其余取 tab 下当前输入的值 */
const activeBase = computed(() => {
  if (connMode.value === 'direct') return ''
  if (connMode.value === 'custom') return customInput.value.trim()
  return nodeValue.value
})
const activeBaseValid = computed(() => /^https?:\/\/[^\s]+$/i.test(activeBase.value))

/**
 * 测试按钮能用与否。直连永远可以测（测的就是 api.github.com），
 * 自定义地址没填时不能测——过去空串会被当成"没配中转"而静默去测直连，
 * 测出一个漂亮的延迟，实际测的根本不是用户想验的那台。
 */
const canTest = computed(() => connMode.value === 'direct' || activeBaseValid.value)
/**
 * 只有 GitHub 身份能用这三档：QQ 邮箱登录、绑定、管理接口都依赖中转，
 * 选直连等于把自己的登录凭据通道掐断，所以那几种情况一律锁用节点。
 */
/** 未登录没有选择权：中转是匿名请求唯一能借到凭据的通道 */
const canChooseMode = computed(() => Boolean(store.isLoggedIn))

/** 把连接方式强制拉回官方节点。quiet 用于「本来就不该偏离」的静默纠正 */
function resetToNode(quiet) {
  if (store.connectionMode === 'node' && store.proxyBase === DEFAULT_PROXY_BASE) return false
  connMode.value = 'node'
  nodeValue.value = DEFAULT_PROXY_BASE
  store.updateConnectionMode('node')
  store.updateProxyBase(DEFAULT_PROXY_BASE)
  proxyResult.value = null
  if (!quiet) toast.info('已退出 GitHub 登录，连接方式改回服务器节点')
  return true
}

/**
 * 方案二：连接方式只管流量走哪，不再拿登录态当开关。
 * 唯一的硬约束是「匿名必须走节点」——中转是匿名请求唯一能借到凭据的通道，
 * 而 QQ 身份、绑定、管理接口也只有中转提供。
 * 已登录（含 PAT）时三种方式都允许，切直连不再强制退出登录。
 */
watch(canChooseMode, (canChoose) => {
  if (canChoose) return
  /* 掉到匿名：强制回节点，此时 direct/custom 都已失去意义。
   * 这里必须安静——退出登录本身已经弹了「已退出登录」，
   * 再补一条「连接方式改回服务器节点」就是同一件事说两遍。 */
  if (connMode.value !== 'node') resetToNode(true)
})
const rate = computed(() => store.rate)
const ratePercent = computed(() =>
  rate.value?.limit ? Math.round((rate.value.remaining / rate.value.limit) * 100) : 0,
)
/* 这行数字是谁的额度，取决于请求带没带自己的凭据：
 * 登录后 Authorization 是你的 token，中转原样透传，扣的是你账号的 5000；
 * 未登录时前端不发凭据，由中转代签一枚共用 token，扣的是全站匿名访客共享的那一份。 */
const rateScope = computed(() => (store.isLoggedIn ? '你的账号额度' : '中转公共额度'))

/**
 * 测的是「当前 tab 下填的东西」，不是已经保存的那个地址。
 * 用户切到自定义、填了地址但还没保存就点测试，要验的是这台新服务器能不能通，
 * 否则这个按钮就只是把上一次的结果又念了一遍。
 */
async function testProxy(base) {
  // 自定义地址没填时不要回退去测直连：那会给出一个与本意无关的"连接正常"
  if (connMode.value !== 'direct' && !/^https?:\/\/[^\s]+$/i.test(String(base || '').trim())) {
    toast.error('请先填写地址，再测试连接')
    return null
  }
  proxyTesting.value = true
  try {
    const r = await probeConnection(base)
    proxyResult.value = r
    // 结果记在它自己的来源上，避免「测的是预览值、显示在已生效那一行」
    resultFor.value = probeLabel.value
    if (r.ok) toast.success(`${probeLabel.value} 连接正常，延迟 ${r.ms} ms`)
    else toast.error(r.status ? `${probeLabel.value} 连接失败（HTTP ${r.status}）` : `${probeLabel.value} 无法连接`)
    return r
  } finally {
    proxyTesting.value = false
  }
}

/** 这次测试指向哪条通道，写进 toast 与结果行，用户才知道验的是谁 */
const probeLabel = computed(() => {
  if (connMode.value === 'direct') return '直连'
  if (connMode.value === 'custom') return '自定义加速'
  return '服务器节点'
})
/** 最近一次测试结果属于哪条通道 */
const resultFor = ref('')

/** 保存并应用：先写连接方式，再写地址，最后实测一次 */
async function saveProxy() {
  if (proxySaving.value) return
  if (connMode.value !== 'direct' && !activeBaseValid.value) {
    toast.error('请填写以 http:// 或 https:// 开头的有效地址')
    return
  }
  /* 已登录、这次要切直连、且手头这枚凭据是 OAuth 换来的：先开补登窗格。
   * 未登录不可能走到这里——Tab 在未登录时整体禁用，store 启动时也已锁成节点。
   * 已是 PAT 登录的不用补登：直连下 PAT 照常可用，再让用户粘一遍等于白要一次。
   * authMethod 为空（老会话认不出前缀）也不补登，宁可放行——补登是可选动作，
   * 卡在一个猜不出来的来源上拦截保存，比放过更糟。 */
  if (
    connMode.value === 'direct' &&
    store.isLoggedIn &&
    store.authMethod === 'oauth' &&
    store.connectionMode !== 'direct'
  ) {
    patValue.value = ''
    directPatOpen.value = true
    return
  }
  await applyProxy()
}

/**
 * 补登窗格里点「切换并登录」。
 *
 * 顺序不能反：loginWithToken 会立刻打 api.github.com 验身份，
 * 若此时仍是中转地址，这枚 PAT 会被送到错误的地方等着超时。
 */
async function submitDirectPat() {
  const value = patValue.value.trim()
  if (!value) return
  directPatLoading.value = true
  try {
    store.updateConnectionMode('direct')
    if (store.proxyBase) store.updateProxyBase(activeBase.value || store.proxyBase)
    await store.loginWithToken(value)
    toast.success(`已切换为直连，并以 ${store.user?.login || 'GitHub 账号'} 登录`)
    patValue.value = ''
    directPatOpen.value = false
  } catch (err) {
    toast.error(err?.message || 'Token 校验失败')
  } finally {
    directPatLoading.value = false
  }
}



/**
 * 真正写连接方式并实测。补登窗格里选「暂不登录」也走这里。
 *
 * 不退登录：连接方式只管流量走哪，token 本身在直连下照样能用
 * （api.github.com 的预检放行 Authorization，Access-Control-Allow-Origin: *）。
 * 直连下唯一失效的是「用 OAuth 重新授权」这条路。
 */
async function applyProxy() {
  if (proxySaving.value) return
  proxySaving.value = true
  try {
    store.updateConnectionMode(connMode.value)
    // 直连时不覆盖已保存的地址：切回来还要用
    if (connMode.value !== 'direct') store.updateProxyBase(activeBase.value)
    toast.success(
      connMode.value === 'direct'
        ? '已切换为直连'
        : connMode.value === 'custom'
          ? '已应用自定义加速服务'
          : '已应用服务器节点',
    )
    // 存完顺手实测一次：切过去的通道到底通不通，用户不用再点一下
    await testProxy(activeBase.value)
  } catch (err) {
    toast.error(err?.message || '应用连接设置失败')
  } finally {
    proxySaving.value = false
  }
}

/** 切到直连时不该再显示上一次的延迟，那是别的通道的数字 */
watch(connMode, () => {
  proxyResult.value = null
})

/** 退出登录的二次确认开关：下拉菜单和设置面板都走它 */
const logoutConfirmOpen = ref(false)



/** 首次登录的引导弹窗：只在没走过引导、且未绑定 GitHub 时弹一次 */
const qqSetupOpen = ref(false)
const qqSetupProfile = ref(null)


const isQqOnly = computed(() => store.isQqLoggedIn && !store.isLoggedIn)
const profileOpen = ref(false)
const banOpen = ref(false)

function requestLogout() {
  settingsOpenModel.value = false
  // QQ 身份虽然只是清本地令牌，但退出后要重新收验证码才能回来，同样走二次确认
  logoutConfirmOpen.value = true
}

function logout() {
  const qq = isQqOnly.value
  if (qq) store.logoutQq()
  else store.logout()
  settingsOpenModel.value = false
  if (qq) {
    toast.success('已退出登录')
    return
  }
  /* GitHub 身份：登出后连接方式必须回落节点。
   * 若确实需要回落，resetToNode 那条提示已经把「登出 + 连接方式变了」讲全了，
   * 再补一句「已退出登录」就是同一件事说两遍；只有不需要回落时才用它兜底。 */
  if (!resetToNode(false)) toast.success('已退出登录')
}

const displayName = computed(() => {
  if (store.isLoggedIn) return store.user?.name || store.user?.login || ''
  // 绑定之后对外就是那位 GitHub 账号，QQ 昵称退回内部备注
  if (store.qqLinkedGh?.login) return '@' + store.qqLinkedGh.login
  return store.qqUser?.nick || 'QQ 用户'
})
const avatarUrl = computed(() => {
  if (store.isLoggedIn) return store.user?.avatar_url || ''
  // 绑定过就对外的身份是那位 GitHub 账号，头像也跟它走
  if (store.qqLinkedGh?.login) return 'https://github.com/' + store.qqLinkedGh.login + '.png?size=64'
  // 纯 QQ 身份：档案里选了 QQ 头像才给图，选字母头像就留空交给 AvatarFallback
  const sub = store.qqUser?.sub || ''
  if (store.qqUser?.avatar === 'qq' && sub) return store.avatarFor(sub)
  return ''
})
const initial = computed(() => (displayName.value || '?').slice(0, 1).toUpperCase())

onBeforeUnmount(resetFlow)
</script>

<template>
  <div class="inline-flex items-center">
    <Button
      v-if="!store.isLoggedIn && !store.isQqLoggedIn"
      size="sm"
      variant="outline"
      class="gap-1"
      @click="authOpenModel = true"
    >
      <IconQQ class="size-4" />
      <span class="bg-foreground/25 h-3 w-px" aria-hidden="true" />
      <IconGitHub class="size-4" />
      <span class="hidden pl-1 sm:inline">登录</span>
    </Button>

    <DropdownMenu v-else>
      <DropdownMenuTrigger as-child>
        <button type="button" class="rounded-full ring-offset-background transition focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden" :title="displayName">
          <Avatar class="size-7">
            <AvatarImage v-if="avatarUrl" :src="avatarUrl" :alt="displayName" />
            <AvatarFallback class="text-[11px]">{{ initial }}</AvatarFallback>
          </Avatar>
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" class="w-56">
        <DropdownMenuLabel class="flex items-center gap-2">
          <Avatar class="size-6">
            <AvatarImage v-if="avatarUrl" :src="avatarUrl" :alt="displayName" />
            <AvatarFallback class="text-[10px]">{{ initial }}</AvatarFallback>
          </Avatar>
          <span class="truncate">{{ displayName }}</span>
          <Badge v-if="store.canManage" variant="secondary" class="ml-auto text-[10px]">管理</Badge>
          <Badge v-else-if="store.qqLinkedGh?.login" variant="secondary" class="ml-auto text-[10px]">已绑定</Badge>
          <Badge v-else-if="isQqOnly" variant="secondary" class="ml-auto text-[10px]">QQ</Badge>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem @select="profileOpen = true">
          <IconUserRound class="size-4" />
          <span>个人中心</span>
        </DropdownMenuItem>
        <DropdownMenuItem @select="settingsOpenModel = true">
          <IconSettings class="size-4" />
          <span>连接设置</span>
        </DropdownMenuItem>
        <DropdownMenuItem as-child>
          <a :href="ISSUE_REPO_URL" target="_blank" rel="noopener" class="flex w-full items-center gap-2">
            <IconExternalLink class="size-4" />
            <span>在 GitHub 打开仓库</span>
          </a>
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem variant="destructive" @select="requestLogout">
          <IconLogOut class="size-4" />
          <span>退出登录</span>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>

    <AccountCenterDialog v-model:open="profileOpen" />
    <QqBanDialog v-model:open="banOpen" />

    <!-- 登录面板 -->
    <Dialog v-model:open="authOpenModel">
      <DialogContent class="gap-0 p-0 sm:max-w-[820px]">
        <div class="border-border flex items-center gap-4 border-b px-5 pt-4 pb-3 pr-14">
          <div class="bg-muted grid size-9 shrink-0 place-items-center rounded-[10px]">
            <IconLogIn class="size-4" />
          </div>
          <div class="min-w-0 translate-y-px">
            <DialogTitle class="text-base leading-none">登录</DialogTitle>
            <DialogDescription class="mt-0.5">
              发布 issue 与评论需要身份。GitHub 账号功能最全，QQ 邮箱登录门槛最低。
            </DialogDescription>
          </div>
        </div>

        <div class="grid gap-5 px-5 py-4 sm:grid-cols-[minmax(0,1.08fr)_minmax(0,0.92fr)]">
          <!-- 左栏：权限说明。右侧内容变高时（如切到 Token 表单）垂直居中，
               空白匀到上下两边，不会堆在底部 -->
          <div class="flex min-w-0 flex-col justify-center">
        <!-- 权限说明：每一项换成「图标方块 + 名称 + 用途」，与列表行同一套视觉语言 -->
        <div class="border-foreground/10 bg-muted/60 overflow-hidden rounded-xl border">
          <div class="divide-foreground/10 divide-y">
            <div class="flex items-center gap-3 p-3">
              <div
                class="bg-background border-foreground/10 flex size-10 shrink-0 items-center justify-center rounded-lg border"
              >
                <IconCircleHelp v-if="authTab === 'qq'" class="size-5" />
                <IconBookMarked v-else class="size-5" />
              </div>
              <div class="min-w-0 flex-1">
                <p class="text-sm font-medium">
                  {{ authTab === 'qq' ? '为什么仅支持纯数字邮箱？' : '仓库权限' }}
                </p>
                <p class="text-muted-foreground text-xs leading-relaxed">
                  <template v-if="authTab === 'qq'">
                    QQ 号是一串唯一的数字，只有它才能匹配到对应的头像与昵称。登录后也可以进入个人中心切换头像，或自定义一个昵称。
                  </template>
                  <template v-else>
                    读取公开仓库的 issue、标签与里程碑；代表你发布、编辑、关闭 issue 与评论。
                    仓库拥有者与协作者（含 triage / maintain）凭此进入管理面板。
                  </template>
                </p>
              </div>
              <!-- 两张卡各挂一个徽章：QQ 那张讲的是规则而不是权限，用「要求」区分 -->
              <Badge
                variant="outline"
                class="bg-background border-foreground/15 shrink-0 rounded-full px-2 py-0 text-[10px] font-normal"
              >
                {{ authTab === 'qq' ? '要求' : '必需' }}
              </Badge>
            </div>

            <div class="flex items-center gap-3 p-3">
              <div
                class="bg-background border-foreground/10 flex size-10 shrink-0 items-center justify-center rounded-lg border"
              >
                <IconUserRound class="size-5" />
              </div>
              <div class="min-w-0 flex-1">
                <p class="text-sm font-medium">个人信息</p>
                <p class="text-muted-foreground text-xs leading-relaxed">
                  读取你的公开资料（用户名、头像），用来显示「这条是我发的」，并据此识别你在该仓库的角色。
                </p>
              </div>
              <Badge
                variant="outline"
                class="bg-background border-foreground/15 shrink-0 rounded-full px-2 py-0 text-[10px] font-normal"
              >
                必需
              </Badge>
            </div>
          </div>

          <p class="bg-background text-muted-foreground border-foreground/10 border-t px-3 py-2.5 text-[11px] leading-relaxed">
            <template v-if="authTab === 'qq'">
              验证码只用于证明这个邮箱确实属于你，站点不会读取你的邮箱密码，也不会向你索取 QQ
              账号或密码。登录状态仅保存在这台设备的浏览器里，换一台设备需要重新验证。
            </template>
            <template v-else>
              GitHub 没有「只能操作 issue」的独立权限位，存储库权限同时也包含公开仓库代码的写权限。
              本站不调用任何代码写入接口；凭据只保存在这台设备的浏览器里，可随时在
              GitHub 的 Settings → Applications 中撤销。
            </template>
          </p>
        </div>
          </div>

          <!-- 右栏：登录方式与具体操作（按钮统一沉到底部） -->
          <div class="flex min-w-0 flex-col">
        <Tabs v-model="authTab" class="flex flex-1 flex-col">
          <TabsList class="grid w-full grid-cols-3">
            <TabsTrigger value="device">GitHub</TabsTrigger>
            <TabsTrigger value="token">Token</TabsTrigger>
            <TabsTrigger value="qq">QQ 邮箱</TabsTrigger>
          </TabsList>

          <!-- 以「未生成验证码」那一态的高度为准（263px）：
               给它设成固定高度，并把等待态的间距收紧，切过去时右侧不会长高 -->
          <!-- 三栏用 min-height 而不是 height：TabsContent 基类带 flex-1，
               height 会被 flex-basis 覆盖、失效；min-height 不受影响。
               210 是能同时容纳 GitHub 与 Token 两栏内容的最小值，两者因此等高。 -->
          <TabsContent value="device" class="mt-4 flex min-h-[210px] flex-col">
            <div v-if="!deviceFlowReady" class="flex flex-1 flex-col gap-3">
              <p class="text-muted-foreground text-sm leading-relaxed">
                GitHub 的授权端点不允许浏览器跨域直连，账号登录需要先给本站配置一个加速中转
                （部署方式见仓库的 <code class="bg-muted rounded px-1 py-0.5 font-mono text-xs">worker/README.md</code>）。
                在那之前可以先用 Token 登录，功能完全一样。
              </p>
              <Button variant="outline" class="mt-auto w-full gap-2" @click="authTab = 'token'">
                <IconKey class="size-4" />
                改用 Token 登录
              </Button>
            </div>

            <div v-else-if="flowState === 'idle' || flowState === 'error'" class="flex flex-1 flex-col gap-3">
              <p class="text-muted-foreground text-sm leading-relaxed">
                点击下面的按钮，我们会给你一串 8 位验证码，在 GitHub 页面输入即可完成授权。
              </p>
              <div
                v-if="flowError"
                class="border-destructive/25 bg-destructive/5 text-destructive flex items-center gap-2 rounded-lg border px-3 py-2.5"
              >
                <IconCircleAlert class="size-3.5 shrink-0" />
                <p class="text-[12.5px] leading-relaxed">{{ flowError }}</p>
              </div>
              <Button class="mt-auto w-full gap-2" @click="startDeviceFlowLogin">
                <IconGitHub class="size-4" />
                生成验证码
              </Button>
            </div>

            <!-- 与成功态同构：图标块 + 标题 + 一句说明 -->
            <div v-else-if="flowState === 'requesting'" class="flex flex-1 flex-col items-center justify-center gap-3 text-center">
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

            <div v-else-if="flowState === 'waiting'" class="flex flex-1 flex-col gap-2">
              <p class="text-muted-foreground text-sm">在 GitHub 中输入下面这串验证码：</p>
              <div class="bg-muted/60 flex items-center justify-between gap-2 rounded-lg border border-dashed px-3 py-2.5">
                <span class="font-mono text-xl font-semibold tracking-[0.14em]">{{ flow.userCode }}</span>
                <Button
                  variant="ghost"
                  size="icon"
                  class="size-8"
                  :title="copied ? '已复制' : '复制验证码'"
                  @click="copyText(flow.userCode)"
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
              <!-- 按钮组自然被挤到栏底，取消的底边与左侧权限说明框下边缘齐平 -->
              <Button as-child variant="outline" class="w-full gap-2">
                <a :href="flow.verificationUri" target="_blank" rel="noopener">
                  <IconExternalLink class="size-4" />
                  打开 GitHub 验证页面
                </a>
              </Button>
              <Button variant="secondary" size="sm" class="w-full" @click="resetFlow">取消</Button>
            </div>

            <!-- 成功态不是一个字：图标块 + 标题 + 一句说明，和面板里其它空状态同一套版式 -->
            <div v-else-if="flowState === 'success'" class="flex flex-1 flex-col items-center justify-center gap-3 text-center">
              <div class="bg-muted grid size-12 place-items-center rounded-xl">
                <IconCheck class="size-5" />
              </div>
              <div class="flex flex-col gap-1">
                <p class="text-base font-semibold">登录成功</p>
                <p class="text-muted-foreground max-w-[280px] text-xs leading-relaxed">
                  现在的身份是 @{{ store.user?.login || 'GitHub 用户' }}，可以发 issue 与评论了。
                </p>
              </div>
            </div>
          </TabsContent>

          <TabsContent value="token" class="mt-4 flex min-h-[210px] flex-col gap-3">
            <p class="text-muted-foreground text-sm leading-relaxed">
              还没有 Token？点下面的按钮打开 GitHub 创建页，权限已预填（public_repo + read:user），生成后粘回来。
            </p>
            <div class="grid gap-1.5">
              <Label for="pat">Personal Access Token</Label>
              <Input id="pat" v-model="patValue" type="password" placeholder="ghp_… 或 github_pat_…" @keyup.enter="submitPat" />
            </div>
            <!-- 创建与登录是同一个动作的前后两步，贴在一起沉到栏底 -->
            <Button as-child variant="outline" class="mt-auto w-full gap-2">
              <a :href="PAT_CREATE_URL" target="_blank" rel="noopener">
                <IconExternalLink class="size-4" />
                打开 GitHub 创建 Token
              </a>
            </Button>
            <Button class="w-full gap-2" :disabled="patLoading || !patValue.trim()" @click="submitPat">
              <IconKey class="size-4" />
              {{ patLoading ? '验证中…' : '用 Token 登录' }}
            </Button>
          </TabsContent>

          <!-- QQ 邮箱：两步走。切换时整块横向滑动，与管理面板的「新建」滑板同一手法 -->
          <TabsContent value="qq" class="mt-4 flex min-h-[210px] flex-col">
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
                <h3 class="text-[17px] font-bold tracking-tight">用 QQ 邮箱登录</h3>
                <p class="text-muted-foreground text-xs leading-relaxed">
                  只收 @qq.com 与 @foxmail.com。发帖在 GitHub 上会显示为仓库机器人，正文里标注你的昵称。
                </p>

                <div class="flex flex-col gap-1.5">
                  <Label for="qq-email" class="text-xs text-muted-foreground">QQ 邮箱</Label>
                  <div class="flex gap-2">
                    <Input
                      id="qq-email"
                      v-model="qqEmail"
                      placeholder="12345678@qq.com"
                      class="flex-1"
                      inputmode="email"
                      autocomplete="email"
                      @input="qqError = ''"
                      @keyup.enter="sendQqCode"
                    />
                    <Button
                      variant="outline"
                      class="shrink-0"
                      :disabled="!qqCanSend"
                      @click="sendQqCode"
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

                <!-- 发过码之后才知道「返回输入」要有：没发过码时就只有一个占满宽度的登录 -->
                <div class="mt-auto grid gap-2" :class="qqSent ? 'grid-cols-2' : 'grid-cols-1'">
                  <Button v-if="qqSent" variant="outline" class="w-full" @click="qqStep = 'code'">
                    返回输入
                  </Button>
                  <Button class="w-full gap-2" :disabled="!qqCanVerify" @click="verifyQqCode">
                    <IconQQ class="size-4" />
                    {{ qqVerifying ? '验证中…' : '登录' }}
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
                <Button class="w-full gap-2" :disabled="!qqCanVerify" @click="verifyQqCode">
                  <IconQQ class="size-4" />
                  {{ qqVerifying ? '验证中…' : '登录' }}
                </Button>
              </div>
            </div>
          </TabsContent>
        </Tabs>
          </div>
        </div>
      </DialogContent>
    </Dialog>

    <!-- 连接设置 -->
    <Dialog v-model:open="settingsOpenModel">
      <DialogContent class="gap-0 p-0 sm:max-w-[520px]">
        <div class="border-border flex items-center gap-4 border-b px-5 pt-4 pb-3 pr-14">
          <div class="bg-muted grid size-9 shrink-0 place-items-center rounded-[10px]">
            <IconSettings class="size-4" />
          </div>
          <div class="min-w-0 translate-y-px">
            <DialogTitle class="text-base leading-none">连接设置</DialogTitle>
            <DialogDescription class="mt-0.5">
              没有加速器时，可以让 GitHub 请求走自己部署的中转地址。
            </DialogDescription>
          </div>
        </div>

        <div class="flex flex-col gap-4 px-5 py-4">
          <!-- 连接方式：三项互斥，用 tab 比下拉少一次点击，也一眼看得到全部选项 -->
          <div class="grid gap-1.5">
            <span class="text-sm font-medium">连接方式</span>
            <Tabs v-model="connMode">
              <TabsList class="grid w-full grid-cols-3">
                <TabsTrigger
                  v-for="m in CONNECTION_MODES"
                  :key="m.value"
                  :value="m.value"
                  :disabled="!canChooseMode"
                  :title="m.label"
                >
                  {{ m.short }}
                </TabsTrigger>
              </TabsList>
            </Tabs>
            <p v-if="modeNote" class="text-muted-foreground text-xs">{{ modeNote }}</p>
          </div>

          <!-- 节点：只允许从列表里选，手填地址打错一个字就会静默连不上 -->
          <div v-if="connMode === 'node'" class="grid gap-1.5">
            <Label for="node">后端服务器节点</Label>
            <Select v-model="nodeValue">
              <SelectTrigger id="node" class="w-full">
                <SelectValue placeholder="选择节点" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem v-for="n in SERVER_NODES" :key="n.value" :value="n.value">
                  {{ n.label }}
                </SelectItem>
              </SelectContent>
            </Select>
            <p class="text-muted-foreground text-xs">
              {{ SERVER_NODES.find((n) => n.value === nodeValue)?.note }}
            </p>
            <p class="text-muted-foreground text-xs">
              所有请求走 <code class="bg-muted rounded px-1 py-0.5 font-mono">&lt;节点&gt;/gh</code>，账号登录与 QQ 身份都可用。
            </p>
          </div>

          <!-- 自定义：自己部署的加速服务 -->
          <div v-else-if="connMode === 'custom'" class="grid gap-1.5">
            <Label for="proxy">自定义 gh 加速服务地址</Label>
            <Input
              id="proxy"
              v-model="customInput"
              placeholder="https://your-worker.workers.dev"
            />
            <p class="text-muted-foreground text-xs">
              需兼容 <code class="bg-muted rounded px-1 py-0.5 font-mono">/gh</code> 前缀转发，否则请求会失败。
            </p>
          </div>

          <!-- 直连 -->
          <p v-else class="text-muted-foreground text-xs leading-relaxed">
            直接请求 api.github.com，不经过任何中转。GitHub 的 OAuth 端点不返回 CORS 头，
            因此 GitHub OAuth 登录不可用，只能用 Personal Access Token。
          </p>

          <!-- 状态与动作同排，整行锁定在内容区宽度内（w-full max-w-full）。
               结果行完整显示、不截断：太长就靠 break-all 折行，把整组按钮换到下一行，
               用换行换取内容区总宽度不变。 -->
          <div class="flex w-full max-w-full flex-wrap items-center justify-between gap-y-2">
            <div class="flex min-w-0 items-center gap-2 text-sm">
              <component :is="proxyOn ? IconWifi : IconWifiOff" class="size-4 shrink-0" />
              <span class="whitespace-nowrap">当前：{{ savedModeLabel }}</span>
              <span
                v-if="proxyResult"
                class="text-muted-foreground text-xs break-all tabular-nums"
              >
                {{ resultFor }} · {{ proxyResult.ok ? `${proxyResult.ms} ms` : proxyResult.status ? `HTTP ${proxyResult.status}` : '无效' }}
              </span>
            </div>

            <div class="flex shrink-0 items-center gap-2">
              <Button
                size="sm"
                variant="outline"
                class="gap-1.5"
                :disabled="proxyTesting || !canTest"
                @click="testProxy(activeBase)"
              >
                <IconLoader v-if="proxyTesting" class="size-3.5 animate-spin" />
                <IconActivity v-else class="size-3.5 text-muted-foreground" />
                {{ proxyTesting ? '测试中…' : '测试连接' }}
              </Button>
              <Button
                size="sm"
                class="gap-1.5"
                :disabled="proxySaving || proxyTesting || (connMode !== 'direct' && !activeBaseValid)"
                @click="saveProxy"
              >
                <IconLoader v-if="proxySaving" class="size-3.5 animate-spin" />
                <IconSave v-else class="size-3.5" />
                保存并应用
              </Button>
            </div>
          </div>

          <Separator />

          <div class="grid gap-1.5">
            <div class="flex items-center justify-between text-sm">
              <span>
                接口限流
                <span class="text-muted-foreground text-xs font-normal">（{{ rateScope }}）</span>
              </span>
              <span class="text-muted-foreground text-xs tabular-nums">
                {{ rate.limit ? `剩余 ${rate.remaining} / ${rate.limit}` : '尚未获取' }}
              </span>
            </div>
            <div v-if="rate.limit" class="bg-muted h-1.5 w-full overflow-hidden rounded-full">
              <div class="bg-primary h-full rounded-full transition-[width]" :style="{ width: ratePercent + '%' }"></div>
            </div>
          </div>
        </div>

      </DialogContent>
    </Dialog>

    <QqProfileSetupDialog v-model:open="qqSetupOpen" :profile="qqSetupProfile" />

    <!-- 切直连的补登窗格：左侧说清后果，右侧填 PAT（与登录面板一致：说明在左、表单在右） -->
    <AlertDialog v-model:open="directPatOpen">
      <AlertDialogContent class="w-[min(560px,94vw)] gap-0 overflow-hidden p-0 sm:max-w-none sm:rounded-xl">
        <div class="border-border flex items-center gap-4 border-b px-5 pt-4 pb-3">
          <div class="bg-muted grid size-9 shrink-0 place-items-center rounded-[10px]">
            <IconWifiOff class="size-4" />
          </div>
          <div class="min-w-0">
            <DialogTitle class="text-base leading-none">切换到直连</DialogTitle>
            <DialogDescription class="mt-0.5 text-xs">
              直连下 OAuth 授权不可用，换一枚 Personal Access Token 才能继续用账号功能。
            </DialogDescription>
          </div>
        </div>

        <div class="grid gap-5 px-5 py-4 sm:grid-cols-[215px_minmax(0,1fr)]">
          <div class="border-border flex flex-col gap-2 rounded-xl border p-3">
            <p class="text-sm font-semibold">为什么要更换 Token 登录？</p>
            <p class="text-muted-foreground text-[11px] leading-relaxed">
              当前使用 GitHub OAuth 授权登录。OAuth 的授权端点不支持浏览器跨域访问，只能经由服务器中转。
            </p>
            <p class="text-muted-foreground text-[11px] leading-relaxed">
              更换为 Token 登录后，即可切换到直连。QQ 登录与匿名访问不支持直连。
            </p>
          </div>

          <div class="flex flex-col gap-3">
            <div class="grid gap-1.5">
              <Label for="direct-pat">Personal Access Token</Label>
              <Input
                id="direct-pat"
                v-model="patValue"
                type="password"
                placeholder="ghp_… 或 github_pat_…"
                @keyup.enter="submitDirectPat"
              />
            </div>
            <Button as-child variant="outline" class="gap-2">
              <a :href="PAT_CREATE_URL" target="_blank" rel="noopener">
                <IconExternalLink class="size-4" />
                打开 GitHub 创建 Token
              </a>
            </Button>
            <!-- text-pretty：让浏览器换行时避免末行只剩一两个字（孤字） -->
            <p class="text-muted-foreground text-[11px] leading-relaxed text-pretty">
              已自动勾选所需权限（public_repo 与 read:user）。
              切换后想恢复授权登录时，退出 Token 登录并重新授权即可。
            </p>
          </div>
        </div>

        <!-- 按钮自成一条：灰底 + 顶部分隔线，与退出登录那份同款 -->
        <div class="border-border bg-muted/70 border-t px-5 py-4">
          <div class="grid w-full grid-cols-2 gap-2">
            <AlertDialogCancel class="h-8 rounded-md px-3 text-sm font-medium">
              取消
            </AlertDialogCancel>
            <Button
              class="h-8 rounded-md px-3 text-sm font-semibold"
              :disabled="directPatLoading || !patValue.trim()"
              @click="submitDirectPat"
            >
              <IconLoader v-if="directPatLoading" class="size-3.5 animate-spin" />
              {{ directPatLoading ? '校验中…' : '切换并登录' }}
            </Button>
          </div>
        </div>
      </AlertDialogContent>
    </AlertDialog>



    <!-- 退出登录二次确认 -->
    <AlertDialog v-model:open="logoutConfirmOpen">
      <AlertDialogContent class="w-[min(400px,92vw)] gap-0 overflow-hidden p-0 sm:max-w-none sm:rounded-xl">
        <div class="flex flex-col items-center px-7 pt-5 pb-4 text-center">
          <div class="flex items-center gap-3">
            <div class="bg-muted grid size-9 shrink-0 place-items-center rounded-[10px]">
              <IconLogOut class="size-4" />
            </div>
            <AlertDialogTitle class="text-xl font-bold">确认退出登录？</AlertDialogTitle>
          </div>

          <AlertDialogDescription class="text-muted-foreground mt-3 text-sm leading-relaxed">
            {{
              isQqOnly
                ? '退出后会清除这台设备上保存的 QQ 登录状态，下次进入需要重新走一遍邮箱验证码流程。'
                : '退出后会清除这台设备上保存的 GitHub 授权凭据，下次进入需要重新完成一次授权。'
            }}
          </AlertDialogDescription>

          <p
            class="border-border text-muted-foreground mt-4 w-full rounded-xl border px-4 py-3 text-left text-[12.5px] leading-relaxed"
          >
            {{
              isQqOnly
                ? '昵称与已经发布的内容都会完整保留，不会因为退出登录而被删除或隐藏，随时可以用同一个邮箱重新登录。'
                : '只影响这台设备的登录状态，账号本身与仓库里的权限都不受影响，随时可以重新授权登录。'
            }}
          </p>
        </div>

        <div class="border-border bg-muted/70 border-t px-5 py-4">
          <div class="grid w-full grid-cols-2 gap-2">
            <AlertDialogCancel class="h-8 rounded-md px-3 text-sm font-medium">取消</AlertDialogCancel>
            <AlertDialogAction class="h-8 rounded-md px-3 text-sm font-semibold" @click="logout">
              退出登录
            </AlertDialogAction>
          </div>
        </div>
      </AlertDialogContent>
    </AlertDialog>
  </div>
</template>
<style scoped>
/* 复制成功时图标换成对勾并弹一下 */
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
