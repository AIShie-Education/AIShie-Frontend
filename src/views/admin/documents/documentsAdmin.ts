import { ApiError, ephemeral, read, write, type ToolIn, type ToolOut } from '@/api/http'

export type AdminTranscriptionSettingsOut = ToolOut<'document_text.admin_settings'>
export type AdminTranscriptionSettings = AdminTranscriptionSettingsOut['settings']
export type AdminTranscriptionStatus = AdminTranscriptionSettingsOut['status']
export type TranscriptionProviderSpec = NonNullable<AdminTranscriptionSettingsOut['providers']>[number]
export type AdminTranscriptionUpdateIn = ToolIn<'document_text.admin_update'>
export type AdminTranscriptionTestIn = ToolIn<'document_text.admin_test'>
export type AdminTranscriptionTestOut = ToolOut<'document_text.admin_test'>
export type AdminTranscriptionJobsIn = ToolIn<'document_text.admin_jobs'>
export type AdminTranscriptionJobsOut = ToolOut<'document_text.admin_jobs'>
export type AdminTranscriptionSummary = AdminTranscriptionJobsOut['summary']
export type AdminTranscriptionJob = NonNullable<AdminTranscriptionJobsOut['jobs']>[number]
export type ExternalServiceCredentialsOut = ToolOut<'service.list_credentials'>

export interface SettingsForm {
  enabled: boolean
  provider: string
  adapter: string
  model: string
  baseUrl: string
  region: string
  apiKey: string
  clearApiKey: boolean
  concurrency: number
  maxOutputTokens: number | null
  temperature: number | null
  reasoningEffort: string
}

export function emptySettingsForm(): SettingsForm {
  return {
    enabled: false,
    provider: '',
    adapter: '',
    model: '',
    baseUrl: '',
    region: '',
    apiKey: '',
    clearApiKey: false,
    concurrency: 2,
    maxOutputTokens: null,
    temperature: null,
    reasoningEffort: '',
  }
}

export function formFromSettings(s: AdminTranscriptionSettings): SettingsForm {
  return {
    enabled: s.enabled,
    provider: s.provider ?? '',
    adapter: s.adapter ?? '',
    model: s.model ?? '',
    baseUrl: s.base_url ?? '',
    region: s.region ?? '',
    apiKey: '',
    clearApiKey: false,
    concurrency: s.concurrency || 2,
    maxOutputTokens: s.max_output_tokens ?? null,
    temperature: s.temperature ?? null,
    reasoningEffort: s.reasoning_effort ?? '',
  }
}

export function optString(v: string): string | null {
  const s = v.trim()
  return s ? s : null
}

export function buildUpdatePayload(
  form: SettingsForm,
  expectedVersion: number,
  spec: TranscriptionProviderSpec | undefined,
): AdminTranscriptionUpdateIn {
  const baseUrl = spec && !spec.supports_base_url ? null : optString(form.baseUrl)
  const region = spec?.requires_region ? optString(form.region) : null
  return {
    expected_version: expectedVersion,
    enabled: form.enabled,
    provider: optString(form.provider),
    adapter: optString(form.adapter),
    model: optString(form.model),
    base_url: baseUrl,
    region,
    api_key: form.clearApiKey ? null : optString(form.apiKey),
    clear_api_key: form.clearApiKey,
    concurrency: form.concurrency,
    max_output_tokens: form.maxOutputTokens,
    temperature: form.temperature,
    reasoning_effort: optString(form.reasoningEffort),
  }
}

export function isValidEndpointUrl(v: string): boolean {
  const s = v.trim()
  if (!s) return true
  try {
    const u = new URL(s)
    return u.protocol === 'http:' || u.protocol === 'https:'
  } catch {
    return false
  }
}

export function isConflict(e: unknown): boolean {
  return e instanceof ApiError && (e.status === 409 || e.code === 'conflict')
}

export function fetchTranscriptionSettings(): Promise<AdminTranscriptionSettingsOut> {
  return read('document_text.admin_settings', {})
}

export function saveTranscriptionSettings(
  body: AdminTranscriptionUpdateIn,
  idempotencyKey?: string,
) {
  return write('document_text.admin_update', body, { idempotencyKey })
}

export function testTranscriptionConnection(
  body: AdminTranscriptionTestIn,
): Promise<AdminTranscriptionTestOut> {
  return ephemeral('document_text.admin_test', body)
}

export function fetchTranscriptionJobs(
  args: AdminTranscriptionJobsIn,
): Promise<AdminTranscriptionJobsOut> {
  return read('document_text.admin_jobs', args)
}

export function fetchExternalTranscriptionCredentials(): Promise<ExternalServiceCredentialsOut> {
  return read('service.list_credentials', { scope: 'document_text' })
}

export function revokeExternalTranscriptionCredential(credentialId: string, idempotencyKey?: string) {
  return write(
    'service.revoke_credential',
    { scope: 'document_text', credential_id: credentialId },
    { idempotencyKey },
  )
}
