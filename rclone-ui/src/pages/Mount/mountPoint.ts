const TRAILING_SLASHES = /[/\\]+$/
const DRIVE_LETTER = /^[a-zA-Z]:$/
const DRIVE_ROOT = /^[a-zA-Z]:[/\\]?$/

export const NEXT_FREE_DRIVE = '*'

/**
 * A drive shouldn't be checked as a path, because as a path `M:` means the current folder on
 * that drive.
 */
export function isDrive(mountPoint: string, windows: boolean): boolean {
    return windows && (mountPoint === NEXT_FREE_DRIVE || DRIVE_LETTER.test(mountPoint))
}

export function isDriveOrRoot(mountPoint: string, windows: boolean): boolean {
    const trimmed = mountPoint.trim()
    return windows && (trimmed === NEXT_FREE_DRIVE || DRIVE_ROOT.test(trimmed))
}

export function suggestedCloudFilesPoint(remote: string, home: string): string | undefined {
    if (!remote || !home) return undefined
    return `${home.replace(TRAILING_SLASHES, '')}\\OpenCfDrive\\${remote}`
}

export function cloudFilesPathProblem(
    path: string,
    windows: boolean,
    fallback: (p: string) => string | undefined
): string | undefined {
    if (isDriveOrRoot(path, windows)) {
        return 'Chế độ Cloud Files cần đường dẫn thư mục thật (ví dụ F:\\CloudDrive), không chọn ổ đĩa trống.'
    }
    return fallback(path)
}

export function suggestedMountPoint(
    remote: string,
    home: string,
    windows: boolean
): string | undefined {
    if (windows || !home) return undefined
    return `${home.replace(TRAILING_SLASHES, '')}/Rclone/${remote}`
}

export function mountPointOf(
    typed: string | undefined,
    suggestion: string | undefined,
    windows: boolean
): string | undefined {
    if (windows && !typed) return NEXT_FREE_DRIVE
    return typed ?? suggestion
}

export function tildePath(path: string, home: string): string {
    const base = home.replace(TRAILING_SLASHES, '')
    if (!base || base.includes('\\')) return path
    if (path === base) return '~'
    return path.startsWith(`${base}/`) ? `~${path.slice(base.length)}` : path
}
