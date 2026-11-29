<script setup lang="ts">
// OAuth 2.1 clients and browser-authorized grants for an MCP agent:
// create (parent dialog), rotate secret (oauth_client.rotate), and revoke
// (oauth_client.revoke) either a pre-registered client or an authorized session.
import { computed, h, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { ElMessageBox } from 'element-plus'
import type { ApiError, ToolOut } from '@/api/http'
import type { OAuthClient, OAuthClientSecret, OAuthGrant } from '@/api/types'
import { useWrite } from '@/composables/useWrite'
import AppEmpty from '@/components/AppEmpty.vue'
import AppTag from '@/components/AppTag.vue'
import AsyncState from '@/components/AsyncState.vue'
import { toneOf } from '@/components/tags'
import TimeText from '@/components/TimeText.vue'

type OAuthListOut = ToolOut<'oauth_client.list'>

const props = defineProps<{
  actorId: string
  name: string
  suspended: boolean
  result: OAuthListOut | undefined
  loading: boolean
  error: ApiError | null
}>()

const emit = defineEmits<{
  changed: []
  retry: []
  create: []
  rotated: [out: OAuthClientSecret]
}>()

const { t } = useI18n()
const showInactive = ref(false)

type ItemState = 'active' | 'revoked' | 'expired'

function clientState(c: OAuthClient): ItemState {
  return c.revoked_at ? 'revoked' : 'active'
}

function grantState(g: OAuthGrant): ItemState {
  if (g.revoked_at) return 'revoked'
  if (Date.parse(g.expires_at) <= Date.now()) return 'expired'
  return 'active'
}

const clients = computed(() => (props.result?.clients ?? []).map((c) => ({ c, state: clientState(c) })))
const grants = computed(() => (props.result?.grants ?? []).map((g) => ({ g, state: grantState(g) })))

const inactiveCount = computed(
  () =>
    clients.value.filter((x) => x.state !== 'active').length +
    grants.value.filter((x) => x.state !== 'active').length,
)

const shownClients = computed(() =>
  clients.value
    .filter((x) => showInactive.value || x.state === 'active')
    .sort((a, b) => Number(b.state === 'active') - Number(a.state === 'active')),
)

const shownGrants = computed(() =>
  grants.value
    .filter((x) => showInactive.value || x.state === 'active')
    .sort((a, b) => Number(b.state === 'active') - Number(a.state === 'active')),
)

const STATE_TAG: Record<ItemState, 'success' | 'info' | 'danger'> = {
  active: 'success',
  revoked: 'danger',
  expired: 'info',
}

const rotateW = useWrite('oauth_client.rotate')
const revokeW = useWrite('oauth_client.revoke')
const rotating = ref<string | null>(null)
const revoking = ref<string | null>(null)

async function rotate(c: OAuthClient) {
  try {
    await ElMessageBox.confirm(
      h('p', { style: 'margin: 0' }, t('agents.oauth.rotateBody', { label: c.label })),
      t('agents.oauth.rotateTitle'),
      {
        type: 'warning',
        confirmButtonText: t('agents.oauth.rotate'),
        cancelButtonText: t('common.actions.cancel'),
      },
    )
  } catch {
    return
  }
  rotating.value = c.client_id
  const out = await rotateW.run({ agent_id: props.actorId, client_id: c.client_id }, { success: false })
  rotating.value = null
  if (!out || out.status !== 'executed') return
  emit('rotated', out.result)
  emit('changed')
}

async function revokeClient(c: OAuthClient) {
  try {
    await ElMessageBox.confirm(
      h('p', { style: 'margin: 0' }, t('agents.oauth.revokeClientBody', { label: c.label, name: props.name })),
      t('agents.oauth.revokeClientTitle'),
      {
        type: 'warning',
        confirmButtonText: t('agents.oauth.revokeClient'),
        cancelButtonText: t('common.actions.cancel'),
        confirmButtonClass: 'el-button--danger',
      },
    )
  } catch {
    return
  }
  revoking.value = c.client_id
  const out = await revokeW.run(
    { agent_id: props.actorId, client_id: c.client_id },
    { success: t('agents.oauth.revoked') },
  )
  revoking.value = null
  if (out) emit('changed')
}

async function revokeGrant(g: OAuthGrant) {
  try {
    await ElMessageBox.confirm(
      h('p', { style: 'margin: 0' }, t('agents.oauth.revokeGrantBody', { label: g.client_label, name: props.name })),
      t('agents.oauth.revokeGrantTitle'),
      {
        type: 'warning',
        confirmButtonText: t('agents.oauth.revokeGrant'),
        cancelButtonText: t('common.actions.cancel'),
        confirmButtonClass: 'el-button--danger',
      },
    )
  } catch {
    return
  }
  revoking.value = g.grant_id
  const out = await revokeW.run(
    { agent_id: props.actorId, client_id: g.grant_id },
    { success: t('agents.oauth.revoked') },
  )
  revoking.value = null
  if (out) emit('changed')
}
</script>

<template>
  <section class="app-card oauth-card">
    <h2 class="app-card__title">
      <span>{{ t('agents.oauth.title') }}</span>
      <el-button
        type="primary"
        text
        size="small"
        class="oauth-card__new"
        :disabled="suspended"
        @click="emit('create')"
      >
        <el-icon><Plus /></el-icon>
        <span>{{ t('agents.oauth.new') }}</span>
      </el-button>
    </h2>
    <p class="app-form-hint oauth-card__sub">{{ t('agents.oauth.intro') }}</p>
    <div v-if="inactiveCount" class="oauth-card__toolbar">
      <el-switch v-model="showInactive" :active-text="t('agents.oauth.showInactive', { n: inactiveCount })" />
    </div>

    <AsyncState :loading="loading && !result" :error="result ? null : error" @retry="emit('retry')">
      <h3 class="oauth-card__heading">{{ t('agents.oauth.clientsHeading') }}</h3>
      <AppEmpty v-if="!shownClients.length" :text="t('agents.oauth.emptyClients')" />
      <ul v-else class="oauth-list">
        <li
          v-for="{ c, state } in shownClients"
          :key="c.client_id"
          class="oauth-item"
          :class="{ 'is-inactive': state !== 'active' }"
        >
          <el-icon :size="20" class="oauth-item__icon"><Connection /></el-icon>
          <div class="oauth-item__main">
            <div class="oauth-item__head">
              <span class="oauth-item__label">{{ c.label }}</span>
              <AppTag tone="neutral">
                {{ c.token_endpoint_auth_method === 'none' ? t('agents.oauth.public') : t('agents.oauth.confidential') }}
              </AppTag>
              <AppTag v-if="state !== 'active'" :tone="toneOf(STATE_TAG[state])">
                {{ t(`agents.oauth.state.${state}`) }}
              </AppTag>
            </div>
            <div class="oauth-item__meta">
              <span>
                <span class="oauth-item__k">{{ t('agents.oauth.clientId') }}</span>
                <code class="oauth-item__code">{{ c.client_id }}</code>
              </span>
              <span>
                <span class="oauth-item__k">{{ t('agents.oauth.scopes') }}</span>
                <template v-for="(s, i) in c.scopes ?? []" :key="s">
                  <span v-if="i > 0" class="app-sep" aria-hidden="true">·</span>
                  <code class="oauth-item__code">{{ s }}</code>
                </template>
              </span>
              <span>
                <span class="oauth-item__k">{{ t('agents.oauth.callbacks') }}</span>
                <template v-if="c.redirect_uris?.length">
                  <template v-for="(u, i) in c.redirect_uris" :key="u">
                    <span v-if="i > 0" class="app-sep" aria-hidden="true">·</span>
                    <code class="oauth-item__code">{{ u }}</code>
                  </template>
                </template>
                <template v-else>{{ t('agents.oauth.noCallbacks') }}</template>
              </span>
              <span>
                <span class="oauth-item__k">{{ t('agents.oauth.created') }}</span>
                <TimeText :value="c.created_at" />
              </span>
              <span v-if="c.rotated_at">
                <span class="oauth-item__k">{{ t('agents.oauth.rotated') }}</span>
                <TimeText :value="c.rotated_at" />
              </span>
              <span v-if="c.revoked_at">
                <span class="oauth-item__k">{{ t('agents.oauth.revokedAt') }}</span>
                <TimeText :value="c.revoked_at" />
              </span>
            </div>
          </div>
          <div v-if="state === 'active'" class="oauth-item__actions">
            <el-button
              v-if="c.token_endpoint_auth_method !== 'none'"
              text
              size="small"
              :disabled="suspended"
              :loading="rotating === c.client_id"
              @click="rotate(c)"
            >
              {{ t('agents.oauth.rotate') }}
            </el-button>
            <el-button
              type="danger"
              text
              size="small"
              :loading="revoking === c.client_id"
              @click="revokeClient(c)"
            >
              {{ t('agents.oauth.revokeClient') }}
            </el-button>
          </div>
        </li>
      </ul>

      <h3 class="oauth-card__heading oauth-card__heading--grants">{{ t('agents.oauth.grantsHeading') }}</h3>
      <AppEmpty v-if="!shownGrants.length" :text="t('agents.oauth.emptyGrants')" />
      <ul v-else class="oauth-list">
        <li
          v-for="{ g, state } in shownGrants"
          :key="g.grant_id"
          class="oauth-item"
          :class="{ 'is-inactive': state !== 'active' }"
        >
          <el-icon :size="20" class="oauth-item__icon"><Link /></el-icon>
          <div class="oauth-item__main">
            <div class="oauth-item__head">
              <span class="oauth-item__label">{{ g.client_label }}</span>
              <AppTag v-if="g.dynamic" tone="neutral">{{ t('agents.oauth.dynamic') }}</AppTag>
              <AppTag v-if="state !== 'active'" :tone="toneOf(STATE_TAG[state])">
                {{ t(`agents.oauth.state.${state}`) }}
              </AppTag>
            </div>
            <div class="oauth-item__meta">
              <span>
                <span class="oauth-item__k">{{ t('agents.oauth.scopes') }}</span>
                <template v-for="(s, i) in g.scopes ?? []" :key="s">
                  <span v-if="i > 0" class="app-sep" aria-hidden="true">·</span>
                  <code class="oauth-item__code">{{ s }}</code>
                </template>
              </span>
              <span>
                <span class="oauth-item__k">{{ t('agents.oauth.created') }}</span>
                <TimeText :value="g.created_at" />
              </span>
              <span>
                <span class="oauth-item__k">{{ t('agents.oauth.expires') }}</span>
                <TimeText :value="g.expires_at" cutoff />
              </span>
              <span v-if="g.revoked_at">
                <span class="oauth-item__k">{{ t('agents.oauth.revokedAt') }}</span>
                <TimeText :value="g.revoked_at" />
              </span>
            </div>
          </div>
          <div v-if="state === 'active'" class="oauth-item__actions">
            <el-button
              type="danger"
              text
              size="small"
              :loading="revoking === g.grant_id"
              @click="revokeGrant(g)"
            >
              {{ t('agents.oauth.revokeGrant') }}
            </el-button>
          </div>
        </li>
      </ul>
    </AsyncState>
  </section>
</template>

<style scoped>
.oauth-card__sub {
  margin: -6px 0 12px;
}
.oauth-card__toolbar {
  display: flex;
  justify-content: flex-end;
  margin-bottom: 8px;
}
.oauth-card__heading {
  margin: 4px 0 10px;
  font-size: var(--app-text-sm);
  font-weight: var(--app-heading-weight);
  color: var(--el-text-color-secondary);
}
.oauth-card__heading--grants {
  margin-top: 20px;
  padding-top: 16px;
  border-top: var(--app-rule);
}
.oauth-list {
  list-style: none;
  margin: 0;
  padding: 0;
}
.oauth-item {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  padding: 12px 0;
  border-bottom: var(--app-rule);
}
.oauth-item:first-child {
  padding-top: 0;
}
.oauth-item:last-child {
  border-bottom: none;
  padding-bottom: 0;
}
.oauth-item.is-inactive {
  opacity: 0.6;
}
.oauth-item__icon {
  flex-shrink: 0;
  margin-top: 2px;
  color: var(--el-text-color-secondary);
}
.oauth-item__main {
  flex: 1;
  min-width: 0;
}
.oauth-item__head {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.oauth-item__label {
  font-weight: 500;
  word-break: break-word;
}
.oauth-item__meta {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 16px;
  margin-top: 4px;
  font-size: var(--app-text-sm);
  color: var(--el-text-color-regular);
}
.oauth-item__k {
  color: var(--el-text-color-secondary);
  margin-right: 4px;
}
.oauth-item__code {
  font-family: var(--app-font-mono);
  font-size: var(--app-text-xs);
  background: var(--el-fill-color-light);
  border-radius: var(--app-radius);
  padding: 1px 5px;
  word-break: break-all;
}
.oauth-item__actions {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  flex-shrink: 0;
}
@media (max-width: 520px) {
  .oauth-item {
    flex-wrap: wrap;
  }
  .oauth-item__actions {
    width: 100%;
    padding-left: 32px;
  }
}
</style>
