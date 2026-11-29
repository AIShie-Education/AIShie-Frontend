<script setup lang="ts">
// Dialog to register a pre-bound OAuth 2.1 client (confidential or public PKCE)
// for an MCP agent via oauth_client.create.
import { computed, reactive, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import type { FormInstance, FormRules } from 'element-plus'
import type { OAuthClientSecret } from '@/api/types'
import { useWrite } from '@/composables/useWrite'
import { isValidRedirectUriInput } from '@/views/auth/oauthAuthorize'

const open = defineModel<boolean>({ default: false })
const props = defineProps<{
  actorId: string
  name: string
  suspended?: boolean
}>()

const emit = defineEmits<{ created: [out: OAuthClientSecret] }>()
const { t } = useI18n()

const formRef = ref<FormInstance>()
const form = reactive({
  label: '',
  mode: 'confidential' as 'confidential' | 'public',
  callbacksText: '',
  writeScope: false,
})
const { run, pending } = useWrite('oauth_client.create')

watch(open, (v) => {
  if (!v) return
  form.label = ''
  form.mode = 'confidential'
  form.callbacksText = ''
  form.writeScope = false
})

function parsedRedirectUris(): string[] {
  return form.callbacksText
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean)
}

const rules = computed<FormRules>(() => ({
  label: [
    {
      validator: (_r, v: string, cb) => (v?.trim() ? cb() : cb(new Error(t('agents.oauth.dialog.labelRequired')))),
      trigger: 'blur',
    },
  ],
  callbacksText: [
    {
      validator: (_r, _v: string, cb) => {
        const uris = parsedRedirectUris()
        if (form.mode === 'public' && uris.length === 0) {
          return cb(new Error(t('agents.oauth.dialog.callbacksRequiredForPublic')))
        }
        if (uris.some((u) => !isValidRedirectUriInput(u))) {
          return cb(new Error(t('agents.oauth.dialog.callbacksInvalid')))
        }
        cb()
      },
      trigger: 'blur',
    },
  ],
}))

watch(
  () => form.mode,
  () => void formRef.value?.validateField('callbacksText').catch(() => undefined),
)

async function submit() {
  if (pending.value) return
  if (!(await formRef.value?.validate().catch(() => false))) return
  const uris = parsedRedirectUris()
  const scopes = form.writeScope ? ['mcp.read', 'mcp.write'] : ['mcp.read']
  const out = await run(
    {
      agent_id: props.actorId,
      label: form.label.trim(),
      scopes,
      ...(uris.length ? { redirect_uris: uris } : {}),
      ...(form.mode === 'public' ? { public: true } : {}),
    },
    { success: false },
  )
  if (!out) return
  open.value = false
  if (out.status === 'executed') emit('created', out.result)
}
</script>

<template>
  <el-dialog
    v-model="open"
    :title="t('agents.oauth.dialog.title', { name })"
    width="560px"
    destroy-on-close
    :close-on-click-modal="!pending"
  >
    <p class="oauth-dlg__intro">{{ t('agents.oauth.dialog.intro', { name }) }}</p>
    <el-alert
      v-if="suspended"
      type="warning"
      :closable="false"
      show-icon
      :title="t('agents.oauth.dialog.suspended')"
      class="oauth-dlg__alert"
    />

    <el-form ref="formRef" :model="form" :rules="rules" label-position="top" @submit.prevent>
      <el-form-item :label="t('agents.oauth.dialog.label')" prop="label">
        <el-input
          v-model="form.label"
          :placeholder="t('agents.oauth.dialog.labelPlaceholder')"
          maxlength="200"
        />
        <div class="app-form-hint">{{ t('agents.oauth.dialog.labelHint') }}</div>
      </el-form-item>

      <el-form-item :label="t('agents.oauth.dialog.mode')">
        <el-radio-group v-model="form.mode" class="oauth-dlg__modes">
          <el-radio value="confidential">{{ t('agents.oauth.dialog.modeConfidential') }}</el-radio>
          <el-radio value="public">{{ t('agents.oauth.dialog.modePublic') }}</el-radio>
        </el-radio-group>
        <div class="app-form-hint">
          {{ form.mode === 'public' ? t('agents.oauth.dialog.modePublicHint') : t('agents.oauth.dialog.modeConfidentialHint') }}
        </div>
      </el-form-item>

      <el-form-item :label="t('agents.oauth.dialog.callbacks')" prop="callbacksText">
        <el-input
          v-model="form.callbacksText"
          type="textarea"
          :rows="3"
          :placeholder="t('agents.oauth.dialog.callbacksPlaceholder')"
        />
        <div class="app-form-hint">{{ t('agents.oauth.dialog.callbacksHint') }}</div>
      </el-form-item>

      <el-form-item :label="t('agents.oauth.dialog.scopes')">
        <div class="oauth-dlg__scopes">
          <el-checkbox :model-value="true" disabled>{{ t('agents.oauth.scopeRead') }}</el-checkbox>
          <el-checkbox v-model="form.writeScope">{{ t('agents.oauth.scopeWrite') }}</el-checkbox>
        </div>
      </el-form-item>
    </el-form>

    <template #footer>
      <el-button @click="open = false">{{ t('common.actions.cancel') }}</el-button>
      <el-button type="primary" :loading="pending" @click="submit">{{ t('agents.oauth.dialog.submit') }}</el-button>
    </template>
  </el-dialog>
</template>

<style scoped>
.oauth-dlg__intro {
  margin: 0 0 16px;
  line-height: var(--app-lh-text);
  color: var(--el-text-color-regular);
}
.oauth-dlg__alert {
  margin-bottom: 12px;
}
.oauth-dlg__modes,
.oauth-dlg__scopes {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 6px;
  width: 100%;
}
</style>
