import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import ElementPlus from 'element-plus'
import * as icons from '@element-plus/icons-vue'
import { ApiError } from '@/api/http'

const mockState = {
  settings: {
    enabled: false,
    provider: 'gemini',
    adapter: 'gemini',
    model: 'gemini-2.5-flash',
    base_url: null as string | null,
    region: null as string | null,
    has_api_key: true,
    api_key_unavailable: false,
    max_output_tokens: null as number | null,
    temperature: null as number | null,
    reasoning_effort: null as string | null,
    concurrency: 2,
    version: 3,
    updated_at: '2026-11-29T10:00:00Z',
  },
  status: {
    worker_enabled: true,
    runtime_configured: true,
    secrets_writable: true,
    external_service_active: false,
    effective_mode: 'disabled',
  },
  providers: [
    {
      id: 'gemini',
      label: 'Google Gemini',
      default_adapter: 'gemini',
      adapters: ['gemini'],
      supports_base_url: true,
      requires_region: false,
    },
    {
      id: 'bedrock',
      label: 'Amazon Bedrock',
      default_adapter: 'bedrock_converse',
      adapters: ['bedrock_converse'],
      supports_base_url: false,
      requires_region: true,
    },
  ],
  jobs: [
    {
      id: 'j1',
      version_id: 'v1',
      file_id: 'f1',
      course_id: 'c1',
      course_code: 'CS101',
      course_section: 'A',
      course_title: 'Intro',
      document_id: 'd1',
      document_title: 'Week 1',
      filename: 'slides.pdf',
      media_type: 'application/pdf',
      byte_size: 2048,
      state: 'succeeded',
      attempts: 1,
      provider: 'gemini',
      model: 'gemini-2.5-flash',
      pages: 10,
      chunks: 1,
      input_tokens: 500,
      output_tokens: 200,
      reasoning_tokens: 0,
      error_code: null,
      error_message: null,
      started_at: '2026-11-29T09:50:00Z',
      heartbeat_at: '2026-11-29T09:50:10Z',
      finished_at: '2026-11-29T09:50:12Z',
    },
  ],
}

const calls: { tool: string; args: unknown }[] = []
let failConflictOnce = false

vi.mock('@/api/http', async (orig) => {
  const real = await orig<typeof import('@/api/http')>()
  return {
    ...real,
    read: vi.fn(async (tool: string, args: unknown) => {
      calls.push({ tool, args })
      if (tool === 'me.get') {
        return {
          id: 'u1',
          kind: 'human',
          display_name: 'Admin',
          status: 'active',
          platform_role: 'admin',
          document_transcription: mockState.settings.enabled,
        }
      }
      if (tool === 'document_text.admin_settings') {
        return {
          settings: structuredClone(mockState.settings),
          status: structuredClone(mockState.status),
          providers: structuredClone(mockState.providers),
        }
      }
      if (tool === 'document_text.admin_jobs') {
        return {
          summary: { pending: 0, running: 0, succeeded_24h: 1, failed_24h: 0, skipped_24h: 0 },
          jobs: structuredClone(mockState.jobs),
          has_more: false,
        }
      }
      throw new Error(`unexpected read ${tool}`)
    }),
    write: vi.fn(async (tool: string, args: Record<string, unknown>) => {
      calls.push({ tool, args })
      if (tool === 'document_text.admin_update') {
        if (failConflictOnce) {
          failConflictOnce = false
          mockState.settings.version = 4
          throw new real.ApiError({ status: 409, code: 'conflict', message: 'version mismatch' })
        }
        mockState.settings = {
          ...mockState.settings,
          enabled: Boolean(args.enabled),
          provider: (args.provider as string) ?? mockState.settings.provider,
          adapter: (args.adapter as string) ?? mockState.settings.adapter,
          model: (args.model as string) ?? mockState.settings.model,
          concurrency: Number(args.concurrency ?? 2),
          version: mockState.settings.version + 1,
        }
        mockState.status.effective_mode = mockState.settings.enabled ? 'builtin' : 'disabled'
        return {
          status: 'executed',
          actionId: 'a1',
          reviewState: 'none',
          replayed: false,
          result: structuredClone(mockState.settings),
        }
      }
      throw new Error(`unexpected write ${tool}`)
    }),
    ephemeral: vi.fn(async (tool: string, args: unknown) => {
      calls.push({ tool, args })
      return { result: 'ok', http_status: null, provider_code: null, latency_ms: 21 }
    }),
  }
})

const { i18n, setLocale } = await import('@/i18n')
const { default: DocumentsAdminView } = await import('../DocumentsAdminView.vue')

enableAutoUnmount(afterEach)

beforeEach(() => {
  setActivePinia(createPinia())
  setLocale('en')
  calls.length = 0
  failConflictOnce = false
  mockState.settings.enabled = false
  mockState.settings.version = 3
  mockState.status.effective_mode = 'disabled'
})

function mountView() {
  return mount(DocumentsAdminView, {
    attachTo: document.body,
    global: { plugins: [i18n, ElementPlus], components: icons },
  })
}

describe('DocumentsAdminView', () => {
  it('loads settings and jobs, probes connection, and saves updated settings', async () => {
    const w = mountView()
    await flushPromises()
    await flushPromises()

    expect(w.text()).toContain('Document transcription')
    expect(w.text()).toContain('slides.pdf')
    expect(w.find('[data-stat="succeeded"]').text()).toBe('1')

    await w.get('.doc-settings__test').trigger('click')
    await flushPromises()
    expect(w.find('.doc-settings__probe-alert').text()).toContain('Connection succeeded (21 ms).')

    await w.get('.el-switch').trigger('click')
    await w.get('.doc-settings__save').trigger('click')
    await flushPromises()
    await flushPromises()

    const saveCall = calls.find((c) => c.tool === 'document_text.admin_update')
    expect(saveCall).toBeTruthy()
    expect((saveCall!.args as { expected_version: number; enabled: boolean }).expected_version).toBe(3)
    expect((saveCall!.args as { expected_version: number; enabled: boolean }).enabled).toBe(true)
    expect(w.find('.doc-settings__mode-tag').text()).toBe('Built-in worker')
  })

  it('reloads settings when save encounters a version conflict', async () => {
    const w = mountView()
    await flushPromises()
    await flushPromises()

    failConflictOnce = true
    await w.get('.doc-settings__save').trigger('click')
    await flushPromises()
    await flushPromises()

    const settingsReads = calls.filter((c) => c.tool === 'document_text.admin_settings')
    expect(settingsReads.length).toBeGreaterThanOrEqual(2)
    expect(ApiError).toBeDefined()
  })
})
