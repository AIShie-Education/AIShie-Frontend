<script setup lang="ts">
import { computed, reactive, ref, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { ElMessage } from 'element-plus'
import { newIdempotencyKey } from '@/api/http'
import { errorMessage } from '@/composables/useErrors'
import { useSessionStore } from '@/stores/session'
import AppNote from '@/components/AppNote.vue'
import AppTag from '@/components/AppTag.vue'
import {
  buildUpdatePayload,
  emptySettingsForm,
  fetchExternalTranscriptionCredentials,
  formFromSettings,
  isConflict,
  isValidEndpointUrl,
  optString,
  revokeExternalTranscriptionCredential,
  saveTranscriptionSettings,
  testTranscriptionConnection,
  type AdminTranscriptionSettings,
  type AdminTranscriptionStatus,
  type AdminTranscriptionTestOut,
  type TranscriptionProviderSpec,
} from './documentsAdmin'

const props = defineProps<{
  settings: AdminTranscriptionSettings
  status: AdminTranscriptionStatus
  providers: TranscriptionProviderSpec[]
}>()

const emit = defineEmits<{
  saved: []
  reload: []
}>()

const { t, te } = useI18n()
const session = useSessionStore()

const form = reactive(emptySettingsForm())
const editingKey = ref(false)
const saving = ref(false)
const testing = ref(false)
const revokingExternal = ref(false)
const saveError = shallowRef<unknown>(null)
const validationError = ref('')
const probeResult = shallowRef<AdminTranscriptionTestOut | null>(null)
let writeKey = newIdempotencyKey()

function syncFromProps() {
  Object.assign(form, formFromSettings(props.settings))
  editingKey.value = !props.settings.has_api_key || !!props.settings.api_key_unavailable
  saveError.value = null
  validationError.value = ''
  writeKey = newIdempotencyKey()
}

watch(() => props.settings, syncFromProps, { immediate: true })

const selectedSpec = computed(() => props.providers.find((p) => p.id === form.provider))
const availableAdapters = computed(() => selectedSpec.value?.adapters ?? [])

function onProviderChange(providerId: string) {
  const spec = props.providers.find((p) => p.id === providerId)
  if (!spec) {
    form.adapter = ''
    return
  }
  const adapters = spec.adapters ?? []
  if (!adapters.includes(form.adapter)) {
    form.adapter = spec.default_adapter
  }
  if (!spec.requires_region) {
    form.region = ''
  }
  if (!spec.supports_base_url) {
    form.baseUrl = ''
  }
  probeResult.value = null
  writeKey = newIdempotencyKey()
}

function markDirty() {
  writeKey = newIdempotencyKey()
  validationError.value = ''
}

const modeTone = computed(() => {
  switch (props.status.effective_mode) {
    case 'builtin':
      return 'done' as const
    case 'external_service':
      return 'indigo' as const
    default:
      return 'neutral' as const
  }
})

const modeLabel = computed(() => {
  const key = `documentsAdmin.settings.modes.${props.status.effective_mode}`
  return te(key) ? t(key) : props.status.effective_mode
})

const canSave = computed(() => !saving.value && !testing.value && !revokingExternal.value)

function toggleClearKey() {
  form.clearApiKey = !form.clearApiKey
  if (form.clearApiKey) {
    form.apiKey = ''
    editingKey.value = false
  }
  markDirty()
}

function validateForTest(): string | null {
  const spec = selectedSpec.value
  if (!spec || !form.provider.trim()) return t('documentsAdmin.settings.validation.providerRequired')
  if (!form.model.trim()) return t('documentsAdmin.settings.validation.modelRequired')
  if (spec.requires_region && !form.region.trim()) return t('documentsAdmin.settings.validation.regionRequired')
  if (form.baseUrl.trim() && !isValidEndpointUrl(form.baseUrl)) {
    return t('documentsAdmin.settings.validation.badUrl')
  }
  return null
}

function validateForSave(): string | null {
  if (form.baseUrl.trim() && !isValidEndpointUrl(form.baseUrl)) {
    return t('documentsAdmin.settings.validation.badUrl')
  }
  const hasAnyModel = !!(form.provider.trim() || form.model.trim())
  if (!form.enabled && !hasAnyModel) return null
  const spec = selectedSpec.value
  if (!spec || !form.provider.trim() || !form.model.trim()) {
    return t('documentsAdmin.settings.validation.providerRequired')
  }
  if (form.enabled) {
    if (spec.requires_region && !form.region.trim()) return t('documentsAdmin.settings.validation.regionRequired')
    const hasKey = (!form.clearApiKey && props.settings.has_api_key && !props.settings.api_key_unavailable) || !!form.apiKey.trim()
    if (!hasKey) return t('documentsAdmin.settings.validation.apiKeyRequired')
  }
  return null
}

async function onTest() {
  probeResult.value = null
  saveError.value = null
  const err = validateForTest()
  if (err) {
    validationError.value = err
    return
  }
  validationError.value = ''
  testing.value = true
  try {
    const spec = selectedSpec.value
    probeResult.value = await testTranscriptionConnection({
      provider: form.provider.trim(),
      adapter: optString(form.adapter),
      model: form.model.trim(),
      base_url: spec && !spec.supports_base_url ? null : optString(form.baseUrl),
      region: spec?.requires_region ? optString(form.region) : null,
      api_key: form.apiKey.trim() ? form.apiKey.trim() : null,
    })
  } catch (e) {
    saveError.value = e
  } finally {
    testing.value = false
  }
}

async function onSave() {
  saveError.value = null
  const err = validateForSave()
  if (err) {
    validationError.value = err
    return
  }
  validationError.value = ''
  saving.value = true
  try {
    const payload = buildUpdatePayload(form, props.settings.version, selectedSpec.value)
    await saveTranscriptionSettings(payload, writeKey)
    writeKey = newIdempotencyKey()
    ElMessage.success(t('documentsAdmin.settings.saved'))
    await session.refreshMe().catch(() => undefined)
    emit('saved')
  } catch (e) {
    if (isConflict(e)) {
      ElMessage({ type: 'warning', message: t('documentsAdmin.settings.conflict'), duration: 6000, showClose: true })
      emit('reload')
      return
    }
    saveError.value = e
  } finally {
    saving.value = false
  }
}

async function onRevokeExternal() {
  if (revokingExternal.value) return
  saveError.value = null
  revokingExternal.value = true
  try {
    const listed = await fetchExternalTranscriptionCredentials()
    for (const c of (listed.credentials ?? []).filter((x) => x.live)) {
      await revokeExternalTranscriptionCredential(c.id, newIdempotencyKey())
    }
    ElMessage.success(t('documentsAdmin.notices.externalRevoked'))
    await session.refreshMe().catch(() => undefined)
    emit('saved')
  } catch (e) {
    saveError.value = e
  } finally {
    revokingExternal.value = false
  }
}

function probeMessage(r: AdminTranscriptionTestOut): string {
  const key = `documentsAdmin.settings.probe.${r.result}`
  return te(key) ? t(key, { ms: r.latency_ms }) : r.result
}
</script>

<template>
  <section class="app-card doc-settings">
    <div class="doc-settings__head">
      <div>
        <h2 class="app-card__title">{{ t('documentsAdmin.settings.title') }}</h2>
        <p class="doc-settings__intro">{{ t('documentsAdmin.settings.intro') }}</p>
      </div>
      <div class="doc-settings__mode">
        <span class="app-muted doc-settings__mode-label">{{ t('documentsAdmin.settings.modeLabel') }}</span>
        <AppTag :tone="modeTone" class="doc-settings__mode-tag">{{ modeLabel }}</AppTag>
      </div>
    </div>

    <div class="doc-settings__notices">
      <AppNote v-if="!status.worker_enabled" class="doc-settings__note">
        {{ t('documentsAdmin.notices.workerOff') }}
      </AppNote>
      <AppNote v-if="!status.runtime_configured" class="doc-settings__note">
        {{ t('documentsAdmin.notices.noAiService') }}
      </AppNote>
      <AppNote v-if="!status.secrets_writable" class="doc-settings__note">
        {{ t('documentsAdmin.notices.noSecretsKey') }}
      </AppNote>
      <AppNote v-if="status.external_service_active" class="doc-settings__note doc-settings__note--action">
        <div class="doc-settings__note-row">
          <span>
            {{
              status.effective_mode === 'builtin'
                ? t('documentsAdmin.notices.externalServiceLegacy')
                : t('documentsAdmin.notices.externalService')
            }}
          </span>
          <el-button
            size="small"
            type="danger"
            text
            class="doc-settings__revoke-external"
            :loading="revokingExternal"
            @click="onRevokeExternal"
          >
            {{ t('documentsAdmin.notices.revokeExternal') }}
          </el-button>
        </div>
      </AppNote>
      <AppNote v-if="settings.api_key_unavailable" class="doc-settings__note">
        {{ t('documentsAdmin.settings.apiKeyUnavailable') }}
      </AppNote>
    </div>

    <el-alert
      v-if="validationError"
      type="error"
      show-icon
      :title="validationError"
      class="doc-settings__alert"
      @close="validationError = ''"
    />
    <el-alert
      v-else-if="saveError"
      type="error"
      show-icon
      :title="errorMessage(saveError)"
      class="doc-settings__alert"
      @close="saveError = null"
    />
    <el-alert
      v-if="probeResult"
      :type="probeResult.result === 'ok' ? 'success' : probeResult.result === 'key_accepted' ? 'warning' : 'error'"
      show-icon
      :title="probeMessage(probeResult)"
      class="doc-settings__alert doc-settings__probe-alert"
      @close="probeResult = null"
    />

    <el-form label-position="top" class="doc-settings__form" @submit.prevent="onSave">
      <el-form-item :label="t('documentsAdmin.settings.enabled')">
        <div class="doc-settings__switch-row">
          <el-switch v-model="form.enabled" name="enabled" @change="markDirty" />
          <span class="app-form-hint">{{ t('documentsAdmin.settings.enabledHint') }}</span>
        </div>
      </el-form-item>

      <div class="doc-settings__grid">
        <el-form-item :label="t('documentsAdmin.settings.provider')">
          <el-select
            v-model="form.provider"
            name="provider"
            :placeholder="t('documentsAdmin.settings.providerPlaceholder')"
            clearable
            @change="onProviderChange"
          >
            <el-option v-for="p in providers" :key="p.id" :label="p.label" :value="p.id" />
          </el-select>
        </el-form-item>

        <el-form-item v-if="availableAdapters.length" :label="t('documentsAdmin.settings.adapter')">
          <el-select
            v-model="form.adapter"
            name="adapter"
            :placeholder="t('documentsAdmin.settings.adapterPlaceholder')"
            :disabled="availableAdapters.length <= 1"
            @change="markDirty"
          >
            <el-option
              v-for="ad in availableAdapters"
              :key="ad"
              :label="te(`documentsAdmin.settings.adapters.${ad}`) ? t(`documentsAdmin.settings.adapters.${ad}`) : ad"
              :value="ad"
            />
          </el-select>
        </el-form-item>

        <el-form-item :label="t('documentsAdmin.settings.model')">
          <el-input
            v-model="form.model"
            name="model"
            :placeholder="t('documentsAdmin.settings.modelPlaceholder')"
            maxlength="200"
            @input="markDirty"
          />
        </el-form-item>

        <el-form-item v-if="selectedSpec?.supports_base_url !== false" :label="t('documentsAdmin.settings.baseUrl')">
          <el-input
            v-model="form.baseUrl"
            name="base_url"
            :placeholder="
              selectedSpec?.default_base_url
                ? t('documentsAdmin.settings.baseUrlPlaceholder', { url: selectedSpec.default_base_url })
                : ''
            "
            maxlength="500"
            @input="markDirty"
          />
        </el-form-item>

        <el-form-item v-if="selectedSpec?.requires_region" :label="t('documentsAdmin.settings.region')">
          <el-input
            v-model="form.region"
            name="region"
            :placeholder="t('documentsAdmin.settings.regionPlaceholder')"
            maxlength="64"
            @input="markDirty"
          />
        </el-form-item>

        <el-form-item :label="t('documentsAdmin.settings.concurrency')">
          <el-input-number
            v-model="form.concurrency"
            name="concurrency"
            controls-position="right"
            :min="1"
            :max="8"
            :step="1"
            @change="markDirty"
          />
          <div class="app-form-hint">{{ t('documentsAdmin.settings.concurrencyHint') }}</div>
        </el-form-item>
      </div>

      <el-form-item :label="t('documentsAdmin.settings.apiKey')" class="doc-settings__key-item">
        <div v-if="settings.has_api_key && !settings.api_key_unavailable && !editingKey && !form.clearApiKey" class="doc-settings__key-row">
          <AppTag tone="done">{{ t('documentsAdmin.settings.apiKeySaved') }}</AppTag>
          <el-button text type="primary" @click="editingKey = true">{{ t('documentsAdmin.settings.replaceKey') }}</el-button>
          <el-button v-if="!form.enabled" text type="danger" @click="toggleClearKey">
            {{ t('documentsAdmin.settings.clearKey') }}
          </el-button>
        </div>
        <div v-else-if="form.clearApiKey" class="doc-settings__key-row">
          <AppTag tone="wait">{{ t('documentsAdmin.settings.clearKeyPending') }}</AppTag>
          <el-button text @click="toggleClearKey">{{ t('documentsAdmin.settings.undoClearKey') }}</el-button>
        </div>
        <div v-else class="doc-settings__key-input">
          <el-input
            v-model="form.apiKey"
            name="api_key"
            type="password"
            show-password
            autocomplete="new-password"
            :placeholder="
              settings.has_api_key && !settings.api_key_unavailable
                ? t('documentsAdmin.settings.apiKeyPlaceholderKeep')
                : t('documentsAdmin.settings.apiKeyPlaceholderNew')
            "
            @input="markDirty"
          />
          <el-button
            v-if="settings.has_api_key && !settings.api_key_unavailable"
            text
            @click="
              editingKey = false;
              form.apiKey = '';
            "
          >
            {{ t('documentsAdmin.settings.keepKey') }}
          </el-button>
        </div>
      </el-form-item>

      <el-collapse class="doc-settings__advanced">
        <el-collapse-item :title="t('documentsAdmin.settings.advanced')" name="advanced">
          <div class="doc-settings__grid">
            <el-form-item :label="t('documentsAdmin.settings.maxOutputTokens')">
              <el-input-number
                v-model="form.maxOutputTokens"
                name="max_output_tokens"
                controls-position="right"
                :min="256"
                :max="65536"
                :step="512"
                :value-on-clear="null"
                @change="markDirty"
              />
              <div class="app-form-hint">{{ t('documentsAdmin.settings.maxOutputTokensHint') }}</div>
            </el-form-item>

            <el-form-item :label="t('documentsAdmin.settings.temperature')">
              <el-input-number
                v-model="form.temperature"
                name="temperature"
                controls-position="right"
                :min="0"
                :max="2"
                :step="0.1"
                :precision="1"
                :value-on-clear="null"
                @change="markDirty"
              />
              <div class="app-form-hint">{{ t('documentsAdmin.settings.temperatureHint') }}</div>
            </el-form-item>

            <el-form-item :label="t('documentsAdmin.settings.reasoningEffort')">
              <el-select
                v-model="form.reasoningEffort"
                name="reasoning_effort"
                clearable
                :placeholder="t('documentsAdmin.settings.reasoningDefault')"
                @change="markDirty"
              >
                <el-option value="minimal" :label="t('documentsAdmin.settings.reasoning.minimal')" />
                <el-option value="low" :label="t('documentsAdmin.settings.reasoning.low')" />
                <el-option value="medium" :label="t('documentsAdmin.settings.reasoning.medium')" />
                <el-option value="high" :label="t('documentsAdmin.settings.reasoning.high')" />
              </el-select>
            </el-form-item>
          </div>
        </el-collapse-item>
      </el-collapse>

      <div class="doc-settings__actions">
        <el-button
          text
          type="primary"
          class="doc-settings__test"
          :loading="testing"
          :disabled="!status.runtime_configured || saving"
          @click="onTest"
        >
          {{ t('documentsAdmin.settings.test') }}
        </el-button>
        <el-button
          type="primary"
          native-type="submit"
          class="doc-settings__save"
          :loading="saving"
          :disabled="!canSave"
        >
          {{ t('documentsAdmin.settings.save') }}
        </el-button>
      </div>
    </el-form>
  </section>
</template>

<style scoped>
.doc-settings__head {
  display: flex;
  flex-wrap: wrap;
  gap: var(--app-space-sm) var(--app-space-md);
  align-items: flex-start;
  justify-content: space-between;
  margin-bottom: var(--app-space-md);
}
.doc-settings__intro {
  margin: var(--app-space-xs) 0 0;
  color: var(--app-ink-2);
  max-width: var(--app-measure);
}
.doc-settings__mode {
  display: flex;
  align-items: center;
  gap: var(--app-space-xs);
}
.doc-settings__mode-label {
  font-size: var(--app-text-sm);
}
.doc-settings__notices {
  display: flex;
  flex-direction: column;
  gap: var(--app-space-xs);
  margin-bottom: var(--app-space-md);
}
.doc-settings__note-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--app-space-sm);
  flex-wrap: wrap;
}
.doc-settings__alert {
  margin-bottom: var(--app-space-md);
}
.doc-settings__switch-row {
  display: flex;
  align-items: center;
  gap: var(--app-space-sm);
  flex-wrap: wrap;
}
.doc-settings__grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  gap: 0 var(--app-space-md);
}
.doc-settings__key-row,
.doc-settings__key-input {
  display: flex;
  align-items: center;
  gap: var(--app-space-sm);
  flex-wrap: wrap;
  width: 100%;
  max-width: 520px;
}
.doc-settings__key-input .el-input {
  flex: 1 1 280px;
}
.doc-settings__advanced {
  margin: var(--app-space-sm) 0 var(--app-space-md);
}
.doc-settings__actions {
  display: flex;
  justify-content: flex-end;
  gap: var(--app-space-sm);
  margin-top: var(--app-space-md);
}
</style>
