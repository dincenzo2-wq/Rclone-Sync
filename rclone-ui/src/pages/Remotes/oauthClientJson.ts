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
        throw new Error('File JSON không hợp lệ.')
    }
    if (!parsed || typeof parsed !== 'object') {
        throw new Error('File JSON không chứa thông tin OAuth Client.')
    }
    const root = parsed as Record<string, unknown>
    const creds =
        readCredentialsObject(root.installed) ??
        readCredentialsObject(root.web) ??
        readCredentialsObject(root)
    if (!creds) {
        throw new Error('Không tìm thấy client_id trong file JSON này.')
    }
    return creds
}
