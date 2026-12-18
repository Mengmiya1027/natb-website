<script setup>
/**
 * 详情页侧栏操作：状态、锁定、订阅、置顶、删除、复制。
 * 权限来自 store（canManage），所有操作成功后统一 emit('changed') 让宿主刷新。
 */
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { toast } from 'vue-sonner'

import { useIssueStore } from '@/stores/issue'
import { githubApi, githubWriteApi } from '@/api/github'
import { updateIssueMeta, deleteIssue } from '@/api/issueMeta'
import { ISSUE_REPO_FULL } from '@/config/github'
import { Button } from '@/components/ui/button'
import BoundTokenMissingDialog from './BoundTokenMissingDialog.vue'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog'

import IconCircleCheck from '~icons/lucide/circle-check'
import IconCircleSlash from '~icons/lucide/circle-slash'
import IconRotateCcw from '~icons/lucide/rotate-ccw'
import IconLock from '~icons/lucide/lock'
import IconRefresh from '~icons/lucide/refresh-cw'
import IconUnlock from '~icons/lucide/unlock'
import IconBell from '~icons/lucide/bell'
import IconBellOff from '~icons/lucide/bell-off'
import IconPin from '~icons/lucide/pin'
import IconPinOff from '~icons/lucide/pin-off'
import IconTrash2 from '~icons/lucide/trash-2'
import IconCopy from '~icons/lucide/copy'
import IconCheck from '~icons/lucide/check'
import IconLink2 from '~icons/lucide/link-2'
import IconLoader2 from '~icons/lucide/loader-2'

const props = defineProps({
  issue: { type: Object, default: () => ({}) },
  /** 宿主的刷新进行中：按钮跟着转，避免连点 */
  refreshing: { type: Boolean, default: false },
})
const emit = defineEmits(['changed', 'blocked', 'refresh'])

const store = useIssueStore()

const busy = ref('')
/* 侧栏的「了解更多」按钮：弹出缺失令牌说明框 */
const missingOpen = ref(false)
const subscribed = ref(false)
const subscriptionKnown = ref(false)

const number = computed(() => Number(props.issue?.number || 0))
const isClosed = computed(() => props.issue?.state === 'closed')
const isLocked = computed(() => Boolean(props.issue?.locked))
const isPinned = computed(() => Boolean(props.issue?.pinned))
const canManage = computed(() => Boolean(store.canManage))
/* 能不能直连 GitHub（走密钥）：GitHub 登录用自己那枚，QQ 登录用绑定时留下的那枚。
 * 没有令牌时这些管理操作走中转的 Bot（store.writePreferKey 会自动选路）。 */
const canUseKey = computed(() => store.hasGhToken)
/* 有没有 GitHub 身份：GitHub 登录，或绑定了 GitHub 的 QQ。
 * 没绑定 GitHub 的 QQ 账号本来就没有订阅能力，不该摆一个永远点不动的订阅按钮
 * 和「缺少令牌」提示框。 */
const hasGhIdentity = computed(
  () => store.isLoggedIn || (store.isQqLoggedIn && Boolean(store.qqLinkedGh)),
)
/* 关闭 / 重开 / 锁定只给「管理员」或「这条 issue 的作者」——
 * 普通路人看别人的单，这几个按钮不该出现 */
const canOperate = computed(() => {
  if (canManage.value) return true
  const mine = store.user?.login
  const owner = props.issue?.user?.login
  return Boolean(mine && owner && String(mine).toLowerCase() === String(owner).toLowerCase())
})

const subscriptionTitle = computed(() => {
  if (!canUseKey.value)
    return '服务端未存有绑定的 GitHub 令牌（订阅需要它）：在任意设备上登录绑定的 GitHub 一次，或重新绑定一次即可解决'
  if (!subscriptionKnown.value) return '订阅状态未知，点击将订阅'
  return subscribed.value ? '取消订阅' : '订阅这个仓库的更新'
})
/* 置顶走 GraphQL，同样必须有 GitHub 令牌；没有时按钮仍显示，只是禁用并说明原因 */
const pinTitle = computed(() =>
  canUseKey.value
    ? isPinned.value
      ? '取消置顶'
      : '置顶这个 issue'
    : '服务端未存有绑定的 GitHub 令牌（置顶需要它）：在任意设备上登录绑定的 GitHub 一次，或重新绑定一次即可解决',
)

const issueUrl = computed(
  () => props.issue?.html_url || `https://github.com/${ISSUE_REPO_FULL}/issues/${number.value}`,
)

/** 点下去的那一刻再判断能不能写：被封禁就上报给详情页弹说明，而不是先发一次注定失败的请求 */
function requireWritable() {
  if (store.canWrite) return true
  if (store.qqBanned || store.ghBanned) {
    emit('blocked')
    return false
  }
  toast.error('请先登录后再执行这个操作')
  return false
}

/**
 * 统一的操作包装：串行、成功 toast + changed、失败原样提示。
 *
 * patch 是这次操作预期改掉的那几个字段，随 changed 一起交出去：GitHub 写完
 * 立刻回读并不保证拿到新值（锁定尤其明显），宿主那边先按 patch 落到本地，
 * 再拿接口结果校准，才不会有「点完什么都没变，刷新一下才对」。
 */
async function run(key, action, successMessage, patch) {
  if (!requireWritable()) return
  if (busy.value) return
  if (!number.value) {
    toast.error('缺少 issue 编号，无法操作')
    return
  }
  busy.value = key
  try {
    await action()
    toast.success(successMessage)
    emit('changed', patch)
  } catch (err) {
    toast.error(err?.message || String(err))
  } finally {
    busy.value = ''
  }
}

function closeIssue(reason) {
  run(
    'close',
    () =>
      store.writePreferKey(
        () => githubWriteApi.closeIssue(number.value, reason),
        () => updateIssueMeta(number.value, { state: 'closed', state_reason: reason }),
      ),
    reason === 'completed' ? 'Issue 已关闭' : 'Issue 已关闭（未计划）',
    { state: 'closed', state_reason: reason },
  )
}

function reopenIssue() {
  run(
    'reopen',
    () =>
      store.writePreferKey(
        () => githubWriteApi.reopenIssue(number.value),
        () => updateIssueMeta(number.value, { state: 'open' }),
      ),
    'Issue 已重开',
    { state: 'open', state_reason: null },
  )
}

function toggleLock() {
  const locked = isLocked.value
  run(
    'lock',
    () =>
      store.writePreferKey(
        () =>
          locked
            ? githubWriteApi.unlockIssue(number.value)
            : githubWriteApi.lockIssue(number.value),
        () => updateIssueMeta(number.value, { locked: !locked }),
      ),
    locked ? '会话已解锁' : '会话已锁定',
    { locked: !locked },
  )
}

function togglePin() {
  if (!canUseKey.value) return
  const pinned = isPinned.value
  run(
    'pin',
    () => (pinned ? githubWriteApi.unpinIssue(number.value) : githubWriteApi.pinIssue(number.value)),
    pinned ? '已取消置顶' : 'Issue 已置顶',
    { pinned: !pinned },
  )
}

function removeIssue() {
  run(
    'delete',
    () =>
      store.writePreferKey(
        () => githubWriteApi.deleteIssue(number.value),
        () => deleteIssue(number.value),
      ),
    'Issue 已删除',
  )
}

async function loadSubscription() {
  if (!canUseKey.value) {
    subscriptionKnown.value = false
    return
  }
  try {
    await githubApi.getSubscription()
    subscribed.value = true
    subscriptionKnown.value = true
  } catch (err) {
    /* 404 表示当前用户没有订阅这个 issue */
    if (err?.status === 404) {
      subscribed.value = false
      subscriptionKnown.value = true
    } else {
      subscriptionKnown.value = false
    }
  }
}

function toggleSubscription() {
  if (!requireWritable()) return
  if (!canUseKey.value) return
  const next = !subscribed.value
  run(
    'subscribe',
    async () => {
      try {
        if (next) await githubWriteApi.setSubscription()
        else await githubWriteApi.deleteSubscription()
      } catch (err) {
        // 订阅是仓库级操作，要求 notifications（或 repo）scope；
        // 老 token 只授权了 public_repo，重新登录才能拿到新权限
        if (err?.status === 403 || err?.status === 404) {
          throw new Error('当前授权缺少通知权限，请退出登录后重新授权再试')
        }
        throw err
      }
      subscribed.value = next
      subscriptionKnown.value = true
    },
    next ? '已订阅这个仓库' : '已取消订阅',
  )
}

/** 哪个复制按钮刚刚成功：'link' / 'markdown'，用来把图标临时换成对勾 */
const copiedKey = ref('')
let copiedTimer = 0

function flashCopied(key) {
  copiedKey.value = key
  window.clearTimeout(copiedTimer)
  copiedTimer = window.setTimeout(() => {
    copiedKey.value = ''
  }, 1600)
}

onBeforeUnmount(() => window.clearTimeout(copiedTimer))

async function copyText(text) {
  try {
    if (!navigator.clipboard?.writeText) throw new Error('clipboard unavailable')
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    try {
      const helper = document.createElement('textarea')
      helper.value = text
      helper.setAttribute('readonly', '')
      helper.style.position = 'fixed'
      helper.style.opacity = '0'
      document.body.appendChild(helper)
      helper.select()
      const ok = document.execCommand('copy')
      document.body.removeChild(helper)
      return ok
    } catch {
      return false
    }
  }
}

async function copyLink() {
  const ok = await copyText(issueUrl.value)
  if (ok) {
    flashCopied('link')
    toast.success('链接已复制')
  } else toast.error('复制失败，请手动复制地址栏链接')
}

async function copyMarkdown() {
  const title = String(props.issue?.title || `Issue #${number.value}`).replace(/\]/g, '\\]')
  const ok = await copyText(`[${title} (#${number.value})](${issueUrl.value})`)
  if (ok) {
    flashCopied('markdown')
    toast.success('Markdown 引用已复制')
  } else toast.error('复制失败，请手动复制')
}

watch(
  () => [number.value, canUseKey.value],
  () => loadSubscription(),
  { immediate: true },
)
</script>

<template>
  <div class="flex flex-col gap-2 rounded-xl border border-border bg-card p-3 shadow-sm">
    <p class="text-xs font-medium text-muted-foreground">操作</p>

    <!-- 刷新：别人在别处改过这条单时，一键把正文、评论、时间线与列表重拉一遍 -->
    <Button
      type="button"
      variant="outline"
      size="sm"
      class="w-full justify-start gap-2"
      :disabled="refreshing"
      @click="emit('refresh')"
    >
      <!-- 与「关闭 Issue」同款：转圈用 loader-2，文案不动 -->
      <IconLoader2 v-if="refreshing" class="size-4 animate-spin" />
      <IconRefresh v-else class="size-4 text-muted-foreground" />
      <span>刷新页面</span>
    </Button>

    <DropdownMenu v-if="!isClosed && canOperate">
      <DropdownMenuTrigger as-child>
        <Button type="button" variant="outline" size="sm" class="w-full justify-start gap-2" :disabled="Boolean(busy)">
          <IconLoader2 v-if="busy === 'close'" class="size-4 animate-spin" />
          <IconCircleCheck v-else class="size-4 text-muted-foreground" />
          <span>关闭 Issue</span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" class="w-56">
        <!-- Button 的基类带 font-medium，DropdownMenuItem 只有 text-sm；
             两个菜单项补上同样的字重，展开时看起来才是同一套字 -->
        <DropdownMenuItem class="font-medium" @select="closeIssue('completed')">
          <IconCircleCheck class="size-4" />
          <span>关闭为已完成</span>
        </DropdownMenuItem>
        <DropdownMenuItem class="font-medium" @select="closeIssue('not_planned')">
          <IconCircleSlash class="size-4" />
          <span>关闭为未计划</span>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>

    <Button
      v-else-if="canOperate"
      type="button"
      variant="outline"
      size="sm"
      class="w-full justify-start gap-2"
      :disabled="Boolean(busy)"
      @click="reopenIssue"
    >
      <IconLoader2 v-if="busy === 'reopen'" class="size-4 animate-spin" />
      <IconRotateCcw v-else class="size-4 text-muted-foreground" />
      <span>重开 Issue</span>
    </Button>

    <!-- 锁定会话要仓库 write 权限，issue 作者本人也没这个权力，只有管理能点 -->
    <Button
      v-if="canManage"
      type="button"
      variant="outline"
      size="sm"
      class="w-full justify-start gap-2"
      :disabled="Boolean(busy)"
      @click="toggleLock"
    >
      <IconLoader2 v-if="busy === 'lock'" class="size-4 animate-spin" />
      <IconUnlock v-else-if="isLocked" class="size-4 text-muted-foreground" />
      <IconLock v-else class="size-4 text-muted-foreground" />
      <span>{{ isLocked ? '解锁会话' : '锁定会话' }}</span>
    </Button>

    <!-- 订阅要 GitHub 令牌：GitHub 登录用自己的，QQ 登录用绑定时留下的那枚。
         绑了 GitHub 才有这能力；没绑定就不显示。有绑定但没令牌时显示但禁用并说明原因。 -->
    <Button
      v-if="hasGhIdentity"
      type="button"
      variant="outline"
      size="sm"
      class="w-full justify-start gap-2"
      :disabled="Boolean(busy) || !canUseKey"
      :title="subscriptionTitle"
      @click="toggleSubscription"
    >
      <IconLoader2 v-if="busy === 'subscribe'" class="size-4 animate-spin" />
      <IconBellOff v-else-if="subscribed" class="size-4 text-muted-foreground" />
      <IconBell v-else class="size-4 text-muted-foreground" />
      <span>{{ subscribed ? '取消订阅' : '订阅' }}</span>
    </Button>

    <!-- 置顶要 GraphQL：能走密钥（GitHub 登录或绑定了令牌的 QQ 登录）才可用；
         没有令牌时仍然显示、只是禁用并说明原因 -->
    <Button
      v-if="canManage"
      type="button"
      variant="outline"
      size="sm"
      class="w-full justify-start gap-2"
      :disabled="Boolean(busy) || !canUseKey"
      :title="pinTitle"
      @click="togglePin"
    >
      <IconLoader2 v-if="busy === 'pin'" class="size-4 animate-spin" />
      <IconPinOff v-else-if="isPinned" class="size-4 text-muted-foreground" />
      <IconPin v-else class="size-4 text-muted-foreground" />
      <span>{{ isPinned ? '取消置顶' : '置顶' }}</span>
    </Button>

    <div
      v-if="hasGhIdentity && !canUseKey"
      class="text-muted-foreground rounded-lg border border-dashed border-border px-2.5 pt-2 pb-[5px] text-[11px] leading-relaxed"
    >
      <!-- 「了解更多」浮动靠右：文案最后一排放得下就同行右对齐，放不下才折到下一排 -->
      <p class="flow-root">
        订阅与置顶需要 GitHub 令牌：服务端未存有绑定的 GitHub 的令牌。在任意设备上登录绑定的 GitHub 一次，或重新绑定 GitHub 一次，即可解决。<Button
          variant="link"
          size="xs"
          class="float-right h-auto px-0 text-[11px] leading-relaxed"
          @click="missingOpen = true"
        >了解更多</Button>
      </p>
    </div>

    <Button
      type="button"
      variant="outline"
      size="sm"
      class="w-full justify-start gap-2"
      @click="copyLink"
    >
      <component
        :is="copiedKey === 'link' ? IconCheck : IconLink2"
        :key="copiedKey === 'link' ? 'check' : 'link'"
        class="copy-pop size-4"
        :class="copiedKey === 'link' ? 'text-emerald-500' : 'text-muted-foreground'"
      />
      <span>{{ copiedKey === 'link' ? '已复制' : '复制链接' }}</span>
    </Button>

    <Button
      type="button"
      variant="outline"
      size="sm"
      class="w-full justify-start gap-2"
      @click="copyMarkdown"
    >
      <component
        :is="copiedKey === 'markdown' ? IconCheck : IconCopy"
        :key="copiedKey === 'markdown' ? 'check' : 'markdown'"
        class="copy-pop size-4"
        :class="copiedKey === 'markdown' ? 'text-emerald-500' : 'text-muted-foreground'"
      />
      <span>{{ copiedKey === 'markdown' ? '已复制' : '复制 Markdown 引用' }}</span>
    </Button>

    <AlertDialog v-if="canManage">
      <AlertDialogTrigger as-child>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          class="w-full justify-start gap-2 text-destructive hover:text-destructive"
          :disabled="Boolean(busy)"
        >
          <IconLoader2 v-if="busy === 'delete'" class="size-4 animate-spin" />
          <IconTrash2 v-else class="size-4" />
          <span>删除 Issue</span>
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent class="w-[min(400px,92vw)] gap-0 overflow-hidden p-0 sm:max-w-none sm:rounded-xl">
        <div class="flex flex-col items-center px-7 pt-5 pb-4 text-center">
          <div class="flex items-center gap-3">
            <div class="bg-muted grid size-9 shrink-0 place-items-center rounded-[10px]">
              <IconTrash2 class="size-4" />
            </div>
            <AlertDialogTitle class="text-xl font-bold">确认删除这个 Issue？</AlertDialogTitle>
          </div>

          <AlertDialogDescription class="text-muted-foreground mt-3 text-sm leading-relaxed">
            删除后这条 issue 与它的全部评论、时间线都会被永久移除，而且不会进入任何回收站。
          </AlertDialogDescription>

          <p
            class="border-border text-muted-foreground mt-4 w-full rounded-xl border px-4 py-3 text-left text-[12.5px] leading-relaxed"
          >
            这个操作只有仓库管理员可以执行，且没有撤销入口。
          </p>
        </div>

        <div class="border-border bg-muted/70 border-t px-5 py-4">
          <div class="grid w-full grid-cols-2 gap-2">
            <AlertDialogCancel class="h-8 rounded-md px-3 text-sm font-medium">取消</AlertDialogCancel>
            <AlertDialogAction
              class="bg-destructive hover:bg-destructive hover:brightness-95 h-8 rounded-md px-3 text-sm font-semibold text-white transition-[filter] duration-200"
              @click="removeIssue"
            >
              删除
            </AlertDialogAction>
          </div>
        </div>
      </AlertDialogContent>
    </AlertDialog>

    <BoundTokenMissingDialog v-model:open="missingOpen" />
  </div>
</template>

<style scoped>
/* 复制成功时图标换成对勾并弹一下，与登录面板里的验证码复制保持一致 */
.copy-pop {
  animation: copy-pop 220ms cubic-bezier(0.32, 0.72, 0, 1);
}

@keyframes copy-pop {
  from {
    transform: scale(0.45);
    opacity: 0;
  }
  to {
    transform: scale(1);
    opacity: 1;
  }
}
</style>
