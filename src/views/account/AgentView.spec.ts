import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import ElementPlus from 'element-plus'
import * as icons from '@element-plus/icons-vue'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter, type Router } from 'vue-router'
import { ACTOR, CORE, RUNTIME, Servers, credential, executed, hostedAgent, json } from './components/agents/hostingFakes'

vi.mock('element-plus', async (orig) => {
  const real = await orig<typeof import('element-plus')>()
  return { ...real, ElMessage: vi.fn(), ElNotification: vi.fn() }
})

// What the runtime said is kept for the page's life in its module: each test loads it afresh.
let AgentView: typeof import('./AgentView.vue').default
let i18n: typeof import('@/i18n').i18n
let s: Servers
let router: Router

const AGENT = /^\/v1\/me\/agents\/[^/]+$/

function agent(hosting: 'runtime' | 'mcp', over: Record<string, unknown> = {}) {
  return {
    actor_id: ACTOR,
    display_name: 'Study helper',
    hosting,
    status: 'active',
    suspended_by_me: false,
    created_at: '2026-09-01T00:00:00Z',
    last_seen_at: null,
    site_chat: false,
    seats: [],
    requests: [],
    ...over,
  }
}

beforeEach(async () => {
  s = new Servers().install()
  vi.resetModules()
  ;({ default: AgentView } = await import('./AgentView.vue'))
  ;({ i18n } = await import('@/i18n'))
  const { setLocale } = await import('@/i18n')
  setLocale('en')
  const Blank = { template: '<div />' }
  router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', component: Blank },
      { path: '/account', name: 'account', component: Blank },
      { path: '/account/agents', name: 'account-agents', component: Blank },
      { path: '/account/agents/:actorId', name: 'account-agent', component: Blank },
    ],
  })
  await router.push(`/account/agents/${ACTOR}`)
})

// vi.waitFor gives up after a second of the clock; what it waits for here
// is a render, whose CPU a busy machine stretches past that. It waits for as
// long as the test may, nearly (vite.config.ts).
const rendered = { timeout: 20_000 }

enableAutoUnmount(afterEach)
afterEach(() => {
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

async function page() {
  const pinia = createPinia()
  setActivePinia(pinia)
  const w = mount(AgentView, {
    props: { actorId: ACTOR },
    global: { plugins: [pinia, i18n, ElementPlus, router], components: icons },
    attachTo: document.body,
  })
  await flushPromises()
  await vi.waitFor(() => expect(w.find('.agent-view__grid').exists()).toBe(true), rendered)
  await flushPromises()
  return w
}

describe('AgentView: an agent hosted on AIshie', () => {
  it('shows its hosting, whether it can be asked, and no token anywhere: none listed, issued or offered', async () => {
    s.on('GET', AGENT, () => executed(agent('runtime', { site_chat: true })))
    s.on('GET', RUNTIME.agents, () => json(200, { agents: [hostedAgent()] }))
    const w = await page()
    // How it runs is said once, among its facts, not again in the header.
    expect(w.find('.page-header').text()).not.toContain('Hosted on AIshie')
    expect(w.find('.agent-view__desc .hosting-tag').text()).toBe('Hosted on AIshie')
    expect(w.findAll('.hosting-tag')).toHaveLength(1)
    expect(w.find('.hosted-card').exists()).toBe(true)
    expect(w.find('.site-chat .el-tag').text()).toBe('Can be asked on the site')
    expect(w.find('.tokens-card').exists()).toBe(false)
    expect(w.find('.mcp-card').exists()).toBe(false)
    expect(w.text()).not.toContain('New token')
    expect(w.text()).not.toContain('Authorization')
    expect(s.to('GET', CORE.credentials)).toHaveLength(0)
    expect(s.to('POST', CORE.issue)).toHaveLength(0)
  })

  it('says the agent is not running when the runtime does not run it', async () => {
    s.on('GET', AGENT, () => executed(agent('runtime')))
    s.on('GET', RUNTIME.agents, () => json(200, { agents: [] }))
    const w = await page()
    expect(w.find('.hosting-offer__host').text()).toBe('Set up hosting')
    expect(w.find('.site-chat .el-tag').text()).toBe('Not running')
    expect(w.find('.tokens-card').exists()).toBe(false)
  })
})

describe('AgentView: an agent with MCP access', () => {
  it('shows how to connect one’s tool, Claude Desktop included, its tokens, and that nobody asks it on the site', async () => {
    s.on('GET', AGENT, () => executed(agent('mcp')))
    s.on('GET', CORE.credentials, () => executed({ credentials: [credential({ label: 'Claude Desktop' })] }))
    const w = await page()
    expect(w.find('.page-header').text()).not.toContain('MCP access')
    expect(w.find('.agent-view__desc .hosting-tag').text()).toBe('MCP access')
    // Not again on its card, nor as whether it can be asked.
    expect(w.findAll('.hosting-tag')).toHaveLength(1)
    expect(w.find('.mcp-card .el-tag').exists()).toBe(false)
    expect(w.find('.site-chat .el-tag').exists()).toBe(false)
    const card = w.find('.mcp-card')
    expect(card.text()).toContain('People cannot ask this agent on the site')
    expect(card.text()).toContain('Authorization: Bearer <token>')
    expect(card.find('.tool-steps__claude summary').text()).toBe('Example: Claude Desktop')
    expect(card.find('.tool-steps__claude-config').text()).toContain('mcp-remote')
    expect(w.find('.tokens-card').text()).toContain('Claude Desktop')
    // Never hosted on AIshie: nothing of the runtime is asked or offered.
    expect(w.find('.hosting-offer').exists()).toBe(false)
    expect(w.find('.hosted-card').exists()).toBe(false)
    expect(s.to('GET', RUNTIME.agents)).toHaveLength(0)
    expect(s.to('GET', CORE.credentials)).toHaveLength(1)
  })

  it('offers to issue a token from its card', async () => {
    s.on('GET', AGENT, () => executed(agent('mcp')))
    const w = await page()
    expect(w.find('.mcp-card__issue').text()).toBe('New token')
    await w.find('.mcp-card__issue').trigger('click')
    await flushPromises()
    expect(document.body.querySelector('.el-dialog__title')?.textContent).toBe('New token for Study helper')
  })

  it('shows registered OAuth clients and grants and opens the new OAuth client dialog', async () => {
    s.on('GET', AGENT, () => executed(agent('mcp')))
    s.on('GET', CORE.oauthClients, () =>
      executed({
        clients: [
          {
            client_id: '0192f3c1-0000-7000-8000-0000000000aa',
            agent_actor_id: ACTOR,
            label: 'Gemini Enterprise',
            scopes: ['mcp.read', 'mcp.write'],
            redirect_uris: ['https://gemini.google.com/oauth/callback'],
            grant_types: ['authorization_code', 'refresh_token'],
            token_endpoint_auth_method: 'client_secret_post',
            created_at: '2026-09-02T00:00:00Z',
          },
        ],
        grants: [
          {
            grant_id: '0192f3c1-0000-7000-8000-0000000000bb',
            client_id: '0192f3c1-0000-7000-8000-0000000000cc',
            client_label: 'Gemini CLI',
            dynamic: true,
            scopes: ['mcp.read'],
            created_at: '2026-09-03T00:00:00Z',
            expires_at: '2099-01-01T00:00:00Z',
          },
        ],
      }),
    )
    const w = await page()
    const card = w.find('.oauth-card')
    expect(card.exists()).toBe(true)
    expect(card.text()).toContain('Gemini Enterprise')
    expect(card.text()).toContain('https://gemini.google.com/oauth/callback')
    expect(card.text()).toContain('Gemini CLI')
    await card.find('.oauth-card__new').trigger('click')
    await flushPromises()
    expect(document.body.querySelector('.el-dialog__title')?.textContent).toBe('New OAuth client for Study helper')
  })
})

describe('AgentView: its header’s actions', () => {
  /** The header's actions as they stand, left to right: their words, and whether each is the solid one or red. */
  const actions = (w: Awaited<ReturnType<typeof page>>) =>
    w.findAll('.page-header__actions .el-button').map((b) => ({
      text: b.text(),
      solid: b.classes().includes('el-button--primary') && !b.classes().includes('is-text'),
      danger: b.classes().includes('el-button--danger'),
    }))

  it('puts Suspend, which is destructive, at the far end from the one solid button, never beside it', async () => {
    s.on('GET', AGENT, () => executed(agent('mcp')))
    s.on('GET', CORE.credentials, () => executed({ credentials: [] }))
    const w = await page()
    expect(actions(w)).toEqual([
      { text: 'Suspend', solid: false, danger: true },
      { text: 'Rename', solid: false, danger: false },
      { text: 'Bring into a course', solid: true, danger: false },
    ])
  })

  it('puts Reactivate in its place while the agent is suspended', async () => {
    s.on('GET', AGENT, () => executed(agent('mcp', { status: 'suspended', suspended_by_me: true })))
    s.on('GET', CORE.credentials, () => executed({ credentials: [] }))
    const w = await page()
    expect(actions(w).map((a) => a.text)).toEqual(['Reactivate', 'Rename', 'Bring into a course'])
  })
})
