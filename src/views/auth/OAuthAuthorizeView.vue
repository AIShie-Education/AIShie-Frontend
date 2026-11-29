<script setup lang="ts">
// OAuth 2.1 browser consent screen (/oauth/authorize): confirms an external MCP
// client's request to act as one of the signed-in person's MCP agents and
// returns the browser to the validated redirect_uri with code or access_denied.
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import { LOCALES } from '@/i18n'
import { oauthAuthorizeDecision, oauthAuthorizePreview, type OAuthAuthorizePreview } from '@/api/http'
import { errorMessage } from '@/composables/useErrors'
import { useSessionStore } from '@/stores/session'
import { useUiStore } from '@/stores/ui'
import AppResult from '@/components/AppResult.vue'
import AppTag from '@/components/AppTag.vue'
import AppWordmark from '@/components/AppWordmark.vue'
import { navigateToCallback, parseOAuthAuthorizeQuery } from './oauthAuthorize'

const { t } = useI18n()
const route = useRoute()
const router = useRouter()
const session = useSessionStore()
const ui = useUiStore()

const query = computed(() => parseOAuthAuthorizeQuery(route.query))
const loading = ref(false)
const deciding = ref(false)
const redirecting = ref(false)
const loadError = ref<unknown>(null)
const actionError = ref<unknown>(null)
const preview = ref<OAuthAuthorizePreview | null>(null)
const selectedAgentId = ref('')
const writeScopeChecked = ref(false)

const missingParams = computed(() => !query.value)
const loadErrorText = computed(() => (loadError.value ? errorMessage(loadError.value) : null))
const actionErrorText = computed(() => (actionError.value ? errorMessage(actionError.value) : null))
const canWrite = computed(() => !!preview.value?.allowed_scopes.includes('mcp.write'))
const needsAgentChoice = computed(() => !!preview.value && !preview.value.bound_agent)
const hasEligibleAgent = computed(() => !!preview.value?.bound_agent || (preview.value?.eligible_agents.length ?? 0) > 0)
const canApprove = computed(() => {
  if (!preview.value || !hasEligibleAgent.value) return false
  return !!(preview.value.bound_agent?.actor_id || selectedAgentId.value)
})

const signedInName = computed(() => session.me?.display_name || session.me?.email || session.me?.login_id || '')

async function load() {
  const q = query.value
  preview.value = null
  loadError.value = null
  actionError.value = null
  if (!q) return
  loading.value = true
  try {
    const p = await oauthAuthorizePreview(q)
    preview.value = p
    selectedAgentId.value = p.bound_agent?.actor_id || p.eligible_agents[0]?.actor_id || ''
    writeScopeChecked.value = p.allowed_scopes.includes('mcp.write') && p.requested_scopes.includes('mcp.write')
  } catch (e) {
    loadError.value = e
  } finally {
    loading.value = false
  }
}

watch(query, () => void load(), { immediate: true })

async function switchAccount() {
  actionError.value = null
  try {
    await session.signOut()
    await router.replace({ name: 'login', query: { next: route.fullPath } })
  } catch (e) {
    actionError.value = e
  }
}

async function decide(approve: boolean) {
  const q = query.value
  const p = preview.value
  if (!q || !p || deciding.value) return
  deciding.value = true
  actionError.value = null
  const scopes = ['mcp.read']
  if (approve && canWrite.value && writeScopeChecked.value) scopes.push('mcp.write')
  const agentId = p.bound_agent?.actor_id || selectedAgentId.value || undefined
  try {
    const res = await oauthAuthorizeDecision({
      ...q,
      approve,
      ...(approve && agentId ? { agent_id: agentId, scopes } : {}),
    })
    redirecting.value = true
    navigateToCallback(res.redirect_to)
  } catch (e) {
    redirecting.value = false
    actionError.value = e
  } finally {
    deciding.value = false
  }
}
</script>

<template>
  <div class="app-auth-page oauth-auth">
    <header class="app-auth-page__head">
      <div class="app-auth-page__bar">
        <AppWordmark class="app-auth-page__wordmark" />
        <div class="app-auth-page__lang">
          <el-select v-model="ui.locale" size="small" style="width: 120px" :aria-label="t('common.nav.language')">
            <el-option v-for="l in LOCALES" :key="l.value" :value="l.value" :label="l.label" :lang="l.value" data-lang-option />
          </el-select>
        </div>
      </div>
    </header>

    <main class="app-auth-page__card oauth-auth__card">
      <template v-if="missingParams || loadErrorText">
        <AppResult
          kind="failed"
          :title="t('oauth.authorize.invalidTitle')"
          :sub-title="missingParams ? t('oauth.authorize.missingParams') : loadErrorText!"
        />
      </template>

      <div v-else-if="loading && !preview" class="oauth-auth__loading" v-loading="true" />

      <template v-else-if="preview">
        <div class="oauth-auth__head">
          <h1 class="app-auth-page__title">{{ t('oauth.authorize.title') }}</h1>
          <p class="app-auth-page__sub">
            {{
              t('oauth.authorize.requestIntro', {
                client: preview.client.label,
                host: preview.client.redirect_host,
              })
            }}
          </p>
        </div>

        <div class="oauth-auth__identity">
          <span>{{ t('oauth.authorize.signedInAs', { name: signedInName }) }}</span>
          <span v-if="preview.client.dynamic" class="oauth-auth__badge">
            <span class="app-sep" aria-hidden="true">·</span>
            <AppTag tone="neutral">{{ t('oauth.authorize.dynamicBadge') }}</AppTag>
          </span>
          <el-button link type="primary" class="oauth-auth__switch" @click="switchAccount">
            {{ t('oauth.authorize.switchAccount') }}
          </el-button>
        </div>

        <el-alert
          v-if="actionErrorText"
          type="error"
          :title="actionErrorText"
          :closable="false"
          show-icon
          class="oauth-auth__alert"
        />

        <el-alert
          v-if="redirecting"
          type="success"
          :title="t('oauth.authorize.redirecting')"
          :closable="false"
          show-icon
          class="oauth-auth__alert"
        />

        <section v-if="preview.bound_agent" class="oauth-auth__section">
          <h2 class="oauth-auth__label">{{ t('oauth.authorize.boundAgent') }}</h2>
          <div class="oauth-auth__agent-row">
            <strong>{{ preview.bound_agent.display_name }}</strong>
            <span class="app-sep" aria-hidden="true">·</span>
            <span class="oauth-auth__muted">{{ t('oauth.authorize.seatsCount', preview.bound_agent.seats) }}</span>
          </div>
        </section>

        <section v-else-if="needsAgentChoice && !hasEligibleAgent" class="oauth-auth__section">
          <AppResult
            kind="missing"
            :title="t('oauth.authorize.noAgentsTitle')"
            :sub-title="t('oauth.authorize.noAgentsBody')"
          >
            <template #extra>
              <router-link :to="{ name: 'account-agents' }">
                <el-button>{{ t('oauth.authorize.manageAgents') }}</el-button>
              </router-link>
            </template>
          </AppResult>
        </section>

        <section v-else class="oauth-auth__section">
          <h2 class="oauth-auth__label">{{ t('oauth.authorize.chooseAgent') }}</h2>
          <el-radio-group v-model="selectedAgentId" class="oauth-auth__agents">
            <el-radio
              v-for="ag in preview.eligible_agents"
              :key="ag.actor_id"
              :value="ag.actor_id"
              class="oauth-auth__agent-option"
            >
              <span>{{ ag.display_name }}</span>
              <span class="app-sep" aria-hidden="true">·</span>
              <span class="oauth-auth__muted">{{ t('oauth.authorize.seatsCount', ag.seats) }}</span>
            </el-radio>
          </el-radio-group>
        </section>

        <section v-if="hasEligibleAgent" class="oauth-auth__section">
          <h2 class="oauth-auth__label">{{ t('oauth.authorize.permissions') }}</h2>
          <div class="oauth-auth__scopes">
            <el-checkbox :model-value="true" disabled>
              {{ t('oauth.authorize.scopeRead') }}
            </el-checkbox>
            <el-checkbox v-if="canWrite" v-model="writeScopeChecked">
              {{ t('oauth.authorize.scopeWrite') }}
            </el-checkbox>
          </div>
          <p class="app-form-hint oauth-auth__hint">{{ t('oauth.authorize.readRequired') }}</p>
        </section>

        <dl class="oauth-auth__meta">
          <dt>{{ t('oauth.authorize.callbackHost') }}</dt>
          <dd>
            <code>{{ preview.client.redirect_host }}</code>
          </dd>
        </dl>

        <div class="oauth-auth__actions">
          <el-button :disabled="deciding || redirecting" @click="decide(false)">
            {{ t('oauth.authorize.deny') }}
          </el-button>
          <el-button
            v-if="hasEligibleAgent"
            type="primary"
            class="oauth-auth__approve"
            :loading="deciding"
            :disabled="!canApprove || redirecting"
            @click="decide(true)"
          >
            {{ t('oauth.authorize.approve') }}
          </el-button>
        </div>
      </template>
    </main>
  </div>
</template>

<style scoped>
.oauth-auth__loading {
  min-height: 160px;
}
.oauth-auth__head {
  margin-bottom: 16px;
}
.oauth-auth__identity {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  padding-bottom: 12px;
  border-bottom: var(--app-rule);
  font-size: var(--app-text-sm);
  color: var(--el-text-color-regular);
}
.oauth-auth__badge {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.oauth-auth__switch {
  margin-left: auto;
}
.oauth-auth__alert {
  margin-top: 16px;
}
.oauth-auth__section {
  margin-top: 20px;
}
.oauth-auth__label {
  margin: 0 0 8px;
  font-size: var(--app-text-sm);
  font-weight: var(--app-heading-weight);
  color: var(--el-text-color-secondary);
}
.oauth-auth__agent-row {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.oauth-auth__agents {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 8px;
}
.oauth-auth__agent-option {
  height: auto;
  margin-right: 0;
}
.oauth-auth__muted {
  font-size: var(--app-text-sm);
  color: var(--el-text-color-secondary);
}
.oauth-auth__scopes {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 6px;
}
.oauth-auth__scopes :deep(.el-checkbox) {
  height: auto;
  white-space: normal;
  align-items: flex-start;
}
.oauth-auth__scopes :deep(.el-checkbox__label) {
  line-height: 1.45;
  white-space: normal;
}
.oauth-auth__hint {
  margin-top: 6px;
}
.oauth-auth__meta {
  display: grid;
  grid-template-columns: max-content 1fr;
  gap: 6px 16px;
  margin: 20px 0 0;
  padding-top: 12px;
  border-top: var(--app-rule);
  font-size: var(--app-text-sm);
}
.oauth-auth__meta dt {
  color: var(--el-text-color-secondary);
}
.oauth-auth__meta dd {
  margin: 0;
  word-break: break-all;
}
.oauth-auth__meta code {
  font-family: var(--app-font-mono);
}
.oauth-auth__actions {
  display: flex;
  justify-content: flex-end;
  gap: 10px;
  margin-top: 24px;
}
</style>
