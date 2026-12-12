<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted, watch } from 'vue'
// @ts-ignore
import BGMusicEd from './BGMusicEd.vue'
import { currentSong, currentTime as sharedTime, isPlaying, songIdServerFromFlink } from '@/utils/lyricStore'

// 音乐数据类型定义（移除 maincolor）
type Music = {
  title: string
  author: string
  tlink: string
  flink: string
}

// 播放模式类型定义
type PlayMode = 'list' | 'single' | 'random'

// 状态管理：播放列表和当前索引
const musicList = ref<Music[]>([])
const currentIndex = ref(0)
const showMusicEd = ref(false) // 控制BGMusicEd组件显示

// 状态管理：链接有效性
const isCoverValid = ref<boolean | null>(null)
const isAudioValid = ref<boolean | null>(null)

// 折叠状态管理
const isExpanded = ref(false)

// 音频控制状态
const audioRef = ref<HTMLAudioElement | null>(null)
// isPlaying 来自 lyricStore（共享给 LyricCard 做打断动画），不再本地声明
const currentTime = ref(0)
const duration = ref(0)
const progress = ref(0)
// 播放模式状态
const playMode = ref<PlayMode>('list')

// 用于跟踪是否需要监听用户交互
const needUserInteraction = ref(false)
// 用于标记是否是首次加载完成
const isFirstLoadCompleted = ref(false)

// 移动端控制按钮显示状态管理
const lastInteractionTime = ref(Date.now())
const areControlsVisible = ref(true)
// @ts-ignore
const interactionTimer = ref<NodeJS.Timeout | null>(null)
const MOBILE_INACTIVITY_TIMEOUT = 5000 // 5秒无交互隐藏按钮

// ============= 面板形态新增的状态 =============

/** 封面加载失败时退回音符占位 */
const coverBroken = ref(false)

/** 音频加载失败的提示文案，空串表示没有错误 */
const loadError = ref('')

/** 播放模式的中文标题 */
const modeLabel = computed(() => {
  if (playMode.value === 'single') return '单曲循环'
  if (playMode.value === 'random') return '随机播放'
  return '列表循环'
})

/**
 * 打开歌单编辑器。
 * 编辑器是全屏弹窗，和面板那个细长条不是一回事，所以打开前先通知宿主收起面板，
 * 否则弹窗盖在展开的面板上，看着像两层东西叠在一起。
 */
const props = defineProps({
  /** 宿主提供的收起回调，可选：不传就只在原地打开编辑器 */
  onBeforeOpenEditor: { type: Function, default: null }
})

function openEditor() {
  /* 收起面板和打开编辑器同时进行：面板在底下收、弹窗在上面起，互不等待 */
  props.onBeforeOpenEditor?.()
  showMusicEd.value = true
}

// ============= 从 localStorage 读取播放列表 =============
const STORAGE_KEY = 'music-list'

// 添加一个标志，防止重复展开
let hasExpandedOnEntrance = false
let entranceHandler: (() => void) | null = null

// 刷新列表（从 localStorage 读取）
// 原同步函数 → 改为 async
const refreshMusicList = async () => {
  try {
    const stored = localStorage.getItem(STORAGE_KEY)
    if (stored !== null) {
      const parsed = JSON.parse(stored)
      if (Array.isArray(parsed)) {
        musicList.value = parsed
        if (currentIndex.value >= musicList.value.length) {
          currentIndex.value = 0
        }
        if (musicList.value.length > 0) {
          loadMusic(currentIndex.value)
        }
        return
      }
    }
    // ----- 无数据或空数组 → 加载默认数据 -----
    let defaultData = null
    try {
      const response = await fetch('/data/default-music.json')
      if (response.ok) {
        defaultData = await response.json()
        if (Array.isArray(defaultData) && defaultData.length > 0) {
          localStorage.setItem(STORAGE_KEY, JSON.stringify(defaultData))
          musicList.value = defaultData
          currentIndex.value = 0
          loadMusic(0)
          // 尝试自动播放（浏览器可能阻止，但会进入交互等待）
          tryAutoPlay()
          return
        }
      }
    } catch (fetchErr) {
      console.warn('加载默认音乐失败:', fetchErr)
    }
    // 默认数据也失败 → 清空
    musicList.value = []
    currentIndex.value = 0
    if (audioRef.value) {
      audioRef.value.src = ''
      audioRef.value.load()
    }
    isAudioValid.value = null
    isCoverValid.value = null
  } catch (e) {
    console.error('读取 localStorage 失败:', e)
    musicList.value = []
  }
}

// 保存列表到 localStorage（供子组件调用，但子组件自己操作后通知父组件刷新即可，此方法供内部使用）

// 初始化加载数据
onMounted(async () => {
  const audio = new Audio()
  audio.preload = 'auto'
  audioRef.value = audio
  setupAudioEvents(audio)

  // 读取本地播放列表
  await refreshMusicList()

  // 监听窗口大小变化
  const handleResize = () => {
    const isMobile = window.innerWidth <= 768;
    if (isMobile) {
      isExpanded.value = false;
      // 移动端保持原有逻辑，不额外干预
    } else {
      // 宽屏：强制显示控制按钮
      areControlsVisible.value = true;
      // 清除可能遗留的隐藏定时器
      if (interactionTimer.value) {
        clearTimeout(interactionTimer.value);
        interactionTimer.value = null;
      }
    }
  };

  window.addEventListener('resize', handleResize)
  handleResize()  // 此时移动端会被折叠

  // 启动交互检查计时器
  startInteractionTimer()

  // 尝试自动播放（如果有歌曲且未播放）
  if (musicList.value.length > 0 && !isPlaying.value) {
    setTimeout(tryAutoPlay, 1000)
  }

  // ---------- 新增：展开控制 ----------
  // 检查是否已经加载完成（类已存在）
  if (document.documentElement.classList.contains('entrance-done')) {
    // 如果已经完成，直接展开（但通常不会，因为 onMounted 比 dismiss 早）
    expandPlayer()
  } else {
    // 否则监听 entrance-done 事件
    entranceHandler = () => {
      expandPlayer()
      window.removeEventListener('entrance-done', entranceHandler!)
    }
    window.addEventListener('entrance-done', entranceHandler)
  }
})

const expandPlayer = () => {
  if (hasExpandedOnEntrance) return
  hasExpandedOnEntrance = true

  // 延迟展开，等待加载动画淡出（约 600ms）
  setTimeout(() => {
    isExpanded.value = true
    areControlsVisible.value = true
    if (interactionTimer.value) {
      clearTimeout(interactionTimer.value)
      interactionTimer.value = null
    }
  }, 300) // 可调整为 500~800，视觉上平滑
}

// 跟踪用户交互
const trackInteraction = () => {
  if (window.innerWidth > 768 || isExpanded.value) return
  lastInteractionTime.value = Date.now()
  areControlsVisible.value = true
  if (interactionTimer.value) {
    clearTimeout(interactionTimer.value)
  }
  startInteractionTimer()
}

// 启动交互检查计时器
const startInteractionTimer = () => {
  if (window.innerWidth > 768) return
  interactionTimer.value = setTimeout(() => {
    const now = Date.now()
    if (now - lastInteractionTime.value >= MOBILE_INACTIVITY_TIMEOUT && !isExpanded.value) {
      areControlsVisible.value = false
    }
  }, MOBILE_INACTIVITY_TIMEOUT)
}

// 尝试自动播放函数
const tryAutoPlay = async () => {
  if (!audioRef.value || isPlaying.value) return
  try {
    await audioRef.value.play()
    isPlaying.value = true
    stopListeningUserInteraction()
  } catch (error) {
    console.log('自动播放失败，等待用户交互:', error)
    isPlaying.value = false
    startListeningUserInteraction()
  }
}

// 开始监听用户交互
const startListeningUserInteraction = () => {
  if (needUserInteraction.value) return
  needUserInteraction.value = true
  document.addEventListener('click', handleUserInteraction)
  document.addEventListener('touchstart', handleUserInteraction)
  document.addEventListener('keydown', handleUserInteraction)
}

// 停止监听用户交互
const stopListeningUserInteraction = () => {
  if (!needUserInteraction.value) return
  needUserInteraction.value = false
  document.removeEventListener('click', handleUserInteraction)
  document.removeEventListener('touchstart', handleUserInteraction)
  document.removeEventListener('keydown', handleUserInteraction)
}

// 处理用户交互，再次尝试播放
const handleUserInteraction = (e: Event) => {
  trackInteraction()
  if (!isPlaying.value) {
    console.log(`用户通过${e.type}交互触发播放尝试`)
    tryAutoPlay()
  }
}

// 组件卸载时清理事件监听
onUnmounted(() => {
  // 移除 entrance-done 监听
  if (entranceHandler) {
    window.removeEventListener('entrance-done', entranceHandler)
    entranceHandler = null
  }

  // 原有清理逻辑
  stopListeningUserInteraction()
  if (interactionTimer.value) {
    clearTimeout(interactionTimer.value)
  }
  if (audioRef.value) {
    audioRef.value.src = ''
    audioRef.value.load()
  }
})

/* ── 链接兜底：失效就现场重新签发 ──
 * localStorage 里的 flink 可能是别处签发的临时地址（腾讯的 vkey 直链几个小时就过期），
 * 过期后只剩 403/404，那条地址本身救不回来。但曲目只要还记着 id 和服务商，
 * 就能用 liveling 现换一条 —— 它每次请求时现签 vkey，所以本身不会过期。
 * 已经指向 liveling 的也照样往下退一档：exhigh 可能 404，而 standard 能出。 */
const LIVELING_END = 'https://meting.liveling.top/api'
const QUALITY_CHAIN = ['lossless', 'exhigh', 'higher', 'standard']
const resignCursor = new Map<string, number>()

/* 只给长得像正式 id 的兜底：腾讯 mid（14 位）、网易数字、酷狗 32 位 hash。
 * 前端自己拼的时间戳 id 拿去请求只会白跑四趟，不如直接认输。 */
function signableId(id?: string) {
  if (!id) return ''
  if (/^[0-9A-Za-z]{14}$/.test(id)) return id
  if (/^\d{1,10}$/.test(id)) return id
  if (/^[0-9a-fA-F]{32}$/.test(id)) return id
  return ''
}

function guessServer(id: string) {
  if (/^[0-9a-fA-F]{32}$/.test(id)) return 'kugou'
  if (/^\d+$/.test(id)) return 'netease'
  return 'tencent'
}

function resignKey(item) {
  const fromFlink = songIdServerFromFlink(item?.flink)
  const id = signableId(fromFlink.id) || signableId(item?.mid) || signableId(item?.id)
  if (!id) return ''
  const server = item?.server || fromFlink.server || guessServer(id)
  return server + ':' + id
}

/* 下一条可尝试的地址；空串表示这条曲目已经没得试了 */
function nextResignedSrc(item) {
  const key = resignKey(item)
  if (!key) return ''
  const cursor = resignCursor.get(key) || 0
  if (cursor >= QUALITY_CHAIN.length) return ''
  resignCursor.set(key, cursor + 1)
  const [server, id] = key.split(':')
  return LIVELING_END + '?server=' + server + '&type=url&id=' + id + '&quality=' + QUALITY_CHAIN[cursor]
}

/* 播放失败时调用：换一条接着放，并把新地址写回列表和 localStorage，
 * 下次打开不用再等它报一次错 */
function resignAndRetry() {
  const item = musicList.value[currentIndex.value]
  const src = nextResignedSrc(item)
  if (!src || !audioRef.value) return false
  item.flink = src
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(musicList.value)) } catch (e) { /* 存不下就算了，内存里已经换了 */ }
  audioRef.value.src = src
  audioRef.value.load()
  if (isPlaying.value) audioRef.value.play().catch(() => {})
  return true
}

// 设置音频事件监听
const setupAudioEvents = (audio: HTMLAudioElement) => {
  audio.addEventListener('loadedmetadata', () => {
    isAudioValid.value = true
    loadError.value = ''
    /* 播成功就清掉重试游标：真过期时还能从头再退一遍音质 */
    resignCursor.delete(resignKey(musicList.value[currentIndex.value]))
    duration.value = audio.duration
    if (!isFirstLoadCompleted.value) {
      currentTime.value = 0
      progress.value = 0
      isFirstLoadCompleted.value = true
    }
    if (isPlaying.value) {
      audio.play().catch(() => { /* 忽略自动播放失败 */ })
    }
  })

  audio.addEventListener('error', () => {
    isAudioValid.value = false
    /* 链接过期是最常见的失败原因，先重签再下结论 */
    if (resignAndRetry()) return
    loadError.value = '这首歌的链接失效了，自动重签也没拿到可用地址'
  })

  audio.addEventListener('timeupdate', () => {
    /* 拖动期间进度由手指决定，播放位置还在原地，别把滑块拽回去 */
    if (scrubbing.value) return
    currentTime.value = audio.currentTime
    sharedTime.value = audio.currentTime
    progress.value = (audio.currentTime / audio.duration) * 100
  })

  audio.addEventListener('ended', () => {
    if (playMode.value === 'single') {
      // 单曲循环：重置时间并重播
      audio.currentTime = 0
      audio.play()
          .then(() => { isPlaying.value = true })
          .catch(() => { isPlaying.value = false })
    } else {
      // 其他模式：自动切换到下一首并播放
      nextTrack()
      // nextTrack 内部会根据 isPlaying 状态决定是否播放，由于 ended 时 isPlaying 为 true，会自动播放
    }
  })
}

// 加载指定索引的音乐
const loadMusic = (index: number) => {
  if (!audioRef.value || index < 0 || index >= musicList.value.length) return
  const music = musicList.value[index]
  // 广播当前曲目给 LyricCard（从 flink 派生 id/server）
  const { id, server } = songIdServerFromFlink(music.flink)
  currentSong.value = { id, server, title: music.title, author: music.author, cover: music.tlink }
  currentIndex.value = index

  // 重置状态
  currentTime.value = 0
  progress.value = 0
  loadError.value = ''

  // 检查封面图片
  const coverImg = new Image()
  coverImg.src = music.tlink
  coverImg.onload = () => { isCoverValid.value = true }
  coverImg.onerror = () => { isCoverValid.value = false }

  // 加载音频
  audioRef.value.src = music.flink
  audioRef.value.load()

  if (isPlaying.value) {
    audioRef.value.play().catch(() => {})
  }
}

// 切换折叠状态
function toggleExpand() {
  isExpanded.value = !isExpanded.value
  trackInteraction()
}

// 音频控制方法
const togglePlay = () => {
  if (!audioRef.value) return
  if (isPlaying.value) {
    audioRef.value.pause()
  } else {
    audioRef.value.play()
  }
  isPlaying.value = !isPlaying.value
  if (isPlaying.value) {
    stopListeningUserInteraction()
  }
  trackInteraction()
}

/* 进度条拖动：按下就接管指针，移动期间只改视觉，松手才真正 seek。
 * 边拖边 seek 会让音频每帧重新发起 Range 请求，听起来一顿一顿的；
 * 而且 timeupdate 会在拖动中途把进度拉回播放位置，滑块会跳。 */
const scrubbing = ref(false)
let scrubRect: DOMRect | null = null

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v)

/* 由横坐标换算成「比例 + 时间」，拖动全程共用同一个 rect */
function scrubAt(clientX: number) {
  const audio = audioRef.value
  if (!audio || !audio.duration || !scrubRect) return null
  const pos = clamp01((clientX - scrubRect.left) / scrubRect.width)
  return { pos, time: pos * audio.duration }
}

function previewProgress(clientX: number) {
  const hit = scrubAt(clientX)
  if (!hit) return
  progress.value = hit.pos * 100
  currentTime.value = hit.time
}

const onProgressDown = (e: PointerEvent) => {
  const audio = audioRef.value
  if (!audio || !audio.duration) return
  const el = e.currentTarget as HTMLDivElement
  scrubRect = el.getBoundingClientRect()
  scrubbing.value = true
  /* 捕获指针：手指/鼠标划出这条 4px 的细条也照样收得到 move 和 up */
  el.setPointerCapture?.(e.pointerId)
  previewProgress(e.clientX)
  trackInteraction()
}

const onProgressMove = (e: PointerEvent) => {
  if (scrubbing.value) previewProgress(e.clientX)
}

const onProgressUp = (e: PointerEvent) => {
  if (!scrubbing.value) return
  const hit = scrubAt(e.clientX)
  scrubbing.value = false
  const el = e.currentTarget as HTMLDivElement
  el.releasePointerCapture?.(e.pointerId)
  scrubRect = null
  const audio = audioRef.value
  if (hit && audio) {
    audio.currentTime = hit.time
    currentTime.value = hit.time
    sharedTime.value = hit.time
    progress.value = hit.pos * 100
  }
  trackInteraction()
}

// 格式化时间
const formatTime = (time: number) => {
  const minutes = Math.floor(time / 60)
  const seconds = Math.floor(time % 60)
  return `${minutes.toString().padStart(2, '0')}:${seconds.toString().padStart(2, '0')}`
}

// 切换播放模式
const togglePlayMode = () => {
  switch (playMode.value) {
    case 'list': playMode.value = 'single'; break
    case 'single': playMode.value = 'random'; break
    case 'random': playMode.value = 'list'; break
  }
  trackInteraction()
}

// 上一首
const prevTrack = () => {
  if (musicList.value.length === 0) return
  let newIndex = currentIndex.value
  // 在 prevTrack 函数内
  switch (playMode.value) {
    case 'single':
    case 'list':
      newIndex = currentIndex.value === 0 ? musicList.value.length - 1 : currentIndex.value - 1
      break
    case 'random':
      if (musicList.value.length > 1) {
        do {
          newIndex = Math.floor(Math.random() * musicList.value.length)
        } while (newIndex === currentIndex.value)
      }
      break
  }
  loadMusic(newIndex)
  if (isPlaying.value) {
    setTimeout(() => {
      audioRef.value?.play()
    }, 100)
  }
  trackInteraction()
}

// 下一首
const nextTrack = () => {
  if (musicList.value.length === 0) return
  let newIndex = currentIndex.value
  // 在 nextTrack 函数内
  switch (playMode.value) {
    case 'single':
    case 'list':
      newIndex = currentIndex.value === musicList.value.length - 1 ? 0 : currentIndex.value + 1
      break
    case 'random':
      if (musicList.value.length > 1) {
        do {
          newIndex = Math.floor(Math.random() * musicList.value.length)
        } while (newIndex === currentIndex.value)
      }
      break
  }
  loadMusic(newIndex)
  if (isPlaying.value) {
    setTimeout(() => {
      audioRef.value?.play()
    }, 100)
  }
  trackInteraction()
}

// 子组件切换音频（通过 switch-index 事件）
const handleSwitchAudio = (newIndex: number) => {
  if (newIndex === currentIndex.value && musicList.value.length > 0) {
    // 同一首歌：仅恢复播放，不重新加载
    isPlaying.value = true
    setTimeout(() => {
      audioRef.value?.play()
    }, 100)
  } else {
    // 切歌：加载新歌并播放
    currentIndex.value = newIndex
    loadMusic(newIndex)
    isPlaying.value = true
    setTimeout(() => {
      audioRef.value?.play()
    }, 100)
  }
  trackInteraction()
}

// 只读取列表，不加载音频
const loadListOnly = () => {
  try {
    const stored = localStorage.getItem(STORAGE_KEY)
    if (stored) {
      const parsed = JSON.parse(stored)
      if (Array.isArray(parsed) && parsed.length > 0) {
        musicList.value = parsed
        if (currentIndex.value >= musicList.value.length) {
          currentIndex.value = musicList.value.length - 1
        }
        return
      }
    }
    musicList.value = []
    currentIndex.value = 0
  } catch (e) {
    console.error('读取 localStorage 失败:', e)
    musicList.value = []
    currentIndex.value = 0
  }
}

// 监听折叠状态变化
watch(isExpanded, (newVal) => {
  if (!newVal && window.innerWidth <= 768) {
    trackInteraction()
  } else if (newVal && window.innerWidth <= 768) {
    areControlsVisible.value = true
  }
})

// ============= 监听子组件的列表变化事件 =============
const handleListChanged = () => {
  // 记录旧列表长度（用于检测 0→1 场景）
  const oldLength = musicList.value.length
  // 记录当前正在播放的歌曲标识（用于判断当前歌是否被删除）
  const currentMusic = musicList.value[currentIndex.value]
  const currentId = currentMusic ? `${currentMusic.title}|||${currentMusic.author}` : null

  // 从 localStorage 刷新列表数据（只更新 musicList，不加载音频）
  loadListOnly()

  // ========== 场景一：从 0 首变为 1 首 ==========
  if (oldLength === 0 && musicList.value.length === 1) {
    // 设置为第一首（索引 0）
    currentIndex.value = 0
    // 加载音频（异步）
    loadMusic(0)
    // 标记为播放状态（等待播放成功）
    isPlaying.value = true
    // 延迟播放，确保音频元素就绪
    setTimeout(() => {
      audioRef.value?.play().catch(() => {
        // 播放失败时回退为暂停状态（图标变为播放按钮）
        isPlaying.value = false
      })
    }, 100)
    return   // 处理完毕，直接返回
  }

  // ========== 场景二：列表变空 ==========
  if (musicList.value.length === 0) {
    if (audioRef.value) {
      audioRef.value.pause()
      audioRef.value.src = ''
      audioRef.value.load()
    }
    isPlaying.value = false
    isAudioValid.value = null
    isCoverValid.value = null
    return
  }

  // ========== 场景三：列表非空，检查当前歌曲是否还在 ==========
  if (currentId) {
    const foundIndex = musicList.value.findIndex(
        item => `${item.title}|||${item.author}` === currentId
    )
    if (foundIndex !== -1) {
      // 当前歌曲还在，只更新索引，不重新加载（避免闪断）
      currentIndex.value = foundIndex
      return
    }
  }

  // ========== 场景四：当前歌曲被删除，加载新索引的歌曲 ==========
  // loadListOnly 已保证 currentIndex 不越界
  loadMusic(currentIndex.value)
  if (isPlaying.value) {
    setTimeout(() => {
      audioRef.value?.play()
    }, 100)
  }
}
</script>

<template>
  <!--
    面板播放器。布局对齐参考图：封面 + 曲目信息在上，进度条一行，
    控制按钮一行。背景是封面自身的高斯模糊，做出「跟着封面变色」的观感。

    折叠/展开仍交给宿主面板管，组件只负责内容。
  -->
  <div class="np" :class="{ 'np--empty': musicList.length === 0 }">
    <!-- 背景：当前封面放大 + 模糊，不可点，纯装饰 -->
    <div
      v-if="!coverBroken && musicList[currentIndex]?.tlink"
      class="np-bg"
      :style="{ backgroundImage: `url(${musicList[currentIndex].tlink})` }"
      aria-hidden="true"
    />

    <div v-if="musicList.length === 0" class="np-empty">
      <span class="np-empty__text">还没有歌单</span>
      <button class="np-btn np-btn--ghost" @click="openEditor">管理歌单</button>
    </div>

    <template v-else>
      <!-- 上半：封面 + 曲目 -->
      <div class="np-head">
        <button class="np-cover" @click="togglePlay" :aria-label="isPlaying ? '暂停' : '播放'">
          <img
            v-if="!coverBroken"
            :src="musicList[currentIndex]?.tlink"
            alt=""
            draggable="false"
            referrerpolicy="no-referrer"
            @error="coverBroken = true"
          />
          <span v-else class="np-cover__fallback">♪</span>
        </button>

        <div class="np-meta">
          <div class="np-title" :title="musicList[currentIndex]?.title">
            {{ musicList[currentIndex]?.title || '未命名' }}
          </div>
          <div class="np-author">{{ musicList[currentIndex]?.author || '未知作者' }}</div>

          <!-- 进度：时间在两端，条在中间。挂在作者下方、封面右侧那一列里 -->
          <div class="np-progress-row">
            <span class="np-time">{{ formatTime(currentTime) }}</span>
            <div
              class="np-progress"
              @pointerdown="onProgressDown"
              @pointermove="onProgressMove"
              @pointerup="onProgressUp"
              @pointercancel="onProgressUp"
            >
              <div class="np-progress__track">
                <div class="np-progress__fill" :style="{ width: progress + '%' }" />
              </div>
            </div>
            <span class="np-time np-time--right">{{ formatTime(duration) }}</span>
          </div>
        </div>
      </div>

      <!-- 控制行：模式 / 上一首 / 播放 / 下一首 / 歌单 -->
      <div class="np-controls">
        <button class="np-btn" @click="togglePlayMode" :title="modeLabel" :aria-label="modeLabel">
          <svg v-if="playMode === 'list'" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4">
            <path d="M17 2l4 4-4 4M3 11V9a4 4 0 014-4h14M7 22l-4-4 4-4M21 13v2a4 4 0 01-4 4H3" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
          <svg v-else-if="playMode === 'single'" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4">
            <path d="M17 2l4 4-4 4M3 11V9a4 4 0 014-4h14" stroke-linecap="round" stroke-linejoin="round" />
            <text x="12" y="18" font-size="10" font-weight="700" text-anchor="middle" fill="currentColor" stroke="none">1</text>
          </svg>
          <svg v-else width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4">
            <path d="M16 3h5v5M4 20L21 3M21 16v5h-5M15 15l6 6M4 4l5 5" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
        </button>

        <button class="np-btn" @click="prevTrack" aria-label="上一首">
          <svg width="26" height="26" viewBox="0 0 24 24" fill="currentColor">
            <path d="M6 5h2.6v14H6zM20 5.6v12.8a.9.9 0 0 1-1.38.77L9.4 12.77a.9.9 0 0 1 0-1.54l9.22-6.4A.9.9 0 0 1 20 5.6z" />
          </svg>
        </button>

        <button class="np-btn np-btn--main" @click="togglePlay" :aria-label="isPlaying ? '暂停' : '播放'">
          <svg v-if="isPlaying" width="26" height="26" viewBox="0 0 24 24" fill="currentColor">
            <rect x="7" y="5" width="3.6" height="14" rx="1.4" />
            <rect x="13.4" y="5" width="3.6" height="14" rx="1.4" />
          </svg>
          <svg v-else width="26" height="26" viewBox="0 0 24 24" fill="currentColor">
            <path d="M8 5.2v13.6a.9.9 0 0 0 1.38.77l11-6.8a.9.9 0 0 0 0-1.54l-11-6.8A.9.9 0 0 0 8 5.2z" />
          </svg>
        </button>

        <button class="np-btn" @click="nextTrack" aria-label="下一首">
          <svg width="26" height="26" viewBox="0 0 24 24" fill="currentColor">
            <path d="M15.4 5H18v14h-2.6zM4 5.6v12.8a.9.9 0 0 0 1.38.77l9.22-6.4a.9.9 0 0 0 0-1.54l-9.22-6.4A.9.9 0 0 0 4 5.6z" />
          </svg>
        </button>

        <button class="np-btn" @click="openEditor" aria-label="管理歌单" title="管理歌单">
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round">
            <path d="M4 6h16M4 12h16M4 18h16" />
          </svg>
        </button>
      </div>

        <div v-if="loadError" class="np-error">{{ loadError }}</div>
    </template>
  </div>

  <!-- 编辑器整体放在 .np 之外：它内部用 Teleport 渲染到 body，
  关闭后会留下空的锚点节点，留在 .np 里会被 flex 的 gap 算成一项，
  表现为面板底部凭空多出一段间距。 -->
  <BGMusicEd
  v-if="showMusicEd"
  :current-index="currentIndex"
  @close="showMusicEd = false"
  @switch-index="handleSwitchAudio"
  @list-changed="handleListChanged"
  />

</template>
<style scoped>
/* ────────────────────────────────────────────────────────────────
 * 面板播放器
 *
 * 结构：封面 + 曲目 / 进度行 / 控制行，纵向三段。
 * 背景取当前封面的模糊放大图，所以每一首歌的气色都不一样。
 * 尺寸按灵动岛面板的内容宽度（约 344px）设计，不写死像素宽度。
 *
 * 配色取宿主的 --pn-* 变量，深色下自动跟随。
 * ──────────────────────────────────────────────────────────────── */

.np {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 10px;
  width: 100%;
  box-sizing: border-box;
  isolation: isolate;
  color: var(--pn-strong, #f4f4f5);
  font-size: 12px;
  line-height: 1.3;
}

.np--empty {
  align-items: center;
  padding: 6px 0;
}

/* ── 背景：封面模糊铺底 ──
 * 用 filter: blur 的静态底图，不用 backdrop-filter：
 * 它只需要栅格化一次，不随内容重绘反复采样。 */
.np-bg {
  position: absolute;
  inset: -20px;
  z-index: -1;
  border-radius: 22px;
  background-size: cover;
  background-position: center;
  /* B1：静态底图的模糊半径上限是 12px，超过后收益递减而成本按平方涨 */
  filter: blur(12px) saturate(1.5) brightness(0.62);
  transform: scale(1.12);
  opacity: 0.9;
  pointer-events: none;
}

/* ── 上半：封面 + 曲目 ── */
.np-head {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
}

.np-cover {
  position: relative;
  flex: none;
  width: 68px;
  height: 68px;
  padding: 0;
  border: 0;
  border-radius: 16px;
  overflow: hidden;
  background: rgba(255, 255, 255, 0.1);
  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.35);
  cursor: pointer;
}

.np-cover img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.np-cover__fallback {
  display: grid;
  place-items: center;
  width: 100%;
  height: 100%;
  color: rgba(255, 255, 255, 0.5);
  font-size: 26px;
}

.np-cover:hover {
  filter: brightness(1.08);
}

.np-meta {
  min-width: 0;
  flex: 1;
}

.np-title {
  font-size: 18px;
  font-weight: 700;
  letter-spacing: -0.015em;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.np-author {
  margin-top: 4px;
  color: var(--pn-text, rgba(244, 244, 245, 0.72));
  font-size: 14px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* ── 进度行 ── */
.np-progress-row {
  display: flex;
  align-items: center;
  gap: 9px;
  /* 挂在作者下方，贴太紧会和作者连成一行 */
  margin-top: 7px;
}

.np-time {
  flex: none;
  color: rgba(244, 244, 245, 0.62);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}

.np-progress {
  flex: 1;
  padding: 6px 0;
  cursor: pointer;
  /* 命中区比视觉条高，细条也好点 */
  /* 触摸设备上按住拖动时不要触发页面滚动 */
  touch-action: none;
  user-select: none;
}


.np-progress__track {
  position: relative;
  height: 4px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.22);
  overflow: hidden;
}

.np-progress__fill {
  height: 100%;
  border-radius: inherit;
  background: #fff;
}

/* ── 控制行 ── */
.np-controls {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 2px;
}

.np-btn {
  display: grid;
  place-items: center;
  width: 34px;
  height: 34px;
  padding: 0;
  border: 0;
  border-radius: 10px;
  background: transparent;
  color: rgba(244, 244, 245, 0.78);
  cursor: pointer;
  transition:
    background-color 140ms ease,
    color 140ms ease,
    transform 120ms ease;
}

.np-btn:hover {
  background: rgba(255, 255, 255, 0.12);
  color: #fff;
}

.np-btn:active {
  transform: scale(0.94);
}

.np-btn:focus-visible {
  outline: 2px solid #fff;
  outline-offset: 1px;
}

/* 播放键不做成实心圆：参考图里它和其他键同色，只靠尺寸和图标区分 */
.np-btn--main {
  width: 44px;
  height: 44px;
  color: #fff;
}

.np-btn--ghost {
  width: auto;
  height: auto;
  padding: 5px 12px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.12);
  font-size: 11px;
}

.np-error {
  color: #ffb4b4;
  font-size: 11px;
}

.np-empty__text {
  color: var(--pn-text, rgba(244, 244, 245, 0.66));
}

@media (prefers-reduced-motion: reduce) {
  .np-btn {
    transition: none;
  }
}
</style>