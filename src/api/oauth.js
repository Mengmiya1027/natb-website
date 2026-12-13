import { OAUTH_CLIENT_ID, OAUTH_SCOPES } from '@/config/github'
import { effectiveProxyBase } from './github'

/**
 * GitHub Device Flow。
 *
 * 纯静态站没有服务端，OAuth Web Flow 换 token 的端点又不支持 CORS，
 * Device Flow 是唯一能安全工作且不需要 client secret 的方案。
 * 它同样需要 CORS，所以实现上必须走加速中转；没有中转时由 store 降级到 PAT。
 */

/** 续期失败的原因要能分辨：这会决定「清掉续期令牌」还是「留着下次再试」 */
export class OAuthError extends Error {
  constructor(code, message) {
    super(message)
    this.name = 'OAuthError'
    this.code = code
  }
}

function oauthBase() {
  const base = effectiveProxyBase()
  /* 直连模式下 effectiveProxyBase() 返回空串，拼出来就是相对路径 '/oauth'——
   * 请求会打到本站域名上（404），续期必然失败。GitHub 的 OAuth 端点没有 CORS，
   * 直连本来就拿不到响应，这里直接把话说清楚，别再发一次注定失败的请求。 */
  if (!base) throw new OAuthError('no_proxy', '账号登录与续期必须经过加速中转，当前是直连模式')
  return base.replace(/\/+$/, '') + '/oauth'
}

/**
 * Device Flow 只在「配置了 Client ID 且配置了加速中转」时可用。
 *
 * GitHub 的 OAuth 端点不返回 CORS 头，浏览器直连拿不到响应；
 * 真实站点必须经 worker/ 下的中转（见 worker/README.md）。
 * 没配中转时不做无谓的尝试，直接引导用户用 Token 登录。
 */
export function isDeviceFlowAvailable() {
  return Boolean(OAUTH_CLIENT_ID && effectiveProxyBase())
}

async function postJson(url, body) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  const text = await res.text()
  try {
    return JSON.parse(text)
  } catch {
    return { error: 'parse_failed', raw: text }
  }
}

/** 第一步：拿到 8 位用户码 */
export async function startDeviceFlow() {
  if (!OAUTH_CLIENT_ID) throw new Error('未配置 OAuth Client ID')
  const data = await postJson(oauthBase() + '/device/code', {
    client_id: OAUTH_CLIENT_ID,
    scope: OAUTH_SCOPES,
  })
  if (data.error) throw new Error(data.error_description || data.error)
  return {
    deviceCode: data.device_code,
    userCode: data.user_code,
    verificationUri: data.verification_uri,
    verificationUriComplete: data.verification_uri_complete,
    expiresIn: data.expires_in,
    interval: Math.max(data.interval || 5, 5),
  }
}

/** 第二步：轮询换 token。authorization_pending 是正常的等待态 */
export async function pollDeviceToken(deviceCode) {
  if (!OAUTH_CLIENT_ID) throw new Error('未配置 OAuth Client ID')
  return postJson(oauthBase() + '/access_token', {
    client_id: OAUTH_CLIENT_ID,
    device_code: deviceCode,
    grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
  })
}

/**
 * 第三步（可选）：用续期令牌换一枚新的 access token。
 *
 * GitHub 的 OAuth App 如果开了「Expire user authorization tokens」，签出来的
 * access token 只有 8 小时寿命，同时会给一枚 refresh_token（6 个月不用才失效）。
 * 不实现这一步的话，8 小时一到就只能让用户重新走一遍设备授权。
 *
 * 返回体与换 token 同构，含新的 access_token / expires_in / refresh_token。
 */
export async function refreshAccessToken(refreshToken) {
  if (!OAUTH_CLIENT_ID) throw new OAuthError('config', '未配置 OAuth Client ID')
  if (!refreshToken) throw new OAuthError('no_refresh_token', '没有续期令牌')
  let data
  try {
    data = await postJson(oauthBase() + '/access_token', {
      client_id: OAUTH_CLIENT_ID,
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
    })
  } catch (err) {
    // 请求根本没到 GitHub：断网、中转不可用、被 CORS 拦下
    throw new OAuthError('network', err?.message || '续期请求没发出去')
  }
  if (data.error) throw new OAuthError(data.error, data.error_description || data.error)
  if (!data.access_token) throw new OAuthError('empty', '续期没有拿到新令牌')
  return data
}
