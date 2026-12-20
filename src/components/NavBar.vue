<script setup>
/**
 * 站内顶栏。外壳只负责三件事 —— 定位、入场翻入、点击穿透交给胶囊自己；
 * 胶囊本体、hover 弹簧、选中墨点、窄屏折叠面板全部来自 vue-bits 的 PillNav
 * （React Bits 版 Pill Nav 的 Vue 移植，见 ./vue-bits/PillNav.vue）。
 *
 * 顶栏不直接碰宿主的 activeId：条目点击只广播 natb:tab，由 App.vue 校验后落表。
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useAnimationStore } from '@/stores/animation'
import PillNav from './vue-bits/PillNav.vue'
import NavTrailingIsland from './NavTrailingIsland.vue'
import BGMusic from './bgmusic/BGMusic.vue'
import { currentSong } from '@/utils/lyricStore'

const props = defineProps({
  /** 当前站内页，用来给对应条目点亮墨点 */
  activeId: { type: String, default: 'home' }
})

const DOWNLOAD_URL = 'https://qm.qq.com/q/Cb2vLZtsZ4'

/* 顶栏占位收缩进度 0~1：重心补偿量按它逐帧跟着走，
 * 不用布尔开关，否则补偿会在展开/收起的瞬间抢跑。 */
const trailingCollapse = ref(0)

// 跟随 base，子路径部署也能取到 public 下的图标
const brandIcon = import.meta.env.BASE_URL + 'natb-icon.png'

/* 收起态那颗圆显示当前歌曲的封面，没在放歌时退回站点图标 */
const trailingIcon = computed(() => currentSong.value?.cover || brandIcon)

const store = useAnimationStore()
const route = useRoute()

/* 当前是否在首页壳（仅 / 有左侧 dock）：顶栏在首页要等花海引擎加载完成、
 * 与首页内容一起入场；不在 /（如 /issue）时不等花海，挂载后直接翻入。 */
const onHomeRoute = computed(() => route.name === 'home')

/* 首帧先按隐藏渲染，挂载后再置位：这样无论是 /issue 的直接进入还是
 * 首页的等待信号，都走一次真正的 false → true，翻入过渡才会播放。 */
const mounted = ref(false)
let mountRaf = 0
let mountRaf2 = 0
onMounted(() => {
  /* 双 rAF：先让浏览器把首帧的隐藏态画出来，再切到显示，翻入过渡才会真正播放 */
  mountRaf = requestAnimationFrame(() => {
    mountRaf2 = requestAnimationFrame(() => {
      mounted.value = true
    })
  })
})

const shown = computed(() => {
  if (!mounted.value) return false
  return onHomeRoute.value ? store.homeEntered : true
})

/* 入场那一下是 3D 翻转（translateY + rotateX + 父级 perspective）。翻完之后还留着
 * 恒等的 transform，会让整个顶栏一直待在 3D 渲染上下文里，多付一层合成开销。
 * 这里在动画结束后落一个 is-settled，把 perspective 和 transform 一起撤掉。 */
const settled = ref(false)
let settleTimer = 0
watch(
  shown,
  (visible) => {
    window.clearTimeout(settleTimer)
    if (!visible) {
      settled.value = false
      return
    }
    settleTimer = window.setTimeout(() => {
      settled.value = true
    }, 1400)
  },
  { immediate: true },
)
onBeforeUnmount(() => {
  window.clearTimeout(settleTimer)
  cancelAnimationFrame(mountRaf)
  cancelAnimationFrame(mountRaf2)
})

const router = useRouter()

/* Issue 是独立路由页（/issue），其余仍是首页壳里的 dock 切换 */
const onIssueRoute = computed(() => route.path.startsWith('/issue'))

/*
 * tab     首页壳里的 dock 页
 * route   独立路由页
 * 都没有  占位项：点了不跳也不动（下载页与关于页尚未制作）
 */
const items = [
  { label: '介绍', href: '#home', tab: 'home' },
  { label: '下载' },
  { label: '问题反馈', href: '/issue', route: true },
  { label: '关于' }
]

const activeHref = computed(() => (onIssueRoute.value ? '/issue' : '#' + props.activeId))

function goTab(id) {
  window.dispatchEvent(new CustomEvent('natb:tab', { detail: id }))
}

/**
 * 三种去处：
 *   route —— 独立路由页（/issue）
 *   tab   —— 首页壳里的 dock 页，走 natb:tab 广播
 *   其它  —— 外链，交给浏览器自己开
 *
 * 注意：在 Issue 页时 HomeShell 并没有挂载，此时广播出去的 natb:tab 没人听，
 * 所以要先回到 `/`，等壳挂载后再切 tab。
 */
function onItemClick(item, index, event) {
  if (item.route) {
    event.preventDefault()
    router.push(item.href)
    return
  }
  if (!item.tab) {
    // 占位项：吞掉点击，什么都不做
    event.preventDefault()
    return
  }
  event.preventDefault()
  if (onIssueRoute.value) {
    router.push('/').then(() => {
      window.setTimeout(() => goTab(item.tab), 80)
    })
    return
  }
  goTab(item.tab)
}

/** 品牌圆和条目同源：点它回首页 */
function onLogoClick(event) {
  if (!event.target.closest?.('.pill-nav__logo-link')) return
  event.preventDefault()
  if (onIssueRoute.value) router.push('/')
  else goTab('home')
}
</script>

<template>
  <header
    class="navbar"
    :class="{ 'is-shown': shown, 'is-settled': settled }"
    :aria-hidden="shown ? undefined : 'true'"
    :inert="!shown"
    @click.capture="onLogoClick"
  >
    <div class="dock" :style="{ '--trailing-shift': `${trailingCollapse * 4}px` }">
      <PillNav
        :logo="brandIcon"
        logo-alt="NATB"
        logo-text="NATB"
        logo-href="#home"
        :items="items"
        :active-href="activeHref"
        bar-color="rgba(12, 12, 14, 0.92)"
        :intro="false"
        collapse="auto"
        aria-label="主导航"
        @item-click="onItemClick"
      >
        <template #trailing>
          <!-- 右端灵动岛：点开由 NavTrailingIsland 接管，形变算法来自 FlClash 的弹出菜单 -->
          <NavTrailingIsland label="快捷面板" :icon="trailingIcon" @collapse="trailingCollapse = $event">
            <!-- 打开歌单编辑器前先把面板收起来：编辑器是全屏弹窗 -->
            <template #default="{ close }">
              <BGMusic :on-before-open-editor="close" />
            </template>
          </NavTrailingIsland>
        </template>
      </PillNav>
    </div>
  </header>
</template>

<style scoped>
/* 外层只负责定位，点击穿透交给胶囊自己 */
.navbar {
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  z-index: 100;
  display: flex;
  justify-content: center;
  padding: calc(12px + env(safe-area-inset-top)) 12px 0;
  pointer-events: none;
  /* 透视得挂在父级，才能照到 dock 的 3D 旋转 */
  perspective: 900px;
  perspective-origin: center top;
  opacity: 0;
  transition: opacity 600ms ease;
}

.navbar.is-shown {
  opacity: 1;
}

/* 这一层只剩翻入动画：胶囊的底色/描边/投影由 PillNav 自己画。
 * 宽度得给足 —— PillNav 的 collapse="auto" 按父容器可用宽度决定要不要收起条目，
 * 父容器若是 shrink-to-fit，它量到的可用宽度就永远不够。 */
.dock {
  display: flex;
  justify-content: center;
  width: 100%;
  /* 这一层必须铺满整宽（PillNav 的 collapse="auto" 要量父容器可用宽度），
   * 但绝不能吃点击：否则它会把整条顶栏高度内的所有内容都盖住。
   * 只有真正的胶囊（.pill-nav）恢复可点。 */
  pointer-events: none;
  max-width: 100%;
  transform-origin: center top;
  transform: translateY(-160%) rotateX(-180deg);
  transition: transform 1.2s ease;
}

.navbar.is-shown .dock {
  transform: translateY(0) rotateX(0);
}

/* 翻入结束：撤掉 3D 上下文，子层合成更省 */
.navbar.is-settled {
  perspective: none;
}

.navbar.is-settled .dock {
  transform: none;
  will-change: auto;
}

/* 胶囊本体恢复可点 */
.dock :deep(.pill-nav) {
  pointer-events: auto;
}

/* 灵动岛展开时，右端占位收到 0，但父级 flex 的 gap 仍占着一份空隙，
 * 而左端 logo 紧贴内边距 —— 内容重心因此左移 4px（实测左空隙 0、右 9）。
 * 整条胶囊往右补半个差值，让内容回到视口中心。 */
/* 位移量由 --trailing-shift 逐帧写入，不再用 CSS transition：
 * 过渡会和面板自己的弹簧各跑各的，一个先动一个后动，看着就是瞬移。 */
.dock :deep(.pill-nav) {
  transform: translateX(var(--trailing-shift, 0px));
  /* 不加 transition：位移每帧由弹簧写入，CSS 再插值一次就会滞后、产生拖影 */
}

/* 右侧占位圆：尺寸与 logo 圆同源（--pn-h），玻璃底 + 一圈内高光也与 logo 胶囊一致 */
.nav-placeholder {
  position: relative;
  display: grid;
  place-items: center;
  width: var(--pn-h, 44px);
  height: var(--pn-h, 44px);
  border-radius: 999px;
  background: var(--pn-surface, rgba(38, 35, 46, 0.66));
  box-shadow: var(--pn-shadow, none);
  /* 占位圆里没有文字、图标又占满，再叠一层 backdrop 模糊只是白付采样成本 */
}

.nav-placeholder::after {
  content: '';
  position: absolute;
  inset: 0;
  border-radius: inherit;
  box-shadow:
    inset 0 0 0 1px var(--pn-edge, rgba(255, 255, 255, 0.08)),
    inset 0 1px 0 var(--pn-rim, rgba(255, 255, 255, 0.07));
  pointer-events: none;
}

.nav-placeholder img {
  display: block;
  width: calc(100% - 8px);
  height: calc(100% - 8px);
  border-radius: 999px;
  object-fit: cover;
}

/* ── 灵动岛里的面板内容 ──
 * 这些类名落在 Teleport 出去的节点上，而 <style scoped> 只会给本模板里的元素
 * 打 data 属性 —— teleport 的内容仍是本组件渲染的，作用域属性照样带着，所以能命中。 */
.island-panel {
  display: flex;
  flex-direction: column;
  gap: 6px;
  color: var(--pn-strong, #f4f4f5);
}

.island-panel__title {
  margin: 0;
  font-family: Archive, serif;
  font-size: 15px;
  font-weight: 1000;
  letter-spacing: 0.04em;
}

.island-panel__hint {
  margin: 0;
  color: var(--pn-text, rgba(244, 244, 245, 0.64));
  font-size: 12px;
  line-height: 1.55;
}
</style>
