<script setup lang="ts">
import { useTemplateRef } from 'vue'
import { useI18n } from 'vue-i18n'
import { useAsync } from '@/composables/useAsync'
import AsyncState from '@/components/AsyncState.vue'
import PageHeader from '@/components/PageHeader.vue'
import DocumentsJobsCard from './documents/DocumentsJobsCard.vue'
import DocumentsSettingsCard from './documents/DocumentsSettingsCard.vue'
import { fetchTranscriptionSettings } from './documents/documentsAdmin'

const { t } = useI18n()
const req = useAsync(fetchTranscriptionSettings, { keepData: true })
const jobsRef = useTemplateRef<{ reload: () => void }>('jobsRef')

function reloadAll() {
  void req.reload()
  jobsRef.value?.reload()
}
</script>

<template>
  <div class="documents-admin">
    <PageHeader :title="t('documentsAdmin.title')" :subtitle="t('documentsAdmin.subtitle')" />

    <AsyncState :loading="req.loading.value && !req.data.value" :error="req.error.value" @retry="reloadAll">
      <template v-if="req.data.value">
        <DocumentsSettingsCard
          :settings="req.data.value.settings"
          :status="req.data.value.status"
          :providers="req.data.value.providers ?? []"
          @saved="reloadAll"
          @reload="reloadAll"
        />
        <DocumentsJobsCard ref="jobsRef" />
      </template>
    </AsyncState>
  </div>
</template>
