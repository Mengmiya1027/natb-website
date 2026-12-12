import { ref } from 'vue'

/**
 * 音乐播放的全局状态。从 ZMdocs 的 utils/lyricStore.ts 移植而来：
 * 原文件是 TypeScript，本项目是纯 JS，去掉类型标注即可，逻辑一行未改。
 *
 * BGMusic 广播，LyricCard 订阅。
 */

// 当前播放曲目
export const currentSong = ref({})

// 播放进度（秒），由 BGMusic 在 timeupdate 广播
export const currentTime = ref(0)

// 播放状态
export const isPlaying = ref(false)

// 歌单里的 flink 形如 https://meting.liveling.top/api?server=tencent&type=url&id=XXXX
// 从中解析出 id 与 server；播放链接失效时也靠这两个值重新签发一条。
export function songIdServerFromFlink(flink) {
  const res = {}
  if (!flink) return res
  try {
    const u = new URL(flink)
    const id = u.searchParams.get('id')
    if (id) res.id = id
    const s = u.searchParams.get('server')
    if (s === 'netease' || s === 'tencent') res.server = s
  } catch {
    // flink 不是合法 URL 时静默忽略
  }
  return res
}
