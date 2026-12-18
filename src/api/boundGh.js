/**
 * 绑定账号的 GitHub 令牌：权威副本在 worker 的 KV 里（键 ghcred:<sub>）。
 *
 * 为什么不放本地：换一台设备用同一个 QQ 登录，本机什么都没有——令牌必须跟着
 * 「QQ ↔ GitHub 绑定」走：谁持有这个 QQ 会话，谁就能取到它。
 * 这里只负责跟 worker 打交道：
 *   fetchBoundGhCredential  登录后/绑定变化后把令牌从 worker 取回来（快过期时 worker 顺手续期并写回）
 *   renewBoundGhCredential  内存里的令牌被 GitHub 判失效（401）时让 worker 续一枚、写回 KV
 *   syncBoundGhCredentialToServer  GitHub 登录态续期后，把新的三件套同步进 worker 的绑定副本
 */
import { DEFAULT_PROXY_BASE } from '@/config/github'
import {
  effectiveProxyBase,
  getBoundGhLogin,
  setBoundGhCredential,
  clearBoundGhToken,
  getToken,
} from '@/api/github'
import { getQqToken } from '@/api/qqAuth'

function root() {
  // 这几个接口只有中转提供：直连模式下也回落到默认节点
  return (effectiveProxyBase() || DEFAULT_PROXY_BASE || '').replace(/\/$/, '')
}

function fail(status, message, data) {
  const err = new Error(message || '请求失败（HTTP ' + status + '）')
  err.status = status
  err.data = data || null
  /** 服务端给的错误码（no_credential / token_invalid / unauthorized / banned …） */
  err.code = (data && data.error) || ''
  return err
}

/** 以 QQ 会话身份调中转的绑定凭据接口 */
async function call(path, { method = 'GET', body } = {}) {
  const token = getQqToken()
  if (!token) throw fail(401, 'QQ 登录已失效，请重新登录')
  const base = root()
  if (!base) throw fail(0, '没有配置中转地址')
  let res
  try {
    res = await fetch(base + path, {
      method,
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + token,
      },
      body: body ? JSON.stringify(body) : undefined,
    })
  } catch {
    throw fail(0, '连不上中转服务')
  }
  const data = await res.json().catch(() => null)
  if (!res.ok) throw fail(res.status, (data && data.message) || '', data)
  return data
}

/**
 * 取 worker 里保存的绑定令牌（快过期时 worker 会顺手续期并写回 KV）。
 * 返回 { token, login, expiresAt } 或 null（没绑 / 对不上）。
 * 抛出带 status 的 Error：401/403/404 = 没有或已失效；0/5xx = 暂时问不到。
 * 不直接改内存：内存由 store 在确认这次结果仍是最新之后再写入。
 */
export async function fetchBoundGhCredential(expectLogin) {
  const data = await call('/auth/gh-cred')
  const token = data && data.token
  const login = data && data.login
  if (!token || !login) return null
  const expected = String(expectLogin || '').toLowerCase()
  if (expected && String(login).toLowerCase() !== expected) return null
  return { token, login, expiresAt: data.expiresAt || 0 }
}
/**
 * 内存里的绑定令牌被 GitHub 判失效（401）时调用：让 worker 用 refresh_token 续一枚。
 * 成功：worker 已写回 KV，内存也换成新的。失败：抛带 status 的 Error ——
 * 400 / 401 / 403 / 404 表示 GitHub 明确回绝或无凭据可续（调用方应回落 Bot），
 * 其余（0 / 5xx）是暂时问不到，别丢凭据。
 */
export async function renewBoundGhCredential() {
  const data = await call('/auth/gh-refresh', { method: 'POST', body: {} })
  const token = data && data.token
  if (!token) throw fail(502, '续期没有拿到新令牌')
  const login = (data && data.login) || getBoundGhLogin()
  setBoundGhCredential({ token, login, expiresAt: (data && data.expiresAt) || 0 })
  return { token, login, expiresAt: (data && data.expiresAt) || 0 }
}

/**
 * GitHub 登录态续期成功后，把新的令牌 / 续期令牌推给 worker 的绑定副本。
 * refresh_token 一经使用就轮换——不同步，worker 那一份立刻作废。
 * 只认 GitHub 令牌本身（Authorization），没绑定过时 worker 回 404，安静收场。
 */
export async function syncBoundGhCredentialToServer({ token, refresh = '', expiresAt = 0 } = {}) {
  if (!token) return null
  const base = root()
  if (!base) return null
  try {
    const res = await fetch(base + '/auth/gh-cred', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + token,
      },
      body: JSON.stringify({ refresh, expiresAt }),
    })
    if (!res.ok) return null
    const data = await res.json().catch(() => null)
    // changed：服务端那份是不是真的被这次上传改动了（没变就不该再弹「已上传」）
    return { ok: true, changed: Boolean(data && data.changed) }
  } catch {
    return null
  }
}

/**
 * 删掉服务端保存的绑定令牌（KV 的 ghcred:<sub>）。
 * 凭据自动选：QQ 会话优先，没有就带 GitHub 令牌（中转按绑定关系找到 QQ）；
 * 成功后内存里那份也清掉。返回 { ok, deleted }（deleted = 服务端原来有没有这份）。
 */
export async function deleteBoundGhCredential() {
  const token = getQqToken() || getToken()
  if (!token) throw fail(401, '请先登录')
  const base = root()
  if (!base) throw fail(0, '没有配置中转地址')
  let res
  try {
    res = await fetch(base + '/auth/gh-cred', {
      method: 'DELETE',
      headers: { Authorization: 'Bearer ' + token },
    })
  } catch {
    throw fail(0, '连不上中转服务')
  }
  const data = await res.json().catch(() => null)
  if (!res.ok) throw fail(res.status, (data && data.message) || '', data)
  clearBoundGhToken()
  return { ok: true, deleted: Boolean(data && data.deleted) }
}
