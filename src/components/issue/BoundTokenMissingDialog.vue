<script setup>
/**
 * 「绑定的 GitHub 令牌缺失」说明框。
 *
 * 出现条件：当前 QQ 登录 + 已绑定 GitHub，但服务端（worker KV 的 ghcred:<sub>）没有可用的绑定令牌
 * ——没存过（旧版本绑定 / 还没自动补传），或者令牌已失效且续不回来。
 * 这个状态下需要 GitHub 令牌的操作会由服务器 Bot 代发（不显示 GitHub 署名），
 * 置顶与订阅也不可用——进页面时把原因、影响和怎么解决说清楚。
 *
 * 版面：头部副标题带当前 QQ 身份（头像 + 昵称）→ 绑定账号卡（左 GitHub 账号 /
 * 右侧竖分隔说明「当前QQ账号绑定的 GitHub」「缺少该身份的令牌」）→ 原因小字 →
 * 影响标签 → 两步恢复（编号）。
 */
import { computed, ref, watch } from 'vue'

import { useIssueStore } from '@/stores/issue'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@/components/ui/dialog'
import IconKeyRound from '~icons/lucide/key-round'
import IconBot from '~icons/lucide/bot'
import IconPin from '~icons/lucide/pin'
import IconBell from '~icons/lucide/bell'
import IconInfo from '~icons/lucide/info'
import IconTriangleAlert from '~icons/lucide/triangle-alert'

defineProps({ open: Boolean })
const emit = defineEmits(['update:open'])

const store = useIssueStore()

const qqNick = computed(() => store.qqUser?.nick || 'QQ 用户')
const ghLogin = computed(() => store.qqLinkedGh?.login || '')
/** 绑定账号的公开资料（头像 / 名字）：store 在拿到绑定关系时顺手拉的；没拉到就退回 login */
const profile = computed(() => {
  const p = store.ghLinkProfile
  if (p && p.login && (!ghLogin.value || p.login.toLowerCase() === ghLogin.value.toLowerCase())) return p
  return null
})
const ghName = computed(() => profile.value?.name || ghLogin.value || '绑定的 GitHub 账号')
const ghAvatar = computed(() => profile.value?.avatar_url || '')
const avatarBroken = ref(false)
watch([ghAvatar, ghLogin], () => {
  avatarBroken.value = false
})

/** QQ 身份：档案里选了 QQ 头像就用号码头像，否则按 sub 上色显示首字母（同账号中心） */
const qqAvatarUrl = computed(() => {
  const sub = store.qqUser?.sub || ''
  return store.qqUser?.avatar === 'qq' && sub ? store.avatarFor(sub) : ''
})
const qqAvatarOk = ref(true)
watch(qqAvatarUrl, () => {
  qqAvatarOk.value = true
})
const qqInitial = computed(() => qqNick.value.slice(0, 1).toUpperCase())
const qqAvatarStyle = computed(() => {
  const sub = store.qqUser?.sub || ''
  let h = 0
  for (const ch of sub) h = (h * 31 + ch.charCodeAt(0)) % 360
  return { backgroundColor: 'hsl(' + h + ' 55% 45%)' }
})
</script>

<template>
  <Dialog :open="open" @update:open="(v) => emit('update:open', v)">
    <DialogContent class="max-w-none w-[min(480px,92vw)] gap-0 overflow-hidden p-0 sm:max-w-none">
      <div class="border-border flex items-center gap-4 border-b px-5 pt-4 pb-3 pr-14">
        <div class="bg-muted grid size-9 shrink-0 place-items-center rounded-[10px]">
          <IconKeyRound class="size-4" />
        </div>
        <div class="min-w-0 translate-y-px">
          <DialogTitle class="text-base leading-none">当前QQ账号绑定的 GitHub 缺少令牌</DialogTitle>
          <DialogDescription class="mt-0.5 flex flex-wrap items-center gap-1">
            当前以 QQ 身份
            <span class="inline-flex min-w-0 items-center gap-1">
              <img
                v-if="qqAvatarUrl && qqAvatarOk"
                :src="qqAvatarUrl"
                alt=""
                class="size-4 shrink-0 rounded-full object-cover"
                @error="qqAvatarOk = false"
              />
              <span
                v-else
                class="grid size-4 shrink-0 place-items-center rounded-full text-[9px] font-semibold text-white"
                :style="qqAvatarStyle"
              >
                {{ qqInitial }}
              </span>
              <span class="text-foreground truncate font-medium">{{ qqNick }}</span>
            </span>
            登录
          </DialogDescription>
        </div>
      </div>

      <div class="flex flex-col gap-3 px-5 py-4">
        <!-- 绑定账号卡：左边是 GitHub 账号，右边注明它不是当前登录的身份（避免误会） -->
        <div class="border-border flex items-stretch rounded-xl border px-3 py-2.5">
          <div class="flex min-w-0 flex-1 items-center gap-3">
            <img
              v-if="ghAvatar && !avatarBroken"
              :src="ghAvatar"
              alt=""
              class="size-10 shrink-0 rounded-full object-cover"
              @error="avatarBroken = true"
            />
            <div
              v-else
              class="bg-muted text-muted-foreground grid size-10 shrink-0 place-items-center rounded-full text-sm font-semibold"
            >
              {{ (ghName || ghLogin || '?').slice(0, 1).toUpperCase() }}
            </div>
            <div class="min-w-0">
              <p class="text-foreground truncate text-sm font-medium">{{ ghName }}</p>
              <p v-if="ghLogin" class="text-muted-foreground truncate text-xs">@{{ ghLogin }}</p>
            </div>
          </div>
          <div class="border-border flex shrink-0 flex-col justify-center gap-0.5 border-l pl-3 text-[11px] leading-snug whitespace-nowrap">
            <span class="text-foreground font-medium">当前QQ账号绑定的 GitHub</span>
            <span class="text-muted-foreground">缺少该身份的令牌</span>
          </div>
        </div>

        <!-- 为什么：紧贴绑定账号卡下方的一行小字 -->
        <p class="text-muted-foreground flex items-start gap-1.5 text-[11px] leading-relaxed">
          <IconInfo class="mt-0.5 size-3.5 shrink-0" />
          已绑定 Github 账号的部分操作需要 GitHub 令牌，而服务端里找不到需要的令牌——可能是账号在旧版本绑定，也可能是令牌已失效且无法续期。
        </p>

        <!-- 影响：标签化，比一整段字好扫；浅黄底表示警告 -->
        <div class="rounded-xl border border-orange-300 bg-amber-50 px-3 py-2.5 dark:border-orange-900/60 dark:bg-amber-950/30">
          <p class="text-foreground mb-2 flex items-center gap-1.5 text-[11px] font-medium">
            <IconTriangleAlert class="size-3.5 shrink-0 text-amber-500" />
            没有这枚令牌时
          </p>
          <div class="flex flex-wrap gap-1.5">
            <span class="border-border bg-background text-muted-foreground inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px]">
              <IconBot class="size-3" />
              部分操作由服务器 Bot 代发
            </span>
            <span class="border-border bg-background text-muted-foreground inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px]">
              不显示 GitHub 署名
            </span>
            <span class="border-border bg-background text-muted-foreground inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px]">
              <IconPin class="size-3" />
              置顶不可用
            </span>
            <span class="border-border bg-background text-muted-foreground inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px]">
              <IconBell class="size-3" />
              订阅不可用
            </span>
          </div>
        </div>

        <!-- 怎么恢复：两条路，各带编号 -->
        <div class="border-border rounded-xl border px-3 py-2.5">
          <p class="text-muted-foreground mb-2 text-[11px] font-medium">二选一，把令牌补回来</p>
          <div class="flex flex-col gap-2.5">
            <div class="flex items-start gap-2.5">
              <span class="bg-muted text-foreground grid size-5 shrink-0 place-items-center rounded-full text-[11px] font-semibold">1</span>
              <div class="min-w-0">
                <p class="text-foreground text-[12.5px] font-medium">在任意设备上登录绑定的 GitHub 账号一次</p>
                <p class="text-muted-foreground text-[11px] leading-snug">登录后令牌会自动同步到服务端</p>
              </div>
            </div>
            <div class="flex items-start gap-2.5">
              <span class="bg-muted text-foreground grid size-5 shrink-0 place-items-center rounded-full text-[11px] font-semibold">2</span>
              <div class="min-w-0">
                <p class="text-foreground text-[12.5px] font-medium">解绑后重新绑定</p>
                <p class="text-muted-foreground text-[11px] leading-snug">个人中心 → 账号绑定 → 解绑 → 重新绑定</p>
              </div>
            </div>
          </div>
        </div>

      </div>

      <div class="border-border flex border-t px-5 py-3">
        <Button size="sm" class="w-full" @click="emit('update:open', false)">知道了</Button>
      </div>
    </DialogContent>
  </Dialog>
</template>
