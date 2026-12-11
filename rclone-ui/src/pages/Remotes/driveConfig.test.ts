import { describe, expect, test } from 'vitest'
import {
    applyDriveMode,
    detectDriveMode,
    extractDriveId,
    sanitizeRemoteName,
    suggestDriveRemoteName,
} from './driveConfig'

describe('detectDriveMode', () => {
    test('defaults to my_drive when no special options are set', () => {
        expect(detectDriveMode({})).toBe('my_drive')
        expect(detectDriveMode({ shared_with_me: 'false', team_drive: '', root_folder_id: '' })).toBe(
            'my_drive'
        )
    })

    test('detects shared_with_me', () => {
        expect(detectDriveMode({ shared_with_me: 'true' })).toBe('shared_with_me')
        expect(detectDriveMode({ shared_with_me: true })).toBe('shared_with_me')
    })

    test('detects team_drive with highest precedence', () => {
        expect(detectDriveMode({ team_drive: '0ABcDeFgHiJkLmN' })).toBe('team_drive')
        expect(detectDriveMode({ team_drive: '0ABcDeFgHiJkLmN', shared_with_me: 'true' })).toBe(
            'team_drive'
        )
    })

    test('detects shared_folder via root_folder_id', () => {
        expect(detectDriveMode({ root_folder_id: '1AbCdEfGhIjKlMnOp' })).toBe('shared_folder')
    })
})

describe('extractDriveId', () => {
    test('extracts ID from standard Google Drive folder URL', () => {
        expect(
            extractDriveId('https://drive.google.com/drive/folders/0ABcDeFgHiJkLmN1234?usp=sharing')
        ).toEqual({ id: '0ABcDeFgHiJkLmN1234', extractedFromUrl: true })
    })

    test('extracts ID from multi-account Google Drive URL', () => {
        expect(
            extractDriveId('https://drive.google.com/drive/u/2/folders/1AbCdEfGhIjKlMnOpQr')
        ).toEqual({ id: '1AbCdEfGhIjKlMnOpQr', extractedFromUrl: true })
    })

    test('extracts ID from open?id= URL', () => {
        expect(extractDriveId('https://drive.google.com/open?id=1AbCdEfGhIjKlMnOpQr')).toEqual({
            id: '1AbCdEfGhIjKlMnOpQr',
            extractedFromUrl: true,
        })
    })

    test('returns bare ID trimmed as-is', () => {
        expect(extractDriveId('  0ABcDeFgHiJkLmN  ')).toEqual({
            id: '0ABcDeFgHiJkLmN',
            extractedFromUrl: false,
        })
    })

    test('handles empty input', () => {
        expect(extractDriveId('   ')).toEqual({ id: '', extractedFromUrl: false })
    })
})

describe('applyDriveMode', () => {
    test('switching to shared_with_me clears team_drive and root_folder_id', () => {
        expect(
            applyDriveMode(
                { client_id: 'cid', team_drive: '0A123', root_folder_id: '1B456' },
                'shared_with_me'
            )
        ).toEqual({
            client_id: 'cid',
            team_drive: '',
            shared_with_me: 'true',
            root_folder_id: '',
        })
    })

    test('switching to team_drive clears shared_with_me and root_folder_id', () => {
        expect(
            applyDriveMode(
                { shared_with_me: 'true', root_folder_id: '1B456' },
                'team_drive',
                { teamDriveId: '0A999' }
            )
        ).toEqual({
            team_drive: '0A999',
            shared_with_me: 'false',
            root_folder_id: '',
        })
    })

    test('switching to shared_folder sets root_folder_id and clears others', () => {
        expect(
            applyDriveMode({ team_drive: '0A999', shared_with_me: 'true' }, 'shared_folder', {
                folderId: '1FolderXYZ',
            })
        ).toEqual({
            team_drive: '',
            shared_with_me: 'false',
            root_folder_id: '1FolderXYZ',
        })
    })
})

describe('suggestDriveRemoteName', () => {
    test('sanitizes Vietnamese characters for rclone remote names', () => {
        expect(sanitizeRemoteName('Dữ Liệu Nhóm (2026)')).toBe('Du Lieu Nhom 2026')
    })

    test('suggests Team Drive name when provided', () => {
        expect(suggestDriveRemoteName('Lotus', 'team_drive', 'Phim & Ảnh')).toBe('Phim Anh')
    })

    test('suggests Share suffix for shared_with_me', () => {
        expect(suggestDriveRemoteName('Lotus', 'shared_with_me')).toBe('Lotus - Share')
    })
})
