<script setup lang="ts">
import { computed, ref, shallowRef } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import { useAsync } from '@/composables/useAsync'
import { courseCodeText } from '@/utils/parts'
import { formatBytes, formatCount, formatDateTime, formatMoney } from '@/utils/format'
import AppEmpty from '@/components/AppEmpty.vue'
import AppTag from '@/components/AppTag.vue'
import AsyncState from '@/components/AsyncState.vue'
import RefreshButton from '@/components/RefreshButton.vue'
import {
  fetchTranscriptionJobs,
  type AdminTranscriptionJob,
  type AdminTranscriptionSummary,
} from './documentsAdmin'

const { t, te } = useI18n()
const router = useRouter()

const stateFilter = ref('')
const extraJobs = shallowRef<AdminTranscriptionJob[]>([])
const nextCursor = shallowRef<{ before_started_at: string; before_id: string } | null>(null)
const hasMoreExtra = ref(false)
const loadingMore = ref(false)

const jobsReq = useAsync(
  async () => {
    const out = await fetchTranscriptionJobs({
      state: stateFilter.value || null,
      limit: 25,
    })
    extraJobs.value = []
    hasMoreExtra.value = out.has_more
    nextCursor.value =
      out.has_more && out.next_before_started_at && out.next_before_id
        ? { before_started_at: out.next_before_started_at, before_id: out.next_before_id }
        : null
    return out
  },
  { keepData: true },
)

const summary = computed<AdminTranscriptionSummary>(
  () =>
    jobsReq.data.value?.summary ?? {
      pending: 0,
      running: 0,
      succeeded_24h: 0,
      failed_24h: 0,
      skipped_24h: 0,
      cost_24h_usd: '0.000000',
      unpriced_24h: 0,
    },
)

function goToPricing() {
  void router.push({ name: 'admin-runtime', query: { tab: 'pricing' } })
}
const allJobs = computed(() => [...(jobsReq.data.value?.jobs ?? []), ...extraJobs.value])
const hasMore = computed(() => (extraJobs.value.length ? hasMoreExtra.value : !!jobsReq.data.value?.has_more))

function reload() {
  void jobsReq.reload()
}

defineExpose({ reload })

async function loadMore() {
  if (!nextCursor.value || loadingMore.value) return
  loadingMore.value = true
  try {
    const out = await fetchTranscriptionJobs({
      state: stateFilter.value || null,
      before_started_at: nextCursor.value.before_started_at,
      before_id: nextCursor.value.before_id,
      limit: 25,
    })
    extraJobs.value = [...extraJobs.value, ...(out.jobs ?? [])]
    hasMoreExtra.value = out.has_more
    nextCursor.value =
      out.has_more && out.next_before_started_at && out.next_before_id
        ? { before_started_at: out.next_before_started_at, before_id: out.next_before_id }
        : null
  } finally {
    loadingMore.value = false
  }
}

function stateTone(state: string) {
  switch (state) {
    case 'succeeded':
      return 'done' as const
    case 'running':
      return 'indigo' as const
    case 'skipped':
      return 'wait' as const
    case 'failed':
      return 'danger' as const
    default:
      return 'neutral' as const
  }
}

function stateLabel(state: string): string {
  const key = `documentsAdmin.jobs.states.${state}`
  return te(key) ? t(key) : state
}
</script>

<template>
  <section class="app-card doc-jobs">
    <div class="app-toolbar doc-jobs__toolbar">
      <h2 class="app-card__title">{{ t('documentsAdmin.jobs.title') }}</h2>
      <el-select v-model="stateFilter" class="doc-jobs__filter" @change="reload">
        <el-option value="" :label="t('documentsAdmin.jobs.filter.all')" />
        <el-option value="running" :label="t('documentsAdmin.jobs.filter.running')" />
        <el-option value="succeeded" :label="t('documentsAdmin.jobs.filter.succeeded')" />
        <el-option value="failed" :label="t('documentsAdmin.jobs.filter.failed')" />
        <el-option value="skipped" :label="t('documentsAdmin.jobs.filter.skipped')" />
      </el-select>
      <RefreshButton :loading="jobsReq.loading.value" @click="reload" />
    </div>

    <div class="doc-jobs__summary">
      <div class="doc-jobs__stat">
        <span class="doc-jobs__stat-label">{{ t('documentsAdmin.jobs.summary.pending') }}</span>
        <strong class="doc-jobs__stat-val" data-stat="pending">{{ formatCount(summary.pending) }}</strong>
      </div>
      <div class="doc-jobs__stat">
        <span class="doc-jobs__stat-label">{{ t('documentsAdmin.jobs.summary.running') }}</span>
        <strong class="doc-jobs__stat-val" data-stat="running">{{ formatCount(summary.running) }}</strong>
      </div>
      <div class="doc-jobs__stat">
        <span class="doc-jobs__stat-label">{{ t('documentsAdmin.jobs.summary.succeeded24h') }}</span>
        <strong class="doc-jobs__stat-val" data-stat="succeeded">{{ formatCount(summary.succeeded_24h) }}</strong>
      </div>
      <div class="doc-jobs__stat">
        <span class="doc-jobs__stat-label">{{ t('documentsAdmin.jobs.summary.failed24h') }}</span>
        <strong class="doc-jobs__stat-val" data-stat="failed">{{ formatCount(summary.failed_24h) }}</strong>
      </div>
      <div class="doc-jobs__stat">
        <span class="doc-jobs__stat-label">{{ t('documentsAdmin.jobs.summary.skipped24h') }}</span>
        <strong class="doc-jobs__stat-val" data-stat="skipped">{{ formatCount(summary.skipped_24h) }}</strong>
      </div>
      <div class="doc-jobs__stat">
        <span class="doc-jobs__stat-label">{{ t('documentsAdmin.jobs.summary.cost24h') }}</span>
        <strong class="doc-jobs__stat-val" data-stat="cost">{{ formatMoney(summary.cost_24h_usd) }}</strong>
      </div>
    </div>

    <el-alert
      v-if="summary.unpriced_24h > 0"
      type="warning"
      :closable="false"
      show-icon
      class="doc-jobs__unpriced"
    >
      <template #title>
        {{
          t(
            'documentsAdmin.jobs.unpricedNotice',
            { n: formatCount(summary.unpriced_24h), zero: formatMoney(0) },
            summary.unpriced_24h,
          )
        }}
      </template>
      <el-button size="small" class="doc-jobs__manage-prices" @click="goToPricing">
        {{ t('documentsAdmin.jobs.managePrices') }}
      </el-button>
    </el-alert>

    <AsyncState :loading="jobsReq.loading.value && !jobsReq.data.value" :error="jobsReq.error.value" @retry="reload">
      <AppEmpty v-if="!allJobs.length" :text="t('documentsAdmin.jobs.empty')" class="doc-jobs__empty" />
      <template v-else>
        <el-table :data="allJobs" row-key="id" class="doc-jobs__table">
          <el-table-column :label="t('documentsAdmin.jobs.col.file')" min-width="240">
            <template #default="{ row }">
              <div class="doc-jobs__file-cell">
                <span class="doc-jobs__filename">{{ row.filename }}</span>
                <div class="doc-jobs__meta app-muted">
                  <span>{{ courseCodeText(row.course_code, row.course_section) }}</span>
                  <span class="app-sep" aria-hidden="true">·</span>
                  <span>{{ row.document_title }}</span>
                  <span class="app-sep" aria-hidden="true">·</span>
                  <span>{{ formatBytes(row.byte_size) }}</span>
                </div>
                <div v-if="row.error_message || row.error_code" class="doc-jobs__err">
                  {{ row.error_message || row.error_code }}
                </div>
              </div>
            </template>
          </el-table-column>

          <el-table-column :label="t('documentsAdmin.jobs.col.state')" min-width="110">
            <template #default="{ row }">
              <AppTag :tone="stateTone(row.state)">{{ stateLabel(row.state) }}</AppTag>
            </template>
          </el-table-column>

          <el-table-column :label="t('documentsAdmin.jobs.col.model')" min-width="150">
            <template #default="{ row }">
              <div v-if="row.model || row.provider" class="doc-jobs__model-cell">
                <span>{{ row.model || row.provider }}</span>
                <span v-if="row.provider && row.model" class="app-muted doc-jobs__provider">{{ row.provider }}</span>
              </div>
              <span v-else class="app-muted">—</span>
            </template>
          </el-table-column>

          <el-table-column :label="t('documentsAdmin.jobs.col.progress')" min-width="140">
            <template #default="{ row }">
              <span v-if="row.pages != null">
                {{ t('documentsAdmin.jobs.pagesCount', { n: row.pages }, row.pages) }}
                <template v-if="row.chunks != null">
                  <span class="app-sep" aria-hidden="true">·</span>
                  {{ t('documentsAdmin.jobs.chunksCount', { n: row.chunks }, row.chunks) }}
                </template>
              </span>
              <span v-else class="app-muted">—</span>
            </template>
          </el-table-column>

          <el-table-column :label="t('documentsAdmin.jobs.col.tokens')" min-width="160">
            <template #default="{ row }">
              <span v-if="row.input_tokens > 0 || row.output_tokens > 0" class="doc-jobs__tokens">
                {{
                  t('documentsAdmin.jobs.tokensSummary', {
                    input: formatCount(row.input_tokens),
                    output: formatCount(row.output_tokens),
                  })
                }}
              </span>
              <span v-else class="app-muted">—</span>
            </template>
          </el-table-column>

          <el-table-column :label="t('documentsAdmin.jobs.col.cost')" min-width="110" align="right">
            <template #default="{ row }">
              <span v-if="row.state === 'running'" class="app-muted">—</span>
              <AppTag v-else-if="row.unpriced" tone="wait">{{ t('documentsAdmin.jobs.unpriced') }}</AppTag>
              <span v-else-if="(row.chunks ?? 0) > 0 || row.model === 'text_file'" class="doc-jobs__cost">
                {{ formatMoney(row.cost_usd) }}
              </span>
              <span v-else class="app-muted">—</span>
            </template>
          </el-table-column>

          <el-table-column :label="t('documentsAdmin.jobs.col.started')" min-width="150">
            <template #default="{ row }">
              <span class="doc-jobs__started">{{ formatDateTime(row.started_at) }}</span>
            </template>
          </el-table-column>
        </el-table>

        <div v-if="hasMore" class="doc-jobs__more">
          <el-button text type="primary" :loading="loadingMore" @click="loadMore">
            {{ t('documentsAdmin.jobs.loadMore') }}
          </el-button>
        </div>
      </template>
    </AsyncState>
  </section>
</template>

<style scoped>
.doc-jobs {
  margin-top: var(--app-space-lg);
}
.doc-jobs__toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--app-space-sm);
  margin-bottom: var(--app-space-md);
}
.doc-jobs__filter {
  width: 170px;
}
.doc-jobs__summary {
  display: flex;
  flex-wrap: wrap;
  gap: var(--app-space-md) var(--app-space-lg);
  margin-bottom: var(--app-space-md);
  padding-bottom: var(--app-space-sm);
  border-bottom: 1px solid var(--app-line);
}
.doc-jobs__stat {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.doc-jobs__stat-label {
  font-size: var(--app-text-sm);
  color: var(--app-ink-2);
}
.doc-jobs__stat-val {
  font-size: var(--app-text-lg);
  font-weight: var(--app-weight-strong);
  font-variant-numeric: tabular-nums;
}
.doc-jobs__file-cell,
.doc-jobs__model-cell {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.doc-jobs__filename {
  font-weight: var(--app-weight-strong);
  word-break: break-word;
}
.doc-jobs__meta,
.doc-jobs__provider,
.doc-jobs__tokens,
.doc-jobs__started {
  font-size: var(--app-text-sm);
}
.doc-jobs__cost {
  font-size: var(--app-text-sm);
  font-variant-numeric: tabular-nums;
}
.doc-jobs__unpriced {
  margin-bottom: var(--app-space-md);
}
.doc-jobs__err {
  font-size: var(--app-text-sm);
  color: var(--el-color-danger);
}
.doc-jobs__more {
  display: flex;
  justify-content: center;
  margin-top: var(--app-space-md);
}
</style>
