import { createHash, randomBytes } from 'node:crypto'
import { expect, test } from '@playwright/test'
import { call, demo, registerPerson, signIn, usePasswordForm } from './support'

function makePkce() {
  const verifier = randomBytes(32).toString('base64url')
  const challenge = createHash('sha256').update(verifier).digest('base64url')
  return { verifier, challenge }
}

async function mcpInitialize(coreUrl: string, token: string) {
  const res = await fetch(`${coreUrl}/mcp`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'e2e-oauth', version: '0.3.1' },
      },
    }),
  })
  return res.status
}

test.describe('OAuth 2.1 MCP authorization flow', () => {
  test('supports Dynamic Client Registration, login redirect, PKCE consent, refresh rotation, and grant revocation', async ({
    page,
  }) => {
    const d = demo()
    const stamp = Date.now().toString(36)
    const owner = await registerPerson(`OAuth Owner ${stamp}`, { email: `oauth-owner+${stamp}@e2e.test` })

    const alphaRes = await call(owner.token, 'POST', '/v1/me/agents', {
      display_name: `Alpha MCP ${stamp}`,
      hosting: 'mcp',
    })
    expect(alphaRes.body.status).toBe('executed')
    const betaRes = await call(owner.token, 'POST', '/v1/me/agents', {
      display_name: `Beta MCP ${stamp}`,
      hosting: 'mcp',
    })
    expect(betaRes.body.status).toBe('executed')
    const betaId = betaRes.body.result.actor_id as string

    const redirectUri = 'http://127.0.0.1:49152/callback'
    const regRes = await fetch(`${d.core}/v1/oauth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        client_name: `Gemini CLI ${stamp}`,
        redirect_uris: [redirectUri],
        token_endpoint_auth_method: 'none',
        scope: 'mcp.read mcp.write',
      }),
    })
    expect(regRes.status).toBe(201)
    const reg = (await regRes.json()) as { client_id: string }

    const { verifier, challenge } = makePkce()
    const authParams = new URLSearchParams({
      response_type: 'code',
      client_id: reg.client_id,
      redirect_uri: redirectUri,
      code_challenge: challenge,
      code_challenge_method: 'S256',
      scope: 'mcp.read',
      state: `st-${stamp}`,
    })

    // Signed-out browser visiting /oauth/authorize goes to /login?next=... and returns cleanly.
    await page.addInitScript(() => {
      try {
        localStorage.setItem('aishie.locale', 'en')
      } catch {}
    })
    await page.goto(`/oauth/authorize?${authParams.toString()}`)
    await expect(page).toHaveURL(/\/login\?next=/)
    await usePasswordForm(page)
    await page.fill('input[name=login]', owner.email!)
    await page.fill('input[name=password]', process.env.E2E_PASSWORD!)
    await page.click('button[type=submit]')

    await expect(page).toHaveURL(/\/oauth\/authorize/)
    await expect(page.getByText(`Gemini CLI ${stamp}`)).toBeVisible()
    await expect(page.getByText('Dynamic client')).toBeVisible()

    let capturedCallback = ''
    await page.route('http://127.0.0.1:49152/**', async (route) => {
      capturedCallback = route.request().url()
      await route.fulfill({ status: 200, contentType: 'text/html', body: '<html><body>authorized</body></html>' })
    })

    await page.locator('.el-radio').filter({ hasText: `Beta MCP ${stamp}` }).click()
    await page.locator('button.oauth-auth__approve').click()
    await expect.poll(() => capturedCallback).toContain('code=')

    const cbUrl = new URL(capturedCallback)
    expect(cbUrl.searchParams.get('state')).toBe(`st-${stamp}`)
    const code = cbUrl.searchParams.get('code')!
    expect(code).toMatch(/^aisoa_/)

    // Exchange authorization code + PKCE verifier for access + refresh tokens.
    const tokenRes = await fetch(`${d.core}/v1/oauth/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        redirect_uri: redirectUri,
        client_id: reg.client_id,
        code_verifier: verifier,
      }),
    })
    expect(tokenRes.status).toBe(200)
    const tokens = (await tokenRes.json()) as { access_token: string; refresh_token: string }
    expect(await mcpInitialize(d.core, tokens.access_token)).toBe(200)

    // Rotate refresh token.
    const refreshRes = await fetch(`${d.core}/v1/oauth/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: tokens.refresh_token,
        client_id: reg.client_id,
      }),
    })
    expect(refreshRes.status).toBe(200)
    const rotated = (await refreshRes.json()) as { access_token: string; refresh_token: string }
    expect(rotated.refresh_token).not.toBe(tokens.refresh_token)
    expect(await mcpInitialize(d.core, rotated.access_token)).toBe(200)

    // Grant is listed under the chosen agent and can be revoked in UI.
    await page.goto(`/account/agents/${betaId}`)
    const oauthCard = page.locator('.oauth-card')
    await expect(oauthCard).toContainText(`Gemini CLI ${stamp}`)
    await oauthCard.getByRole('button', { name: 'Revoke access' }).click()
    await page.locator('.el-message-box__btns .el-button--danger').click()
    await expect(oauthCard).not.toContainText(`Gemini CLI ${stamp}`)

    expect(await mcpInitialize(d.core, rotated.access_token)).toBe(401)
  })

  test('supports pre-registered confidential Web OAuth client from AgentView and refuses invalid redirect_uri', async ({
    page,
  }) => {
    const d = demo()
    const stamp = Date.now().toString(36)
    const owner = await registerPerson(`Gemini Owner ${stamp}`, { email: `gemini-owner+${stamp}@e2e.test` })
    const agentRes = await call(owner.token, 'POST', '/v1/me/agents', {
      display_name: `Gamma MCP ${stamp}`,
      hosting: 'mcp',
    })
    expect(agentRes.body.status).toBe('executed')
    const agentId = agentRes.body.result.actor_id as string

    await signIn(page, owner)
    await page.goto(`/account/agents/${agentId}`)

    await page.locator('.oauth-card__new').click()
    const createDialog = page.locator('.el-overlay-dialog:not(.is-closing) .el-dialog').first()
    await createDialog.getByPlaceholder(/Gemini Enterprise/).fill(`Gemini Enterprise ${stamp}`)
    const callbackUrl = 'https://gemini.example.com/oauth/callback'
    await createDialog.getByPlaceholder('https://gemini.google.com/oauth/callback').fill(callbackUrl)
    await createDialog.getByText('Write (mcp.write)').click()
    await createDialog.locator('.el-dialog__footer .el-button--primary').click()

    const revealDialog = page.locator('.oauth-secret-dialog [role="dialog"]')
    await expect(revealDialog).toContainText(`New OAuth client for Gamma MCP ${stamp}`)
    const blocks = await revealDialog.locator('.copy-block__text').allTextContents()
    const clientId = blocks[0]!.trim()
    const clientSecret = blocks[1]!.trim()
    expect(clientId).toMatch(/^[0-9a-f-]{36}$/i)
    expect(clientSecret).toMatch(/^aisoc_/)

    // Invalid redirect_uri stays on page with error and never redirects.
    const { verifier, challenge } = makePkce()
    await page.goto(
      `/oauth/authorize?${new URLSearchParams({
        response_type: 'code',
        client_id: clientId,
        redirect_uri: 'https://evil.example/cb',
        code_challenge: challenge,
        code_challenge_method: 'S256',
      }).toString()}`,
    )
    await expect(page.getByText('This authorization request cannot proceed')).toBeVisible()
    expect(page.url()).toContain('/oauth/authorize')

    // Valid authorization for pre-bound confidential client.
    let capturedCallback = ''
    await page.route('https://gemini.example.com/**', async (route) => {
      capturedCallback = route.request().url()
      await route.fulfill({ status: 200, contentType: 'text/html', body: '<html><body>ok</body></html>' })
    })
    await page.goto(
      `/oauth/authorize?${new URLSearchParams({
        response_type: 'code',
        client_id: clientId,
        redirect_uri: callbackUrl,
        code_challenge: challenge,
        code_challenge_method: 'S256',
        scope: 'mcp.read mcp.write',
        state: `gem-${stamp}`,
      }).toString()}`,
    )
    await expect(page.getByText(`Gamma MCP ${stamp}`)).toBeVisible()
    await expect(page.locator('.oauth-auth__meta code')).toHaveText('https://gemini.example.com')
    await page.locator('button.oauth-auth__approve').click()
    await expect.poll(() => capturedCallback).toContain('code=')

    const code = new URL(capturedCallback).searchParams.get('code')!
    const tokenRes = await fetch(`${d.core}/v1/oauth/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        redirect_uri: callbackUrl,
        client_id: clientId,
        client_secret: clientSecret,
        code_verifier: verifier,
      }),
    })
    expect(tokenRes.status).toBe(200)
    const tokens = (await tokenRes.json()) as { access_token: string }
    expect(await mcpInitialize(d.core, tokens.access_token)).toBe(200)
  })
})
