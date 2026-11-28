import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import ElementPlus from 'element-plus'
import * as icons from '@element-plus/icons-vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import { defineComponent, h } from 'vue'
import type { ConversationView, MyConversation, Respondent } from '@/api/types'
import type { ChatConversation, ChatMessage, ChatSnapshot } from '@/api/runtimeChat'

let respondents: Respondent[] = []
/** The caller's conversations (me.conversations), and whether each is unread. */
let mine: MyConversation[] = []
const reads: { tool: string; args: Record<string, unknown> }[] = []
const writes: { tool: string; args: Record<string, unknown> }[] = []
/** Whether a read of what comes next that asks to wait waits (until it is aborted), as Core's does while nothing is written. */
let holdWaits = false
/** Those reads, with the signal each was given. */
const waitingReads: { args: Record<string, unknown>; signal: AbortSignal }[] = []

/** Conversation c1, as conversation.get and conversation.messages give it: the tutor has answered. */
const c1: ConversationView = {
  id: 'c1',
  status: 'open',
  state: 'answered',
  created_at: '2026-09-26T11:00:00Z',
  last_message_at: '2026-09-26T11:01:00Z',
  last_author_member_id: 'tutor',
  opener: { member_id: 'me-k1', display_name: 'Ada', kind: 'human' },
  respondent: {
    actor_id: 'core-agent-1',
    member_id: 'tutor',
    display_name: 'Course tutor',
    kind: 'agent',
    role: 'assistant',
    seat_status: 'active',
    is_delegate_of_opener: false,
    answer_level: 'autonomous',
  },
}

vi.mock('@/api/http', async (orig) => {
  const real = await orig<typeof import('@/api/http')>()
  return {
    ...real,
    read: vi.fn(async (tool: string, args: Record<string, unknown>, opts?: { signal?: AbortSignal }) => {
      reads.push({ tool, args })
      if (tool === 'conversation.messages' && holdWaits && args.wait_s !== undefined) {
        const signal = opts!.signal!
        waitingReads.push({ args, signal })
        await new Promise((_, reject) =>
          signal.addEventListener('abort', () => reject(new DOMException('The operation was aborted.', 'AbortError'))),
        )
      }
      if (tool === 'conversation.respondents') return { respondents }
      if (tool === 'agent.list') return { agents: [] }
      if (tool === 'me.conversations') {
        return { conversations: mine.filter((c) => !args.course_id || c.course.course_id === args.course_id) }
      }
      if (tool === 'conversation.get') return { ...c1, unread: mine.some((c) => c.unread), visible_to: [] }
      if (tool === 'conversation.messages') {
        return {
          conversation: c1,
          more: false,
          messages: [
            { id: 'm1', seq: 1, author_member_id: 'me-k1', body: 'When is it due?', created_at: c1.created_at },
            { id: 'm2', seq: 2, author_member_id: 'tutor', body: 'On Friday.', created_at: c1.created_at },
          ],
        }
      }
      throw new Error(`no answer for ${tool}`)
    }),
    write: vi.fn(async (tool: string, args: Record<string, unknown>) => {
      writes.push({ tool, args })
      if (tool !== 'conversation.mark_read') throw new Error(`no answer for ${tool}`)
      mine = mine.map((c) => (c.conversation_id === args.conversation_id ? { ...c, unread: false } : c))
      return {
        status: 'executed',
        actionId: 'a1',
        reviewState: 'none',
        replayed: false,
        result: { read_up_to_seq: 2, unread: false },
      }
    }),
    // A conversation's files, uploaded at once; Core takes 5 000 bytes a file.
    uploadFile: vi.fn(async (_course: string, _kind: string, file: File) => ({
      uploadToken: `tok-${file.name}`,
      fileName: file.name,
      contentType: file.type,
      size: file.size,
    })),
    uploadLimits: vi.fn(async () => ({ maxBytes: 5_000, maxFiles: 10, maxConversationBytes: 50_000 })),
    uploadLimit: vi.fn(async () => 5_000),
  }
})

function arConversation(c: ConversationView): ChatConversation {
  return {
    id: c.id,
    course_id: 'k1',
    agent_id: c.respondent.member_id,
    title: c.title ?? '',
    state: 'answered',
    revision: 1,
    created_at: c.created_at,
    updated_at: c.last_message_at ?? c.created_at,
    last_activity_at: c.last_message_at ?? c.created_at,
  }
}
function arMessage(m: { id: string; seq: number; body: string; role: 'user' | 'assistant' }): ChatMessage {
  return {
    id: m.id,
    conversation_id: 'c1',
    seq: m.seq,
    role: m.role,
    status: 'posted',
    body: m.body,
    created_at: c1.created_at,
  }
}
function arSnapshot(): ChatSnapshot {
  return {
    conversation: arConversation(c1),
    messages: [
      arMessage({ id: 'm1', seq: 1, body: 'When is it due?', role: 'user' }),
      arMessage({ id: 'm2', seq: 2, body: 'On Friday.', role: 'assistant' }),
    ],
    more: false,
    draft: null,
  }
}

vi.mock('@/api/runtimeChat', async (orig) => {
  const real = await orig<typeof import('@/api/runtimeChat')>()
  return {
    ...real,
    runtimeChat: {
      agents: vi.fn(async (courseId: string) => {
        reads.push({ tool: 'ar.agents', args: { course_id: courseId } })
        return {
          agents: respondents.map((r) => ({
            agent_id: r.member_id,
            display_name: r.display_name,
            is_my_delegate: r.is_my_delegate ?? false,
            answers_course: r.answers_course ?? true,
            answer_level: r.answer_level ?? 'autonomous',
          })),
        }
      }),
      list: vi.fn(async (courseId: string, args: { limit?: number; after?: string; signal?: AbortSignal } = {}) => {
        const { signal: _signal, ...query } = args
        reads.push({ tool: 'ar.list', args: { course_id: courseId, ...query } })
        return {
          conversations: mine
            .filter((c) => c.course.course_id === courseId)
            .map((c) => ({
              id: c.conversation_id,
              course_id: courseId,
              agent_id: c.respondent.member_id,
              title: c.title ?? '',
              state: c.state === 'closed' ? ('closed' as const) : ('answered' as const),
              revision: 1,
              created_at: c.created_at,
              updated_at: c.last_activity_at,
              last_activity_at: c.last_activity_at,
            })),
          next: null,
        }
      }),
      messages: vi.fn(async () => {
        reads.push({ tool: 'ar.messages', args: { conversation_id: 'c1' } })
        return arSnapshot()
      }),
      stream: vi.fn((_course: string, id: string, opts: { signal?: AbortSignal }) => {
        if (opts.signal) waitingReads.push({ args: { conversation_id: id }, signal: opts.signal })
        return new Promise<void>((_, reject) => {
          opts.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
        })
      }),
      create: vi.fn(async (courseId: string, input: Record<string, unknown>) => {
        writes.push({ tool: 'ar.create', args: { course_id: courseId, ...input } })
        return { ...arSnapshot(), message: arSnapshot().messages[0]! }
      }),
      ask: vi.fn(async (courseId: string, conversationId: string, input: Record<string, unknown>) => {
        writes.push({ tool: 'ar.ask', args: { course_id: courseId, conversation_id: conversationId, ...input } })
        return arSnapshot()
      }),
      withdraw: vi.fn(),
    },
    uploadChatAttachment: vi.fn(async (_course: string, _kind: string, file: File) => ({
      uploadToken: `tok-${file.name}`,
      fileName: file.name,
      contentType: file.type,
      size: file.size,
    })),
    downloadChatAttachmentBytes: vi.fn(async (_course: string, id: string) => ({
      blob: new Blob(['AR']), filename: `${id}.pdf`, contentType: 'application/pdf',
    })),
  }
})

const { i18n, setLocale } = await import('@/i18n')
const { useSessionStore } = await import('@/stores/session')
const { useChatStore, UNREAD_PAGE } = await import('@/stores/chat')
const { useSideBarStore } = await import('@/stores/sidebar')
const { UNREAD_POLL_MS } = await import('./panel')
const { default: ChatPanel } = await import('./ChatPanel.vue')

const Passthrough = (name: string) =>
  defineComponent({
    name,
    setup:
      (_, { slots }) =>
      () =>
        h('span', slots.default?.()),
  })
const View = { render: () => null }

const tutor: Respondent = {
  actor_id: 'core-agent-1',
  member_id: 'tutor',
  display_name: 'Course tutor',
  kind: 'agent',
  role: 'assistant',
  is_my_delegate: false,
  answers_course: true,
  hosting: 'runtime',
  answer_level: 'autonomous',
  last_seen_at: null,
}

function membership(
  courseId: string,
  code: string,
  perms: Record<string, string> = { conversation_ask: 'autonomous' },
) {
  return {
    member_id: `me-${courseId}`,
    course_id: courseId,
    code,
    section: '',
    title: `${code} course`,
    role: 'student',
    status: 'active',
    course_status: 'active',
    perms,
  } as never
}

/** The media queries asked so far, each with what listens to it, told as the window is resized. */
const queries: { media: string; heard: Set<(e: { matches: boolean }) => void> }[] = []
let screenWidth = 1440
const fits = (query: string) => {
  const min = /min-width:\s*(\d+)px/.exec(query)
  const max = /max-width:\s*(\d+)px/.exec(query)
  return (!!min || !!max) && (!min || screenWidth >= Number(min[1])) && (!max || screenWidth <= Number(max[1]))
}
/** A window this wide (and high), as media queries of width see it: a phone's is a sheet. */
function screen(width: number, height = 900) {
  screenWidth = width
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: width })
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: height })
  window.matchMedia = ((media: string) => {
    const query = { media, heard: new Set<(e: { matches: boolean }) => void>() }
    queries.push(query)
    return {
      media,
      get matches() {
        return fits(media)
      },
      addEventListener: (_: string, f: (e: { matches: boolean }) => void) => query.heard.add(f),
      removeEventListener: (_: string, f: (e: { matches: boolean }) => void) => query.heard.delete(f),
    }
  }) as unknown as typeof window.matchMedia
  for (const q of queries) for (const f of q.heard) f({ matches: fits(q.media) })
}

async function setup(opts: { at?: string; phone?: boolean; width?: number; height?: number } = {}) {
  screen(opts.width ?? (opts.phone ? 390 : 1440), opts.height ?? (opts.phone ? 844 : 900))
  const pinia = createPinia()
  setActivePinia(pinia)
  const session = useSessionStore()
  session.me = { id: 'ada', kind: 'human', display_name: 'Ada' } as never
  session.memberships = [
    membership('k1', 'CS101'),
    membership('k2', 'CS202'),
    // No asking here: never offered.
    membership('k3', 'CS303', { conversation_ask: 'denied' }),
  ]
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', name: 'home', component: View },
      { path: '/courses/:courseId', name: 'course-overview', component: View },
      { path: '/courses/:courseId/grades', name: 'course-grades', component: View },
    ],
  })
  await router.push(opts.at ?? '/')
  const w = mount(ChatPanel, {
    attachTo: document.body,
    global: {
      plugins: [pinia, router, i18n, ElementPlus],
      components: icons,
      stubs: {
        ElTooltip: Passthrough('ElTooltip'),
        ElDropdown: Passthrough('ElDropdown'),
        RouterLink: Passthrough('RouterLink'),
      },
    },
  })
  await flushPromises()
  return { w, router, chat: useChatStore() }
}

function press(key: string, init: KeyboardEventInit = {}) {
  window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }))
}
const frame = () => JSON.parse(localStorage.getItem('aishie.chatPanel') ?? 'null')
/** A pointer event as a mouse makes it (jsdom has no PointerEvent). */
async function pointer(el: { element: Element }, type: string, clientX: number, clientY = 0) {
  el.element.dispatchEvent(new MouseEvent(type, { clientX, clientY, button: 0, bubbles: true, cancelable: true }))
  await flushPromises()
}
/** After the next frame, when a drag's width is shown. */
const nextFrame = () => new Promise((r) => setTimeout(r, 40)).then(() => flushPromises())
/** How wide the pane is shown, as its style says. */
function shownWidth(w: { find: (s: string) => { attributes: (a: string) => string | undefined } }) {
  const style = w.find('#chat-panel').attributes('style') ?? ''
  return Number(/(?:^|;)\s*width:\s*(-?[\d.]+)px/.exec(style)?.[1])
}
const kept = () => frame()?.width ?? null

/** One of Ada's conversations as me.conversations lists it. */
function myConversation(id: string, unread: boolean): MyConversation {
  return {
    conversation_id: id,
    member_id: 'me-k1',
    course: { course_id: 'k1', code: 'CS101', section: '', title: 'CS101 course' },
    respondent: { member_id: 'tutor', actor_id: 'tutor-actor', display_name: 'Course tutor', kind: 'agent' },
    status: 'open',
    state: 'answered',
    created_at: '2026-09-26T11:00:00Z',
    last_activity_at: '2026-09-26T11:01:00Z',
    unread,
    may_ask: true,
  }
}

beforeEach(() => {
  queries.length = 0
  localStorage.clear()
  setLocale('en')
  reads.length = 0
  writes.length = 0
  holdWaits = false
  waitingReads.length = 0
  respondents = [tutor]
  mine = []
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
})
// vi.waitFor gives up after a second of the clock; what it waits for here
// is a render, whose CPU a busy machine stretches past that. It waits for as
// long as the test may, nearly (vite.config.ts).
const rendered = { timeout: 20_000 }

enableAutoUnmount(afterEach)
afterEach(() => {
  document.body.innerHTML = ''
})

describe('ChatPanel', () => {
  it('opens with Ctrl/⌘+J, is minimized with it or its head row’s button, and remembers which', async () => {
    const { w, chat } = await setup()
    expect(w.find('#chat-panel').exists()).toBe(false)

    press('j', { ctrlKey: true })
    await flushPromises()
    expect(chat.open).toBe(true)
    expect(w.find('#chat-panel').exists()).toBe(true)
    expect(frame()).toMatchObject({ open: true })

    await w.get('.chat-panel__head .chat-panel__minimize').trigger('click')
    await flushPromises()
    expect(w.find('#chat-panel').exists()).toBe(false)
    expect(frame()).toMatchObject({ open: false })

    press('j', { metaKey: true })
    await flushPromises()
    expect(w.find('#chat-panel').exists()).toBe(true)
    press('j', { ctrlKey: true })
    await flushPromises()
    expect(w.find('#chat-panel').exists()).toBe(false)
    // Other keys do nothing.
    press('j')
    press('k', { ctrlKey: true })
    await flushPromises()
    expect(w.find('#chat-panel').exists()).toBe(false)
  })

  it('opens again on what it showed once minimized, and on a new conversation once closed', async () => {
    const { w, chat } = await setup()
    chat.showConversation('k1', 'c1', { open: true })
    await flushPromises()
    expect(w.text()).toContain('On Friday.')
    const bar = w.get('.chat-panel__head')
    expect(bar.findAll('button').map((b) => b.attributes('aria-label'))).toEqual([
      'Minimize the chat',
      'Close the chat',
    ])

    await bar.get('.chat-panel__minimize').trigger('click')
    await flushPromises()
    chat.setOpen(true)
    await flushPromises()
    expect(chat.screen).toBe('conversation')
    expect(w.text()).toContain('On Friday.')

    await w.get('.chat-panel__head .chat-panel__close').trigger('click')
    await flushPromises()
    expect(chat.open).toBe(false)
    chat.setOpen(true)
    await flushPromises()
    expect(chat.screen).toBe('new')
    expect(chat.conversation).toBeNull()
    expect(w.find('button.resp-row').exists()).toBe(true)
  })

  it('gives focus back to the button that opens it when it is minimized or closed', async () => {
    const { w } = await setup()
    // AppLayout's button, at the header's right end.
    const toggle = document.createElement('button')
    toggle.id = 'chat-panel-toggle'
    document.body.appendChild(toggle)
    press('j', { ctrlKey: true })
    await flushPromises()
    expect(w.find('#chat-panel').element.contains(document.activeElement)).toBe(true)
    await w.get('.chat-panel__minimize').trigger('click')
    await flushPromises()
    expect(document.activeElement).toBe(toggle)
    press('j', { ctrlKey: true })
    await flushPromises()
    await w.get('.chat-panel__close').trigger('click')
    await flushPromises()
    expect(document.activeElement).toBe(toggle)
    // And after Ctrl/⌘+J.
    press('j', { ctrlKey: true })
    await flushPromises()
    press('j', { metaKey: true })
    await flushPromises()
    expect(document.activeElement).toBe(toggle)
  })

  it('is a region docked beside the page, not a dialog, named by its head row', async () => {
    localStorage.setItem('aishie.chatPanel', JSON.stringify({ open: true }))
    const { w } = await setup()
    const panel = w.get('#chat-panel')
    expect(panel.element.tagName).toBe('SECTION')
    expect(panel.classes()).toContain('is-docked')
    expect(panel.classes()).not.toContain('is-sheet')
    expect(panel.attributes('role')).toBe('complementary')
    expect(panel.attributes('aria-modal')).toBeUndefined()
    expect(panel.attributes('aria-labelledby')).toBe('chat-panel-title')
    const title = w.get('.chat-panel__head #chat-panel-title')
    expect(title.text()).toBe('Chat')
    expect(title.classes()).not.toContain('is-hidden')
    // The bar under it holds what the chat shows, and neither closes nor minimizes it.
    expect(w.find('.chat-panel__bar .chat-panel__close').exists()).toBe(false)
    expect(w.find('.chat-panel__bar .chat-panel__minimize').exists()).toBe(false)
    // Nothing moves it: no title bar to drag, no top edge, no corner.
    expect(w.find('.chat-panel__titlebar').exists()).toBe(false)
    expect(w.findAll('[role="separator"]')).toHaveLength(1)
  })

  it('opens 400 px wide where nothing was kept, and takes the width alone of the window an earlier version kept', async () => {
    localStorage.setItem('aishie.chatPanel', JSON.stringify({ open: true }))
    const fresh = await setup()
    expect(shownWidth(fresh.w)).toBe(400)
    fresh.w.unmount()
    localStorage.setItem(
      'aishie.chatPanel',
      JSON.stringify({ open: true, box: { width: 520, height: 640, right: 300, bottom: 120 } }),
    )
    const old = await setup()
    expect(shownWidth(old.w)).toBe(520)
    expect(old.w.get('.chat-panel__edge').attributes('aria-valuenow')).toBe('520')
  })

  it('is resized from its left edge, with the keys or by dragging, from 320 to 640 px, and kept once let go', async () => {
    localStorage.setItem('aishie.chatPanel', JSON.stringify({ open: true }))
    const { w, chat } = await setup()
    const edge = w.get('.chat-panel__edge')
    expect(edge.attributes('role')).toBe('separator')
    expect(edge.attributes('aria-orientation')).toBe('vertical')
    expect(edge.attributes('aria-label')).toBe('Width of the chat')
    expect(edge.attributes('aria-valuemin')).toBe('320')
    expect(edge.attributes('aria-valuemax')).toBe('640')
    expect(edge.attributes('tabindex')).toBe('0')

    await edge.trigger('keydown', { key: 'ArrowLeft' })
    expect(edge.attributes('aria-valuenow')).toBe('416')
    await edge.trigger('keydown', { key: 'ArrowRight', shiftKey: true })
    expect(edge.attributes('aria-valuenow')).toBe('352')
    expect(kept()).toBe(352)
    await edge.trigger('keydown', { key: 'End' })
    expect(edge.attributes('aria-valuenow')).toBe('640')
    await edge.trigger('keydown', { key: 'Home' })
    expect(edge.attributes('aria-valuenow')).toBe('320')
    // Keys it does not take are left alone.
    await edge.trigger('keydown', { key: 'ArrowUp' })
    expect(edge.attributes('aria-valuenow')).toBe('320')

    // Dragged: it follows the pointer a frame at a time, selects nothing on the page meanwhile, and is kept once let go.
    await pointer(edge, 'pointerdown', 1120, 500)
    expect(document.body.classList).toContain('is-dragging-chat')
    await pointer(edge, 'pointermove', 1000, 300)
    await nextFrame()
    expect(shownWidth(w)).toBe(440)
    expect(kept()).toBe(320)
    // Far past the page's left: as wide as it may be.
    await pointer(edge, 'pointermove', -500, 300)
    await pointer(edge, 'pointerup', -500, 300)
    expect(chat.width).toBe(640)
    expect(document.body.classList).not.toContain('is-dragging-chat')
    // Past its right: the narrowest.
    await pointer(edge, 'pointerdown', 800, 300)
    await pointer(edge, 'pointermove', 1400, 300)
    await pointer(edge, 'pointerup', 1400, 300)
    expect(chat.width).toBe(320)
    expect(frame()).toEqual({ open: true, width: 320 })

    // A double click on its edge: back to 400 px.
    await edge.trigger('dblclick')
    expect(chat.width).toBeNull()
    expect(shownWidth(w)).toBe(400)
    expect(frame()).toEqual({ open: true, width: null })
  })

  it('lets a drag go, keeping nothing of it, when it is minimized while it is dragged', async () => {
    localStorage.setItem('aishie.chatPanel', JSON.stringify({ open: true }))
    const { w, chat } = await setup()
    await pointer(w.get('.chat-panel__edge'), 'pointerdown', 1040, 300)
    await pointer(w.get('.chat-panel__edge'), 'pointermove', 900, 300)
    await nextFrame()
    press('j', { ctrlKey: true })
    await flushPromises()
    expect(chat.open).toBe(false)
    expect(document.body.classList).not.toContain('is-dragging-chat')
    expect(chat.width).toBeNull()
    chat.setOpen(true)
    await flushPromises()
    expect(shownWidth(w)).toBe(400)
  })

  it('takes files dropped anywhere on the pane, its head row too, for the conversation it shows, and never lets the page have them', async () => {
    const { w, chat } = await setup()
    const dt = (files: File[]) =>
      ({
        types: ['Files'],
        files,
        items: files.map((f) => ({
          kind: 'file',
          getAsFile: () => f,
          webkitGetAsEntry: () => ({ isDirectory: false }),
        })),
        dropEffect: 'none',
      }) as unknown as DataTransfer
    const drop = async (target: { element: Element }, files: File[]) => {
      const e = new Event('drop', { bubbles: true, cancelable: true }) as DragEvent
      Object.defineProperty(e, 'dataTransfer', { value: dt(files) })
      target.element.dispatchEvent(e)
      for (let i = 0; i < 6; i++) await flushPromises()
      return e
    }
    const pdf = (name: string) => new File([new Uint8Array(120)], name, { type: 'application/pdf' })
    // Choosing an agent: nothing to write in, so nothing is taken, and the page under it gets nothing either.
    chat.setOpen(true)
    await flushPromises()
    const none = await drop(w.get('.chat-panel__head'), [pdf('early.pdf')])
    expect(none.defaultPrevented).toBe(true)
    expect(w.find('.chat-chip').exists()).toBe(false)

    chat.showConversation('k1', 'c1', { open: true })
    await flushPromises()
    expect(w.find('.chat-composer textarea').exists()).toBe(true)
    // On its head row, as on the conversation itself: chips in the box.
    const onBar = await drop(w.get('.chat-panel__head'), [pdf('notes.pdf')])
    expect(onBar.defaultPrevented).toBe(true)
    await drop(w.get('.chat-pane'), [pdf('plot.pdf')])
    expect(w.findAll('.chat-chip .chat-chip__name').map((c) => c.text())).toEqual(['notes.pdf', 'plot.pdf'])
  })

  it('leaves the page beside it 420 px where the window is narrow, keeping the width it was given', async () => {
    localStorage.setItem('aishie.chatPanel', JSON.stringify({ open: true, width: 600 }))
    const { w, chat } = await setup({ width: 1440, height: 900 })
    expect(shownWidth(w)).toBe(600)
    // 1000 px for the page and the pane (no side bar here): 580 for the pane, 420 for the page.
    screen(1000, 900)
    window.dispatchEvent(new Event('resize'))
    await flushPromises()
    expect(shownWidth(w)).toBe(580)
    expect(w.get('.chat-panel__edge').attributes('aria-valuemax')).toBe('580')
    expect(chat.width).toBe(600)
    // The narrowest window it docks in: 481 px for the pane.
    screen(901, 900)
    window.dispatchEvent(new Event('resize'))
    await flushPromises()
    expect(shownWidth(w)).toBe(481)
    // Wide again: as it was made.
    screen(1440, 900)
    window.dispatchEvent(new Event('resize'))
    await flushPromises()
    expect(shownWidth(w)).toBe(600)
  })

  it('takes its room from beside the side bar: the side bar opened leaves it less', async () => {
    localStorage.setItem('aishie.chatPanel', JSON.stringify({ open: true, width: 640 }))
    // The page column, beside the activity bar and the side bar: 308 px from the window's left.
    const column = document.createElement('div')
    column.className = 'app-main-wrap'
    column.getBoundingClientRect = () => ({ left: 308 }) as DOMRect
    document.body.appendChild(column)
    const { w } = await setup({ width: 1280, height: 800 })
    // 972 px for the page and the pane: 552 for the pane.
    expect(shownWidth(w)).toBe(552)
    // The side bar collapsed: the column 48 px from the left, room for 640.
    column.getBoundingClientRect = () => ({ left: 48 }) as DOMRect
    const side = useSideBarStore()
    side.open = !side.open
    await flushPromises()
    await flushPromises()
    expect(shownWidth(w)).toBe(640)
    // Open again, in a window 1000 px wide: no room for it, the narrowest pane and 420 px of page, so it gives way
    // to the pane, open as it is (AppLayout leaves it out, and the column starts 48 px from the left): 952 px for
    // the page and the pane, 532 for the pane, never the 320 that would have left the page 372.
    side.open = true
    await flushPromises()
    column.getBoundingClientRect = () => ({ left: side.visible ? 308 : 48 }) as DOMRect
    screen(1000, 800)
    window.dispatchEvent(new Event('resize'))
    await flushPromises()
    await flushPromises()
    expect([side.open, side.visible]).toEqual([true, false])
    expect(shownWidth(w)).toBe(532)
    // At 900 px, the narrowest window it docks in: 852 px, 432 for the pane.
    screen(900, 800)
    window.dispatchEvent(new Event('resize'))
    await flushPromises()
    expect(shownWidth(w)).toBe(432)
    // Wide enough for all three again: the side bar is back, and the pane leaves the page 420 px of 1100 - 308.
    screen(1100, 800)
    window.dispatchEvent(new Event('resize'))
    await flushPromises()
    await flushPromises()
    expect(side.visible).toBe(true)
    expect(shownWidth(w)).toBe(372)
  })

  it('is docked from 900 px wide, and a sheet with no edge nor head row on a phone', async () => {
    localStorage.setItem('aishie.chatPanel', JSON.stringify({ open: true }))
    const window900 = await setup({ width: 900, height: 640 })
    expect(window900.w.get('#chat-panel').classes()).toContain('is-docked')
    expect(shownWidth(window900.w)).toBe(400)
    window900.w.unmount()
    const phone = await setup({ width: 899 })
    expect(phone.w.get('#chat-panel').classes()).toEqual(expect.arrayContaining(['chat-panel', 'is-sheet']))
    expect(phone.w.get('#chat-panel').classes()).not.toContain('is-docked')
    expect(phone.w.find('[role="separator"]').exists()).toBe(false)
    expect(phone.w.find('.chat-panel__head').exists()).toBe(false)
  })

  it('is minimized by Escape from within it, but not from the page, nor while a list of its own is open', async () => {
    localStorage.setItem('aishie.chatPanel', JSON.stringify({ open: true }))
    const outside = document.createElement('button')
    document.body.appendChild(outside)
    const { w, chat } = await setup({ at: '/courses/k1' })
    // Focus on the page: Escape is the page's.
    outside.focus()
    press('Escape')
    await flushPromises()
    expect(chat.open).toBe(true)
    // Within it, a list of its own open over it: that closes first.
    ;(w.get('#chat-panel').element as HTMLElement).focus()
    const list = document.createElement('div')
    list.className = 'el-popper'
    document.body.appendChild(list)
    press('Escape')
    await flushPromises()
    expect(chat.open).toBe(true)
    list.remove()
    // Handled already by what has focus: left to it.
    const handled = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    handled.preventDefault()
    window.dispatchEvent(handled)
    await flushPromises()
    expect(chat.open).toBe(true)
    press('Escape')
    await flushPromises()
    expect(chat.open).toBe(false)
  })

  it('asks in the course of the page it is on, and elsewhere in the course last used', async () => {
    localStorage.setItem('aishie.chatPanel', JSON.stringify({ open: true }))
    // Kept in this browser for Ada, as it is: not what she has read, which Core keeps.
    localStorage.setItem('aishie.chatCourse.ada', 'k2')
    const home = await setup({ at: '/' })
    expect(home.chat.courseId).toBe('k2')
    expect(home.w.find('.chat-panel__course input').element.getAttribute('aria-label')).toBe('Course')
    // Only the courses where the caller may ask are offered.
    expect(home.chat.courses.map((m) => m.course_id)).toEqual(['k1', 'k2'])
    home.w.unmount()

    const onCourse = await setup({ at: '/courses/k1' })
    expect(onCourse.chat.courseId).toBe('k1')
    expect(onCourse.w.find('.chat-panel__hint').text()).toContain('CS101')
    expect(reads.filter((r) => r.tool === 'ar.agents').map((r) => r.args.course_id)).toContain('k1')
    await onCourse.router.push('/courses/k2/grades')
    await flushPromises()
    expect(onCourse.chat.courseId).toBe('k2')
    // Leaving the course pages keeps the course.
    await onCourse.router.push('/')
    await flushPromises()
    expect(onCourse.chat.courseId).toBe('k2')
  })

  it('offers the course’s agents, and writes to the one chosen', async () => {
    localStorage.setItem('aishie.chatPanel', JSON.stringify({ open: true }))
    const { w, chat } = await setup({ at: '/courses/k1' })
    const row = w.find('button.resp-row')
    expect(row.text()).toContain('Course tutor')
    await row.trigger('click')
    await flushPromises()
    expect(chat.draft).toMatchObject({ courseId: 'k1', agent: { member_id: 'tutor' } })
    expect(w.find('.chat-pane__name-row').text()).toMatch(/^CS101\s*·\s*Course tutor/)
    // No title to fill in: the first line of the first message is its title.
    expect(w.find('.chat-pane__foot input').exists()).toBe(false)
    expect(w.find('.chat-composer textarea').exists()).toBe(true)
    // New chat goes back to choosing an agent.
    await w.find('.chat-panel__new').trigger('click')
    expect(chat.draft).toBeNull()
    expect(w.find('button.resp-row').exists()).toBe(true)
  })

  it('shows the history and back, from its toggle', async () => {
    localStorage.setItem('aishie.chatPanel', JSON.stringify({ open: true }))
    const { w, chat } = await setup({ at: '/courses/k1' })
    const toggle = w.findAll('.chat-panel__icon').find((b) => b.attributes('aria-label') === 'History')!
    expect(toggle.attributes('aria-pressed')).toBe('false')
    await toggle.trigger('click')
    await flushPromises()
    expect(chat.screen).toBe('history')
    expect(toggle.attributes('aria-pressed')).toBe('true')
    expect(w.find('.chat-history').exists()).toBe(true)
    // The course's history, from the caller's conversations in every course.
    expect(reads.filter((r) => r.tool === 'ar.list').at(-1)?.args).toEqual({ course_id: 'k1', limit: 50 })
    await toggle.trigger('click')
    expect(chat.screen).toBe('new')
  })

  it('is a sheet over the whole screen on a phone, which closes with its button or Escape, keeping what it showed', async () => {
    localStorage.setItem('aishie.chatPanel', JSON.stringify({ open: true }))
    const { w, chat, router } = await setup({ phone: true, width: 390 })
    const panel = w.find('#chat-panel')
    expect(panel.classes()).toContain('is-sheet')
    expect(panel.attributes('role')).toBe('dialog')
    expect(panel.attributes('aria-modal')).toBe('true')
    expect(panel.attributes('style')).toBeUndefined()
    expect(w.find('[role="separator"]').exists()).toBe(false)
    // Its name is for screen readers; its one button, in its bar, closes it.
    expect(w.get('.chat-panel__bar #chat-panel-title').classes()).toContain('is-hidden')
    expect(w.find('.chat-panel__minimize').exists()).toBe(false)
    press('Escape')
    await flushPromises()
    expect(chat.open).toBe(false)

    chat.showConversation('k1', 'c1', { open: true })
    await flushPromises()
    await w.get('.chat-panel__bar .chat-panel__close').trigger('click')
    expect(chat.open).toBe(false)
    expect(chat.screen).toBe('conversation')

    // The page under it writing its own address (a search, as it is typed) leaves it open.
    chat.setOpen(true)
    await router.replace({ query: { q: 'root' } })
    await flushPromises()
    expect(chat.open).toBe(true)

    // A link followed from it leads to its page, which the sheet gives way to.
    await router.push('/courses/k1/grades')
    await flushPromises()
    expect(chat.open).toBe(false)
  })

  it('stays open, docked beside the page, as the page changes', async () => {
    localStorage.setItem('aishie.chatPanel', JSON.stringify({ open: true }))
    const { chat, router } = await setup()
    await router.push('/courses/k1/grades')
    await flushPromises()
    expect(chat.open).toBe(true)
  })

  it('counts new AR answers from the newest conversations, read again every 30 seconds, open or not', async () => {
    vi.useFakeTimers()
    try {
      mine = [myConversation('c1', true), myConversation('c2', false)]
      const { chat } = await setup()
      expect(chat.open).toBe(false)
      expect(reads.filter((r) => r.tool === 'ar.list').map((r) => r.args)).toEqual([
        { course_id: 'k1', limit: UNREAD_PAGE },
        { course_id: 'k2', limit: UNREAD_PAGE },
        { course_id: 'k3', limit: UNREAD_PAGE },
      ])
      expect(chat.unreadCount).toBe(0)
      mine = [{ ...mine[0]!, last_activity_at: '2026-09-27T00:00:00Z' }, mine[1]!]
      await chat.pollUnread()
      expect(chat.unreadCount).toBe(1)
      chat.markedRead('c1')
      mine = [
        mine[0]!,
        { ...mine[1]!, last_activity_at: '2026-09-27T00:00:00Z' },
        { ...myConversation('c3', true), last_activity_at: '2026-09-27T00:00:00Z' },
      ]
      const before = reads.filter((r) => r.tool === 'ar.list').length
      await vi.advanceTimersByTimeAsync(UNREAD_POLL_MS - 1000)
      expect(chat.unreadCount).toBe(0)
      await vi.advanceTimersByTimeAsync(1000)
      expect(chat.unreadCount).toBe(2)
      expect(reads.filter((r) => r.tool === 'ar.list')).toHaveLength(before + 3)
    } finally {
      vi.useRealTimers()
    }
  })

  it('asks for nothing unread where the caller may ask in no course', async () => {
    vi.useFakeTimers()
    try {
      const { chat } = await setup()
      reads.length = 0
      useSessionStore().memberships = [membership('k3', 'CS303', { conversation_ask: 'denied' })]
      await flushPromises()
      expect(chat.courses).toEqual([])
      await vi.advanceTimersByTimeAsync(UNREAD_POLL_MS * 3)
      expect(reads.filter((r) => r.tool === 'ar.list')).toEqual([])
    } finally {
      vi.useRealTimers()
    }
  })

  it('marks a conversation read once it is shown, and counts it no more', async () => {
    mine = [myConversation('c1', true)]
    const { w, chat } = await setup()
    mine = [{ ...mine[0]!, last_activity_at: '2026-09-27T00:00:00Z' }]
    await chat.pollUnread()
    expect(chat.unreadCount).toBe(1)
    chat.showConversation('k1', 'c1', { open: true })
    await flushPromises()
    expect(w.text()).toContain('On Friday.')
    expect(writes).toEqual([])
    // Not counted, with it shown or once the panel is closed.
    expect(chat.unreadCount).toBe(0)
    chat.setOpen(false)
    await flushPromises()
    expect(chat.unreadCount).toBe(0)
  })

  it('streams the AR conversation shown, one at a time, cut short when another is shown, the panel closes, or the caller signs out', async () => {
    holdWaits = true
    const { chat } = await setup()
    const live = () => waitingReads.filter((r) => !r.signal.aborted)
    chat.showConversation('k1', 'c1', { open: true })
    await vi.waitFor(() => expect(waitingReads).toHaveLength(1), rendered)
    expect(waitingReads[0]!.args).toEqual({ conversation_id: 'c1' })

    // Another conversation: the first's wait is cut short, and the other's is waited on.
    chat.showConversation('k1', 'c2')
    await vi.waitFor(() => expect(waitingReads).toHaveLength(2), rendered)
    expect(waitingReads[0]!.signal.aborted).toBe(true)
    expect(waitingReads[1]!.args).toMatchObject({ conversation_id: 'c2' })
    expect(live()).toHaveLength(1)

    // The history instead: cut short.
    chat.showHistory()
    await flushPromises()
    expect(live()).toHaveLength(0)
    chat.showConversation('k1', 'c2')
    await vi.waitFor(() => expect(waitingReads).toHaveLength(3), rendered)

    // The panel closed: cut short; open again on it: waited on again.
    chat.setOpen(false)
    await flushPromises()
    expect(live()).toHaveLength(0)
    chat.setOpen(true)
    await vi.waitFor(() => expect(waitingReads).toHaveLength(4), rendered)
    expect(live()).toHaveLength(1)

    // The caller signs out: cut short, and nothing more is read.
    useSessionStore().clear()
    await flushPromises()
    expect(live()).toHaveLength(0)
    const n = reads.length
    await new Promise((r) => setTimeout(r, 50))
    expect(reads.slice(n).filter((r) => r.tool === 'ar.messages')).toEqual([])
  })

  it('says so where the caller may ask in no course', async () => {
    localStorage.setItem('aishie.chatPanel', JSON.stringify({ open: true }))
    const { w, chat } = await setup()
    useSessionStore().memberships = [membership('k3', 'CS303', { conversation_ask: 'denied' })]
    await flushPromises()
    expect(chat.courses).toEqual([])
    expect(w.text()).toContain('None of your courses lets you ask agents questions.')
    // Nor is the shortcut taken once it is closed.
    chat.setOpen(false)
    press('j', { ctrlKey: true })
    await flushPromises()
    expect(chat.open).toBe(false)
  })
})
