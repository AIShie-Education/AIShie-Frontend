import type { LocationQuery } from 'vue-router'
import type { OAuthAuthorizeQuery } from '@/api/http'

function firstQuery(v: LocationQuery[string]): string | undefined {
  if (typeof v === 'string') return v
  if (Array.isArray(v) && typeof v[0] === 'string') return v[0]
  return undefined
}

/**
 * Extracts OAuth 2.1 authorization query parameters from Vue Router's query
 * object, returning null when the minimum required parameters are absent.
 */
export function parseOAuthAuthorizeQuery(q: LocationQuery): OAuthAuthorizeQuery | null {
  const responseType = firstQuery(q.response_type)?.trim() ?? ''
  const clientId = firstQuery(q.client_id)?.trim() ?? ''
  const redirectUri = firstQuery(q.redirect_uri)?.trim() ?? ''
  const codeChallenge = firstQuery(q.code_challenge)?.trim() ?? ''
  const codeChallengeMethod = firstQuery(q.code_challenge_method)?.trim() ?? ''
  if (!responseType || !clientId || !redirectUri || !codeChallenge || !codeChallengeMethod) {
    return null
  }
  const out: OAuthAuthorizeQuery = {
    response_type: responseType,
    client_id: clientId,
    redirect_uri: redirectUri,
    code_challenge: codeChallenge,
    code_challenge_method: codeChallengeMethod,
  }
  const scope = firstQuery(q.scope)
  if (scope !== undefined) out.scope = scope
  const state = firstQuery(q.state)
  if (state !== undefined) out.state = state
  const resource = firstQuery(q.resource)
  if (resource !== undefined) out.resource = resource
  return out
}

/** Checks that a Core-returned redirect_to is a valid HTTP(S) destination. */
export function isValidOAuthRedirect(target: string): boolean {
  try {
    const u = new URL(target)
    return u.protocol === 'https:' || u.protocol === 'http:'
  } catch {
    return false
  }
}

/** Navigates the browser to the validated OAuth client callback URL. */
export function navigateToCallback(target: string): void {
  if (!isValidOAuthRedirect(target)) return
  window.location.assign(target)
}

/** Checks one entered callback URI line before creating a client in the UI. */
export function isValidRedirectUriInput(raw: string): boolean {
  const s = raw.trim()
  if (!s || s.includes('#')) return false
  try {
    const u = new URL(s)
    if (u.hash) return false
    if (u.protocol === 'https:') return Boolean(u.hostname)
    if (u.protocol === 'http:') {
      const host = u.hostname.toLowerCase()
      return host === '127.0.0.1' || host === 'localhost' || host === '[::1]' || host === '::1'
    }
    return false
  } catch {
    return false
  }
}
