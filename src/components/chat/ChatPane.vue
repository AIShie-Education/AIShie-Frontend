<script setup lang="ts">
// One conversation with an agent, or the start of one: which agent, in which
// course, who can read it, the messages, where it stands (an answer awaited,
// one waiting for approval, closed), and the composer. The caller asks
// (conversation.open for the first message, then conversation.ask) and the
// agent answers, through whatever runs it; course staff overseeing it only
// read, and may withdraw a message. Nobody ends it here: a new question is a
// new conversation, or more in this one. Only agents are asked: a
// conversation from before in which a person was asked is closed
// (conversations_are_with_agents), as one is whose participant's seat was
// removed, or which was closed before closing was taken out of the chat; it
// stays readable.
//
// While the caller reads it as one of the two taking part, what is shown is
// marked read in Core (useConversation's reader), so that it is not counted
// as unread on any device; staff reading it mark nothing.
//
// Laid out as an editor's agent chat is: one compact row on top, the agent
// and whether anything runs it, with a ⋯ menu for who can read it and how
// its answers arrive; the messages; and the composer, one box.
// Whatever stops the caller writing (a paused or departed agent, one nobody
// asks here now, a closed conversation, a question or a
// conversation waiting for approval) is one muted line above it, as is an
// answer being waited for; a new conversation takes its title from the first
// line of its first message.
//
// The seat it goes by is the caller's in the conversation's course, from
// their memberships: the chat is beside every page, whatever course (if any)
// the page shows.
//
// Only an agent the site's agent runtime runs now is asked in the site: Core
// offers no other to be asked (conversation.respondents), and refuses a
// question to one with MCP access (mcp_agent: its owner's own tools use it)
// or one hosted on AIshie that the runtime does not run just now
// (agent_not_hosted). A conversation with one stays readable, and in place
// of the composer the opener is told why: by Core's reason when it gave one,
// and otherwise that it cannot be asked here just now (and, of their own
// agent, that its page says why).
//
// A message may carry files (attachments.ts): the draft's are kept with it,
// uploaded as they are added (the composer's paperclip, a paste, or a drop
// on the pane, where they are shown to be going while dragged over it), and
// sent with it (attachments: [{upload_token, filename}]); Core's refusal
// because of them marks them and says why under the chips. A question taken
// back to the composer brings its files back too, where they were sent from
// this page (uploaded again: an upload is attached once); otherwise it says
// to attach them again.
//
// Under the composer, one muted line says who else can read the
// conversation and where the agent sends what is written in it, with "More"
// for the whole notice (privacy.ts, AIShie-Frontend#79), which the ⋯ menu's
// "Who can read this" opens too; the first time the person starts a
// conversation, in this browser, its points are on the new conversation
// instead, until they say they have seen them or send.
//
// The ⋯ menu also downloads the conversation as a PDF (下載為 PDF): every
// message, read back to the first, laid out for paper under who wrote it and
// when, through the browser's print window (usePrintLayout).
import { computed, nextTick, onMounted, onScopeDispose, ref, watch, watchEffect } from 'vue'
import { useI18n } from 'vue-i18n'
import { ElMessage, type DropdownInstance } from 'element-plus'
import type { ConversationMessage, ConversationView, Respondent } from '@/api/types'
import AgentAvatar from '@/components/AgentAvatar.vue'
import AiBadge from '@/components/AiBadge.vue'
import AppResult from '@/components/AppResult.vue'
import AsyncState from '@/components/AsyncState.vue'
import DataFlowNotice from '@/components/DataFlowNotice.vue'
import StatusTag from '@/components/StatusTag.vue'
import { useBackCloses } from '@/composables/useBackCloses'
import { useNow } from '@/composables/useNow'
import { notifyError } from '@/composables/useErrors'
import { toApiError } from '@/composables/useAsync'
import { useDropTarget } from '@/composables/useFileDrop'
import { useSessionStore } from '@/stores/session'
import { courseLine, dateLine, usePrintLayout, type PrintRequest } from '@/composables/usePrintLayout'
import { formatDateTime, formatList } from '@/utils/format'
import { entriesHtml } from '@/utils/printLayout'
import type { ApiError } from '@/api/http'
import { chatIdempotencyKey, runtimeChat, type ChatSubmission, type ChatSnapshot } from '@/api/runtimeChat'
import { coreNow } from '@/api/clock'
import {
  availabilityOf,
  bodyProblem,
  chatStatus,
  cleanBody,
  closedConflict,
  draftKey,
  getDraft,
  groupedWith,
  lastSent,
  lastSeq,
  noteSent,
  notAskableReason,
  offeredIn,
  questionWithdrawn,
  roleIn,
  setDraft,
  titleFrom,
  type Availability,
  type ChatRole,
  type NotAskableReason,
} from './chat'
import { useChatSeat } from './seat'
import { useConversation } from './useConversation'
import { useRespondents } from './useConversationList'
import ChatComposer, { type ComposerCommand } from './ChatComposer.vue'
import { courseMentions } from './mentions'
import ChatMessage from './ChatMessage.vue'
import ChatStatusLine from './ChatStatusLine.vue'
import ChatDraft from './ChatDraft.vue'
import AskableText from './AskableText.vue'
import ChatPrivacyNotice from './ChatPrivacyNotice.vue'
import { notePrivacySeen, privacyNotice, privacySeen, type AnswerHosting, type Said } from './privacy'
import { useAnswerModels } from './useAnswerModels'
import { attachmentsFor, rememberSent, sentFilesOf } from './attachments'
import { joinParts } from '@/utils/parts'
import { scriptLanguage } from '@/utils/script'

const props = withDefaults(
  defineProps<{
    courseId: string
    /** The conversation to show; without it, a new one with respondent. */
    conversationId?: string | null
    /** The agent a new conversation is with (conversation.respondents). */
    respondent?: Respondent | null
    /** On screen: it is kept fresh (its next messages waited for) only then. */
    active?: boolean
    /** The course, as it is named beside the agent (its code), where more than one course may be shown. */
    courseLabel?: string | null
    /** Read it as staff do, whoever the caller is in it: nothing is written, a message may be withdrawn. */
    oversee?: boolean
  }>(),
  { conversationId: null, respondent: null, active: true, courseLabel: null, oversee: false },
)
const emit = defineEmits<{
  /** A new conversation was started: show it. */
  opened: [conversationId: string]
  /** Start a new conversation with the same respondent (this one is closed). */
  start: [respondent: Respondent]
  /** Something the lists show changed (started, closed). */
  changed: []
  /** Core has recorded that the caller read the conversation, as far as it is shown. */
  read: [conversationId: string]
  /** The composer's /new: a new conversation. */
  new: []
  /** The composer's /history: the caller's conversations. */
  history: []
}>()
const { t } = useI18n()
const seat = useChatSeat(() => props.courseId)
const now = useNow()

// This component is keyed by the conversation (or by whom a new one is for),
// so what it holds is for one conversation only.
/** The caller's seat while they read it on screen as one of the two taking part (set below, once their part is known). */
const reader = ref<string | null>(null)
const conv = props.conversationId
  ? useConversation({
      courseId: props.courseId,
      conversationId: props.conversationId,
      active: () => props.active,
      reader,
      onRead: () => emit('read', props.conversationId!),
    })
  : null
const selectedRespondent = props.respondent
const view = computed<ConversationView | null>(() => {
  const current = conv?.view.value ?? null
  if (!current || !selectedRespondent) return current
  // AR's DTO has the actor id, not a Core display name. Preserve the agent the
  // opener just selected while the offers refresh, rather than showing a UUID.
  const selectedId = actorIdOf(selectedRespondent)
  if (!selectedId || actorIdOf(current.respondent) !== selectedId) return current
  return {
    ...current,
    respondent: {
      ...current.respondent,
      actor_id: selectedId,
      display_name: selectedRespondent.display_name,
      owner_name: selectedRespondent.owner_name ?? current.respondent.owner_name,
    },
  } as ConversationView
})
const messages = computed<ConversationMessage[]>(() => conv?.messages.value ?? [])
/** The answer being written, as Core sends it while the agent writes (useConversation). */
const answerDraft = computed(() => conv?.draft.value ?? null)
// AR's own-conversation DTO has no Core member ids; the adapter's local opener id
// keeps authorship, withdrawal and read display consistent after the first read.
const me = computed(() => view.value?.opener.member_id ?? seat.value.memberId)
const role = computed<ChatRole>(() => {
  if (props.oversee) return 'overseer'
  return view.value ? roleIn(view.value, me.value) : 'opener'
})
watchEffect(() => {
  reader.value = props.active && view.value && role.value !== 'overseer' ? me.value : null
})

// --- Whether its agent may still be asked here -------------------------------------
// Only the opener asks, and only an agent may take no conversations in the
// site; so only then is whom the caller may ask read (and kept fresh).
const needsOffer = computed(
  () =>
    !!conv && role.value === 'opener' && view.value?.respondent.kind === 'agent' && seat.value.can('conversation_ask'),
)
const offers = useRespondents({ courseId: props.courseId, enabled: () => props.active && needsOffer.value, lazy: false })
/** Core refused a question here because nobody asks the agent in the site now. */
const refusedElsewhere = ref(false)
/** Why, as Core said; kept while the agent is not offered, and forgotten once it is again. */
const notAskableWhy = ref<NotAskableReason | null>(null)
// Until whom one may ask has been read again since.
watch(offers.items, (items) => {
  const memberId = view.value?.respondent.member_id ?? props.respondent?.member_id
  // A refresh that still omits the agent must not erase a just-received
  // refusal and resurrect the composer. Only a positive offer clears it.
  if (memberId && offeredIn(items, memberId)) {
    refusedElsewhere.value = false
    notAskableWhy.value = null
  }
})
/** Whether the opener may still ask the agent here; null while that is not known. */
const offered = computed<boolean | null>(() => {
  if (refusedElsewhere.value) return false
  const v = view.value
  if (!v || !needsOffer.value || !offers.loaded.value) return null
  return offeredIn(offers.items.value, v.respondent.member_id)
})

/** The question awaiting its answer was taken back: nothing is awaited. */
const withdrawn = computed(() => questionWithdrawn(messages.value, view.value?.opener.member_id))
const status = computed(() =>
  view.value
    ? chatStatus(view.value, props.oversee ? null : me.value, {
        now: now.value,
        empty: messages.value.length === 0,
        offered: offered.value,
        withdrawn: withdrawn.value,
      })
    : null,
)
const isDraft = computed(() => !props.conversationId)

// --- Who it is with -----------------------------------------------------------------

/** The Core actor id when the conversation discloses it; an older Core has none. */
function actorIdOf(r: object): string | null {
  const id = (r as { actor_id?: unknown }).actor_id
  return typeof id === 'string' && id ? id : null
}

interface Party {
  name: string
  kind: string
  memberId: string
  actorId: string | null
  ownerName?: string | null
  mine?: boolean
  lastSeenAt?: string | null
  answerLevel?: string | null
  seatStatus?: string | null
  available?: boolean
}
/** The one the caller talks to (for staff reading it, the respondent). */
const other = computed<Party | null>(() => {
  if (isDraft.value) {
    const r = props.respondent
    return r
      ? {
          name: r.display_name,
          kind: r.kind,
          memberId: r.member_id,
          actorId: actorIdOf(r),
          ownerName: r.owner_name,
          mine: r.is_my_delegate,
          lastSeenAt: r.last_seen_at,
          answerLevel: r.answer_level,
          available: (r as Respondent & { available?: boolean }).available,
        }
      : null
  }
  const v = view.value
  if (!v) return null
  const r = v.respondent
  const offeredAgent = offers.items.value.find((a) => a.member_id === r.member_id)
  return {
    name: offeredAgent?.display_name ?? r.display_name,
    kind: r.kind,
    memberId: r.member_id,
    actorId: actorIdOf(r),
    ownerName: r.owner_name,
    mine: role.value === 'opener' && (offeredAgent?.is_my_delegate ?? r.is_delegate_of_opener),
    lastSeenAt: offeredAgent?.last_seen_at ?? r.last_seen_at,
    answerLevel: offeredAgent?.answer_level ?? r.answer_level,
    seatStatus: r.seat_status,
    available: (offeredAgent as (Respondent & { available?: boolean }) | undefined)?.available,
  }
})
/** Whose agent it is, for the caller: said on hover, as the header has no room for it. */
const whose = computed(() => {
  const o = other.value
  if (!o || o.kind !== 'agent') return undefined
  if (o.mine) return t('common.agent.yours')
  return o.ownerName ? t('common.agent.ownersAgent', { owner: o.ownerName }) : undefined
})
/** What the agent's answers go through, when not straight out. */
const answerLevel = computed(() => {
  const l = other.value?.answerLevel
  return l && l !== 'autonomous' ? l : null
})
/** Whether this agent answers the course, independent of whether it is the caller's own delegate. */
const answersOthers = computed(() => {
  const respondent = isDraft.value ? props.respondent : null
  const memberId = respondent?.member_id ?? view.value?.respondent.member_id
  const offeredAgent = memberId ? offers.items.value.find((a) => a.member_id === memberId) : undefined
  if (typeof offeredAgent?.answers_course === 'boolean') return offeredAgent.answers_course
  if (respondent && typeof respondent.answers_course === 'boolean') return respondent.answers_course
  const v = view.value
  return !!v && !v.respondent.is_delegate_of_opener
})
/** The opener is told plainly when what they write may be repeated to others. */
// Whether an agent answers others is a data-flow fact, not a claim that those
// other members can read this conversation's AR visibility list.
const sharedNote = computed(() => role.value === 'opener' && answersOthers.value)

// --- Who reads it, and where it goes (privacy.ts) -------------------------------------
/**
 * How the agent is run, as far as the pane knows: a new conversation's
 * respondent says; of one under way, whom the opener may ask says it while
 * the agent is offered, and Core's refusal says it once it is not.
 */
const hosting = computed<AnswerHosting>(() => {
  const of = (h: string | null | undefined): AnswerHosting => (h === 'runtime' || h === 'mcp' ? h : null)
  if (isDraft.value) return of(props.respondent?.hosting)
  const memberId = view.value?.respondent.member_id
  const offer = memberId ? offers.items.value.find((r) => r.member_id === memberId) : undefined
  if (offer) return of(offer.hosting)
  if (notAskableWhy.value === 'mcp_agent') return 'mcp'
  if (notAskableWhy.value === 'agent_not_hosted') return 'runtime'
  return of((view.value?.respondent as { hosting?: string } | undefined)?.hosting)
})
/** The caller's own model detail, or another agent's safe asker-facing provider facts. */
const answer = useAnswerModels({
  courseId: props.courseId,
  name: () => (other.value?.kind === 'agent' ? other.value.name : null),
  memberId: () => (other.value?.kind === 'agent' ? other.value.memberId : null),
  actorId: () => (other.value?.kind === 'agent' ? other.value.actorId : null),
  hosting,
  mine: () => role.value === 'opener' && !!other.value?.mine && hosting.value === 'runtime',
  ready: () => !needsOffer.value || offers.loaded.value,
})
const privacy = computed(() =>
  privacyNotice({
    name: other.value?.name ?? '',
    agent: other.value?.kind === 'agent',
    visibleTo: conv?.visibleTo.value,
    answersOthers: answersOthers.value,
    hosting: hosting.value,
    models: answer.models.value,
    providerName: answer.providerName,
  }),
)
/** The same Core readers in the short line and the first-time points, formatted in the page's language. */
const privacyReaderSummary = computed(() =>
  formatList(privacy.value.readerSummary.map((s) => t(`chat.privacy.${s.key}`, s.params))),
)
function privacyText(s: Said): string {
  return t(`chat.privacy.${s.key}`, { ...s.params, readers: privacyReaderSummary.value })
}
/** The whole notice, from "More" and the ⋯ menu. */
const privacyOpen = ref(false)
const session = useSessionStore()
const actorId = computed(() => session.me?.id ?? null)
/** The points, shown on a new conversation the first time the person starts one here. */
const firstSeen = ref(privacySeen(actorId.value))
function seenPrivacy() {
  notePrivacySeen(actorId.value)
  firstSeen.value = true
}
/** Got it: the points give way to the line, and the new conversation to its ways to begin, at its foot. */
function gotPrivacy() {
  seenPrivacy()
  void nextTick(toBottom)
}
/** The one asking, with an agent: they are told, where they ask, who reads it and where it goes. */
const asksAgent = computed(() => role.value === 'opener' && other.value?.kind === 'agent')
const showsFirstPoints = computed(
  () => isDraft.value && asksAgent.value && !firstSeen.value && !openProposed.value && !refusedElsewhere.value,
)
/**
 * The line under the composer, where the caller asks: once how the agent is
 * run is known (whom they may ask read), and not while the first time's
 * points say it already.
 */
const showsPrivacyLine = computed(
  () =>
    asksAgent.value &&
    showsComposer.value &&
    !showsFirstPoints.value &&
    !(needsOffer.value && !offers.loaded.value && !offers.error.value),
)

// --- Messages -------------------------------------------------------------------------

function authorName(m: ConversationMessage): string {
  if (m.author_member_id === me.value) return t('common.labels.you')
  const v = view.value
  if (!v) return ''
  return m.author_member_id === v.opener.member_id ? v.opener.display_name : v.respondent.display_name
}
const fromOpener = (m: ConversationMessage) => m.author_member_id === view.value?.opener.member_id
const canRetract = (m: ConversationMessage) =>
  seat.value.writable && !m.retracted && role.value === 'opener' && pendingQuestion.value?.id === m.id
/** Whether a message follows the one before it closely, by the same author: its name is not said again. */
const grouped = (i: number) => groupedWith(messages.value[i - 1], messages.value[i]!)
/**
 * The question the caller asked last, while it waits for its answer: it may
 * be taken back to the composer, changed and sent again (it is withdrawn,
 * which no agent answers).
 */
const pendingQuestion = computed<ConversationMessage | null>(() => {
  const last = messages.value.at(-1)
  if (!last || role.value !== 'opener' || !seat.value.writable) return null
  if (last.author_member_id !== me.value || last.retracted || !last.body) return null
  return status.value?.state === 'awaiting_answer' ? last : null
})

// --- Scrolling: kept at the newest while the reader is there -----------------------

const scroller = ref<HTMLElement | null>(null)
let atBottom = true
function onScroll() {
  const el = scroller.value
  if (!el) return
  atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 80
}
function toBottom() {
  const el = scroller.value
  if (el) el.scrollTop = el.scrollHeight
}
watch(
  () =>
    [
      lastSeq(messages.value),
      status.value?.typing,
      status.value?.notice?.kind,
      answerDraft.value?.version,
    ] as const,
  (_, old) => {
    const first = !old || old[0] === null
    const mineLast = messages.value.at(-1)?.author_member_id === me.value
    if (first || atBottom || mineLast) void nextTick(toBottom)
  },
  { flush: 'post' },
)
/**
 * The first time's points, brought into view whole on a new conversation:
 * scrolled down until their foot (More, Got it) shows, never past their top.
 */
const firstPoints = ref<HTMLElement | null>(null)
function revealFirstPoints() {
  const el = scroller.value
  const box = firstPoints.value
  if (!el || !box) return
  const view = el.getBoundingClientRect()
  const b = box.getBoundingClientRect()
  const below = b.bottom - view.bottom
  if (below > 0) el.scrollTop += Math.min(below, Math.max(0, b.top - view.top))
}
// A conversation opens on its newest message, a new one on its ways to
// begin; the first time, on the points instead, whole.
onMounted(() => void nextTick(showsFirstPoints.value ? revealFirstPoints : toBottom))

async function older() {
  if (!conv) return
  const el = scroller.value
  const before = el ? el.scrollHeight - el.scrollTop : 0
  await conv.loadOlder()
  await nextTick()
  // Keep the message that was at the top where it was.
  if (el) el.scrollTop = el.scrollHeight - before
}

// --- Writing -----------------------------------------------------------------------------

const key = draftKey(props.courseId, props.conversationId, props.respondent?.member_id)
const draft = ref(getDraft(key))
// Kept as it changes: a command (/history) may take the pane away in the same tick.
watch(draft, (v) => setDraft(key, v), { flush: 'sync' })
const composer = ref<InstanceType<typeof ChatComposer> | null>(null)
/** The files attached to the draft, kept with it as its text is. */
const files = attachmentsFor(key, props.courseId)

const opening = ref(false)
const asking = ref(false)
const sending = computed(() => opening.value || asking.value)
let openKey: string | null = null
let askKey: string | null = null
// An unanswered call is retried under the same AR key; editing starts a new intention.
watch(draft, () => {
  openKey = null
  askKey = null
})
const openProposed = ref(false)

const writeBlocked = computed(() => {
  if (!seat.value.writable) return true
  if (isDraft.value) return !props.respondent || openProposed.value || refusedElsewhere.value
  if (!conv?.loaded.value) return true
  // An AR write is authorized again by the server. While the offers read is
  // unknown, keep the composer usable rather than a permanent loading lock;
  // a positive refusal still becomes the elsewhere/read-only state below.
  return !!status.value?.block
})
/** The caller writes nothing here: staff reading it, or the one asked in it. */
const readOnly = computed(() => {
  const b = status.value?.block
  return b === 'overseer' || b === 'respondent'
})
/** In place of the composer, why its agent is asked nothing here. */
const elsewhere = computed(() => (isDraft.value ? refusedElsewhere.value : status.value?.block === 'elsewhere'))
/** The composer is there: the conversation is open (or starting), and the caller writes in it. */
const showsComposer = computed(
  () =>
    status.value?.state !== 'closed' && !(isDraft.value && openProposed.value) && !readOnly.value && !elsewhere.value,
)
const placeholder = computed(() => t('chat.composer.askPlaceholder', { name: other.value?.name ?? '' }))
const blockText = computed(() => (seat.value.writable ? '' : t('chat.blocked.archived')))

/**
 * Nobody asks the agent in the site now after all (Core refused a question
 * to it, saying why): the composer gives way to why, and the lists are read
 * again, where it is no longer offered.
 */
function noteElsewhere(reason: NotAskableReason) {
  refusedElsewhere.value = true
  notAskableWhy.value = reason
  void offers.refresh()
  emit('changed')
}

/**
 * Tells the person why a question was refused (because of its files, under
 * the chips; closed meanwhile, in words of its own), then reads again.
 */
function refused(err: ApiError | null) {
  if (!err) return
  if (files.refused(err)) return
  if (closedConflict(err)) ElMessage({ type: 'warning', message: t('chat.conflict.closed'), duration: 6000 })
  else notifyError(err)
  const notAskable = notAskableReason(err)
  if (notAskable) noteElsewhere(notAskable)
  if (err.code === 'conflict') {
    void conv?.refresh()
    emit('changed')
  }
}

function applySnapshot(out: ChatSnapshot) {
  conv?.accept(out)
  emit('changed')
}
function noteSubmission(submission: ChatSubmission | undefined) {
  // A proposal is a successful accepted outcome; approval, never this response,
  // is what later schedules a question or publishes an answer.
  if (submission?.status === 'proposed') {
    ElMessage({ type: 'success', message: t('chat.state.questionPending') })
  } else if (submission?.status === 'executed' && submission.approval_id && submission.review_state === 'pending') {
    // pending_review has already executed, and separately enters the review queue.
    ElMessage({ type: 'info', message: t('common.outcome.pendingReview') })
  }
}
const toError = (e: unknown) => toApiError(e)

/**
 * Sends the draft, with the files attached to it, once they are all up (the
 * composer asks for words to go with files alone, and sends nothing then).
 */
async function send() {
  if (writeBlocked.value || sending.value || files.block.value || bodyProblem(draft.value)) return
  const body = cleanBody(draft.value)
  const attachments = files.payload()
  const withFiles = attachments.length ? { attachment_ids: attachments.map((a) => a.upload_token) } : {}
  const sentFiles = files.files()
  if (isDraft.value) {
    const r = props.respondent
    if (!r) return
    opening.value = true
    try {
      const title = titleFrom(body)
      openKey ??= chatIdempotencyKey()
      const out = await runtimeChat.create(props.courseId, {
        agent_id: r.member_id,
        body,
        ...withFiles,
        ...(title ? { title } : {}),
        idempotency_key: openKey,
      })
      openKey = null
      draft.value = ''
      files.clear()
      noteSent(body)
      seenPrivacy()
      rememberSent(out.message.id, sentFiles)
      noteSubmission(out.submission)
      emit('changed')
      emit('opened', out.conversation.id)
    } catch (e) {
      const err = toError(e)
      if (!files.refused(err)) {
        notifyError(err)
        const notAskable = notAskableReason(err)
        if (notAskable) noteElsewhere(notAskable)
      }
    } finally {
      opening.value = false
    }
    return
  }
  if (!conv || !props.conversationId || role.value !== 'opener') return
  asking.value = true
  try {
    askKey ??= chatIdempotencyKey()
    const out = await runtimeChat.ask(props.courseId, props.conversationId, {
      body,
      ...withFiles,
      idempotency_key: askKey,
    })
    askKey = null
    draft.value = ''
    files.clear()
    noteSent(body)
    const sent = [...out.messages].reverse().find((m) => m.role === 'user')
    rememberSent(sent?.id, sentFiles)
    applySnapshot(out)
    noteSubmission(out.submission)
    composer.value?.focus()
  } catch (e) {
    refused(toError(e))
  } finally {
    asking.value = false
  }
}

// --- Files dropped on the pane --------------------------------------------------------
/** Files may be attached here now: the caller writes, and nothing stops them. */
const canTakeFiles = computed(() => showsComposer.value && !writeBlocked.value && !sending.value)
function takeFiles(list: File[], folders = 0) {
  if (!canTakeFiles.value) return
  void files.add(list, folders)
  composer.value?.focus()
}
const drop = useDropTarget({ enabled: () => canTakeFiles.value, onFiles: takeFiles })
const dropOver = computed(() => drop.over.value && canTakeFiles.value)
defineExpose({ canTakeFiles, takeFiles })

/**
 * Takes the question waiting for its answer back to the composer: it is
 * withdrawn (conversation.retract, as its author), which no agent answers
 * (Core leaves it out of the inbox and refuses an answer to it, and a
 * runtime stops the answer it was writing), and its words are put back
 * where they can be changed and sent again. To stop the wait, or to edit.
 */
const withdrawing = ref<string | null>(null)
async function withdrawToComposer(m: ConversationMessage, why: 'edit' | 'stop') {
  if (!conv || !m.body || withdrawing.value) return
  const body = m.body
  withdrawing.value = m.id
  try {
    const out = await runtimeChat.withdraw(props.courseId, props.conversationId!, m.id)
    const hadFiles = !!m.attachments?.length
    const again = hadFiles ? sentFilesOf(m.id) : null
    conv.markRetracted(m.id, me.value, null)
    applySnapshot(out)
    draft.value = cleanBody(draft.value) ? `${body}\n\n${draft.value}` : body
    // Its files come back with it where they were sent from here, uploaded again.
    if (again?.length) void files.add(again)
    const said = t(why === 'stop' ? 'chat.stop.done' : 'chat.edit.done', { name: other.value?.name ?? '' })
    ElMessage({
      type: 'info',
      message: hadFiles ? `${said} ${t(again?.length ? 'chat.attach.readded' : 'chat.attach.reattach')}` : said,
      duration: 6000,
    })
    void nextTick(() => composer.value?.focus())
  } catch (e) {
    notifyError(toError(e))
  } finally {
    withdrawing.value = null
  }
}

/** Stops waiting: the question awaiting its answer, taken back to the composer (withdrawToComposer). */
function stop() {
  const q = pendingQuestion.value
  if (q) void withdrawToComposer(q, 'stop')
}

// --- The line that says an answer is being waited for -----------------------------------
/** When the question awaiting its answer was asked, on Core's clock: the line counts from it. */
const askedAt = computed(() => {
  const last = messages.value.at(-1)
  const at = last ? Date.parse(last.created_at) : NaN
  return Number.isFinite(at) ? at : null
})
/** The one-second clock runs only while an unanswered question has no draft to show. */
const slowNow = ref(coreNow())
let slowTimer: ReturnType<typeof setInterval> | null = null
const waitingWithoutDraft = () => !!pendingQuestion.value && !!status.value?.typing && !answerDraft.value
watch(
  waitingWithoutDraft,
  (on) => {
    if (slowTimer !== null) clearInterval(slowTimer)
    slowTimer = null
    slowNow.value = coreNow()
    if (on) slowTimer = setInterval(() => (slowNow.value = coreNow()), 1000)
  },
  { immediate: true },
)
onScopeDispose(() => {
  if (slowTimer !== null) clearInterval(slowTimer)
})
const showNoResponse = computed(
  () => waitingWithoutDraft() && askedAt.value !== null && slowNow.value - askedAt.value >= 20_000,
)

/** The agent at work, where something runs it; else only that it is waited for. */
const statusLabel = computed(() => {
  const n = status.value?.notice
  const name = other.value?.name ?? ''
  if (n?.kind === 'waiting' && n.availability !== 'online') return t('chat.typing', { name })
  return t('chat.status.thinking')
})
const statusSub = computed(() => {
  const n = status.value?.notice
  return n?.kind === 'waiting' && n.approval ? t('chat.state.waitingApproval') : null
})

const retracting = ref<string | null>(null)
async function retract(m: ConversationMessage) {
  if (!conv || !props.conversationId || m.id !== pendingQuestion.value?.id) return
  retracting.value = m.id
  try {
    const out = await runtimeChat.withdraw(props.courseId, props.conversationId, m.id)
    conv.markRetracted(m.id, me.value, null)
    applySnapshot(out)
    ElMessage({ type: 'success', message: t('chat.retract.done') })
  } catch (e) {
    notifyError(toError(e))
  } finally {
    retracting.value = null
  }
}

/** A new conversation with the one this closed conversation was with. */
function startAgain() {
  const r = view.value?.respondent
  if (!r) return
  emit('start', {
    actor_id: r.actor_id,
    member_id: r.member_id,
    display_name: r.display_name,
    kind: r.kind,
    role: r.role,
    is_my_delegate: r.is_delegate_of_opener,
    // Someone else's agent answers the opener only if it answers the course.
    answers_course: r.kind === 'agent' && !r.is_delegate_of_opener,
    // Only an agent the site's runtime runs is asked here.
    hosting: 'runtime',
    owner_name: r.owner_name,
    last_seen_at: r.last_seen_at,
    answer_level: r.answer_level,
  })
}

// --- What the composer offers beyond writing ------------------------------------------------
/** The slash commands: a new conversation, the history, and closing this one where the caller may. */
const commands = computed<ComposerCommand[]>(() => [
  { name: 'new', label: t('chat.commands.new') },
  { name: 'history', label: t('chat.commands.history') },
])
function onCommand(name: string) {
  if (name === 'new') emit('new')
  else if (name === 'history') emit('history')
}
/** What ↑ brings back: the last message sent from this page, else the caller's last one here. */
const recall = computed(() => {
  const sent = lastSent()
  if (sent) return sent
  const mine = [...messages.value].reverse().find((m) => m.author_member_id === me.value && !m.retracted && m.body)
  return mine?.body ?? null
})
/** What @ offers: the course's assignments and materials, as the caller may read them. */
const loadMentions = () => courseMentions(props.courseId)

/** A new conversation's first words, offered to start with. */
const suggestions = computed(() => [
  t('chat.suggestions.explainAssignment'),
  t('chat.suggestions.checkReasoning'),
  t('chat.suggestions.summarizeWeek'),
  t('chat.suggestions.practice'),
])
function suggest(text: string) {
  draft.value = text
  void nextTick(() => composer.value?.focus())
}

// --- The ⋯ menu: who can read it, how its answers arrive ---------------------------------

/** The menu, closed as the pane goes off screen (an agent's log closed by back, say), rather than left over the page. */
const menu = ref<DropdownInstance | null>(null)
watch(
  () => props.active,
  (on) => {
    if (!on) menu.value?.handleClose()
  },
)
// Who reads it and where it goes, opened from the menu or "More": over the chat's sheet or an agent's log, back closes it first.
useBackCloses(privacyOpen, () => (privacyOpen.value = false))
function onMenu(command: string) {
  if (command === 'readers') privacyOpen.value = true
  else if (command === 'print') void printer.print(transcript)
}

// Downloaded as a PDF: every message, the earliest read first (a page at a time, as the pane reads them).
const printer = usePrintLayout()
/** The most pages of older messages read for a transcript. */
const TRANSCRIPT_PAGES = 50
async function transcript(): Promise<PrintRequest> {
  let complete = true
  if (conv) {
    for (let page = 0; conv.hasOlder.value && page < TRANSCRIPT_PAGES; page++) {
      while (conv.loadingOlder.value) await new Promise((resolve) => setTimeout(resolve, 100))
      if (!conv.hasOlder.value) break
      await conv.loadOlder()
      if (conv.olderError.value) break
    }
    complete = !conv.hasOlder.value
  }
  const v = view.value
  const name = other.value?.name ?? ''
  const list = messages.value
  const n = list.length
  return {
    title: v?.title || t('preview.print.conversationWith', { name }),
    lines: [
      v?.title ? t('preview.print.conversationWith', { name }) : null,
      courseLine(props.courseId),
      joinParts([dateLine(list[0]?.created_at ?? v?.created_at), t('preview.print.messages', { n }, n)]),
      complete ? null : t('preview.print.partial'),
    ],
    body: {
      html: entriesHtml(
        list.map((m) => ({
          who: authorName(m),
          when: formatDateTime(m.created_at),
          note: m.retracted ? t('preview.print.withdrawn') : null,
          markdown: !m.retracted && !fromOpener(m) ? (m.body ?? '') : null,
          text: !m.retracted && fromOpener(m) ? (m.body ?? '') : null,
          files: m.attachments?.length
            ? t('preview.print.files', { names: formatList(m.attachments.map((a) => a.filename)) })
            : null,
        })),
      ),
    },
  }
}

// --- What the line above the composer says -------------------------------------------

/** Why the agent cannot answer now (whether anything runs it is said beside its name, not here). */
function availabilityText(a: Availability, name: string): string {
  switch (a) {
    case 'gone':
      return t('chat.availability.gone', { name })
    case 'paused':
      return t('chat.availability.paused', { name })
    case 'notAnswering':
      return t('chat.availability.notAnswering', { name })
  }
  return ''
}
/**
 * What the opener is told of an agent nobody asks here now: why, by Core's
 * reason when it gave one; of their own agent, that its page says why.
 */
function elsewhereNotice(mine: boolean) {
  return {
    type: 'info' as const,
    text: t(`common.agent.notAskable.${notAskableWhy.value ?? 'unknown'}`),
    sub: mine ? t('common.agent.notAskable.yours') : undefined,
  }
}
const notice = computed<{ type: 'info' | 'warning' | 'success'; text: string; sub?: string } | null>(() => {
  const n = status.value?.notice
  const name = other.value?.name ?? ''
  if (isDraft.value) {
    if (openProposed.value) return null
    if (refusedElsewhere.value) return elsewhereNotice(!!props.respondent?.is_my_delegate)
    return null
  }
  if (!n) return null
  switch (n.kind) {
    case 'waiting':
      // Said by the status line in the messages instead.
      return null
    case 'unavailable':
      return { type: 'warning', text: availabilityText(n.availability, name) }
    case 'elsewhere':
      return elsewhereNotice(!!view.value?.respondent.is_delegate_of_opener)
    case 'pendingApproval':
      return { type: 'info', text: t('chat.state.answerPending') }
    case 'withdrawn':
      return { type: 'info', text: t('chat.state.withdrawn', { name }) }
    case 'start':
      return { type: 'info', text: t('chat.state.start', { name }) }
    case 'overseeing':
      return { type: 'info', text: t('chat.state.overseeing') }
    case 'readOnly':
      return { type: 'info', text: t('chat.state.readOnly') }
    case 'closed':
      return null
  }
  return null
})
const closedReason = computed(() => {
  const n = status.value?.notice
  if (n?.kind !== 'closed' || !n.reason) return null
  // AR's canonical close has this internal marker, not a user-written reason.
  if ('text' in n.reason && n.reason.text === 'closed_by_opener') return null
  return 'code' in n.reason
    ? t(`enums.closedReason.${n.reason.code}`)
    : t('chat.closed.said', { reason: n.reason.text })
})
const canStartAgain = computed(
  () =>
    role.value === 'opener' &&
    view.value?.respondent.kind === 'agent' &&
    seat.value.can('conversation_ask') &&
    seat.value.writable &&
    offered.value !== false,
)
/**
 * A closed conversation with an agent that is asked nothing here now, though
 * its seat is there and it may answer: said instead of offering another.
 */
const closedElsewhere = computed(() => {
  const v = view.value
  if (!v || status.value?.state !== 'closed' || offered.value !== false) return false
  const a = availabilityOf(v.respondent, now.value)
  return a !== 'gone' && a !== 'paused' && a !== 'notAnswering'
})
/** The closed conversation's one line: that it is closed, why, and whether its agent is asked anything here. */
const closedLine = computed(() => {
  const parts = [{ class: 'chat-pane__closed-title', text: t('chat.closed.title') }]
  if (closedReason.value) parts.push({ class: 'chat-pane__closed-reason', text: closedReason.value })
  if (closedElsewhere.value)
    parts.push({
      class: 'chat-pane__closed-elsewhere',
      text: t(`common.agent.notAskable.${notAskableWhy.value ?? 'unknown'}`),
    })
  return parts
})
</script>

<template>
  <div class="chat-pane" :class="{ 'is-drop-over': dropOver }" v-on="drop.handlers">
    <div v-if="dropOver" class="chat-pane__drop" aria-hidden="true">
      <el-icon><Paperclip /></el-icon>
      <span>{{ t('chat.attach.dropHere') }}</span>
    </div>
    <header class="chat-pane__head">
      <!--
        One row: the agent (its avatar, name and "AI"), whether it can be asked now, and a closed
        conversation's state; its title on hover. Only the course and the name give way to a narrow
        panel: the "AI" and whether it can be asked stay whole. Whose agent it is is said on hover.
      -->
      <div class="chat-pane__name-row" :title="view?.title || undefined">
        <AgentAvatar v-if="other?.kind === 'agent' && role !== 'overseer'" :name="other.name" size="small" />
        <span class="chat-pane__name">
          <template v-if="courseLabel"
            ><span class="chat-pane__course">{{ courseLabel }}</span
            >{{ t('common.sep') }}</template
          >
          <span
            v-if="role === 'overseer' && view"
            :lang="scriptLanguage(`${view.opener.display_name} ${view.respondent.display_name}`)"
          >
            {{ t('chat.between', { opener: view.opener.display_name, respondent: view.respondent.display_name }) }}
          </span>
          <span v-else :lang="scriptLanguage(other?.name)">{{ other?.name ?? '' }}</span>
        </span>
        <AiBadge v-if="other?.kind === 'agent'" class="chat-pane__ai" />
        <!-- Not said of an agent nobody can ask here now: whether something runs it tells nothing of that. -->
        <span v-if="other?.kind === 'agent' && !elsewhere" class="chat-pane__presence"
          ><AskableText
            :who="{
              kind: other.kind,
              last_seen_at: other.lastSeenAt,
              answer_level: other.answerLevel,
              seat_status: other.seatStatus,
            }"
            :available="other.available"
            :name="other.name"
            :whose="whose"
        /></span>
        <StatusTag v-if="status?.state === 'closed'" vocab="conversationState" :value="status.state" />
      </div>
      <div class="chat-pane__head-actions">
        <slot name="actions" />
        <el-dropdown ref="menu" trigger="click" placement="bottom-end" popper-class="chat-pane__menu" @command="onMenu">
          <el-button
            text
            size="small"
            class="chat-pane__more app-icon-button"
            :aria-label="t('chat.menu.label')"
            :title="t('chat.menu.label')"
          >
            <el-icon aria-hidden="true"><MoreFilled /></el-icon>
          </el-button>
          <template #dropdown>
            <el-dropdown-menu>
              <el-dropdown-item command="readers">
                <el-icon aria-hidden="true"><View /></el-icon>{{ t('chat.visibleTo.button') }}
              </el-dropdown-item>
              <el-dropdown-item v-if="conv && messages.length" command="print" :disabled="printer.busy.value">
                <el-icon aria-hidden="true"><Printer /></el-icon>{{ t('preview.print.button') }}
              </el-dropdown-item>
              <el-dropdown-item v-if="answerLevel" disabled class="chat-pane__menu-level">
                <el-icon aria-hidden="true"><Stamp /></el-icon>{{ t(`enums.answerLevel.${answerLevel}`) }}
              </el-dropdown-item>
            </el-dropdown-menu>
          </template>
        </el-dropdown>
      </div>
    </header>

    <el-dialog
      v-model="privacyOpen"
      :title="t(other?.kind === 'agent' ? 'chat.privacy.title' : 'chat.visibleTo.title')"
      width="min(440px, calc(100vw - 32px))"
      append-to-body
      align-center
      class="chat-pane__readers"
    >
      <ChatPrivacyNotice :notice="privacy" :show-readers-heading="other?.kind === 'agent'" />
    </el-dialog>

    <div ref="scroller" class="chat-pane__messages" @scroll.passive="onScroll">
      <p v-if="conv && sharedNote" class="chat-pane__shared">{{ t('chat.visibleTo.sharedNote') }}</p>
      <template v-if="conv">
        <AsyncState :loading="conv.loading.value && !conv.loaded.value" :error="conv.error.value" @retry="conv.load()">
          <div v-if="conv.hasOlder.value" class="chat-pane__older">
            <el-button link size="small" :loading="conv.loadingOlder.value" @click="older">
              {{ t('chat.older') }}
            </el-button>
            <span v-if="conv.olderError.value" class="chat-pane__older-error">{{ t('chat.olderFailed') }}</span>
          </div>
          <div v-if="conv.loaded.value && !messages.length" class="chat-pane__empty app-muted">
            {{ role === 'opener' ? t('chat.empty.opener', { name: other?.name ?? '' }) : t('chat.empty.other') }}
          </div>
          <ul class="chat-pane__list" :aria-label="t('chat.messagesLabel')">
            <li v-for="(m, i) in messages" :key="m.id" :class="{ 'is-grouped': grouped(i) }">
              <ChatMessage
                :message="m"
                :course-id="courseId"
                :author-name="authorName(m)"
                :from-opener="fromOpener(m)"
                :mine="m.author_member_id === me"
                :my-member-id="me"
                :grouped="grouped(i)"
                :can-retract="canRetract(m)"
                :retracting="retracting === m.id"
                :can-edit="pendingQuestion?.id === m.id"
                :editing="withdrawing === m.id"
                @retract="retract(m)"
                @edit="withdrawToComposer(m, 'edit')"
              />
            </li>
            <li v-if="status?.typing && answerDraft" class="chat-pane__typing chat-pane__draft">
              <ChatDraft :draft="answerDraft" :author-name="other?.name ?? ''" :since="askedAt" />
            </li>
            <li v-else-if="status?.typing" class="chat-pane__typing">
              <ChatStatusLine :label="statusLabel" :since="askedAt" :sub="statusSub" />
              <div v-if="showNoResponse" class="chat-pane__no-response" role="status">
                <span>{{ t('chat.noResponse') }}</span>
                <el-button link type="primary" size="small" :loading="!!withdrawing" @click="stop">
                  {{ t('chat.withdrawQuestion') }}
                </el-button>
              </div>
            </li>
          </ul>
        </AsyncState>
      </template>
      <template v-else-if="respondent">
        <div v-if="openProposed" class="chat-pane__intro">
          <AppResult
            kind="waiting"
            class="chat-pane__proposed"
            :title="t('chat.proposed.title')"
            :sub-title="t('chat.proposed.body', { name: respondent.display_name })"
          >
            <template #extra>
              <router-link :to="{ name: 'course-my-actions', params: { courseId } }">
                <el-button class="chat-pane__my-actions">{{ t('chat.myActions') }}</el-button>
              </router-link>
            </template>
          </AppResult>
        </div>
        <div v-else class="chat-pane__intro chat-pane__start">
          <p class="chat-pane__start-title">{{ t('chat.new.intro', { name: respondent.display_name }) }}</p>
          <p v-if="respondent.is_my_delegate" class="app-muted">{{ t('chat.new.yourAgent') }}</p>
          <p v-if="sharedNote" class="chat-pane__shared">{{ t('chat.visibleTo.sharedNote') }}</p>
          <section
            v-if="showsFirstPoints"
            ref="firstPoints"
            class="chat-pane__privacy-first"
            aria-labelledby="chat-pane-privacy-first"
          >
            <DataFlowNotice heading="h3" title-id="chat-pane-privacy-first" :title="t('chat.privacy.firstTitle')">
              <ul>
                <li v-for="p in privacy.points" :key="p.key">{{ privacyText(p) }}</li>
              </ul>
              <div class="chat-pane__privacy-first-actions">
                <el-button link type="primary" size="small" @click="privacyOpen = true">
                  {{ t('chat.privacy.more') }}
                </el-button>
                <el-button size="small" @click="gotPrivacy">{{ t('chat.privacy.gotIt') }}</el-button>
              </div>
            </DataFlowNotice>
          </section>
          <div
            v-if="!writeBlocked"
            class="chat-pane__suggestions"
            role="group"
            :aria-label="t('chat.suggestions.title')"
          >
            <p class="chat-pane__suggestions-title">{{ t('chat.suggestions.title') }}</p>
            <button v-for="s in suggestions" :key="s" type="button" class="chat-pane__suggestion" @click="suggest(s)">
              <span class="chat-pane__suggestion-text">{{ s }}</span>
              <el-icon class="chat-pane__suggestion-go" aria-hidden="true"><ArrowRight /></el-icon>
            </button>
          </div>
        </div>
      </template>
    </div>

    <footer class="chat-pane__foot">
      <div v-if="conv && conv.failures.value >= 2" class="chat-pane__trouble">
        <el-icon aria-hidden="true"><WarningFilled /></el-icon>{{ t('chat.trouble') }}
      </div>
      <!-- Whatever stops the caller writing, or an answer awaited: one muted line. -->
      <p
        v-if="notice"
        class="chat-pane__notice"
        :class="[`is-${notice.type}`, { 'is-elsewhere': elsewhere, 'is-alone': readOnly }]"
        role="status"
      >
        {{ notice.text }}
        <span v-if="notice.sub" class="chat-pane__notice-sub">{{ notice.sub }}</span>
      </p>

      <div v-if="status?.state === 'closed'" class="chat-pane__closed" role="status">
        <p class="chat-pane__closed-text">
          <template v-for="(part, i) in closedLine" :key="part.class"
            >{{ i ? ' ' : '' }}<span :class="part.class">{{ part.text }}</span></template
          >
        </p>
        <el-button v-if="canStartAgain" link type="primary" size="small" @click="startAgain">
          {{ t('chat.closed.startNew') }}
        </el-button>
      </div>
      <template v-else-if="!(isDraft && openProposed)">
        <p v-if="blockText" class="chat-pane__blocked">{{ blockText }}</p>
        <ChatComposer
          v-if="!readOnly && !elsewhere"
          ref="composer"
          v-model="draft"
          :placeholder="placeholder"
          :disabled="writeBlocked"
          :pending="sending"
          :stoppable="!!pendingQuestion && !!status?.typing"
          :stopping="!!withdrawing"
          :recall="recall"
          :commands="commands"
          :load-mentions="loadMentions"
          :attachments="files"
          :name="other?.name ?? ''"
          @send="send"
          @stop="stop"
          @command="onCommand"
        />
        <div v-if="showsPrivacyLine" class="chat-pane__privacy">
          <DataFlowNotice compact>
            <span class="chat-pane__privacy-text" :title="privacyText(privacy.line)">{{
              t(`chat.privacy.${privacy.line.key}`, { ...privacy.line.params, readers: privacyReaderSummary })
            }}</span>
            <el-button
              link
              size="small"
              class="chat-pane__privacy-more"
              :aria-label="t('chat.privacy.moreLabel')"
              @click="privacyOpen = true"
              >{{ t('chat.privacy.more') }}</el-button
            >
          </DataFlowNotice>
        </div>
      </template>
    </footer>
  </div>
</template>

<style scoped>
.chat-pane {
  position: relative;
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
}
/* Files dragged over the pane: where they go, over all of it. */
.chat-pane__drop {
  position: absolute;
  inset: 6px;
  z-index: 6;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  border: 2px dashed var(--el-color-primary);
  border-radius: var(--app-radius);
  background: color-mix(in srgb, var(--el-bg-color) 86%, transparent);
  color: var(--el-color-primary);
  font-size: var(--app-text-md);
  font-weight: 500;
  pointer-events: none;
}
.chat-pane__drop .el-icon {
  font-size: var(--app-text-2xl);
}
/* One compact row, as an editor's agent chat has it, ruled under. */
.chat-pane__head {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 44px;
  padding: 6px 8px 6px 16px;
  border-bottom: var(--app-rule);
}
.chat-pane__name-row {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 8px;
  white-space: nowrap;
}
.chat-pane__course {
  font-size: var(--app-text-xs);
  font-weight: var(--app-weight-strong);
  color: var(--app-indigo);
}
.chat-pane__name {
  /* However narrow the panel, the name keeps room to be read. */
  min-width: 4em;
  overflow: hidden;
  text-overflow: ellipsis;
  font-size: var(--app-text-md);
  font-weight: var(--app-weight-strong);
}
/* The "AI" and whether it can be asked stay whole; a long name gives way first. */
.chat-pane__ai,
.chat-pane__presence {
  flex-shrink: 0;
}
.chat-pane__presence :deep(.askable) {
  font-size: var(--app-text-xs);
}
.chat-pane__head-actions {
  display: flex;
  align-items: center;
  gap: 2px;
  flex-shrink: 0;
}
.chat-pane__head-actions .el-button + .el-button,
.chat-pane__head-actions .el-button + .el-dropdown {
  margin-left: 0;
}
/* What it says of a conversation, muted: that an agent that answers others may repeat what is written. */
.chat-pane__shared {
  margin: 0 0 12px;
  font-size: var(--app-text-xs);
  line-height: var(--app-lh-ui);
  color: var(--el-text-color-secondary);
}
.chat-pane__intro .chat-pane__shared {
  margin-top: 8px;
}
/* Under the composer: who else reads it and where it goes, with More for the whole notice, after the shield. */
.chat-pane__privacy {
  margin: 6px 2px 0;
  font-size: var(--app-text-xs);
  line-height: var(--app-lh-ui);
  color: var(--el-text-color-secondary);
  overflow-wrap: anywhere;
}
.chat-pane__privacy :deep(.data-flow__body) {
  display: flex;
  align-items: baseline;
  min-width: 0;
}
.chat-pane__privacy-text {
  display: block;
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.chat-pane__privacy-more.el-button {
  flex-shrink: 0;
  height: auto;
  margin-left: 4px;
  padding: 0;
  font-size: var(--app-text-xs);
  line-height: inherit;
  vertical-align: baseline;
}
/*
 * The first time: its points on the new conversation, under who it is with, said
 * where data goes as everywhere (DataFlowNotice).
 */
.chat-pane__privacy-first {
  max-width: var(--app-measure);
  margin-top: 14px;
  font-size: var(--app-text-sm);
  line-height: var(--app-lh-ui);
}
.chat-pane__privacy-first .data-flow {
  font-size: inherit;
  line-height: inherit;
}
.chat-pane__privacy-first ul {
  margin: 4px 0 0;
  padding-left: 18px;
}
.chat-pane__privacy-first li + li {
  margin-top: 2px;
}
.chat-pane__privacy-first-actions {
  display: flex;
  align-items: center;
  justify-content: flex-start;
  gap: 12px;
  margin-top: 8px;
}
.chat-pane__privacy-first-actions .el-button + .el-button {
  margin-left: 0;
}
.chat-pane__messages {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 12px 16px;
  overscroll-behavior: contain;
}
.chat-pane__older {
  display: flex;
  justify-content: center;
  align-items: center;
  gap: 8px;
  margin-bottom: 8px;
}
.chat-pane__older-error {
  font-size: var(--app-text-xs);
  color: var(--el-color-danger);
}
.chat-pane__empty,
.chat-pane__intro {
  padding: 24px 0;
  line-height: var(--app-lh-text);
}
.chat-pane__intro p {
  margin: 0 0 8px;
}
/* A conversation waiting for approval: the intro's own room is the result's, and My actions, a text button that
   starts its line, takes back its room at its left, so that its words start under the title's glyph. */
.el-result.chat-pane__proposed {
  padding: 0;
}
.el-button.chat-pane__my-actions {
  padding-inline: var(--app-space-sm);
  margin-inline-start: calc(-1 * var(--app-space-sm));
}
/* A new conversation, at the pane's left as the page's text is: who it is with, then a few ways to begin, which
   fill the box, as rows of words between rules. */
.chat-pane__start {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  padding: 24px 0 16px;
}
.chat-pane__start-title {
  max-width: var(--app-measure);
  font-size: var(--app-text-lg);
  line-height: var(--app-lh-text);
  color: var(--app-ink-2);
}
.chat-pane__suggestions {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  margin-top: 18px;
}
.chat-pane__suggestions-title {
  margin: 0 0 6px !important;
  font-size: var(--app-text-sm);
  font-weight: var(--app-weight-strong);
  color: var(--app-ink-2);
}
/* Each a row a finger or the pointer takes, ending in its › as an operable row does (the agents to ask, a row
   that opens something): on a touch screen nothing else says it can be pressed. It puts its words in the box. */
.chat-pane__suggestion {
  display: flex;
  align-items: center;
  gap: var(--app-space-sm);
  padding: 10px 8px;
  border: none;
  border-top: var(--app-rule);
  border-radius: 0;
  background: transparent;
  color: var(--app-ink);
  font: inherit;
  font-size: var(--app-text-md);
  line-height: 1.4;
  text-align: left;
  cursor: pointer;
  transition:
    color 0.15s,
    background-color 0.15s;
}
.chat-pane__suggestion:last-child {
  border-bottom: var(--app-rule);
}
.chat-pane__suggestion-text {
  flex: 1;
  min-width: 0;
}
.chat-pane__suggestion-go {
  flex-shrink: 0;
  color: var(--el-color-primary);
}
.chat-pane__suggestion:hover {
  background: var(--el-fill-color-light);
  color: var(--app-indigo);
}
.chat-pane__suggestion:focus-visible {
  outline-offset: -2px;
}
.chat-pane__list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
}
/* A run of messages by one author sits close; a new author, further apart. */
.chat-pane__list > li + li {
  margin-top: 14px;
}
.chat-pane__list > li.is-grouped {
  margin-top: 0;
}
.chat-pane__no-response {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 8px;
  margin: 5px 0 0 4px;
  font-size: var(--app-text-xs);
  color: var(--el-text-color-secondary);
}
/* The working line (or the answer being written) follows the question closely. */
.chat-pane__list > li.chat-pane__typing {
  margin-top: 2px;
}
.chat-pane__foot {
  padding: 6px 12px 12px;
}
.chat-pane__trouble {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: var(--app-text-xs);
  color: var(--el-color-danger);
  margin-bottom: 6px;
}
/* One muted line above the composer: whatever stops the caller writing, or an answer awaited. */
.chat-pane__notice {
  margin: 0 2px 6px;
  font-size: var(--app-text-xs);
  line-height: var(--app-lh-ui);
  color: var(--el-text-color-secondary);
}
.chat-pane__notice-sub {
  color: var(--el-text-color-placeholder);
}
/* In place of the composer: nothing follows it. */
.chat-pane__notice.is-elsewhere,
.chat-pane__notice.is-alone {
  margin-bottom: 0;
}
.chat-pane__closed {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
}
.chat-pane__closed-text {
  margin: 0 2px;
  min-width: 0;
  font-size: var(--app-text-xs);
  line-height: var(--app-lh-ui);
  color: var(--el-text-color-secondary);
  overflow-wrap: anywhere;
}
.chat-pane__closed-title {
  font-weight: var(--app-weight-strong);
}
.chat-pane__closed-reason {
  white-space: pre-wrap;
}
.chat-pane__closed .el-button {
  flex-shrink: 0;
}
.chat-pane__blocked {
  margin: 0 2px 6px;
  font-size: var(--app-text-xs);
  color: var(--el-text-color-secondary);
}
</style>
