import { t } from '@lingui/core/macro'

export interface OAuthClientCredentials {
    clientId: string
    clientSecret: string
}

function readCredentialsObject(obj: unknown): OAuthClientCredentials | null {
    if (!obj || typeof obj !== 'object') return null
    const rec = obj as Record<string, unknown>
    const clientId = typeof rec.client_id === 'string' ? rec.client_id.trim() : ''
    if (!clientId) return null
    const clientSecret = typeof rec.client_secret === 'string' ? rec.client_secret.trim() : ''
    return { clientId, clientSecret }
}

/**
 * Extracts Google OAuth client_id and client_secret from a Google Cloud Console
 * JSON file (`installed`, `web`, or flat top-level credentials).
 */
export function parseOAuthClientJson(raw: string): OAuthClientCredentials {
    let parsed: unknown
    try {
        parsed = JSON.parse(raw)
    } catch {
        throw new Error(t`Invalid JSON file.`)
    }
    if (!parsed || typeof parsed !== 'object') {
        throw new Error(t`JSON does not contain OAuth client credentials.`)
    }
    const root = parsed as Record<string, unknown>
    const creds =
        readCredentialsObject(root.installed) ??
        readCredentialsObject(root.web) ??
        readCredentialsObject(root)
    if (!creds) {
        throw new Error(t`Could not find client_id in this JSON file.`)
    }
    return creds
}
