import { ISSUE_REPO, ISSUE_REPO_FULL, DEFAULT_PROXY_BASE, STORAGE_KEYS } from '@/config/github'

const DIRECT_ORIGIN = 'https://api.github.com'
const TIMEOUT = 20000

/** 所有网络错误的统一形态：status 为 0 表示请求根本没发出去（断网 / 被墙 / DNS 污染） */
export class GitHubError extends Error {
  constructor(status, message, payload) {
    super(message)
    this.name = 'GitHubError'
    this.status = status
    this.payload = payload
  }
}

/* ---------------- 本地存储 ---------------- */

function readStore(key) {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

function writeStore(key, value) {
  try {
    if (value === null || value === undefined) localStorage.removeItem(key)
    else localStorage.setItem(key, value)
  } catch {
    /* 隐私模式下写不进去，退化成内存态即可 */
  }
}

/* ---------------- 凭据加密存储 ----------------
 *
 * GitHub 的 token 原来明文躺在 localStorage 里：打开开发者工具 → Application →
 * Local Storage 就能直接看到 ghp_xxx，截屏、录屏、共用机器都会漏。
 *
 * 这里用 Web Crypto 的 AES-GCM 加密后再落盘，密钥是一枚 non-extractable 的 CryptoKey，
 * 存在 IndexedDB 里。non-extractable 意味着连脚本本身都导不出原始密钥字节。
 *
 * 说清楚它的边界：这挡的是「随手一看就被抄走」，挡不住已经能在你页面上执行脚本的攻击者
 * ——那种情况下他直接读内存里的明文即可，任何前端方案都拦不住。
 */

const CRYPTO_DB = 'natb-issue'
const CRYPTO_STORE = 'crypto'
const CRYPTO_KEY_ID = 'token-key'
const TOKEN_PREFIX = 'v1:'

/** 内存里的明文副本：所有同步读取都从这里拿，加密只在落盘那一刻发生 */
let tokenCache = ''
/** 首次初始化只做一次，多个调用方共用同一个 Promise */
let tokenReady = null

function idbOpen() {
  return new Promise((resolve, reject) => {
    /* 不指定版本号：这个库可能是 1（老代码建的）也可能是 2（升级过的）。
     * 写死一个比实际小的版本会直接抛 VersionError，密钥取不到 → 加密退化成明文、
     * 解密恒为空 → 凭据被当成"解不开"清掉，表现为登录立刻失效。 */
    const req = indexedDB.open(CRYPTO_DB)
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(CRYPTO_STORE)) {
        req.result.createObjectStore(CRYPTO_STORE)
      }
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

function idbGet(db, key) {
  return new Promise((resolve, reject) => {
    const req = db.transaction(CRYPTO_STORE, 'readonly').objectStore(CRYPTO_STORE).get(key)
    req.onsuccess = () => resolve(req.result ?? null)
    req.onerror = () => reject(req.error)
  })
}

function idbPut(db, key, value) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(CRYPTO_STORE, 'readwrite')
    tx.objectStore(CRYPTO_STORE).put(value, key)
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
  })
}

let cryptoKey = null
/** 首次取密钥的并发闸门：见 ensureKey 里的说明 */
let keyPromise = null

/**
 * 取（或首次生成）加密密钥。
 *
 * 这里必须合并并发调用，否则会生成两把密钥、只留下后写入那一把：
 * 登录时 setRefreshToken 与 setToken 是两个不 await 的独立写入，它们同时
 * 进到这里，都看到 cryptoKey 为空，就各自 generateKey + idbPut 覆盖对方。
 * 两枚密文因此用不同的密钥加密，重启后必有一枚解不开——access token 被清掉、
 * 表现为「登录莫名其妙失效」，而续期令牌侥幸还能解。
 *
 * 单个 Promise 让并发的后来者复用同一次生成，只可能有一把密钥落盘。
 */
function ensureKey() {
  if (cryptoKey) return Promise.resolve(cryptoKey)
  if (keyPromise) return keyPromise
  keyPromise = (async () => {
    if (!globalThis.crypto?.subtle || !globalThis.indexedDB) return null
    const db = await idbOpen()
    const existing = await idbGet(db, CRYPTO_KEY_ID)
    if (existing) return existing
    // extractable = false：密钥字节无法被导出，只能用来加解密
    const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, [
      'encrypt',
      'decrypt',
    ])
    await idbPut(db, CRYPTO_KEY_ID, key)
    return key
  })()
  return keyPromise
    .then((key) => {
      cryptoKey = key
      return key
    })
    .finally(() => {
      keyPromise = null
    })
}

function toB64(bytes) {
  let s = ''
  for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b)
  return btoa(s)
}

function fromB64(text) {
  const bin = atob(text)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

async function encryptToken(plain) {
  const key = await ensureKey()
  if (!key) return ''
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const data = new TextEncoder().encode(plain)
  const buf = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, data)
  return TOKEN_PREFIX + toB64(iv) + ':' + toB64(buf)
}

async function decryptToken(blob) {
  const key = await ensureKey()
  if (!key) return ''
  const [, ivB64, dataB64] = blob.split(':')
  if (!ivB64 || !dataB64) return ''
  const plain = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: fromB64(ivB64) },
    key,
    fromB64(dataB64),
  )
  return new TextDecoder().decode(plain)
}

/* 落盘是异步的，而"登录成功"这个结论是同步给出的。中间那段空窗里用户关掉浏览器，
 * 密文就没写进去，下次打开读到的是一份不存在的凭据——看起来和"掉了登录"一模一样。
 * 这里把每次写入登记下来，登录成功后 await 一次 flushCredentialWrites()，把空窗堵上。 */
const pendingWrites = new Set()

function trackWrite(promise) {
  pendingWrites.add(promise)
  promise.finally(() => pendingWrites.delete(promise))
  return promise
}

/** 等所有挂起的凭据写入结束（含失败）。登录成功后调，确保关浏览器前已经落盘。 */
export function flushCredentialWrites() {
  return Promise.allSettled([...pendingWrites])
}

/** 写加密串；失败时退回明文，宁可降级也不要让人因为写不进存储而登不上 */
async function persistToken(plain) {
  try {
    const blob = await encryptToken(plain)
    if (blob) writeStore(STORAGE_KEYS.token, blob)
    else writeStore(STORAGE_KEYS.token, plain)
  } catch {
    writeStore(STORAGE_KEYS.token, plain)
  }
}

/**
 * 开发环境下可选的只读兜底 token。
 * 匿名访问每小时只有 60 次配额，一次页面加载就要用掉 5 次；
 * 这个 token 只在 `npm run dev` 时生效（无 scope，只能读公开数据），
 * 生产构建里恒为空字符串，不会被打进产物。
 */
const DEV_READ_TOKEN =
  import.meta.env.DEV && import.meta.env.VITE_GITHUB_READ_TOKEN
    ? String(import.meta.env.VITE_GITHUB_READ_TOKEN)
    : ''

/**
 * 同步拿明文 token。
 *
 * 所有请求路径都靠它取值，所以必须同步。加密串的解密在 initToken() 里做一次，
 * 结果进 tokenCache；未初始化时先读原始值——老版本存的是明文，直接认。
 */
export function getToken() {
  if (tokenCache) return tokenCache
  const raw = readStore(STORAGE_KEYS.token) || ''
  return raw.startsWith(TOKEN_PREFIX) ? '' : raw
}

/**
 * 启动时调一次：把磁盘上的加密凭据解出来放进内存。
 * 解密失败（换过设备、清了 IndexedDB、密钥丢了）就当没登录，清掉坏数据。
 */
export function initToken() {
  if (tokenReady) return tokenReady
  tokenReady = (async () => {
    // 顺带把续期令牌解进内存：它和 access token 是同一把密钥、同一条生命周期
    await initRefreshToken()
    const raw = readStore(STORAGE_KEYS.token) || ''
    if (!raw.startsWith(TOKEN_PREFIX)) {
      // 老版本明文，顺手升级成加密存储
      if (raw) {
        tokenCache = raw
        persistToken(raw)
      }
      return tokenCache
    }
    try {
      tokenCache = await decryptToken(raw)
      if (!tokenCache) throw new Error('empty')
    } catch {
      // 解不开就清掉：留着一个永远解不开的密文只会让每次启动都白试一遍
      tokenCache = ''
      writeStore(STORAGE_KEYS.token, null)
      writeStore(STORAGE_KEYS.authMethod, null)
    }
    return tokenCache
  })()
  return tokenReady
}

/* ---------------- OAuth 续期令牌 ----------------
 *
 * access token 8 小时过期（OAuth App 开了过期策略时），refresh_token 6 个月不用才失效。
 * 两枚都加密落盘：它们等价于登录凭据，裸露在 localStorage 里等于把加密白做。
 */
/* 内存副本：与 token 同一套做法，密文在启动时解一次，之后同步读。
 * 不能现读现解——getRefreshToken 被 tryRenewToken 同步调用，而 401 处理是同步路径。 */
let refreshTokenCache = ''

export function getRefreshToken() {
  if (refreshTokenCache) return refreshTokenCache
  const raw = readStore(STORAGE_KEYS.refreshToken) || ''
  return raw.startsWith(TOKEN_PREFIX) ? '' : raw
}

export function setRefreshToken(value) {
  const plain = value ? String(value) : ''
  refreshTokenCache = plain
  if (!plain) {
    writeStore(STORAGE_KEYS.refreshToken, null)
    return
  }
  // 复用同一套加密：失败退回明文，宁可降级也不要丢续期能力
  trackWrite(
    encryptToken(plain)
      .then((blob) => writeStore(STORAGE_KEYS.refreshToken, blob || plain))
      .catch(() => writeStore(STORAGE_KEYS.refreshToken, plain)),
  )
}

export function clearRefreshToken() {
  refreshTokenCache = ''
  writeStore(STORAGE_KEYS.refreshToken, null)
  writeStore(STORAGE_KEYS.tokenExpiresAt, null)
}

/**
 * 启动时把加密的续期令牌解出来装进内存。
 * 必须走这一步：getRefreshToken() 是同步的，密文不解就只能读到空，续期永远不触发。
 */
export async function initRefreshToken() {
  const raw = readStore(STORAGE_KEYS.refreshToken) || ''
  if (!raw) {
    refreshTokenCache = ''
    return ''
  }
  if (!raw.startsWith(TOKEN_PREFIX)) {
    refreshTokenCache = raw
    return raw
  }
  try {
    refreshTokenCache = await decryptToken(raw)
    if (!refreshTokenCache) throw new Error('empty')
  } catch {
    refreshTokenCache = ''
    writeStore(STORAGE_KEYS.refreshToken, null)
  }
  return refreshTokenCache
}

/* ---------------- 绑定账号的 GitHub 令牌（内存镜像） ----------------
 *
 * 权威副本在 worker 的 KV 里（键 ghcred:<sub>，接口 /auth/gh-cred）。
 * 为什么不放本地：换一台设备用同一个 QQ 登录，本机什么都没有；令牌必须跟着
 * 「QQ ↔ GitHub 绑定」走。这里只是内存里的一份镜像——页面加载后由
 * src/api/boundGh.js 从 worker 取进来（快过期时 worker 顺手续期并写回 KV）；
 * 取不到就回落中转的 Bot。
 */
let boundTokenCache = ''
let boundLoginCache = ''
let boundExpiresAtCache = 0

/* 绑定令牌能不能拿来直连，由 store 判定（当前 QQ 会话绑的正是这枚令牌的主人）。
 * github.js 不认识登录态，这里只留一个钩子；默认不启用——宁可回落 Bot，也不跨账号用。 */
let boundTokenAllowed = () => false

export function setBoundTokenAllowed(fn) {
  boundTokenAllowed = typeof fn === 'function' ? fn : () => false
}

export function getBoundGhToken() {
  return boundTokenCache
}

/** 这枚绑定令牌的主人（GitHub login）；空串表示还没取到 */
export function getBoundGhLogin() {
  return boundLoginCache
}

export function getBoundGhExpiresAt() {
  return boundExpiresAtCache
}

/* 绑定令牌有变动（取到 / 清除）：通知 store，它要据此决定「能不能走密钥」 */
const boundTokenListeners = new Set()

export function onBoundTokenChanged(fn) {
  boundTokenListeners.add(fn)
  return () => boundTokenListeners.delete(fn)
}

function notifyBoundToken() {
  for (const fn of boundTokenListeners) {
    try {
      fn()
    } catch {
      /* 订阅方自己出错不影响存储 */
    }
  }
}

/** 记下从 worker 取回来的绑定令牌（只放内存，不落盘） */
export function setBoundGhCredential({ token, login, expiresAt } = {}) {
  const plain = token ? String(token) : ''
  if (!plain) {
    clearBoundGhToken()
    return
  }
  boundTokenCache = plain
  if (login !== undefined) boundLoginCache = login ? String(login) : ''
  if (expiresAt !== undefined) boundExpiresAtCache = Number(expiresAt) > 0 ? Number(expiresAt) : 0
  notifyBoundToken()
}

/** 清掉内存里的绑定令牌（解绑、失效、退出 QQ 会话时） */
export function clearBoundGhToken() {
  boundTokenCache = ''
  boundLoginCache = ''
  boundExpiresAtCache = 0
  notifyBoundToken()
}

export function getTokenExpiresAt() {
  const v = Number(readStore(STORAGE_KEYS.tokenExpiresAt) || 0)
  return Number.isFinite(v) && v > 0 ? v : 0
}

export function setTokenExpiresAt(at) {
  writeStore(STORAGE_KEYS.tokenExpiresAt, at ? String(at) : null)
}

/* ---------------- 静默续期 ----------------
 *
 * 只在收到 401 时调，且全程只跑一次（并发请求共用同一个 Promise）——
 * 一次页面加载同时打十来个接口，不合并的话会拿同一枚 refresh_token 换十次，
 * GitHub 那边每次换新都会让上一枚作废，互相打架。
 */
let renewInFlight = null

/**
 * 开发调试开关：打开后一律不续期，让 access token 过期原样暴露成 401。
 *
 * 排查「为什么会失效」时最碍事的就是续期——它一成功，401 就被悄悄抹平了，
 * 网络面板上只剩一条 200 的 access_token，看不到原本是谁在失败。
 * 关掉之后请求会真的失败，就能看清是哪一枚令牌、在什么时刻、被谁判的无效。
 *
 * 只在开发环境生效：生产构建里这个函数恒返回 false，开关不参与逻辑。
 */
export function isRenewDisabled() {
  if (!import.meta.env.DEV) return false
  return readStore(STORAGE_KEYS.renewDisabled) === '1'
}

export function setRenewDisabled(disabled) {
  if (!import.meta.env.DEV) return false
  writeStore(STORAGE_KEYS.renewDisabled, disabled ? '1' : null)
  return isRenewDisabled()
}

/**
 * 续期的结果必须分清楚，不能用「空串」一把概括：
 *   ok       —— 换到新令牌
 *   network  —— 请求没到 GitHub（断网、中转故障）。这跟凭据无关：清掉续期令牌等于
 *               一次网络抖动让人永久失去静默续期，下次真过期时就只能掉登录
 *   rejected —— GitHub 明确回绝了这枚续期令牌，这时才该清
 */
async function tryRenewToken() {
  if (isRenewDisabled()) return { status: 'disabled' }
  if (!getRefreshToken()) return { status: 'no-token' }
  if (renewInFlight) return renewInFlight
  renewInFlight = (async () => {
    try {
      const { refreshAccessToken } = await import('./oauth')
      const data = await refreshAccessToken(getRefreshToken())
      setToken(data.access_token)
      if (data.refresh_token) setRefreshToken(data.refresh_token)
      setTokenExpiresAt(data.expires_in ? Date.now() + Number(data.expires_in) * 1000 : 0)
      /* worker 里也存着一份「绑定账号的 GitHub 凭据」（从 GitHub 登录态发起绑定时复制的）。
       * refresh_token 用一次就轮换：这里续完顺手把新的三件套推给 worker 覆盖那一份，
       * 否则它立刻作废，以后用 QQ 登录就再也续不上了。不 await：失败不影响这次登录续期。 */
      import('./boundGh')
        .then((m) =>
          m.syncBoundGhCredentialToServer({
            token: data.access_token,
            refresh: getRefreshToken(),
            expiresAt: getTokenExpiresAt(),
          }),
        )
        .catch(() => {})
      clearExpiredNotice()
      return { status: 'ok', token: data.access_token }
    } catch (err) {
      /* 这三类都不是"GitHub 说这枚续期令牌不认了"：请求没发出去、没配 Client ID、
       * 当前是直连模式（OAuth 端点走不通）。凭据本身可能还是好的，清掉就白白丢一次登录。 */
      if (['network', 'config', 'no_proxy'].includes(err?.code)) return { status: 'network' }
      // 只有 GitHub 明确不认这枚续期令牌，才清掉它
      clearRefreshToken()
      return { status: 'rejected' }
    } finally {
      renewInFlight = null
    }
  })()
  return renewInFlight
}

/*
 * 绑定令牌的静默续期：令牌与 refresh_token 都在 worker（ghcred:<sub>），这里只发一声——
 * worker 续好、写回 KV，再把新的 access token 给回来。结果与 tryRenewToken 同形：
 *   ok       —— 拿到新令牌（内存那份已换成新的）
 *   network  —— 中转/网络故障：别丢凭据，下次再试
 *   rejected —— GitHub 明确回绝，或没有可续的令牌：前端清掉内存令牌、回落 Bot
 * 并发同样合并成一个 Promise。
 */
let boundRenewInFlight = null

async function tryRenewBoundToken() {
  if (isRenewDisabled()) return { status: 'disabled' }
  if (boundRenewInFlight) return boundRenewInFlight
  boundRenewInFlight = (async () => {
    try {
      const { renewBoundGhCredential } = await import('./boundGh')
      const data = await renewBoundGhCredential()
      return { status: 'ok', token: data.token }
    } catch (err) {
      // 400 没有续期令牌 / 401 GitHub 明确回绝 / 403 被封 / 404 没有凭据：都不必再试
      if ([400, 401, 403, 404].includes(err?.status)) return { status: 'rejected' }
      return { status: 'network' }
    } finally {
      boundRenewInFlight = null
    }
  })()
  return boundRenewInFlight
}

/** 登录来源：'oauth'（Device Flow 换来的）或 'pat'（用户自己粘贴的 Token） */
export function getAuthMethod() {
  const saved = readStore(STORAGE_KEYS.authMethod)
  return saved === 'oauth' || saved === 'pat' ? saved : ''
}

/**
 * 按前缀推断这枚凭据的来历，给没有记录来源的老会话用。
 *
 * GitHub 给每类凭据都带了固定前缀：
 *   gho_        OAuth app 的用户令牌 —— Device Flow 换出来的就是它
 *   ghp_        经典 PAT
 *   github_pat_ 细粒度 PAT
 *   ghu_ / ghs_ GitHub App 的用户/安装令牌，本站不用
 *
 * 认不出的前缀一律返回空串，不硬猜：猜错会让用户在「能不能切直连」上得到错误结论。
 */
export function inferAuthMethod(token) {
  const value = String(token || '')
  if (!value) return ''
  if (value.startsWith('gho_')) return 'oauth'
  if (value.startsWith('ghp_') || value.startsWith('github_pat_')) return 'pat'
  return ''
}

export function setAuthMethod(method) {
  writeStore(STORAGE_KEYS.authMethod, method === 'oauth' || method === 'pat' ? method : null)
}

/**
 * 实际发请求时用的凭据：GitHub 登录取自己的 → 绑定时留下的那枚（QQ 登录态靠它走密钥）→ 开发环境只读兜底。
 */
export function getEffectiveToken() {
  const own = getToken()
  if (own) return own
  /* 能走密钥的走密钥：QQ 登录态 + 绑定过 GitHub，就用绑定时留下的那枚令牌直连。
   * 它失效时 gh() 只清它自己（不退出 QQ 会话），后续请求自然回落到中转的 Bot。 */
  const bound = boundTokenAllowed() ? getBoundGhToken() : ''
  if (bound) return bound
  /* 兜底凭据一旦被判失效就永久跳过。它编译在包里、清不掉，不跳过的话
   * 每次刷新都会拿它再问一遍 GitHub、再吃一个 401、再弹一次登录框。
   * 跳过之后请求退回匿名，中转自己的只读 token 会接手，功能不受影响。 */
  if (DEV_READ_TOKEN && hasExpiredNotice(DEV_READ_TOKEN)) return ''
  return DEV_READ_TOKEN
}

export function setToken(token) {
  const plain = token ? String(token) : ''
  tokenCache = plain
  if (!plain) {
    writeStore(STORAGE_KEYS.token, null)
    return
  }
  // 落盘异步进行：内存里已经生效，加密只是写盘那一层的事
  trackWrite(persistToken(plain))
}

/* clearToken 可能由任意一次 401 触发，而 store 里的登录态是另一份内存副本。
 * 不同步清掉的话会出现「顶栏还显示已登录、实际请求却不带凭据」的错位。 */
const tokenClearedListeners = new Set()

export function onTokenCleared(fn) {
  tokenClearedListeners.add(fn)
  return () => tokenClearedListeners.delete(fn)
}

/* 凭据失效要「先提示、再退出」：调用方此刻正在弹错误信息，
 * 退出登录与弹登录框由订阅方延迟处理（store 里 2 秒后做，见 src/stores/issue.js）。 */
const credentialExpiredListeners = new Set()

export function onCredentialExpired(fn) {
  credentialExpiredListeners.add(fn)
  return () => credentialExpiredListeners.delete(fn)
}

export function notifyCredentialExpired(who = 'gh', credential = '') {
  for (const fn of credentialExpiredListeners) {
    try {
      fn(who, credential)
    } catch {
      /* 订阅方自己出错不该影响发起请求的那一方 */
    }
  }
}

/* 中转返回的错误码（error 字段）对用户没有意义，这里翻成人话；
 * 服务端已经给了 message 就直接用它的，那里知道得更具体（比如还剩几秒）。 */
const ERROR_TEXT = {
  rate_limited: '操作太频繁，请稍后再试',
  daily_limit: '今天的次数已用完，明天再试',
  unauthorized: '登录已失效，请重新登录',
  token_invalid: '登录已失效，请重新登录',
  forbidden: '没有权限执行这个操作',
  banned: '账号已被封禁',
  invalid_email: '只支持 @qq.com 与 @foxmail.com 邮箱',
  invalid_code: '验证码不对，请重新输入',
  cool_down: '请稍等一会儿再获取验证码',
  not_linked: '这个账号还没有完成绑定',
  locked: '这个对话已被锁定，无法继续评论',
}

export function errorText(data, fallback = '请求失败') {
  if (!data || typeof data !== 'object') return fallback
  if (data.message) return data.message
  const base = ERROR_TEXT[data.error]
  if (!base) return fallback
  const wait = Number(data.retryAfter)
  return data.error === 'rate_limited' && wait > 0 ? `${base}（约 ${wait} 秒）` : base
}

/** 凭据失效的统一判定：GitHub 侧回 401，中转对我们自己签发的令牌回 403 + token_invalid。
 * 两处都要按「这个会话不算数了」处理，否则界面会留着假的登录态。 */
export function isCredentialInvalid(status, payload) {
  return status === 401 || (!!payload && payload.error === 'token_invalid')
}

/* ---------------- 失效凭据的"已提醒"标记 ----------------
 *
 * 清掉 token 只解决 localStorage 那一份。开发环境还配了 VITE_GITHUB_READ_TOKEN
 * 当兜底凭据（getEffectiveToken 会回落到它），它编译进包里、清不掉——于是同一枚
 * 废 token 每次刷新都会再来一遍 401，每次都弹一次"登录已失效"。
 *
 * 这里记下"这枚凭据已经提醒过"，只存前缀与长度，不落整枚 token：
 * 下次启动若还是它，安静登出就行，不再重复打扰。
 */
function fingerprintOf(raw) {
  const s = String(raw || '')
  return s ? s.slice(0, 12) + ':' + s.length : ''
}

/** 这枚凭据是否已经因为失效被提醒过 */
export function hasExpiredNotice(raw) {
  const fp = fingerprintOf(raw)
  return Boolean(fp) && readStore(STORAGE_KEYS.authExpired) === fp
}

export function markExpiredNotice(raw) {
  const fp = fingerprintOf(raw)
  if (fp) writeStore(STORAGE_KEYS.authExpired, fp)
}

/** 换了一枚新凭据（登录成功）：上一次的提醒作废 */
export function clearExpiredNotice() {
  writeStore(STORAGE_KEYS.authExpired, null)
}

export function clearToken() {
  tokenCache = ''
  /* 内存副本也要清，而且必须在这里清：只删 localStorage 的话 getRefreshToken() 仍能返回旧值，
   * 于是「已经登出」的页面还会拿它去换一枚新 access token——等于悄悄把人重新登录回去。 */
  refreshTokenCache = ''
  writeStore(STORAGE_KEYS.token, null)
  writeStore(STORAGE_KEYS.authMethod, null)
  writeStore(STORAGE_KEYS.user, null)
  // 续期令牌跟着一起清：凭据都作废了，留着一枚能从它换出新 token 的钥匙没道理
  writeStore(STORAGE_KEYS.refreshToken, null)
  writeStore(STORAGE_KEYS.tokenExpiresAt, null)
  for (const fn of tokenClearedListeners) {
    try {
      fn()
    } catch {
      /* 监听方自己出错不该影响清凭据 */
    }
  }
}

/**
 * 登录成功后向中转报一次「我来过」，管理面板才看得见没发过言的账号。
 * 返回值是「注册本站」的时间戳：中转只在第一次记下它，
 * 拿不到就是 0，由调用方决定怎么兜底。
 */
export function reportLoginSeen(token) {
  const root = (getProxyBase() || '').replace(/\/$/, '')
  if (!root || !token) return Promise.resolve(0)
  // 失败不打扰用户：这只是一条运营记录，丢了下次登录还会再报
  return fetch(root + '/auth/seen', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + token },
  })
    .then((res) => (res.ok ? res.json() : null))
    .then((data) => Number(data?.joinedAt) || 0)
    .catch(() => 0)
}

export function getProxyBase() {
  const saved = readStore(STORAGE_KEYS.proxy)
  // 空串等同于「没设置过」：回落到内置默认中转地址。
  // （之前用 ?? 判断，用户误点一次「保存」写进空串就会永久失去中转，账号登录随之失效。）
  if (saved === null || saved === '') return DEFAULT_PROXY_BASE || ''
  return saved
}

export function setProxyBase(base) {
  writeStore(STORAGE_KEYS.proxy, base ? String(base).trim() : '')
}

/**
 * 连接方式：'node' | 'custom' | 'direct'。
 *
 * 与 setProxyBase 并存而不是取代它：proxy 存的是「地址」，这里存的是「怎么用这个地址」。
 * 直连时地址照旧留着，切回来不用重新填。
 *
 * 老用户没有这个键，按当前是否有地址推导：有地址就是节点模式，没地址就是直连。
 */
export function getConnectionMode() {
  const saved = readStore(STORAGE_KEYS.connMode)
  if (saved === 'node' || saved === 'custom' || saved === 'direct') return saved
  return getProxyBase() ? 'node' : 'direct'
}

export function setConnectionMode(mode) {
  const next = ['node', 'custom', 'direct'].includes(mode) ? mode : 'node'
  writeStore(STORAGE_KEYS.connMode, next)
}

export function getCachedUser() {
  const raw = readStore(STORAGE_KEYS.user)
  if (!raw) return null
  try {
    return JSON.parse(raw)
  } catch {
    return null
  }
}

export function setCachedUser(user) {
  writeStore(STORAGE_KEYS.user, user ? JSON.stringify(user) : null)
}

/**
 * 中转地址：直连模式下返回空串，调用方据此走 api.github.com。
 * 节点与自定义两种模式都返回地址，差别只在地址从哪来。
 */
export function effectiveProxyBase() {
  return getConnectionMode() === 'direct' ? '' : getProxyBase()
}

/** 当前是否走中转。页面用它提示网络状态 */
export function isProxyEnabled() {
  return Boolean(effectiveProxyBase())
}

/** 中转模式下 API 走 <proxy>/gh，直连时就是 api.github.com */
export function apiBase() {
  const base = effectiveProxyBase()
  return base ? base.replace(/\/+$/, '') + '/gh' : DIRECT_ORIGIN
}

/* ---------------- 限流 ---------------- */

const rateLimit = { limit: 0, remaining: 0, reset: 0, updatedAt: 0 }

export function getRateLimit() {
  return { ...rateLimit }
}

function syncRateLimit(res) {
  const remaining = res.headers.get('x-ratelimit-remaining')
  if (remaining === null) return
  rateLimit.limit = Number(res.headers.get('x-ratelimit-limit') || 0)
  rateLimit.remaining = Number(remaining)
  rateLimit.reset = Number(res.headers.get('x-ratelimit-reset') || 0) * 1000
  rateLimit.updatedAt = Date.now()
  window.dispatchEvent(new CustomEvent('natb:issue:ratelimit', { detail: getRateLimit() }))
}

/* ---------------- 读缓存 ---------------- */

/**
 * 匿名访客每小时只有 60 次配额，而一次页面加载就要 5 个请求。
 * 这里对 GET 做 60 秒内存缓存，翻页回来、切换视图都不会重复打接口。
 * 缓存键带上认证身份，换账号不会串数据。
 */
const responseCache = new Map()
const CACHE_TTL = 60_000

function cacheKey(path) {
  return (getEffectiveToken() ? 'auth:' : 'anon:') + path
}

export function clearApiCache() {
  responseCache.clear()
}

/* ---------------- 开发期现场记录 ----------------
 *
 * 「重启后掉登录」这类问题最缺的是现场：出错时用的是什么凭据、服务端原话是什么。
 * 控制台一闪而过，重启还会清空。这里把每次被拒的原始响应记进 localStorage，
 * 重启之后仍读得到；__natb.probe() 打印，__natb.probe.clear() 清空。
 * 生产构建里 recordProbe 整个函数体不执行，日志不会进用户浏览器。
 */
const PROBE_KEY = 'natb:issue:probe'

function recordProbe(entry) {
  if (!import.meta.env.DEV) return
  try {
    const list = JSON.parse(readStore(PROBE_KEY) || '[]')
    list.push({ at: new Date().toLocaleString(), ...entry })
    writeStore(PROBE_KEY, JSON.stringify(list.slice(-30)))
  } catch {
    /* 记录失败不影响请求本身 */
  }
}

export function readProbe() {
  try {
    return JSON.parse(readStore(PROBE_KEY) || '[]')
  } catch {
    return []
  }
}

export function clearProbe() {
  writeStore(PROBE_KEY, null)
}

/* ---------------- 基础请求 ---------------- */

async function parseBody(res) {
  const text = await res.text()
  if (!text) return null
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

function humanize(status, payload) {
  const detail = payload && typeof payload === 'object' ? payload.message : ''
  if (status === 401) return 'GitHub 登录已失效，已自动退出，请重新登录'
  if (status === 403 && /rate limit/i.test(detail || '')) return '已触发 GitHub 接口限流，请稍后再试'
  if (status === 403) return detail || '没有权限执行这个操作'
  if (status === 404) return detail || '资源不存在（可能是仓库未公开或编号错误）'
  if (status === 410) return '该内容已被删除'
  if (status === 422) return detail || '提交的内容未通过校验'
  if (status === 429) return '请求过于频繁，请稍后再试'
  if (status >= 500) return 'GitHub 服务暂时不可用，请稍后再试'
  return detail || `请求失败（HTTP ${status}）`
}

/**
 * 统一的 GitHub REST 请求入口。
 * path 以 / 开头时拼在 apiBase() 后；以 http 开头时原样使用（用于 GraphQL 之外的特殊端点）。
 */
export async function gh(path, { method = 'GET', body, auth = true, headers = {}, noCache = false } = {}) {
  let token = getEffectiveToken()
  /** 这次请求出发时带没带自己的凭据。401 的解释方式要靠它区分，见下方 */
  const hadToken = Boolean(auth && token)
  /* 这枚令牌是不是「绑定账号」那一枚（而不是当前 GitHub 登录的）：两者失效后的处置不同 */
  const usingBound = Boolean(auth && token) && !getToken() && token === getBoundGhToken()
  const url = /^https?:\/\//.test(path) ? path : apiBase() + path

  const useCache = method === 'GET' && body === undefined && !noCache
  const key = useCache ? cacheKey(url) : ''
  if (useCache) {
    const hit = responseCache.get(key)
    if (hit && Date.now() - hit.at < CACHE_TTL) return hit.data
  }

  const attempt = async () => {
    const h = {
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      ...headers,
    }
    if (auth && token) h.Authorization = `Bearer ${token}`
    if (body !== undefined) h['Content-Type'] = 'application/json'

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), TIMEOUT)
    try {
      return await fetch(url, {
        method,
        headers: h,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: controller.signal,
        /* 不走浏览器 HTTP 缓存：缓存只有上面这份 memory cache（写操作会清）。
         * 否则锁定/解锁后重拉 issue 仍会拿到旧的 locked，按钮停在原来的字。 */
        cache: 'no-store',
      })
    } catch (err) {
      throw new GitHubError(0, 'NETWORK', err)
    } finally {
      clearTimeout(timer)
    }
  }

  let res = await attempt()

  /* 凭据失效（401）一律按「已退出登录」处理：清掉本地凭据并通知所有监听方。
   * 不清的话顶栏会一直挂着「已登录」，用户点每个写操作都只换来一句提示，却退不出去。
   * 读操作接着降级成匿名重试一次 —— 公开仓库本来就允许匿名读，没必要因为一条过期凭据
   * 把整页卡成「登录已失效」；写操作没有匿名可言，清完凭据直接失败。 */
  if (res.status === 401 && auth && token) {
    /* 先试续期：GitHub 的 OAuth access token 只有 8 小时寿命，
     * 到期后拿 refresh_token 能静默换一枚新的，用户不必重新授权。
     * 续期成功就原样重试，后面的"失效"逻辑完全不介入。
     * 用的是绑定令牌就续它自己那一套（绑定时的 refresh_token）。 */
    const renewed = usingBound ? await tryRenewBoundToken() : await tryRenewToken()
    if (renewed.status === 'ok' && renewed.token && renewed.token !== token) {
      token = renewed.token
      res = await attempt()
    } else if (renewed.status === 'network') {
      /* 续期请求本身没发出去：这一次 401 不足以证明凭据失效。
       * 留着凭据报网络错误，用户重试一次可能就好了；清掉就再也回不来了。 */
      throw new GitHubError(401, '网络异常，暂时无法校验登录状态，请稍后重试', null)
    }
  }

  if (res.status === 401 && auth && token) {
    if (usingBound) {
      /* 绑定令牌失效：只清掉这把钥匙并通知 store（它据此改走 Bot）。
       * QQ 会话照常、绝不弹 GitHub 登录框。读操作退回匿名再试一次。 */
      clearBoundGhToken()
      if (method === 'GET') {
        token = ''
        res = await attempt()
      }
    } else {
      // 续期也没救回来 / 根本没有续期令牌：这才算真失效
      // 带上这枚实际被判失效的凭据：调用方要按它记"已提醒过"，不能事后去问——那时它已被清掉
      notifyCredentialExpired('gh', token)
      if (method === 'GET') {
        // 读：公开仓库本来就允许匿名读，清掉凭据再试一次，别把整页卡成「登录已失效」
        clearToken()
        token = ''
        res = await attempt()
      }
    }
  }

  syncRateLimit(res)
  const payload = await parseBody(res)

  if (!res.ok) {
    /* 只在开发期记：这条记录能回答"到底是谁判的无效"——
     * GitHub 回 bad credentials 是凭据真的不认；回别的、或者根本是请求头不对，是另一回事。 */
    recordProbe({
      path: String(path).slice(0, 60),
      status: res.status,
      hadToken,
      sent: fingerprintOf(token) || '(匿名)',
      expiresAt: getTokenExpiresAt() ? new Date(getTokenExpiresAt()).toLocaleString() : '(未记录)',
      body: (typeof payload === 'string' ? payload : JSON.stringify(payload || null)).slice(0, 180),
    })
    /* 401 有两个来源，不能都解释成「你的登录失效了」：
     *   1. 这次请求带着自己的凭据去问，GitHub 说不认 —— 那才是真失效，上面已通知退出
     *   2. 这次请求压根没带凭据（匿名访客），或带了但已经清掉重试过 —— 那 401 只可能来自
     *      中转替匿名访客代签的那枚 token（worker 的 GITHUB_READ_TOKEN）。
     *      跟用户的登录状态无关，让他「重新登录」是纯误导，该说的是节点故障。 */
    /* 绑定令牌被判失效（非 GET 时上面没有重试）：这条消息只说这把钥匙的事，
     * 不能说成「登录失效已退出」——QQ 会话明明还在。调用方会据此回落 Bot。 */
    if (usingBound && res.status === 401 && token) {
      throw new GitHubError(res.status, '绑定的 GitHub 授权已失效，请重新授权绑定后再试', payload)
    }
    const anonymous = !hadToken || !token
    if (res.status === 401 && anonymous) {
      throw new GitHubError(
        res.status,
        '服务器节点暂时不可用（它持有的 GitHub 凭据已失效），请稍后再试',
        payload,
      )
    }
    throw new GitHubError(res.status, humanize(res.status, payload), payload)
  }
  // 写请求一旦成功，之前缓存的只读结果就全部作废。否则调用方紧接着重新拉取
  // 时会命中 60 秒缓存，读回改之前的数据 —— 比如锁定会话后按钮仍显示「锁定会话」，
  // 要刷新页面（内存缓存清空）才变成「解锁会话」。
  if (method !== 'GET') {
    responseCache.clear()
  }
  if (useCache) {
    responseCache.set(key, { at: Date.now(), data: payload })
  }
  return payload
}

/**
 * 某个状态的 issue 真实条数。
 *
 * 不用仓库对象的 open_issues_count：那个字段是 GitHub 侧异步更新的，
 * 关掉或删掉 issue 之后要等几十秒到几分钟才变，页面上的「未关闭 3」就会
 * 与下面的列表对不上。这里改问列表端点：per_page=1，从 Link 头的
 * rel="last" 读总页数（per_page=1 时页数就是条数）；没有 Link 说明只有一页，
 * 直接数返回的条数。
 *
 * 注意：列表端点会把 PR 也算进去。这个仓库没有 PR，所以现在够用；
 * 将来有 PR 的话这里要按 pull_request 字段再减一次。
 */
export async function countIssues(state = 'open') {
  // 一次拉满 100 条自己数。不能靠 Link 头的 rel="last"：GitHub 的 issues 列表
  // 是 cursor 分页，只给 rel="next"，取最后一页页码那条路永远走不通（结果恒等于 per_page）。
  const url =
    apiBase() +
    `/repos/${ISSUE_REPO.owner}/${ISSUE_REPO.name}/issues?state=${state}&per_page=100`
  const headers = { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' }
  const token = getEffectiveToken()
  if (token) headers.Authorization = `Bearer ${token}`

  const res = await fetch(url, { headers, cache: 'no-store' })
  const payload = await parseBody(res)
  if (!res.ok) {
    // 与 gh 同一条判断：没带凭据还收到 401，是中转那枚代签 token 的问题
    if (res.status === 401 && !token) {
      throw new GitHubError(
        res.status,
        '服务器节点暂时不可用（它持有的 GitHub 凭据已失效），请稍后再试',
        payload,
      )
    }
    throw new GitHubError(res.status, humanize(res.status, payload), payload)
  }

  const items = (Array.isArray(payload) ? payload : []).filter((item) => !item.pull_request)
  // 还有下一页说明真实数量超过 100；统计卡只显示数字，给个下限就够，别装作精确
  const hasMore = /rel="next"/.test(res.headers.get('link') || '')
  return hasMore ? 100 : items.length
}

/**
 * GitHub 身份的「发布 / 评论」计数。
 *
 * 发布：/issues?creator= 一次拉 100 条自己数（与 countIssues 同一套取舍）。
 * 评论：REST 没有「按人统计评论条数」的端点，只能拉仓库最近 100 条评论本地过滤；
 *      拉满 100 条时数值是下限，不装作精确。
 */
export async function countUserActivity(login) {
  const who = String(login || '').toLowerCase()
  if (!who) return { issues: 0, comments: 0 }
  const [issueList, commentList] = await Promise.all([
    gh(`/repos/${ISSUE_REPO.owner}/${ISSUE_REPO.name}/issues?state=all&per_page=100&creator=${encodeURIComponent(login)}`),
    gh(`/repos/${ISSUE_REPO.owner}/${ISSUE_REPO.name}/issues/comments?per_page=100`),
  ])
  const issues = (Array.isArray(issueList) ? issueList : []).filter((i) => !i.pull_request).length
  const comments = (Array.isArray(commentList) ? commentList : []).filter(
    (c) => String(c.user?.login || '').toLowerCase() === who,
  ).length
  return { issues, comments }
}

/** GraphQL 入口，用于 REST 覆盖不到的能力（置顶、删除 issue、转移 issue） */
export async function graphql(query, variables = {}) {
  const data = await gh('/graphql', { method: 'POST', body: { query, variables } })
  if (data?.errors?.length) {
    throw new GitHubError(200, data.errors[0].message, data.errors)
  }
  return data?.data
}

/** 拼仓库级路径 */
const repo = (suffix = '') => `/repos/${ISSUE_REPO_FULL}${suffix}`

/* ---------------- 只读接口 ---------------- */

export const githubApi = {
  /** 仓库元信息：issue 开关、计数、权限 */
  getRepo: (opts) => gh(repo(), opts),

  /** issue 列表。parameters 直接透传 GitHub 的查询参数 */
  listIssues: ({ state = 'open', labels = '', assignee = '', milestone = '', sort = 'created', direction = 'desc', page = 1, per_page = 20, since = '' } = {}) => {
    const q = new URLSearchParams({ state, sort, direction, page: String(page), per_page: String(per_page) })
    if (labels) q.set('labels', labels)
    if (assignee) q.set('assignee', assignee)
    if (milestone) q.set('milestone', milestone)
    if (since) q.set('since', since)
    return gh(repo('/issues?' + q.toString()))
  },

  // noCache：详情页是「写操作之后最需要看到真相」的地方，别的标签页或另一台设备
  // 刚关掉这条 issue 时，60 秒缓存会让它仍显示 Open。这里每次都问服务器。
  getIssue: (number, { noCache = false } = {}) => gh(repo(`/issues/${number}`), { noCache }),

  /**
   * 是否已置顶。REST 的 issue 对象里没有 pinned 字段（只有 locked），
   * 只能走 GraphQL 的 isPinned。未登录时调用会失败，交给调用方 catch。
   */
  getIssuePinned: async (number) => {
    const data = await graphql(
      `query($owner: String!, $name: String!, $number: Int!) {
        repository(owner: $owner, name: $name) { issue(number: $number) { isPinned } }
      }`,
      { owner: ISSUE_REPO.owner, name: ISSUE_REPO.name, number },
    )
    return Boolean(data?.repository?.issue?.isPinned)
  },

  listComments: (number, { page = 1, per_page = 30 } = {}) =>
    gh(repo(`/issues/${number}/comments?page=${page}&per_page=${per_page}`)),

  /** 时间线事件：关闭、重开、打标签、指派、引用等 */
  listTimeline: (number, { page = 1, per_page = 30 } = {}) =>
    gh(repo(`/issues/${number}/timeline?page=${page}&per_page=${per_page}`)),

  search: (q, { sort = 'created', order = 'desc', page = 1, per_page = 20 } = {}) => {
    const qs = new URLSearchParams({ q, sort, order, page: String(page), per_page: String(per_page) })
    return gh(`/search/issues?${qs.toString()}`)
  },

  listLabels: ({ per_page = 100 } = {}) => gh(repo(`/labels?per_page=${per_page}`)),

  listMilestones: ({ state = 'open', per_page = 100 } = {}) =>
    gh(repo(`/milestones?state=${state}&per_page=${per_page}`)),

  listAssignableUsers: ({ per_page = 100 } = {}) => gh(repo(`/assignees?per_page=${per_page}`)),

  /** 当前登录用户在该仓库的权限：admin / maintain / write / triage / read */
  getPermission: (login) => gh(repo(`/collaborators/${encodeURIComponent(login)}/permission`)),

  getMe: () => gh('/user'),

  /** 任意公开用户的资料：QQ 登录态展示绑定账号的头像与名字用 */
  getUser: (login) => gh('/users/' + encodeURIComponent(login)),

  /** 当前用户是否已订阅该 issue */
  /**
   * 仓库级订阅（watch）状态。注意 GitHub REST 没有 issue 级的
   * /issues/{n}/subscription 端点（请求一律 404），订阅只能做到仓库粒度。
   * 未订阅时返回 404。需要 notifications 或 repo scope。
   */
  getSubscription: () => gh(repo('/subscription')),

  /** 谁能被指派：GitHub 会返回 404/403，调用方需要容错 */
  listCollaborators: ({ per_page = 100 } = {}) => gh(repo(`/collaborators?per_page=${per_page}`)),

  listReactions: (number) => gh(repo(`/issues/${number}/reactions`)),
}

/* ---------------- 写入接口 ---------------- */

export const githubWriteApi = {
  createIssue: ({ title, body = '', labels = [], assignees = [], milestone = null }) =>
    gh(repo('/issues'), {
      method: 'POST',
      body: { title, body, labels, assignees, ...(milestone ? { milestone } : {}) },
    }),

  updateIssue: (number, patch) => gh(repo(`/issues/${number}`), { method: 'PATCH', body: patch }),

  closeIssue: (number, reason = 'completed') =>
    gh(repo(`/issues/${number}`), { method: 'PATCH', body: { state: 'closed', state_reason: reason } }),

  reopenIssue: (number) => gh(repo(`/issues/${number}`), { method: 'PATCH', body: { state: 'open' } }),

  setLabels: (number, labels) => gh(repo(`/issues/${number}/labels`), { method: 'PUT', body: { labels } }),

  createComment: (number, body) => gh(repo(`/issues/${number}/comments`), { method: 'POST', body: { body } }),

  updateComment: (commentId, body) => gh(repo(`/issues/comments/${commentId}`), { method: 'PATCH', body: { body } }),

  deleteComment: (commentId) => gh(repo(`/issues/comments/${commentId}`), { method: 'DELETE' }),

  lockIssue: (number) => gh(repo(`/issues/${number}/lock`), { method: 'PUT', body: { lock_reason: 'resolved' } }),

  unlockIssue: (number) => gh(repo(`/issues/${number}/lock`), { method: 'DELETE' }),

  /** content 取 +1 / -1 / laugh / hooray / confused / heart / rocket / eyes */
  addReaction: (number, content) =>
    gh(repo(`/issues/${number}/reactions`), { method: 'POST', body: { content } }),

  removeReaction: (number, reactionId) =>
    gh(repo(`/issues/${number}/reactions/${reactionId}`), { method: 'DELETE' }),

  setSubscription: () => gh(repo('/subscription'), { method: 'PUT', body: { subscribed: true } }),

  deleteSubscription: () => gh(repo('/subscription'), { method: 'DELETE' }),

  /** 标签管理 */
  createLabel: ({ name, color, description = '' }) =>
    gh(repo('/labels'), { method: 'POST', body: { name, color, description } }),

  updateLabel: (name, patch) => gh(repo(`/labels/${encodeURIComponent(name)}`), { method: 'PATCH', body: patch }),

  deleteLabel: (name) => gh(repo(`/labels/${encodeURIComponent(name)}`), { method: 'DELETE' }),

  /** 里程碑管理 */
  createMilestone: ({ title, description = '', due_on = null, state = 'open' }) =>
    gh(repo('/milestones'), {
      method: 'POST',
      body: { title, description, state, ...(due_on ? { due_on } : {}) },
    }),

  updateMilestone: (number, patch) =>
    gh(repo(`/milestones/${number}`), { method: 'PATCH', body: patch }),

  deleteMilestone: (number) => gh(repo(`/milestones/${number}`), { method: 'DELETE' }),

  /** 指派：传空数组即清空 */
  setAssignees: (number, assignees) =>
    gh(repo(`/issues/${number}/assignees`), { method: 'POST', body: { assignees } }),

  /** 置顶需要 GraphQL 与写权限 */
  pinIssue: async (number) => {
    const data = await graphql(
      `mutation($id: ID!) { pinIssue(input: { issueId: $id }) { issue { id } } }`,
      { id: await issueNodeId(number) },
    )
    return data
  },

  unpinIssue: async (number) => {
    const data = await graphql(
      `mutation($id: ID!) { unpinIssue(input: { issueId: $id }) { issue { id } } }`,
      { id: await issueNodeId(number) },
    )
    return data
  },

  /** 删除 issue 也只有 GraphQL 有 */
  deleteIssue: async (number) => {
    const data = await graphql(
      `mutation($id: ID!) { deleteIssue(input: { issueId: $id }) { clientMutationId } }`,
      { id: await issueNodeId(number) },
    )
    return data
  },

  /** 转移 issue 到另一个仓库 */
  transferIssue: (number, repositoryId) =>
    graphql(
      `mutation($id: ID!, $repo: ID!) { transferIssue(input: { issueId: $id, repositoryId: $repo }) { issue { url } } }`,
      { id: null, repo: repositoryId },
    ),
}

/** 取 issue 的 GraphQL node id（置顶 / 删除 / 转移都需要） */
async function issueNodeId(number) {
  const data = await graphql(
    `query($owner: String!, $name: String!, $number: Int!) {
      repository(owner: $owner, name: $name) {
        issue(number: $number) { id }
      }
    }`,
    { owner: ISSUE_REPO.owner, name: ISSUE_REPO.name, number },
  )
  const id = data?.repository?.issue?.id
  if (!id) throw new GitHubError(404, '找不到该 issue')
  return id
}

/** 探测当前网络能否直连 GitHub（给「连接设置」用） */
export async function probeConnection(base) {
  const url = (base ? base.replace(/\/+$/, '') + '/gh' : DIRECT_ORIGIN) + '/rate_limit'
  const started = performance.now()
  try {
    const res = await fetch(url, { headers: { Accept: 'application/vnd.github+json' } })
    const ms = Math.round(performance.now() - started)
    if (!res.ok) return { ok: false, ms, status: res.status }
    return { ok: true, ms, status: res.status }
  } catch (err) {
    return { ok: false, ms: Math.round(performance.now() - started), status: 0, error: String(err) }
  }
}
