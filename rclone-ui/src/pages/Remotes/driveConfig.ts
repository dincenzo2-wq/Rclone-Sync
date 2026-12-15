import type { RemoteValues } from './RemoteField'

export type DriveMode = 'my_drive' | 'shared_with_me' | 'team_drive' | 'shared_folder'

export const DRIVE_MANAGED_FIELDS = new Set([
    'client_id',
    'client_secret',
    'scope',
    'team_drive',
    'shared_with_me',
    'root_folder_id',
])

export const DRIVE_SCOPES = [
    {
        value: 'drive',
        label: 'Đầy đủ (Đọc, ghi, tạo & xóa file)',
        hint: 'Khuyên dùng cho hầu hết nhu cầu',
    },
    {
        value: 'drive.readonly',
        label: 'Chỉ đọc (Chỉ xem & tải về)',
        hint: 'An toàn khi chỉ muốn xem hoặc tải dữ liệu',
    },
    {
        value: 'drive.file',
        label: 'Chỉ file do ứng dụng tạo',
        hint: 'Giới hạn trong các file tạo bởi Z-Cloud',
    },
    {
        value: 'drive.appfolder',
        label: 'Thư mục ứng dụng ẩn',
        hint: 'Chỉ truy cập thư mục dữ liệu ứng dụng',
    },
    {
        value: 'drive.metadata.readonly',
        label: 'Chỉ đọc thông tin file',
        hint: 'Không tải được nội dung file',
    },
] as const

export function detectDriveMode(values: RemoteValues | undefined): DriveMode {
    if (!values) return 'my_drive'
    if (String(values.team_drive ?? '').trim()) return 'team_drive'
    if (
        String(values.shared_with_me ?? '')
            .trim()
            .toLowerCase() === 'true'
    )
        return 'shared_with_me'
    if (String(values.root_folder_id ?? '').trim()) return 'shared_folder'
    return 'my_drive'
}

export interface ExtractedDriveId {
    id: string
    extractedFromUrl: boolean
}

const DRIVE_URL_PATTERNS: RegExp[] = [
    /\/folders\/([a-zA-Z0-9_-]{10,})/,
    /\/shared-drives\/([a-zA-Z0-9_-]{10,})/,
    /\/file\/d\/([a-zA-Z0-9_-]{10,})/,
    /[?&]id=([a-zA-Z0-9_-]{10,})/,
]

/**
 * Extracts a Google Drive folder or Shared Drive (Team Drive) ID from a pasted URL,
 * or returns the trimmed input as-is if it is already an ID.
 */
export function extractDriveId(raw: string): ExtractedDriveId {
    const trimmed = raw.trim()
    if (!trimmed) return { id: '', extractedFromUrl: false }

    for (const pattern of DRIVE_URL_PATTERNS) {
        const match = trimmed.match(pattern)
        if (match?.[1]) {
            return { id: match[1], extractedFromUrl: true }
        }
    }
    return { id: trimmed, extractedFromUrl: false }
}

/**
 * Updates Google Drive target fields (`team_drive`, `shared_with_me`, `root_folder_id`)
 * cleanly so mutually exclusive modes never conflict.
 */
export function applyDriveMode(
    prev: RemoteValues,
    mode: DriveMode,
    opts?: { teamDriveId?: string; folderId?: string }
): RemoteValues {
    switch (mode) {
        case 'my_drive':
            return {
                ...prev,
                team_drive: '',
                shared_with_me: 'false',
                root_folder_id: '',
            }
        case 'shared_with_me':
            return {
                ...prev,
                team_drive: '',
                shared_with_me: 'true',
                root_folder_id: '',
            }
        case 'team_drive':
            return {
                ...prev,
                team_drive: opts?.teamDriveId ?? String(prev.team_drive ?? ''),
                shared_with_me: 'false',
                root_folder_id: '',
            }
        case 'shared_folder':
            return {
                ...prev,
                team_drive: '',
                shared_with_me: 'false',
                root_folder_id: opts?.folderId ?? String(prev.root_folder_id ?? ''),
            }
    }
}

/**
 * Sanitizes a display label into a valid rclone remote name.
 */
export function sanitizeRemoteName(raw: string): string {
    return raw
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/đ/g, 'd')
        .replace(/Đ/g, 'D')
        .replace(/[^a-zA-Z0-9_.\s-]/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .replace(/^-+/, '')
}

export function suggestDriveRemoteName(
    baseName: string,
    mode: DriveMode,
    teamDriveName?: string
): string {
    if (mode === 'team_drive' && teamDriveName?.trim()) {
        const clean = sanitizeRemoteName(teamDriveName)
        if (clean.length >= 2) return clean
    }
    const cleanBase = sanitizeRemoteName(baseName)
    if (!cleanBase) return ''
    switch (mode) {
        case 'shared_with_me':
            return `${cleanBase} - Share`
        case 'team_drive':
            return `${cleanBase} - TeamDrive`
        case 'shared_folder':
            return `${cleanBase} - Folder`
        default:
            return cleanBase
    }
}
