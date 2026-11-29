import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
import { expect, test, type BrowserContext, type Locator, type Page } from '@playwright/test'

export interface DemoActor {
  actor_id: string
  member_id?: string
  email?: string
  display_name: string
  kind: 'human' | 'agent'
  /**
   * What the tests call Core with as them: an agent's API token, or a
   * person's signed-in session (people hold no API tokens), which lasts
   * Core's SESSION_TTL, 12 hours.
   */
  token: string
}
export interface ARMessage {
  id: string
  conversation_id: string
  seq: number
  role: 'user' | 'assistant'
  status: 'posted' | 'pending' | 'retracted' | 'failed'
  body: string
  created_at: string
  attachments?: { id: string; filename: string; media_type: string; size: number }[]
  sources?: { document_id: string; version_id?: string; file_id?: string; page?: number; slide?: number; part?: number }[]
  sources_stated?: boolean
  usage?: { input: number; output: number; reasoning: number; cache_read: number; cache_write: number }
  finish_reason?: string
  error?: { kind: string; retryable: boolean }
}
export interface ARConversation {
  id: string
  course_id: string
  agent_id: string
  title: string
  state: 'queued' | 'answering' | 'answered' | 'reply_pending_approval' | 'failed' | 'closed'
  revision: number
  last_activity_at: string
}
export interface ARSnapshot {
  conversation: ARConversation
  messages: ARMessage[]
  more: boolean
  draft: unknown
  submission?: { status: 'executed' | 'proposed'; approval_id?: string; review_state?: string | null }
}

export interface Demo {
  core: string
  tag: string
  actors: Record<'instructor' | 'ta' | 'yuki' | 'ken' | 'mei' | 'observer' | 'grader' | 'tutor', DemoActor>
  course: {
    id: string
    root_component_id: string
    term_id: string
    dept_id: string
    components: { assignments: string; midterm: string }
    documents: { week1: string; week2: string; syllabus: string }
    assignments: { hw1: string; hw2: string }
    submissions: { yuki_hw1: string; ken_hw1_draft: string }
    proposed_grade_action: string
    midterm_draft_grade: string
  }
}

export function demo(): Demo {
  return JSON.parse(readFileSync(resolve(here, '.demo.json'), 'utf8'))
}

const sessionCookieCache = new Map<string, string>()
const contextSessionKeys = new WeakMap<BrowserContext, Set<string>>()

function recordContextSessionKey(ctx: BrowserContext, key: string) {
  let set = contextSessionKeys.get(ctx)
  if (!set) {
    set = new Set<string>()
    contextSessionKeys.set(ctx, set)
  }
  set.add(key)
}

function clearContextSessions(ctx: BrowserContext) {
  const keys = contextSessionKeys.get(ctx)
  if (!keys) return
  for (const k of keys) sessionCookieCache.delete(k)
  keys.clear()
}

function coreOriginUrl(): string {
  const base = process.env.E2E_CORE_URL || 'http://localhost:8080'
  return base.replace(/\/+$/, '')
}

async function fetchSessionCookie(email: string, password: string): Promise<string | null> {
  const res = await fetch(`${coreOriginUrl()}/v1/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  })
  if (!res.ok) return null
  const body = (await res.json().catch(() => null)) as { password_change_required?: boolean } | null
  if (body?.password_change_required) return null
  const setCookies = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : []
  for (const raw of setCookies) {
    const m = raw.match(/(?:^|;\s*)ais_session=([^;]+)/)
    if (m?.[1]) return m[1]
  }
  const fallback = res.headers.get('set-cookie')?.match(/(?:^|;\s*)ais_session=([^;]+)/)
  return fallback?.[1] ?? null
}

/**
 * Signs in through the sign-in form, as a person does, with their email and
 * the run's password (E2E_PASSWORD). Used directly by auth UI tests and as a
 * fallback when cookie login cannot apply.
 */
export async function signInViaForm(
  page: Page,
  who: Pick<DemoActor, 'email' | 'display_name'>,
  password = process.env.E2E_PASSWORD!,
) {
  if (!who.email)
    throw new Error(`${who.display_name} has no email to sign in with (an agent never signs in to the app)`)
  await page.addInitScript(() => {
    try {
      localStorage.setItem('aishie.locale', 'en')
    } catch {}
  })
  await page.goto('/login')
  await usePasswordForm(page)
  await page.fill('input[name=login]', who.email)
  await page.fill('input[name=password]', password)
  await page.click('button[type=submit]')
  await expect(page).not.toHaveURL(/\/login/)
}

/**
 * Signs in quickly using a cached `ais_session` cookie (minted once per
 * worker via `/v1/auth/login`) before landing on `/` so tests do not repeat
 * full UI login + Argon2id hashing on every test case.
 */
export async function signIn(
  page: Page,
  who: Pick<DemoActor, 'email' | 'display_name'>,
  password = process.env.E2E_PASSWORD!,
) {
  if (!who.email)
    throw new Error(`${who.display_name} has no email to sign in with (an agent never signs in to the app)`)
  await page.addInitScript(() => {
    try {
      localStorage.setItem('aishie.locale', 'en')
    } catch {}
  })
  const cacheKey = `${who.email}\0${password}`
  let cookie = sessionCookieCache.get(cacheKey) ?? null
  if (!cookie) {
    cookie = await fetchSessionCookie(who.email, password)
    if (cookie) sessionCookieCache.set(cacheKey, cookie)
  }
  if (!cookie) {
    await signInViaForm(page, who, password)
    return
  }
  const settled = page
    .locator(
      '#account-button, .app-header__menu, input[name=new_password], input[name=login]:visible, button.login__use-password:visible',
    )
    .first()
  await page.context().addCookies([
    { name: 'ais_session', value: cookie, domain: 'localhost', path: '/' },
    { name: 'ais_session', value: cookie, domain: '127.0.0.1', path: '/' },
  ])
  recordContextSessionKey(page.context(), cacheKey)
  await page.goto('/')
  await expect(settled).toBeVisible()
  if (/\/login/.test(page.url())) {
    sessionCookieCache.delete(cacheKey)
    await page.context().clearCookies()
    const fresh = await fetchSessionCookie(who.email, password)
    if (!fresh) {
      await signInViaForm(page, who, password)
      return
    }
    sessionCookieCache.set(cacheKey, fresh)
    await page.context().addCookies([
      { name: 'ais_session', value: fresh, domain: 'localhost', path: '/' },
      { name: 'ais_session', value: fresh, domain: '127.0.0.1', path: '/' },
    ])
    await page.goto('/')
  }
  await expect(page).not.toHaveURL(/\/login/)
  await expect(page.locator('#account-button, .app-header__menu, input[name=new_password]').first()).toBeVisible()
}

/**
 * Where single sign-on is offered, the sign-in page puts it first and the
 * password form behind a link: this follows the link where there is one.
 */
export async function usePasswordForm(page: Page) {
  const form = page.locator('input[name=login]')
  const instead = page.locator('button.login__use-password')
  // The form stays in the page while hidden behind the link: one of the two is shown.
  await expect(page.locator('input[name=login]:visible, button.login__use-password:visible').first()).toBeVisible()
  if (await instead.isVisible()) await instead.click()
  await expect(form).toBeVisible()
}

/**
 * The platform's root, by the session the run was given: E2E_ROOT_TOKEN is
 * root's signed-in session (scripts/ci-core.sh), not an API token.
 */
export function root(): Pick<DemoActor, 'token'> {
  const token = process.env.E2E_ROOT_TOKEN
  if (!token) throw new Error('E2E_ROOT_TOKEN is required')
  return { token }
}

let rootEmail: Promise<string> | undefined

/**
 * Signs root in through the sign-in form, as any person signs in: with the
 * email Core has for root (asked once, with root's session) and the run's
 * password, which scripts/ci-core.sh gives root as well.
 */
export async function signInAsRoot(page: Page) {
  rootEmail ??= call(root().token, 'GET', '/v1/me').then((me) => {
    const email = me.body.result?.email
    if (!email) throw new Error(`root has no email to sign in with: ${JSON.stringify(me.body)}`)
    return email as string
  })
  await signIn(page, { email: await rootEmail, display_name: 'root' })
}

/** A path inside the run's course: coursePath('grades') → /courses/<id>/grades. */
export function coursePath(sub = '') {
  const d = demo()
  return `/courses/${d.course.id}${sub ? `/${sub}` : ''}`
}

/** A course's tab in its strip; one that does not fit is under More. */
export function courseTab(page: Page, name: string | RegExp) {
  return page.getByRole('navigation', { name: 'Course sections' }).getByRole('link', { name })
}

/** The Grades tab's own tabs, in the header of each of its pages. */
const GRADES_TABS = ['Grades', 'My grades', 'Gradebook', 'Grading scheme']

/**
 * Opens a course's tab as a person would: from the strip, from More's menu
 * where it is under More, or, for the gradebook and the grading scheme, from
 * the Grades tab's own tabs.
 */
export async function openCourseTab(page: Page, name: string) {
  const strip = page.getByRole('navigation', { name: 'Course sections' })
  await expect(strip).toBeVisible()
  if (GRADES_TABS.includes(name) && name !== 'Grades') {
    await openCourseTab(page, 'Grades')
    await page.getByRole('navigation', { name: 'Grades sections' }).getByRole('link', { name, exact: true }).click()
    return
  }
  const tab = courseTab(page, name)
  if (await tab.count()) return tab.click()
  await strip.getByRole('button', { name: /^More/ }).click()
  await page.getByRole('menuitem', { name }).click()
}

/**
 * The chat's button, named with how many answers are unread ("Chat with
 * agents: 1 unread"): at the header's right end, at every width, always there.
 */
export function chatButton(page: Page) {
  // The accessible name is localized; the control's stable id is not.
  return page.locator('#chat-panel-toggle')
}

/** The count of unread answers on the chat's button. */
export function chatBadge(page: Page) {
  return page.locator('.app-chat-entry .el-badge__content')
}

/** The chat: a pane docked beside the page (on a phone, a sheet over the whole screen). */
export function chatWindow(page: Page) {
  return page.locator('#chat-panel')
}

/** Opens the chat from its button, unless it is open already. */
export async function openChat(page: Page) {
  const panel = chatWindow(page)
  const button = chatButton(page)
  // A page just loaded restores the chat as it was left: its button decides, not the panel not being there yet.
  await expect(button).toBeVisible()
  if ((await button.getAttribute('aria-expanded')) !== 'true') await button.click()
  await expect(panel).toBeVisible()
  return panel
}

/**
 * An agent the course seated, as the chat's list of agents to ask shows it (in English), however many other tests
 * of the run have seated: called a course agent where the rows differ in what they are (where every one is the
 * course's, no row says so), never a personal agent; and that it answers others too said under it where it is the
 * one course agent listed, or else once over the list.
 */
export async function expectCourseAgentRow(panel: Locator, row: Locator) {
  await expect(row).toBeVisible()
  await expect(row).not.toContainText('Personal agent')
  if (!(await row.textContent())!.includes('Course agent')) {
    await expect(panel.locator('.resp-row').filter({ hasText: 'Personal agent' })).toHaveCount(0)
  }
  const once = panel.locator('.resp-shared')
  if (await once.count()) {
    await expect(once).toHaveText(
      'Course agents answer other members too, hold what each one writes, and may repeat it to them.',
    )
    expect(await panel.locator('.resp-row').count()).toBeGreaterThan(1)
    await expect(row).not.toContainText('It answers other members too')
  } else {
    await expect(row).toContainText('It answers other members too')
  }
}

/** Minimizes the chat from its head row: it opens again on what it showed. */
export async function minimizeChat(page: Page) {
  await chatWindow(page).locator('.chat-panel__minimize').click()
  await expect(chatWindow(page)).toHaveCount(0)
}

/**
 * Nothing sits along the window's right edge while the chat is closed: no
 * rail (the "Side panels" toolbar that once ran there), nothing fixed or
 * sticky there but the header, and down the edge, under the header, only the
 * page's own ground; and the header runs from beside the side bar (on a
 * phone, from the left) to the window's right edge.
 */
export async function expectNothingAtRightEdge(page: Page, what: string) {
  await expect(page.getByRole('toolbar', { name: 'Side panels' }), what).toHaveCount(0)
  await expect(page.locator('.app-rail'), what).toHaveCount(0)
  const found = await page.evaluate(() => {
    const win = { width: document.documentElement.clientWidth, height: document.documentElement.clientHeight }
    const header = document.querySelector('.app-header')!.getBoundingClientRect()
    const column = document.querySelector('.app-main-wrap')!.getBoundingClientRect()
    // What is fixed or sticky and reaches the right edge, bar the header. (The chat's button keeps 16 px from it.)
    const pinned: string[] = []
    for (const el of document.body.querySelectorAll<HTMLElement>('*')) {
      const cs = getComputedStyle(el)
      if (cs.position !== 'fixed' && cs.position !== 'sticky') continue
      if (cs.display === 'none' || cs.visibility === 'hidden') continue
      const r = el.getBoundingClientRect()
      if (!r.width || !r.height || r.right < win.width - 1) continue
      if (el.closest('.app-header')) continue
      pinned.push(`${el.tagName.toLowerCase()}.${[...el.classList].join('.')}`)
    }
    // Down the right edge, under the header: the page, or its ground.
    const alien: string[] = []
    for (let y = header.bottom + 4; y < win.height; y += 40) {
      const el = document.elementFromPoint(win.width - 3, y)
      if (!el) continue
      if (el.closest('.app-main') || ['app-body', 'app-main-wrap', 'app-shell'].some((c) => el.classList.contains(c)))
        continue
      if (el === document.body || el === document.documentElement) continue
      alien.push(`${Math.round(y)}: ${el.tagName.toLowerCase()}.${[...el.classList].join('.')}`)
    }
    return {
      win,
      header: { left: header.left, right: header.right },
      column: { left: column.left, right: column.right },
      pinned,
      alien,
    }
  })
  expect(found.pinned, `${what}: fixed or sticky at the right edge`).toEqual([])
  expect(found.alien, `${what}: down the right edge`).toEqual([])
  expect(Math.round(found.header.right), `${what}: the header's right end`).toBe(found.win.width)
  expect(Math.round(found.column.right), `${what}: the page's column's right end`).toBe(found.win.width)
  expect(Math.round(found.header.left), `${what}: the header's left end`).toBe(Math.round(found.column.left))
}

/**
 * The activity bar along the window's left edge, as an editor's: a button for
 * each view of the side bar beside it (Courses, Agents, Administration). A
 * phone has none: the header's menu shows the views as tabs.
 */
export function activityBar(page: Page) {
  return page.getByRole('toolbar', { name: 'Side bar views' })
}

/** The side bar, beside the activity bar, with the view chosen; absent while it is collapsed. */
export function sideBar(page: Page) {
  return page.locator('#side-bar')
}

/** Shows a view in the side bar by its button on the activity bar, unless it is shown already. */
export async function showSideView(page: Page, name: 'Courses' | 'Agents' | 'Administration') {
  const button = activityBar(page).getByRole('button', { name, exact: true })
  await expect(button).toBeVisible()
  if ((await button.getAttribute('aria-expanded')) !== 'true') await button.click()
  await expect(button).toHaveAttribute('aria-expanded', 'true')
  await expect(sideBar(page).getByRole('heading', { name, exact: true })).toBeVisible()
  return sideBar(page)
}

/**
 * The caller's account: a menu button at the bottom of the activity bar,
 * named by whose it is ("Account: Yuki Tanaka", in the language shown). Its
 * menu holds the account's settings, the language, the theme and signing
 * out. A phone has none: the account is at the bottom of the side menu.
 */
export function accountButton(page: Page) {
  return page.locator('#account-button')
}

/** The account's menu, open. */
export function accountMenu(page: Page) {
  return page.locator('#account-menu')
}

/** Opens the account's menu from its button. */
export async function openAccountMenu(page: Page) {
  await accountButton(page).click()
  await expect(accountMenu(page)).toBeVisible()
  return accountMenu(page)
}

/** Says who is signed in, as the account's button names them. */
export async function expectSignedInAs(page: Page, name: string) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  await expect(accountButton(page)).toHaveAttribute('aria-label', new RegExp(`[:：]\\s*${escaped}$`))
}

/** Signs out, from the account's menu. */
export async function signOut(page: Page) {
  clearContextSessions(page.context())
  const menu = await openAccountMenu(page)
  await menu.getByRole('menuitem', { name: /^(Sign out|登出|退出登录)$/ }).click()
  await expect(page).toHaveURL(/\/login/)
}

/**
 * Waits deterministically for skeletons/loading masks to clear, web fonts to
 * finish loading, and two animation frames to settle layout without fixed
 * sleeps or fragile networkidle checks.
 */
export async function waitForScreenReady(page: Page) {
  await page.waitForFunction(() => {
    const visible = (el: Element) => {
      const r = el.getBoundingClientRect()
      const cs = getComputedStyle(el)
      return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none'
    }
    for (const sel of ['.el-skeleton', '.el-loading-mask', '.el-button.is-loading']) {
      for (const el of document.querySelectorAll(sel)) {
        if (visible(el)) return false
      }
    }
    return true
  })
  await page.evaluate(async () => {
    await document.fonts.ready
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
  })
}

/** Chooses the language the app is read in, from the account's menu. */
export async function chooseLanguage(page: Page, label: '繁體中文' | '简体中文' | 'English') {
  const menu = await openAccountMenu(page)
  await menu.locator('[data-opens="language"]').click()
  await menu.getByRole('menuitemradio', { name: label }).click()
  await expect(accountMenu(page)).toHaveCount(0)
}

/** Picks an option from an Element Plus select, opened by clicking `trigger`. */
export async function pickOption(page: Page, trigger: ReturnType<Page['locator']>, option: string | RegExp) {
  await trigger.click()
  await page
    .locator('.el-select-dropdown:visible .el-select-dropdown__item')
    .filter({ hasText: option })
    .first()
    .click()
}

/**
 * Has the page keep the text of every message Element Plus pops up
 * (ElMessage), as each comes, on every page it opens from now on: call it
 * before the page is opened. A success message closes itself after 3 s,
 * which a check of the screen can miss on a busy machine, where the test is
 * held up longer than that between the click and the check; a message kept
 * is there however late the check comes (expectToasted). A page loaded
 * again (page.goto) starts with nothing kept: check a message before the
 * page is loaded again. A notification (ElNotification) is not kept.
 */
export async function keepToasts(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { toasts: string[] }
    w.toasts = []
    const keep = (el: Element) => w.toasts.push((el.textContent ?? '').replace(/\s+/g, ' ').trim())
    new MutationObserver((changes) => {
      for (const change of changes)
        for (const node of change.addedNodes) {
          if (!(node instanceof Element)) continue
          if (node.matches('.el-message')) keep(node)
          node.querySelectorAll('.el-message').forEach(keep)
        }
    }).observe(document, { childList: true, subtree: true })
  })
}

/**
 * The page popped up this message (keepToasts), whether it is still on the
 * screen or has closed itself since: one whose whole text is `text`, or one
 * that `text` as a RegExp matches. Each message is counted once: the same
 * text expected again waits for another. A failure is reported at the line
 * of the test that called it.
 */
export async function expectToasted(page: Page, text: string | RegExp) {
  const wanted =
    typeof text === 'string'
      ? { text, source: '', flags: '' }
      : { text: '', source: text.source, flags: text.flags.replace(/[gy]/g, '') }
  const shown = typeof text === 'string' ? `“${text}”` : String(text)
  await test.step(
    `the page popped up ${shown}`,
    async () => {
      await expect
        .poll(
          () =>
            page.evaluate(({ text, source, flags }) => {
              const w = window as unknown as { toasts?: string[] }
              if (!w.toasts) throw new Error('the page keeps no messages: keepToasts(page) before it is opened')
              const pattern = source ? new RegExp(source, flags) : null
              const i = w.toasts.findIndex((toast) => (pattern ? pattern.test(toast) : toast === text))
              if (i < 0) return w.toasts
              w.toasts.splice(i, 1)
              return true
            }, wanted),
          { message: `the page popped up ${shown}` },
        )
        .toBe(true)
    },
    { box: true },
  )
}

/**
 * The page has popped up no message (keepToasts) that a check has not
 * already counted (expectToasted), not even one that has closed itself
 * since. A failure lists the messages it kept, and is reported at the line
 * of the test that called it.
 */
export async function expectNothingElseToasted(page: Page) {
  await test.step(
    'the page popped up no other message',
    async () => {
      const kept = await page.evaluate(() => (window as unknown as { toasts?: string[] }).toasts)
      if (!kept) throw new Error('the page keeps no messages: keepToasts(page) before it is opened')
      expect(kept, 'the page popped up no other message').toEqual([])
    },
    { box: true },
  )
}

/** Core's reply: `result` for a read or a write carried out, `action_id` for a proposal. */
export interface CoreReply {
  status?: string
  action_id?: string
  /** Each tool's own shape (see src/api/generated/tools.ts). */
  result?: any
  error?: { code: string; message: string; details?: Record<string, unknown> }
}

/** Calls a Core tool directly, for arranging what a test needs. */
export async function call(
  token: string,
  method: 'GET' | 'POST',
  path: string,
  body?: unknown,
): Promise<{ status: number; body: CoreReply }> {
  const d = demo()
  const res = await fetch(d.core + path, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      ...(method === 'POST' ? { 'Idempotency-Key': crypto.randomUUID() } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  return { status: res.status, body: await res.json() }
}

let runtimeService: Promise<string> | undefined

/**
 * The credential of the site's agent runtime (the agent_runtime service), as
 * setup issues it; the runs have no runtime, so the tests play its part with
 * it. Root issues it once a run, revoking any other (replace): a run before
 * may have left one. It is never printed.
 */
function runtimeCredential(): Promise<string> {
  // ci-runtime.sh passes the very credential AR holds. Every Playwright worker
  // reuses it; issuing one per worker would hit Core's five-credential ceiling
  // and replacing it would knock the live AR off Core.
  if (process.env.E2E_SERVICE_CREDENTIAL) return Promise.resolve(process.env.E2E_SERVICE_CREDENTIAL)
  runtimeService ??= call(root().token, 'POST', '/v1/services/agent_runtime/credentials', {
    label: `e2e runtime ${demo().tag}`,
    replace: true,
  }).then((r) => {
    const token = r.body.result?.token
    if (r.body.status !== 'executed' || typeof token !== 'string')
      throw new Error(`service.issue_credential agent_runtime: HTTP ${r.status} ${r.body.error?.code ?? r.body.status}`)
    return token
  })
  return runtimeService
}

/** Calls Core as the site's agent runtime does, with its credential: a path under /v1/services/agent_runtime. */
export async function asAgentRuntime(method: 'GET' | 'POST', path: string, body?: unknown) {
  return call(await runtimeCredential(), method, `/v1/services/agent_runtime${path}`, body)
}

/**
 * Hosts an agent created as hosted on AIshie as the site's runtime does:
 * the runtime's credential is issued the agent's one token
 * (agent_runtime.issue_token), and people may ask the agent from then on;
 * then the runtime connects as the agent with it, so the agent is seen
 * online. Returns that token, which the test answers as the agent with; it
 * is never printed.
 */
export async function hostOnRuntime(agentId: string): Promise<string> {
  const r = await asAgentRuntime('POST', `/agents/${agentId}/token`, { label: `e2e runtime ${demo().tag}` })
  const token = r.body.result?.token
  if (r.body.status !== 'executed' || typeof token !== 'string')
    throw new Error(
      `agent_runtime.issue_token: HTTP ${r.status} ${r.body.error?.code ?? r.body.status} ${JSON.stringify(r.body.error?.details ?? {})}`,
    )
  const me = await call(token, 'GET', '/v1/me')
  expect(me.status, 'the runtime connects as the agent').toBe(200)
  return token
}

// --- Real AR chat and its deterministic CI model -----------------------------------------

const arAssertionCache = new Map<string, { token: string; expiresAt: number }>()

function assertionExpMs(jwt: string): number {
  try {
    const parts = jwt.split('.')
    if (parts.length < 2) return Date.now() + 4 * 60_000
    const payload = JSON.parse(Buffer.from(parts[1]!, 'base64url').toString('utf8')) as { exp?: number }
    if (typeof payload.exp === 'number') return payload.exp * 1000
  } catch {}
  return Date.now() + 4 * 60_000
}

async function arAssertion(who: Pick<DemoActor, 'token'>): Promise<string> {
  const base = process.env.E2E_RUNTIME_URL
  const audience = process.env.E2E_RUNTIME_AUDIENCE
  if (!base || !audience) throw new Error('real AR chat requires scripts/ci-runtime.sh start')
  const key = `${audience}\0${who.token}`
  const cached = arAssertionCache.get(key)
  if (cached && cached.expiresAt - Date.now() > 60_000) return cached.token
  const reply = await call(who.token, 'POST', '/v1/auth/assertion', { audience })
  const assertion = (reply.body as { assertion?: unknown }).assertion
  if (reply.status !== 200 || typeof assertion !== 'string') throw new Error('Core did not issue the AR assertion')
  arAssertionCache.set(key, { token: assertion, expiresAt: assertionExpMs(assertion) })
  return assertion
}

/** An authenticated AR request, with no cookie and no assertion in errors or logs. */
async function arRaw(
  who: Pick<DemoActor, 'token'>,
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  path: string,
  body?: unknown,
  ifMatch?: string,
): Promise<Response> {
  const base = process.env.E2E_RUNTIME_URL
  if (!base) throw new Error('real AR chat requires scripts/ci-runtime.sh start')
  const assertion = await arAssertion(who)
  const raw = body === undefined ? undefined : JSON.stringify(body)
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(`${base}/runtime/api/v1${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${assertion}`,
        Accept: 'application/json',
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...(ifMatch ? { 'If-Match': ifMatch } : {}),
      },
      body: raw,
    })
    if (res.status !== 429 || attempt >= 5) return res
    // Respect the server's throttle instead of turning a transient management
    // call into a false test failure. No request body or assertion is logged.
    await res.arrayBuffer().catch(() => {})
    const advertised = Number(res.headers.get('retry-after'))
    const delay = Number.isFinite(advertised) && advertised >= 0 ? advertised * 1000 : Math.min(250 * 2 ** attempt, 2000)
    await new Promise((resolve) => setTimeout(resolve, Math.min(delay, 30_000)))
  }
}

export async function arCall<T = any>(
  who: Pick<DemoActor, 'token'>,
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  path: string,
  body?: unknown,
  ifMatch?: string,
): Promise<{ status: number; body: T; headers: Headers }> {
  const res = await arRaw(who, method, path, body, ifMatch)
  return { status: res.status, body: (await res.json()) as T, headers: res.headers }
}

/** Hosts an agent through AR and selects the deterministic operator-owned school offer. */
export async function hostARAgent(owner: Pick<DemoActor, 'token'>, agentId: string) {
  const inspected = await arCall<{ id: string }>(owner, 'POST', '/agents/inspect', { agent_id: agentId })
  expect(inspected.status, 'AR agent.inspect').toBe(200)
  const hosted = await arCall<{ id: string; version: number }>(owner, 'POST', '/agents', { agent_id: agentId })
  expect(hosted.status, 'AR agent.host').toBeLessThan(300)
  const etag = hosted.headers.get('etag') ?? `"${hosted.body.version}"`
  const changed = await arCall(
    owner,
    'PATCH',
    `/agents/${hosted.body.id}`,
    { model: { school: { offer: process.env.E2E_MODEL_OFFER ?? 'e2e' } } },
    etag,
  )
  expect(changed.status, 'AR selects the deterministic model').toBe(200)
  return hosted.body
}

/** Deletes a dynamic AR hosted row before Core suspends its actor. No assertion or token is logged. */
export async function releaseARAgent(owner: Pick<DemoActor, 'token'>, hostedId: string) {
  if (!hostedId) return
  const res = await arCall(owner, 'DELETE', `/agents/${hostedId}`)
  expect([200, 404], 'release AR hosted agent').toContain(res.status)
}

export async function arMessages(who: Pick<DemoActor, 'token'>, courseId: string, conversationId: string) {
  const res = await arCall<ARSnapshot>(who, 'GET', `/courses/${courseId}/conversations/${conversationId}/messages?limit=100`)
  expect(res.status, 'AR messages').toBe(200)
  return res.body
}

export async function arList(who: Pick<DemoActor, 'token'>, courseId: string) {
  const res = await arCall<{ conversations: ARConversation[]; next: string | null }>(
    who,
    'GET',
    `/courses/${courseId}/conversations?limit=100`,
  )
  expect(res.status, 'AR conversations').toBe(200)
  return res.body.conversations
}

/** Downloads one's own attachment bytes from AR, with an assertion rather than a signed Core URL. */
export async function arAttachment(who: Pick<DemoActor, 'token'>, courseId: string, attachmentId: string) {
  return arRaw(who, 'GET', `/courses/${courseId}/attachments/${attachmentId}`)
}

export interface ModelRule {
  match: string
  answer: string
  /** Only for review instructions outside the latest user message. */
  matchAnywhere?: boolean
  delayMs?: number
  steps?: { query: string; read?: boolean; hit?: number }[]
}

/** Replaces the deterministic model's rules; request text and credentials are not logged. */
export function modelRules(rules: ModelRule[]) {
  const file = process.env.E2E_MODEL_RULES
  if (!file) throw new Error('the deterministic model requires scripts/ci-runtime.sh start')
  const temp = `${file}.${process.pid}.${crypto.randomUUID()}.tmp`
  writeFileSync(temp, `${JSON.stringify(rules)}\n`, { mode: 0o600 })
  renameSync(temp, file)
}

/** Stops hosting an agent as the site's runtime does: its token is revoked, and nobody may ask it. */
export async function stopHosting(agentId: string) {
  const r = await asAgentRuntime('POST', `/agents/${agentId}/token/revoke`, {})
  expect(r.body.status, `agent_runtime.revoke_token: ${r.body.error?.code ?? ''}`).toBe('executed')
  return r.body.result as { agent_id: string; revoked: string[] }
}

/**
 * Takes up an invitation (actor.invite) with a password, as the page an
 * invitation link opens does (POST /v1/auth/invite), and returns the session
 * Core signs the person in with: the value of the cookie it sets, which Core
 * takes as a bearer token too.
 */
export async function acceptInvitation(core: string, invitation: string, password: string): Promise<string> {
  const res = await fetch(`${core.replace(/\/+$/, '')}/v1/auth/invite`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ token: invitation, password }),
  })
  const session = res.headers
    .getSetCookie()
    .map((c) => /^ais_session=([^;]+)/.exec(c)?.[1])
    .find((v) => !!v)
  if (res.status !== 200 || !session) {
    throw new Error(`POST /v1/auth/invite: HTTP ${res.status} ${await res.text()}, and no session`)
  }
  return session
}

/**
 * Registers a person as the platform's root and gives them a password as a
 * person gets one, by an invitation they take up (the run's password, unless
 * another is given); returns them with the session that signed them in. They
 * sign in by their email or their login ID, whichever they were given. People
 * are given no API tokens.
 */
export async function registerPerson(
  name: string,
  signInBy: { email?: string; login_id?: string },
  password = process.env.E2E_PASSWORD!,
): Promise<DemoActor & { login_id?: string }> {
  const reg = await call(root().token, 'POST', '/v1/actors', { kind: 'human', display_name: name, ...signInBy })
  expect(reg.body.status, JSON.stringify(reg.body)).toBe('executed')
  const actorId = reg.body.result.actor_id as string
  const invited = await call(root().token, 'POST', `/v1/actors/${actorId}/invite`, { expires_in_days: 1 })
  expect(invited.body.status, JSON.stringify(invited.body)).toBe('executed')
  const token = await acceptInvitation(demo().core, invited.body.result.token as string, password)
  return { actor_id: actorId, display_name: name, kind: 'human', token, ...signInBy }
}

/**
 * With E2E_SHOTS set to a directory, photographs the page there as
 * <name>.png; otherwise does nothing. A tooltip or a dialog fades in: the
 * photograph waits for it to be whole.
 */
export async function photograph(page: Page, name: string) {
  const dir = process.env.E2E_SHOTS
  if (!dir) return
  mkdirSync(dir, { recursive: true })
  await page.waitForTimeout(400)
  await page.screenshot({ path: resolve(dir, `${name}.png`), fullPage: false })
}

/**
 * The file viewer's line of what the file is and what it is of wraps, if it
 * does, never after a dot: each dot stays with what follows it. It is laid
 * out in lines by where each character is shown.
 */
export async function expectNoLineEndsInADot(viewer: Locator) {
  const lines = await viewer.locator('.file-viewer__meta').evaluate((p) => {
    const lines: { top: number; text: string }[] = []
    const walk = document.createTreeWalker(p, NodeFilter.SHOW_TEXT)
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      const text = n.textContent ?? ''
      for (let i = 0; i < text.length; i++) {
        if (!text[i]!.trim()) continue
        const range = document.createRange()
        range.setStart(n, i)
        range.setEnd(n, i + 1)
        const r = range.getClientRects()[0]
        if (!r) continue
        const line = lines.at(-1)
        if (line && r.top < line.top + 5) line.text += text[i]
        else lines.push({ top: r.top, text: text[i]! })
      }
    }
    return lines.map((l) => l.text)
  })
  expect(lines.length, lines.join(' / ')).toBeGreaterThan(0)
  for (const line of lines) expect(line, lines.join(' / ')).not.toMatch(/·$/)
  return lines
}

/** Reads the app in Traditional Chinese from the next page load on. */
export async function inTraditionalChinese(page: Page) {
  await page.addInitScript(() => {
    try {
      localStorage.setItem('aishie.locale', 'zh-Hant')
    } catch {}
  })
}

/** A file as a test hands it to the page: its name, its type and its bytes. */
export interface FileSpec {
  name: string
  mimeType: string
  buffer: Buffer
}

/**
 * Drops files on an element as a person drags them there from their
 * computer: dragenter, dragover and drop, each carrying a DataTransfer that
 * holds them. Dropped on the page rather than on a drop zone, they go to
 * whatever takes files there.
 */
export async function dropFiles(target: Locator, files: FileSpec[]) {
  const dataTransfer = await target.page().evaluateHandle(
    (fs) => {
      const dt = new DataTransfer()
      for (const f of fs) dt.items.add(new File([new Uint8Array(f.bytes)], f.name, { type: f.mimeType }))
      return dt
    },
    files.map((f) => ({ name: f.name, mimeType: f.mimeType, bytes: [...f.buffer] })),
  )
  for (const type of ['dragenter', 'dragover', 'drop']) await target.dispatchEvent(type, { dataTransfer })
  await dataTransfer.dispose()
}

export interface ContrastMiss {
  text: string
  where: string
  fg: string
  bg: string
  ratio: number
}

/** A failed ratio is truncated, so a value just below AA never displays as AA. */
export const ratioForReport = (ratio: number) => Math.floor(ratio * 100) / 100

/**
 * The words on the page, or in the part of it a selector names, that read at
 * less than WCAG AA (4.5:1; 3:1 at 24 px, or 18.66 px bold) against the
 * ground they are drawn on, with their colours. A control that is disabled is
 * not held to it, as WCAG does not; nor is a separator, nor text kept for a
 * screen reader alone (clipped). Visible aria-hidden text is measured too.
 * A visible word whose ink or ground cannot be measured is a failure, never a silent pass.
 */
export function wordsBelowAA(page: Page, within = 'body'): Promise<ContrastMiss[]> {
  return page.evaluate((within) => {
    type Rgba = { r: number; g: number; b: number; a: number }
    const parse = (s: string): Rgba | null => {
      let m = /^rgba?\(([^)]+)\)$/.exec(s)
      if (m) {
        const p = m[1]
          .split(/[\s,/]+/)
          .filter(Boolean)
          .map(Number)
        return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 }
      }
      m = /^color\(srgb ([^)]+)\)$/.exec(s)
      if (m) {
        const p = m[1]
          .split(/[\s/]+/)
          .filter(Boolean)
          .map(Number)
        return { r: p[0] * 255, g: p[1] * 255, b: p[2] * 255, a: p.length > 3 ? p[3] : 1 }
      }
      return null
    }
    const over = (top: Rgba, bottom: Rgba): Rgba => ({
      r: top.r * top.a + bottom.r * (1 - top.a),
      g: top.g * top.a + bottom.g * (1 - top.a),
      b: top.b * top.a + bottom.b * (1 - top.a),
      a: 1,
    })
    const luminance = ({ r, g, b }: Rgba) => {
      const f = (v: number) => {
        const c = v / 255
        return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
      }
      return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b)
    }
    const ratio = (x: Rgba, y: Rgba) => {
      const [hi, lo] = [luminance(x), luminance(y)].sort((p, q) => q - p)
      return (hi + 0.05) / (lo + 0.05)
    }
    const hex = ({ r, g, b }: Rgba) => '#' + [r, g, b].map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')
    const page = parse(getComputedStyle(document.body).backgroundColor)
    /** The ground under an element: its own and its ancestors' backgrounds, laid one over another; null under an image. */
    const groundOf = (el: Element): Rgba | null => {
      const layers: Rgba[] = []
      for (let e: Element | null = el; e; e = e.parentElement) {
        const cs = getComputedStyle(e)
        if (cs.backgroundImage !== 'none') return null
        const bg = parse(cs.backgroundColor)
        if (bg && bg.a > 0) {
          layers.push(bg)
          if (bg.a >= 1) break
        }
      }
      if (!layers.length && !page) return null
      let ground = layers.length && layers[layers.length - 1].a >= 1 ? layers.pop()! : page!
      while (layers.length) ground = over(layers.pop()!, ground)
      return ground
    }
    const out: {
      text: string
      where: string
      fg: string
      bg: string
      ratio: number
    }[] = []
    for (const el of document.querySelectorAll(`${within} *`)) {
      const text = [...el.childNodes]
        .filter((n) => n.nodeType === Node.TEXT_NODE)
        .map((n) => n.textContent ?? '')
        .join('')
        .trim()
      // Words only: a separator says nothing a reader could miss.
      if (!/[\p{L}\p{N}]/u.test(text)) continue
      const box = el.getBoundingClientRect()
      if (box.width <= 1 || box.height <= 1) continue
      const cs = getComputedStyle(el)
      if (cs.visibility !== 'visible' || cs.clip !== 'auto') continue
      if (el.closest('.is-disabled, [disabled], [aria-disabled="true"]')) continue
      let opacity = 1
      for (let e: Element | null = el; e; e = e.parentElement) opacity *= Number(getComputedStyle(e).opacity)
      if (opacity < 0.1) continue
      const ink = parse(cs.color)
      const ground = groundOf(el)
      if (!ink || !ground) {
        out.push({
          text: text.slice(0, 40),
          where: `${el.tagName.toLowerCase()}.${[...el.classList].join('.')}`,
          fg: cs.color,
          bg: ground ? 'ink not measurable' : 'ground not measurable',
          ratio: 0,
        })
        continue
      }
      const fg = over({ ...ink, a: ink.a * opacity }, ground)
      const r = ratio(fg, ground)
      const size = parseFloat(cs.fontSize)
      const large = size >= 24 || (Number(cs.fontWeight) >= 700 && size >= 18.66)
      if (r < (large ? 3 : 4.5))
        out.push({
          text: text.slice(0, 40),
          where: `${el.tagName.toLowerCase()}.${[...el.classList].join('.')}`,
          fg: hex(fg),
          bg: hex(ground),
          ratio: Math.floor(r * 100) / 100,
        })
    }
    return out
  }, within)
}
