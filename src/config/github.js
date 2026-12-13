/**
 * Issue 页的静态配置。
 * 换仓库、换 OAuth App、换加速地址都只改这一个文件。
 */

/** issue 所在的仓库 */
export const ISSUE_REPO = {
  owner: 'Mengmiya1027',
  name: 'NATB-Cli-issue',
}

export const ISSUE_REPO_FULL = `${ISSUE_REPO.owner}/${ISSUE_REPO.name}`
export const ISSUE_REPO_URL = `https://github.com/${ISSUE_REPO_FULL}`

/**
 * GitHub OAuth App 的 Client ID。
 * Device Flow 只需要 Client ID，不需要 client secret —— 这是纯静态站唯一能安全落地的登录方式。
 * 留空时页面自动降级为「粘贴 Personal Access Token」登录。
 */
export const OAUTH_CLIENT_ID = 'Ov23liHYdV2VzwEF0q8f'

/** Device Flow 与 PAT 需要的权限：公开仓库读写 + 读用户资料 */
// notifications 是仓库级订阅（watch）必需的；public_repo 不含它。
export const OAUTH_SCOPES = 'public_repo notifications read:user'

/** 一键创建 PAT 的链接（预填好 scope），用于没有中转时的降级登录 */
export const PAT_CREATE_URL =
  'https://github.com/settings/tokens/new?scopes=public_repo,read:user&description=' +
  encodeURIComponent('NATB Issue 网站登录')

/** 站点公开地址，OAuth App 的 Homepage URL 用它 */
export const SITE_URL = 'https://mengmiya1027.github.io/natb-website/'

/**
 * 加速中转地址，留空表示直连 api.github.com。
 *
 * 默认走已部署的 Cloudflare Worker（绑了自有域名，本机与国内都能直连）。
 * 不再区分开发/生产：workers.dev 在国内会被 DNS 污染，这个域名不会，
 * 统一走中转才能保证「账号登录」在两种环境下都可用。
 * 用户也可以在页面的「连接设置」里随时覆盖。
 */
export const DEFAULT_PROXY_BASE = 'https://natb-issue.wgdocs.ddns-ip.net'

/**
 * 后端服务器节点。下拉框只列这些，不允许手填——地址少打一个字就会静默连不上，
 * 而那种故障报出来只是「请求失败」，排查要花很久。
 * 目前只有官方这一个节点，将来加机器直接往这里追加即可。
 */
export const SERVER_NODES = [
  {
    value: DEFAULT_PROXY_BASE,
    label: '官方节点 · Cloudflare',
    note: '国内可直连，账号登录与 QQ 身份都走这里',
  },
]

/**
 * 连接方式。三选一，决定 api.github.com 的流量往哪走。
 *
 *   node   走 SERVER_NODES 里选中的节点（默认）
 *   custom 走用户自己填的加速服务（自己搭的 worker 之类）
 *   direct 直连 api.github.com，不需要任何中转
 *
 * 直连只对 GitHub 身份成立：QQ 邮箱登录、绑定、管理接口都依赖中转，
 * 那几条通道永远回落默认节点，与这里选什么无关。
 */
export const CONNECTION_MODES = [
  {
    value: 'node',
    label: '连接服务器节点',
    // tab 只有三格，长文案会把标签挤成两行；完整说法留在 title / note 里
    short: '服务器节点',
    note: '从下方节点列表里选一台，稳定优先',
  },
  {
    value: 'custom',
    label: '自定义 gh 加速服务',
    short: '自定义加速',
    note: '自己部署的 GitHub 加速地址，需兼容 /gh 前缀',
  },
  {
    value: 'direct',
    label: '直连 api.github.com',
    short: '直连',
    note: '',
  },
]

/** 仓库拥有者，恒定拥有管理员面板 */
export const OWNER_LOGINS = ['Mengmiya1027']

/** 额外管理员白名单（写作者）。留空则完全以 GitHub 的 collaborator 权限为准 */
export const EXTRA_ADMIN_LOGINS = []

/** localStorage 键名，统一前缀避免与站点其它模块冲突 */
export const STORAGE_KEYS = {
  token: 'natb:issue:token',
  user: 'natb:issue:user',
  proxy: 'natb:issue:proxy',
  connMode: 'natb:issue:connmode',
  /** 登录来源：'oauth' | 'pat'，个人中心据此区分「OAuth 授权」与「Token」 */
  authMethod: 'natb:issue:authmethod',
  /** 已被判定失效的凭据指纹：同一枚凭据只提醒一次，不再每次刷新都弹登录框 */
  authExpired: 'natb:issue:authexpired',
  /** OAuth 的续期令牌：access token 8 小时过期，靠它静默换新的 */
  refreshToken: 'natb:issue:refreshtoken',
  /** access token 的过期时刻（毫秒时间戳）：用来提前续期，不必等 401 */
  tokenExpiresAt: 'natb:issue:tokenexpires',
  /** 开发开关：'1' 时关闭自动续期，让过期原样暴露出来便于排查 */
  renewDisabled: 'natb:issue:norenew',
  theme: 'natb:issue:theme',
}
