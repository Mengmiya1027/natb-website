<script setup>
/**
 * 评论编辑器：MarkdownEditor + 提交。
 * replyTo 有值时顶部显示被回复的人，取消按钮交给宿主决定是否关闭整个编辑区。
 */
import { computed, ref } from 'vue'
import { toast } from 'vue-sonner'

import { useIssueStore } from '@/stores/issue'
import { githubWriteApi, getToken } from '@/api/github'
import { qqWriteApi } from '@/api/qqWrite'
import { Button } from '@/components/ui/button'
import { Alert, AlertDescription } from '@/components/ui/alert'
import MarkdownEditor from '@/components/issue/MarkdownEditor.vue'
import PublishIdentitySwitch from './PublishIdentitySwitch.vue'

import IconMessageSquare from '~icons/lucide/message-square'
import IconX from '~icons/lucide/x'
import IconLoader2 from '~icons/lucide/loader-2'
import IconSend from '~icons/lucide/send'
import IconLock from '~icons/lucide/lock'

const props = defineProps({
  issueNumber: { type: Number, default: 0 },
  replyTo: { type: String, default: '' },
  /** 对话被锁定：管理员仍能发，但得让他知道现在只有协作者能说话 */
  locked: { type: Boolean, default: false },
})

const emit = defineEmits(['submitted', 'cancel', 'banned'])

const store = useIssueStore()

const body = ref('')
const submitting = ref(false)
const errorText = ref('')

const canSubmit = computed(() => Boolean(body.value.trim()) && !submitting.value)

/** 发布时署名用哪个身份：'self' = 当前登录账号，'linked' = 绑定的账号 */
const publishIdentity = ref('self')
const switchRef = ref(null)

/**
 * 实际用于发布的平台：'gh' 走 GitHub 直发，'qq' 走中转 Bot 代发（带 QQ marker，署名记 QQ）。
 * 绑定没选或绑定没了就退回当前登录身份。
 */
const publishPlatform = computed(() => {
  if (store.isLoggedIn) {
    return publishIdentity.value === 'linked' && store.ghLinkedQq ? 'qq' : 'gh'
  }
  if (store.isQqLoggedIn) {
    return publishIdentity.value === 'linked' && store.qqLinkedGh ? 'gh' : 'qq'
  }
  return 'gh'
})

async function submit() {
  if (!store.canWrite) {
    // 已知被封：直接把详情框交给父级弹出来，不要只留一句 toast
    if (store.qqBanned || store.ghBanned) {
      emit('banned')
      return
    }
    toast.error('请先登录后再发表评论')
    return
  }
  if (!props.issueNumber) {
    toast.error('缺少 issue 编号，无法评论')
    return
  }
  const content = body.value.trim()
  if (!content) {
    toast.error('评论内容不能为空')
    return
  }
  /* 署名选了绑定的 GitHub 账号，但服务端没有可用令牌：切回当前 QQ 身份并弹说明 */
  if (publishPlatform.value === 'gh' && store.isQqLoggedIn && (store.boundCredentialMissing || !store.hasGhToken)) {
    publishIdentity.value = 'self'
    switchRef.value?.warnMissing?.()
    return
  }

  submitting.value = true
  errorText.value = ''
  try {
    if (publishPlatform.value === 'qq') {
      /* GitHub 登录、署名选的是绑定的 QQ：只带 GitHub 令牌，由中转认人并记到那个 QQ 名下 */
      await qqWriteApi.createComment(
        props.issueNumber,
        content,
        store.isLoggedIn ? { token: getToken() } : undefined,
      )
    } else {
      await githubWriteApi.createComment(props.issueNumber, content)
    }
    toast.success('评论已发布')
    body.value = ''
    emit('submitted')
  } catch (err) {
    errorText.value = err?.message || String(err)
    // 前端不知道已被封时，服务端会用 403 告诉我们：补上封禁状态并弹出详情
    if (err?.status === 403 && /封禁|blocked/i.test(errorText.value)) {
      store.refreshQq()
      store.refreshGhLink()
      emit('banned')
    }
    toast.error(errorText.value)
  } finally {
    submitting.value = false
  }
}
</script>

<template>
  <div class="rounded-xl border border-border bg-card p-3 shadow-sm">
    <div
      v-if="replyTo"
      class="mb-2 flex items-center justify-between gap-2 rounded-lg bg-accent px-2.5 py-1.5 text-xs text-accent-foreground"
    >
      <span class="flex items-center gap-1.5 min-w-0">
        <IconMessageSquare class="size-3.5 shrink-0" />
        <span class="truncate">回复 @{{ replyTo }}</span>
      </span>
      <button
        type="button"
        class="rounded p-0.5 text-muted-foreground transition-colors hover:text-foreground"
        title="取消回复"
        @click="emit('cancel')"
      >
        <IconX class="size-3.5" />
      </button>
    </div>

    <MarkdownEditor
      v-model="body"
      placeholder="写下你的评论…"
      min-height="140px"
      @submit="submit"
    />

    <Alert v-if="errorText" variant="destructive" class="mt-2">
      <AlertDescription>{{ errorText }}</AlertDescription>
    </Alert>

    <div class="mt-3 flex flex-wrap items-center justify-between gap-2">
      <div class="flex min-w-0 flex-wrap items-center gap-2">
        <PublishIdentitySwitch ref="switchRef" v-model="publishIdentity" />
        <p class="text-muted-foreground flex items-center gap-2 text-xs">
          <template v-if="store.isLoggedIn || store.isQqLoggedIn">Ctrl / ⌘ + Enter 快速发布</template>
          <template v-else>登录后即可发表评论</template>
          <span
            v-if="locked"
            class="border-border text-muted-foreground inline-flex shrink-0 items-center gap-1 self-center rounded-full border px-2 py-0.5 text-[10px] leading-none"
            title="这个对话已被锁定，只有管理员可以继续评论"
          >
            <IconLock class="size-2.5" />
            已锁定 · 仅管理员可评论
          </span>
        </p>
      </div>
      <div class="flex items-center gap-2">
        <!-- 这里原来有个「取消」：它只 emit cancel，而父级收到后做的是 replyTo = ''。
             不处于回复状态时那个值本来就是空串，点了当然毫无反应。
             回复状态本来就有顶部那条「回复 @xxx」自带的 ×，底部这个纯属摆设。 -->
        <Button type="button" size="sm" :disabled="!canSubmit" @click="submit">
          <IconLoader2 v-if="submitting" class="size-4 animate-spin" />
          <IconSend v-else class="size-4" />
          <span>{{ submitting ? '发布中…' : '发表评论' }}</span>
        </Button>
      </div>
    </div>
  </div>
</template>
