<script setup>
/**
 * 绑定账号的第二个窗口：把要绑的两个账号与后果列清楚，点一次才真正写进去。
 *
 * 自成一个 Dialog：验证窗口退出之后才轮到它出场。授权凭据由外层传进来，
 * 这个组件自己不发起任何授权。
 */
import { computed, ref } from 'vue'
import { toast } from 'vue-sonner'

import { useIssueStore } from '@/stores/issue'
import { bindAccounts } from '@/api/link'
import { getRefreshToken, getTokenExpiresAt } from '@/api/github'

import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@/components/ui/dialog'
import IconGitHub from '~icons/lucide/github'
import IconMail from '~icons/lucide/mail'
import IconLink from '~icons/lucide/link-2'
import IconShieldAlert from '~icons/lucide/shield-alert'
import IconCircleAlert from '~icons/lucide/circle-alert'
import IconLoader from '~icons/lucide/loader-circle'

const props = defineProps({
  /** 这个窗口开没开，由外层控制（验证窗口退场之后才开） */
  open: Boolean,
  /** 'bind-qq'：当前是 GitHub 身份，要绑一个 QQ 邮箱；'bind-github'：反过来 */
  mode: { type: String, default: 'bind-github' },
  /** 验证窗口交出来的那一侧账号：{ side, token, account } */
  verified: { type: Object, default: null },
})
const emit = defineEmits(['update:open', 'back', 'done'])

const store = useIssueStore()

const busy = ref(false)
const error = ref('')

const isBindGithub = computed(() => props.mode === 'bind-github')

/** 现在站在哪一侧 */
const mySide = computed(() =>
  isBindGithub.value
    ? { icon: 'qq', title: store.qqUser?.nick || 'QQ 用户', sub: store.qqUser?.masked || '' }
    : { icon: 'gh', title: store.user?.login || '', sub: 'GitHub 账号' },
)
const otherSide = computed(() =>
  isBindGithub.value
    ? { icon: 'gh', title: props.verified?.account?.login || '', sub: 'GitHub 账号' }
    : {
        icon: 'qq',
        title: props.verified?.account?.nick || 'QQ 用户',
        sub: props.verified?.account?.masked || '',
      },
)

async function confirmBind() {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    /* 绑定账号的 GitHub 令牌要留在服务端（worker 的 ghcred:<sub>）——
     * 换一台设备用同一个 QQ 登录也得拿得到，只放本机等于没有。
     * 续期令牌 / 过期时刻一起交上去，之后由 worker 负责到期续期并写回。 */
    if (isBindGithub.value) {
      const expiresIn = Number(props.verified?.expiresIn) || 0
      await bindAccounts({
        ghToken: props.verified?.token || '',
        ghRefresh: props.verified?.refreshToken || '',
        ghExpiresAt: expiresIn ? Date.now() + expiresIn * 1000 : 0,
      })
    } else {
      /* 当前就是 GitHub 登录态：会话这枚（连同续期）就是绑定账号的令牌，交给 worker 存一份 */
      await bindAccounts({
        qqToken: props.verified?.token || '',
        ghRefresh: getRefreshToken(),
        ghExpiresAt: getTokenExpiresAt(),
      })
    }
    toast.success('已绑定，正在重新加载')
    emit('done')
  } catch (err) {
    error.value = err?.message || String(err)
    busy.value = false
  }
}
</script>

<template>
  <Dialog :open="open" @update:open="(v) => emit('update:open', v)">
    <!-- 这一步要放下两个账号卡与四条清单，窄了会挤成三行，所以用 480px -->
    <DialogContent class="max-w-none w-[min(480px,92vw)] gap-0 overflow-hidden p-0 sm:max-w-none">
      <div class="border-border flex items-center gap-4 border-b px-5 pt-4 pb-3 pr-14">
        <div class="bg-muted grid size-9 shrink-0 place-items-center rounded-[10px]">
          <IconLink class="size-4" />
        </div>
        <div class="min-w-0 translate-y-px">
          <DialogTitle class="text-base leading-none">绑定账号</DialogTitle>
          <DialogDescription class="mt-0.5">
            绑定后两个账号权益互通
          </DialogDescription>
        </div>
      </div>

      <div class="px-5 py-4">
        <div class="flex min-h-[210px] flex-col gap-3">
    <div class="flex items-center justify-center gap-3">
      <div
        class="border-border flex min-w-0 flex-1 flex-col items-center gap-1 rounded-xl border px-3 py-3"
      >
        <component
          :is="mySide.icon === 'gh' ? IconGitHub : IconMail"
          class="text-muted-foreground size-4"
        />
        <p class="w-full truncate text-center text-xs font-medium">{{ mySide.title }}</p>
        <p class="text-muted-foreground w-full truncate text-center text-[10px]">{{ mySide.sub }}</p>
      </div>
      <IconLink class="text-muted-foreground size-4 shrink-0" />
      <div
        class="border-border flex min-w-0 flex-1 flex-col items-center gap-1 rounded-xl border px-3 py-3"
      >
        <component
          :is="otherSide.icon === 'gh' ? IconGitHub : IconMail"
          class="text-muted-foreground size-4"
        />
        <p class="w-full truncate text-center text-xs font-medium">{{ otherSide.title }}</p>
        <p class="text-muted-foreground w-full truncate text-center text-[10px]">{{ otherSide.sub }}</p>
      </div>
    </div>

    <div class="border-border bg-muted/40 flex flex-col gap-1.5 rounded-xl border px-3 py-2.5">
      <p class="flex items-center gap-1.5 text-xs font-medium">
        <IconShieldAlert class="size-3.5" />
        确认前请读完这几条
      </p>
      <ul class="text-muted-foreground flex list-disc flex-col gap-1 pl-4 text-[11px] leading-relaxed">
        <li>两边账号各自保留：名字、头像，以及发帖、评论的署名都还是自己的，不会变成对方。</li>
        <li>权益互通：绑定的 GitHub 账号在本仓库有管理权限时，用 QQ 登录同样能管理标签、里程碑与用户封禁。</li>
        <li>用 QQ 登录也能管理这个 GitHub 账号名下的 issue 与评论；反过来 GitHub 登录也能管理 QQ 身份发的内容。</li>
        <li>任一方被封禁时，两边都会被禁止发言与操作——互通来的权限也一并停用。</li>
      </ul>
    </div>

    <div
      v-if="error"
      class="border-destructive/25 bg-destructive/5 text-destructive flex items-center gap-2 rounded-lg border px-3 py-2.5"
    >
      <IconCircleAlert class="size-3.5 shrink-0" />
      <p class="text-[12.5px] leading-relaxed">{{ error }}</p>
    </div>

    <div class="mt-auto grid grid-cols-2 gap-2">
      <Button variant="outline" class="w-full" @click="emit('back')">上一步</Button>
      <Button class="w-full gap-2" :disabled="busy" @click="confirmBind">
        <IconLoader v-if="busy" class="size-4 animate-spin" />
        {{ busy ? '绑定中…' : '确认绑定' }}
      </Button>
    </div>
        </div>
      </div>
    </DialogContent>
  </Dialog>
</template>
