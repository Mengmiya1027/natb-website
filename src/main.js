import { createApp } from 'vue'
import { toast } from 'vue-sonner'

import './styles/fonts.css'
import App from './App.vue'
import router from './router'

const app = createApp(App)

app.use(router)

app.mount('#app')

/* 报错要让人看得见，不能只躺在控制台里：
 *   - Vue 组件里的同步错误 → app.config.errorHandler
 *   - 没被 catch 的 Promise → unhandledrejection
 *   - 脚本错误 → error
 * 统一 toast 到屏幕上；固定 id，连续报错只替换同一条，不刷屏。 */
function reportToScreen(prefix, err) {
  const msg =
    (err && (err.message || (typeof err === 'string' ? err : ''))) ||
    '未知错误'
  console.error('[natb]', prefix, err)
  try {
    toast.error(prefix + msg, { id: 'natb-unhandled-error' })
  } catch {
    /* toast 自己出错就只剩 console */
  }
}

app.config.errorHandler = (err, _instance, info) => {
  reportToScreen('页面出错：', err)
  console.error('[natb] 出错位置：', info)
}

window.addEventListener('unhandledrejection', (event) => {
  reportToScreen('操作出错：', event.reason)
})

window.addEventListener('error', (event) => {
  if (!event.error && !event.message) return
  reportToScreen('页面出错：', event.error || event.message)
})

/* ---------------- 开发调试入口（只在 npm run dev 下挂载） ----------------
 *
 * 排查凭据问题最碍事的是自动续期：它把 401 悄悄换成一条 200，网络面板上看不出
 * 原本是谁在失败。这里给出一组控制台命令，能把它关掉、能看当前存的是什么。
 *
 *   __natb.state()     打印当前凭据状态（前缀、续期令牌、过期时刻、开关）
 *   __natb.renewOff()  关掉自动续期，让过期原样暴露
 *   __natb.renewOn()   恢复自动续期
 *   __natb.renew.now() 手动触发一次续期，看它到底成功没有
 *   __natb.clear()     清空本站凭据（等同退出登录）
 */
if (import.meta.env.DEV) {
  /* 先同步占一个壳：模块是异步 import 的，没这个壳的话，页面刚打开那一瞬敲命令
   * 会拿到 undefined，看起来像"入口没生效"。壳里的方法等模块到位再覆盖。 */
  const pending = () => console.warn('[natb] 模块还在加载，等一秒再试')
  window.__natb = {
    ready: false,
    renewOff: pending,
    renewOn: pending,
    state: pending,
    clear: pending,
    renew: { now: pending },
    probe: pending,
    deleteBoundCred: pending,
  }

  import('./api/github.js').then((gh) => {
    window.__natb = {
      renewOff() {
        gh.setRenewDisabled(true)
        console.warn('[natb] 自动续期已关闭：过期的 token 会原样 401')
        return gh.isRenewDisabled()
      },
      renewOn() {
        gh.setRenewDisabled(false)
        console.info('[natb] 自动续期已恢复')
        return gh.isRenewDisabled()
      },
      async state() {
        // 先把密文解进内存再读：getToken() 是同步的，未初始化时只会返回空串，
        // 那会把「还没解密」误报成「没有 token」。
        await gh.initToken()
        const t = gh.getToken()
        const raw = localStorage.getItem('natb:issue:token') || ''
        const exp = gh.getTokenExpiresAt()
        const bound = gh.getBoundGhToken()
        const out = {
          token前缀: t ? t.slice(0, 12) + '…' : '(空，未登录)',
          磁盘形态: !raw ? '(无)' : raw.startsWith('v1:') ? '密文 v1:' : '明文',
          来源: gh.getAuthMethod() || '(未记录)',
          续期令牌: gh.getRefreshToken() ? gh.getRefreshToken().slice(0, 12) + '…' : '(无)',
          过期时刻: exp ? new Date(exp).toLocaleString() : '(未记录)',
          现在: new Date().toLocaleString(),
          已过期: exp ? Date.now() > exp : '未知',
          自动续期已关闭: gh.isRenewDisabled(),
          // 绑定令牌的权威副本在 worker（ghcred:<sub>），内存里这份是 QQ 登录后取回来的镜像
          绑定令牌: bound ? bound.slice(0, 12) + '… @' + (gh.getBoundGhLogin() || '?') : '(内存里没有)',
        }
        console.table(out)
        return out
      },
      clear() {
        gh.clearToken()
        console.warn('[natb] 本站凭据已清空')
      },
      /** 删掉服务端存的绑定令牌（ghcred:<sub>），给测试「缺失令牌」用 */
      async deleteBoundCred() {
        const mod = await import('./api/boundGh.js')
        try {
          const res = await mod.deleteBoundGhCredential()
          console.info('[natb] 服务端绑定令牌已删除：', res)
          return res
        } catch (err) {
          console.error('[natb] 删除绑定令牌失败：', err.message)
          throw err
        }
      },
      /** 开发期现场：每次请求被拒时服务端原话，重启后仍留着 */
      probe() {
        const list = gh.readProbe()
        console.table(list)
        return list
      },
      renew: {
        async now() {
          const data = await import('./api/oauth.js')
          const rt = gh.getRefreshToken()
          if (!rt) return console.warn('[natb] 没有续期令牌，无法手动续期')
          try {
            const res = await data.refreshAccessToken(rt)
            console.info('[natb] 续期返回：', {
              access: res.access_token ? res.access_token.slice(0, 12) + '…' : '(无)',
              refresh: res.refresh_token ? '有新令牌' : '(未变)',
              expires_in: res.expires_in,
            })
            return res
          } catch (err) {
            console.error('[natb] 续期失败：', err.message)
          }
        },
      },
    }
    window.__natb.ready = true
    console.info(
      '%c[natb] 调试入口已挂载。以下每条都要带 __natb. 前缀，可整行复制：',
      'color:#0a7;font-weight:600',
    )
    console.info(
      [
        '__natb.state()      // 看当前凭据状态',
        '__natb.renewOff()   // 关掉自动续期，让过期原样 401',
        '__natb.renewOn()    // 恢复自动续期',
        '__natb.renew.now()  // 手动试一次续期',
        '__natb.clear()      // 清空本站凭据',
        '__natb.deleteBoundCred()  // 删掉服务端存的绑定令牌（测试「缺失令牌」用）',
      ].join('\n'),
    )
  })
}

/* 非开发构建（线上）也保留「删掉我自己的绑定令牌」这一个控制台入口：
 * 它只动当前登录用户自己的 ghcred:<sub>，与正常退出/解绑同权限，不泄露任何东西。
 * 其余调试命令（renewOff/state/clear…）仍然只在 npm run dev 下有。 */
if (!import.meta.env.DEV) {
  window.__natb = {
    ready: true,
    async deleteBoundCred() {
      const mod = await import('./api/boundGh.js')
      try {
        const res = await mod.deleteBoundGhCredential()
        console.info('[natb] 服务端绑定令牌已删除：', res)
        return res
      } catch (err) {
        console.error('[natb] 删除绑定令牌失败：', err.message)
        throw err
      }
    },
  }
}
