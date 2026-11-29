import { expect, test } from '@playwright/test'
import { call, coursePath, demo, pickOption, root, signIn, signInAsRoot } from './support'

const STAMP = Date.now().toString(36)

/** Minimal valid 1-page uncompressed PDF that passes pure-Go pdfcut.Inspect & Slice. */
function minimalValidPdfBytes(): Uint8Array {
  const objs = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n',
    '4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
    '5 0 obj\n<< /Length 44 >>\nstream\nBT /F1 12 Tf 72 720 Td (Hello E2E PDF) Tj ET\nendstream\nendobj\n',
  ]
  let body = '%PDF-1.4\n'
  const offsets: number[] = [0]
  for (const obj of objs) {
    offsets.push(body.length)
    body += obj
  }
  const xref = body.length
  body += `xref\n0 ${offsets.length}\n0000000000 65535 f \n`
  for (let i = 1; i < offsets.length; i++) {
    body += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`
  }
  body += `trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return Buffer.from(body, 'utf8')
}

async function uploadMaterialFile(filename: string, contentType: string, bytes: Uint8Array | string) {
  const d = demo()
  const instructor = d.actors.instructor.token
  const courseId = d.course.id
  const up = await call(
    instructor,
    'GET',
    `/v1/courses/${courseId}/upload-url?kind=material&content_type=${encodeURIComponent(contentType)}&filename=${encodeURIComponent(filename)}`,
  )
  expect(up.body.status, JSON.stringify(up.body.error)).toBe('executed')
  const url = new URL(up.body.result.upload_url)
  const put = await fetch(`${d.core}${url.pathname}${url.search}`, {
    method: 'PUT',
    headers: { 'Content-Type': contentType, ...up.body.result.headers },
    body: typeof bytes === 'string' ? bytes : Buffer.from(bytes),
  })
  expect(put.ok).toBe(true)

  const title = `Transcription ${filename} ${STAMP}`
  const created = await call(instructor, 'POST', `/v1/courses/${courseId}/documents`, {
    kind: 'material',
    title,
    files: [{ upload_token: up.body.result.upload_token, filename }],
  })
  expect(created.body.status, JSON.stringify(created.body.error)).toBe('executed')
  const docId = created.body.result.document_id as string
  const versionId = created.body.result.version_id as string
  const fileId = created.body.result.file_ids[0] as string
  const pub = await call(instructor, 'POST', `/v1/courses/${courseId}/documents/${docId}/publish`, {})
  expect(pub.body.status, JSON.stringify(pub.body.error)).toBe('executed')
  return { docId, versionId, fileId, title }
}

test.describe('platform document transcription admin & worker', () => {
  test('non-administrators cannot open /admin/documents', async ({ page }) => {
    await signIn(page, demo().actors.yuki)
    await page.goto('/admin/documents')
    await expect(page).toHaveURL(/\/$/)
  })

  test('root probes, configures, and transcribes PDF and plain-text materials end to end', async ({ page }) => {
    test.skip(!process.env.E2E_RUNTIME_URL, 'requires scripts/ci-runtime.sh for built-in PDF transcription')
    const modelUrl = process.env.E2E_MODEL_URL || 'http://127.0.0.1:9092/v1'
    const initial = await call(root().token, 'GET', '/v1/admin/document-transcription/settings')
    expect(initial.body.status, JSON.stringify(initial.body)).toBe('executed')
    let currentVersion = initial.body.result.settings.version as number

    try {
      await signInAsRoot(page)
      await page.goto('/admin/documents')
      await expect(page.getByRole('heading', { name: 'Document transcription', level: 1 })).toBeVisible()

      // Choose provider: OpenAI, adapter: OpenAI Chat Completions, model: e2e-model, custom base URL, key
      await pickOption(
        page,
        page.locator('.doc-settings .el-form-item').filter({ hasText: 'Provider' }).locator('.el-select'),
        /^OpenAI$/,
      )
      await pickOption(
        page,
        page.locator('.doc-settings .el-form-item').filter({ hasText: 'API adapter' }).locator('.el-select'),
        'OpenAI Chat Completions',
      )

      await page.locator('.doc-settings input[name="model"]').fill('e2e-model')
      await page.locator('.doc-settings input[name="base_url"]').fill(modelUrl)
      await page.locator('.doc-settings input[name="api_key"]').fill('sk-e2e-secret-key')

      // Test connection via Core -> AR -> ci-model-server
      await page.locator('.doc-settings__test').click()
      await expect(page.locator('.doc-settings__probe-alert')).toContainText('Connection succeeded', { timeout: 20_000 })

      // Enable & save
      await page.locator('.doc-settings .el-switch').click()
      await page.locator('.doc-settings__save').click()
      await expect(page.locator('.doc-settings__mode-tag')).toHaveText('Built-in worker', { timeout: 15_000 })
      currentVersion++

      // Reload and confirm secret stays masked
      await page.reload()
      await expect(page.locator('.doc-settings')).toContainText('An API key is saved on the server.')
      await expect(page.locator('input[name="api_key"]')).toHaveCount(0)

      // Upload a valid PDF and a plain-text file, and verify automatic transcription completes
      const pdfDoc = await uploadMaterialFile(`slides-${STAMP}.pdf`, 'application/pdf', minimalValidPdfBytes())
      const txtDoc = await uploadMaterialFile(`notes-${STAMP}.txt`, 'text/plain', 'Hello plain text syllabus notes\n')

      const d = demo()
      await expect
        .poll(
          async () => {
            const r = await call(
              d.actors.instructor.token,
              'GET',
              `/v1/courses/${d.course.id}/documents/${pdfDoc.docId}/text?version_id=${pdfDoc.versionId}&file_id=${pdfDoc.fileId}`,
            )
            return r.body.result?.text?.status
          },
          { timeout: 30_000, intervals: [500, 1000] },
        )
        .toBe('done')

      await expect
        .poll(
          async () => {
            const r = await call(
              d.actors.instructor.token,
              'GET',
              `/v1/courses/${d.course.id}/documents/${txtDoc.docId}/text?version_id=${txtDoc.versionId}&file_id=${txtDoc.fileId}`,
            )
            return r.body.result?.text?.status
          },
          { timeout: 20_000, intervals: [500, 1000] },
        )
        .toBe('done')

      // Verify /admin/documents activity table shows both succeeded jobs
      await page.goto('/admin/documents')
      await page.locator('.doc-jobs').getByRole('button', { name: 'Refresh' }).click()
      await expect(page.locator('.doc-jobs__table')).toContainText(`slides-${STAMP}.pdf`, { timeout: 15_000 })
      await expect(page.locator('.doc-jobs__table')).toContainText(`notes-${STAMP}.txt`)

      // Verify transcribed PDF opens in the UI Text tab for course staff
      await signIn(page, d.actors.instructor)
      await page.goto(coursePath(`documents/${pdfDoc.docId}?tab=text`))
      await expect(page.locator('.text-pane')).toContainText('E2E transcribed PDF content.', { timeout: 15_000 })
    } finally {
      const latest = await call(root().token, 'GET', '/v1/admin/document-transcription/settings')
      const ver = (latest.body.result?.settings?.version as number | undefined) ?? currentVersion
      if (latest.body.result?.settings?.enabled || latest.body.result?.settings?.has_api_key) {
        await call(root().token, 'POST', '/v1/admin/document-transcription/settings', {
          expected_version: ver,
          enabled: false,
          clear_api_key: true,
          concurrency: 2,
        })
      }
    }
  })
})
