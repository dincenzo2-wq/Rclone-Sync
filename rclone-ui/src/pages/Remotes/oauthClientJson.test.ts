import { describe, expect, it } from 'vitest'
import { parseOAuthClientJson } from './oauthClientJson'

describe('parseOAuthClientJson', () => {
    it('extracts installed desktop app credentials', () => {
        const raw = JSON.stringify({
            installed: {
                client_id: '12345.apps.googleusercontent.com',
                client_secret: 'GOCSPX-secret',
                project_id: 'demo',
            },
        })
        expect(parseOAuthClientJson(raw)).toEqual({
            clientId: '12345.apps.googleusercontent.com',
            clientSecret: 'GOCSPX-secret',
        })
    })

    it('extracts web and flat credentials', () => {
        expect(
            parseOAuthClientJson(
                JSON.stringify({ web: { client_id: 'web-id ', client_secret: ' web-sec' } })
            )
        ).toEqual({ clientId: 'web-id', clientSecret: 'web-sec' })

        expect(parseOAuthClientJson(JSON.stringify({ client_id: 'flat-id' }))).toEqual({
            clientId: 'flat-id',
            clientSecret: '',
        })
    })

    it('rejects invalid JSON or missing client_id', () => {
        expect(() => parseOAuthClientJson('{bad')).toThrow()
        expect(() => parseOAuthClientJson('{}')).toThrow()
        expect(() =>
            parseOAuthClientJson(JSON.stringify({ installed: { client_secret: 'x' } }))
        ).toThrow()
    })
})
