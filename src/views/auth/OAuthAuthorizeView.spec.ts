import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import ElementPlus from 'element-plus'
import { createMemoryHistory, createRouter } from 'vue-router'
import { i18n, setLocale, type Locale } from '@/i18n'
import { oauthAuthorizeDecision, oauthAuthorizePreview, type OAuthAuthorizePreview } from '@/api/http'
import { useSessionStore } from '@/stores/session'
import OAuthAuthorizeView from './OAuthAuthorizeView.vue'
import * as authorizeHelpers from './oauthAuthorize'

vi.mock('@/api/http', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/api/http')>()
  return {
    ...real,
    oauthAuthorizePreview: vi.fn(),
    oauthAuthorizeDecision: vi.fn(),
  }
})

beforeEach(() => {
  vi.stubGlobal('matchMedia', (media: string) => ({
    matches: false,
    media,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }))
})

afterEach(() => {
  vi.mocked(oauthAuthorizePreview).mockReset()
  vi.mocked(oauthAuthorizeDecision).mockReset()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
  setLocale('en')
})

const VALID_QUERY =
  '/oauth/authorize?response_type=code&client_id=0192f3c1-0000-7000-8000-000000000001' +
  '&redirect_uri=http%3A%2F%2F127.0.0.1%3A49152%2Fcallback&code_challenge=E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM' +
  '&code_challenge_method=S256&scope=mcp.read%20mcp.write&state=st1'

async function mountView(path = VALID_QUERY, locale: Locale = 'en') {
  setLocale(locale)
  const pinia = createPinia()
  setActivePinia(pinia)
  const session = useSessionStore()
  session.me = {
    id: 'human-1',
    kind: 'human',
    display_name: 'Ada Lovelace',
    email: 'ada@example.edu',
    status: 'active',
    created_at: '2026-01-01T00:00:00Z',
    administers: [],
  } as unknown as typeof session.me
  const Blank = { render: () => null }
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/oauth/authorize', name: 'oauth-authorize', component: OAuthAuthorizeView },
      { path: '/account/agents', name: 'account-agents', component: Blank },
      { path: '/login', name: 'login', component: Blank },
    ],
  })
  await router.push(path)
  const w = mount(OAuthAuthorizeView, {
    attachTo: document.body,
    global: { plugins: [pinia, i18n, ElementPlus, router] },
  })
  await flushPromises()
  return w
}

describe('OAuthAuthorizeView', () => {
  it('shows an error on page and does not call Core when required params are missing', async () => {
    const w = await mountView('/oauth/authorize?client_id=bad')
    expect(oauthAuthorizePreview).not.toHaveBeenCalled()
    expect(w.text()).toContain('This authorization request cannot proceed')
  })

  it('renders bound agent details and submits approve with selected scopes', async () => {
    const preview: OAuthAuthorizePreview = {
      client: {
        client_id: '0192f3c1-0000-7000-8000-000000000001',
        label: 'Gemini Web',
        dynamic: false,
        redirect_host: 'gemini.google.com',
      },
      bound_agent: { actor_id: 'agent-1', display_name: 'Course Helper', seats: 2 },
      eligible_agents: [],
      allowed_scopes: ['mcp.read', 'mcp.write'],
      requested_scopes: ['mcp.read', 'mcp.write'],
    }
    vi.mocked(oauthAuthorizePreview).mockResolvedValue(preview)
    vi.mocked(oauthAuthorizeDecision).mockResolvedValue({
      redirect_to: 'https://gemini.google.com/callback?code=aisoa_abc&state=st1',
    })
    const nav = vi.spyOn(authorizeHelpers, 'navigateToCallback').mockImplementation(() => undefined)

    const w = await mountView()
    expect(w.text()).toContain('Gemini Web')
    expect(w.text()).toContain('Course Helper')
    expect(w.text()).toContain('In 2 courses')
    await w.find('button.oauth-auth__approve').trigger('click')
    await flushPromises()

    expect(oauthAuthorizeDecision).toHaveBeenCalledWith(
      expect.objectContaining({
        approve: true,
        agent_id: 'agent-1',
        scopes: ['mcp.read', 'mcp.write'],
      }),
    )
    expect(nav).toHaveBeenCalledWith('https://gemini.google.com/callback?code=aisoa_abc&state=st1')
  })

  it('offers eligible agent picker for dynamic clients and supports Hong Kong Traditional Chinese', async () => {
    vi.mocked(oauthAuthorizePreview).mockResolvedValue({
      client: {
        client_id: '0192f3c1-0000-7000-8000-000000000002',
        label: 'Gemini CLI',
        dynamic: true,
        redirect_host: '127.0.0.1:49152',
      },
      eligible_agents: [
        { actor_id: 'agent-a', display_name: 'Alpha Bot', seats: 1 },
        { actor_id: 'agent-b', display_name: 'Beta Bot', seats: 0 },
      ],
      allowed_scopes: ['mcp.read', 'mcp.write'],
      requested_scopes: ['mcp.read'],
    })
    const w = await mountView(VALID_QUERY, 'zh-Hant')
    expect(w.text()).toContain('Alpha Bot')
    expect(w.text()).toContain('Beta Bot')
    expect(w.text()).toContain('動態用戶端')
    expect(w.text()).toContain('回呼目標地址')
  })

  it('shows guidance when dynamic client user has no eligible MCP agents', async () => {
    vi.mocked(oauthAuthorizePreview).mockResolvedValue({
      client: {
        client_id: '0192f3c1-0000-7000-8000-000000000002',
        label: 'Gemini CLI',
        dynamic: true,
        redirect_host: '127.0.0.1:49152',
      },
      eligible_agents: [],
      allowed_scopes: ['mcp.read'],
      requested_scopes: ['mcp.read'],
    })
    const w = await mountView()
    expect(w.text()).toContain('You have no active MCP agent')
    expect(w.find('button.oauth-auth__approve').exists()).toBe(false)
  })
})
