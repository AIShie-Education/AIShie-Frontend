<script setup lang="ts">
// Reveals a newly created OAuth client or rotated client secret once, alongside
// the client ID and OAuth/MCP endpoints for Gemini or other OAuth 2.1 clients.
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { ElMessageBox } from 'element-plus'
import { CORE_ORIGIN, MCP_ENDPOINT } from '@/api/http'
import type { OAuthClientSecret } from '@/api/types'
import CopyBlock from './CopyBlock.vue'

const open = defineModel<boolean>({ default: false })
const props = defineProps<{
  result: OAuthClientSecret | null
  kind: 'create' | 'rotate'
  name: string
}>()
const emit = defineEmits<{ closed: [] }>()
const { t } = useI18n()

const copied = ref(false)
watch(
  () => props.result,
  () => (copied.value = false),
)

const secret = computed(() => props.result?.client_secret || '')
const isPublic = computed(() => props.result?.client.token_endpoint_auth_method === 'none')
const hasCallbacks = computed(() => (props.result?.client.redirect_uris?.length ?? 0) > 0)
const authUrl = computed(() => `${CORE_ORIGIN}/oauth/authorize`)
const tokenUrl = computed(() => `${CORE_ORIGIN}/v1/oauth/token`)

const title = computed(() => {
  if (isPublic.value) return t('agents.oauth.secret.titlePublic', { name: props.name })
  if (!secret.value) return t('agents.oauth.secret.missingTitle')
  return props.kind === 'rotate'
    ? t('agents.oauth.secret.titleRotate', { name: props.name })
    : t('agents.oauth.secret.titleCreate', { name: props.name })
})

async function beforeClose(done: () => void) {
  if (secret.value && !copied.value) {
    try {
      await ElMessageBox.confirm(
        t('agents.oauth.secret.closeUncopied'),
        t('agents.oauth.secret.closeUncopiedTitle'),
        {
          type: 'warning',
          confirmButtonText: t('agents.oauth.secret.closeAnyway'),
          cancelButtonText: t('common.actions.cancel'),
        },
      )
    } catch {
      return
    }
  }
  done()
}

function close() {
  void beforeClose(() => (open.value = false))
}
</script>

<template>
  <el-dialog
    v-model="open"
    :title="title"
    width="600px"
    modal-class="oauth-secret-dialog"
    :close-on-click-modal="false"
    :before-close="beforeClose"
    destroy-on-close
    @closed="emit('closed')"
  >
    <template v-if="result">
      <el-alert v-if="secret" type="warning" :closable="false" show-icon :title="t('agents.oauth.secret.warning')" />
      <el-alert
        v-else-if="isPublic"
        type="success"
        :closable="false"
        show-icon
        :title="t('agents.oauth.secret.publicNote')"
      />
      <el-alert v-else type="error" :closable="false" show-icon :title="t('agents.oauth.secret.missing')" />

      <CopyBlock :text="result.client.client_id" :label="t('agents.oauth.secret.clientId')" inline class="oauth-reveal__block" />
      <CopyBlock
        v-if="secret"
        :text="secret"
        :label="t('agents.oauth.secret.clientSecret')"
        inline
        class="oauth-reveal__block"
        @copied="copied = true"
      />
      <CopyBlock :text="MCP_ENDPOINT" :label="t('agents.oauth.secret.mcpUrl')" inline class="oauth-reveal__block" />
      <CopyBlock
        v-if="hasCallbacks"
        :text="authUrl"
        :label="t('agents.oauth.secret.authUrl')"
        inline
        class="oauth-reveal__block"
      />
      <CopyBlock :text="tokenUrl" :label="t('agents.oauth.secret.tokenUrl')" inline class="oauth-reveal__block" />
    </template>

    <template #footer>
      <el-button type="primary" @click="close">{{ t('agents.oauth.secret.done') }}</el-button>
    </template>
  </el-dialog>
</template>

<style scoped>
.oauth-reveal__block {
  margin-top: 14px;
}
</style>
