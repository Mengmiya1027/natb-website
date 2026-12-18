<script setup>
/**
 * 「以哪个身份发布」选择框：当前登录的账号 / 绑定的账号。
 *
 * - 有绑定才给第二个选项；没有绑定只剩当前账号，点它只提示去个人中心绑定。
 * - QQ 登录切到绑定的 GitHub 身份：服务端没有可用令牌（缺失令牌）时不放行——
 *   弹缺失令牌说明框 + toast，选择框切回当前 QQ 身份。
 */
import { computed, ref, watch } from 'vue'
import { toast } from 'vue-sonner'

import { useIssueStore } from '@/stores/issue'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
import BoundTokenMissingDialog from './BoundTokenMissingDialog.vue'

import IconGitHub from '~icons/lucide/github'
import IconQQ from '~icons/simple-icons/qq'

const props = defineProps({
  /** 'self' = 当前登录的账号；'linked' = 绑定的那个账号 */
  modelValue: { type: String, default: 'self' },
})
const emit = defineEmits(['update:modelValue'])

const store = useIssueStore()
const missingOpen = ref(false)

/** 当前登录身份在哪个平台：'gh' / 'qq' / ''（未登录） */
const selfPlatform = computed(() => (store.isLoggedIn ? 'gh' : store.isQqLoggedIn ? 'qq' : ''))
/** 有没有绑定另一个账号 */
const hasBinding = computed(() =>
  store.isLoggedIn ? Boolean(store.ghLinkedQq) : store.isQqLoggedIn ? Boolean(store.qqLinkedGh) : false,
)

/** QQ 字母头像底色：由 sub 算出的固定色相（与账号中心一致） */
function hueOf(sub) {
  let h = 0
  for (const ch of String(sub || '')) h = (h * 31 + ch.charCodeAt(0)) % 360
  return h
}

function optionOf(key, platform, name, avatarUrl, sub) {
  return {
    key,
    platform,
    name,
    avatarUrl,
    letter: (name || '?').slice(0, 1).toUpperCase(),
    // 只有 QQ 的字母头像用色相底
    hue: platform === 'qq' ? hueOf(sub) : null,
  }
}

const selfOption = computed(() => {
  if (store.isLoggedIn) {
    const u = store.user || {}
    const name = u.name || u.login || 'GitHub 用户'
    return optionOf('self', 'gh', name, u.avatar_url || '', '')
  }
  const q = store.qqUser || {}
  const sub = q.sub || ''
  const name = q.nick || 'QQ 用户'
  return optionOf('self', 'qq', name, q.avatar === 'qq' && sub ? store.avatarFor(sub) : '', sub)
})

const linkedOption = computed(() => {
  if (store.isLoggedIn) {
    const q = store.ghLinkedQq
    if (!q) return null
    const sub = q.sub || ''
    const profile = store.profileOf(sub)
    const name = profile.nick || q.nick || 'QQ 用户'
    const url = profile.avatar === 'qq' && sub ? store.avatarFor(sub) : ''
    return optionOf('linked', 'qq', name, url, sub)
  }
  if (!store.isQqLoggedIn) return null
  const g = store.qqLinkedGh
  if (!g || !g.login) return null
  const p = store.ghLinkProfile
  const same = Boolean(p && p.login && p.login.toLowerCase() === g.login.toLowerCase())
  const name = (same && p.name) || g.login
  const url = (same && p.avatar_url) || ''
  return optionOf('linked', 'gh', name, url, '')
})

const options = computed(() => {
  if (!selfPlatform.value) return []
  return linkedOption.value ? [selfOption.value, linkedOption.value] : [selfOption.value]
})

/* GitHub 登录时，绑定的 QQ 的头像 / 头像类型要先拉公开资料 */
watch(
  () => store.ghLinkedQq?.sub,
  (sub) => {
    if (sub) store.loadProfiles([sub])
  },
  { immediate: true },
)

/* 登录身份变了（换号 / 登出），或绑定没了：选择回到当前登录账号 */
watch(selfPlatform, () => emit('update:modelValue', 'self'))
watch(hasBinding, (has) => {
  if (!has && props.modelValue === 'linked') emit('update:modelValue', 'self')
})
/* 绑定 GitHub 的令牌缺了：不能停留在「以绑定身份发布」 */
watch(
  () => store.boundCredentialMissing,
  (missing) => {
    if (missing && props.modelValue === 'linked' && store.isQqLoggedIn) emit('update:modelValue', 'self')
  },
)

/** 缺令牌：弹说明框 + toast（点击被拦与提交兜底共用） */
function warnMissing() {
  missingOpen.value = true
  toast.error('缺失令牌时无法使用Github身份')
}

function choose(opt) {
  if (!hasBinding.value) {
    toast.info('在个人中心绑定后即可切换发布时署名。')
    return
  }
  /* QQ 登录切到绑定的 GitHub 身份：服务端没令牌就发不了，拦住并切回 QQ */
  if (opt.platform === 'gh' && store.isQqLoggedIn && store.boundCredentialMissing) {
    warnMissing()
    emit('update:modelValue', 'self')
    return
  }
  if (opt.key === props.modelValue) return
  emit('update:modelValue', opt.key)
}

defineExpose({ warnMissing })
</script>

<template>
  <div
    v-if="selfPlatform"
    class="inline-flex items-center gap-0.5 rounded-lg border border-border bg-muted/40 p-0.5"
  >
    <button
      v-for="opt in options"
      :key="opt.key"
      type="button"
      class="flex max-w-[11rem] items-center gap-1.5 rounded-md px-2 py-1 text-xs font-medium transition-colors"
      :class="
        modelValue === opt.key
          ? 'bg-background text-foreground shadow-sm'
          : 'text-muted-foreground hover:text-foreground'
      "
      @click="choose(opt)"
    >
      <Avatar class="size-4 shrink-0">
        <AvatarImage v-if="opt.avatarUrl" :src="opt.avatarUrl" :alt="opt.name" />
        <AvatarFallback
          class="text-[9px] font-semibold"
          :class="opt.platform === 'qq' ? 'text-white' : ''"
          :style="opt.platform === 'qq' ? { backgroundColor: 'hsl(' + opt.hue + ' 55% 45%)' } : undefined"
        >
          {{ opt.letter }}
        </AvatarFallback>
      </Avatar>
      <span class="truncate">{{ opt.name }}</span>
      <component :is="opt.platform === 'gh' ? IconGitHub : IconQQ" class="size-3.5 shrink-0 opacity-70" />
    </button>
  </div>

  <BoundTokenMissingDialog v-model:open="missingOpen" />
</template>
