import { Button, Chip, cn } from '@heroui/react'
import {
    ArrowsRotate as ArrowsRotateIcon,
    CloudArrowUp as CloudArrowUpIcon,
    DownloadBracket as DownloadBracketIcon,
    ExclamationTriangle as ExclamationTriangleIcon,
    Folder as FolderIcon,
    Trash as TrashIcon,
} from '@zappicon/react'
import { useState } from 'react'
import type { Mounts } from '../../../lib/core/types'
import { formatBytes, timeAgo } from '../../../lib/format'
import { type OfflinePin, unpinOffline } from '../../../lib/mounts'
import { revealPath } from '../../../lib/shell'
import { IconTile } from '../../components/look/IconTile'
import { Panel } from '../../components/look/Panel'
import { ToneProgress } from '../../components/look/ToneProgress'
import { toastSuccess, toastWarning } from '../../components/toast'

const SCAN_PREFIX = '[Đang quét thư mục] '

export function baseName(path: string): string {
    const clean = path.replace(/\\/g, '/')
    const idx = clean.lastIndexOf('/')
    return idx >= 0 ? clean.slice(idx + 1) : clean
}

function joinLocalPath(mountPoint: string, relPath: string): string {
    const sep = mountPoint.includes('\\') ? '\\' : '/'
    const base = mountPoint.replace(/[\\/]+$/, '')
    const rel = relPath.replace(/^[\\/]+/, '').replace(/\//g, sep)
    return rel ? `${base}${sep}${rel}` : base
}

export function formatSpeed(speed?: number | null): string {
    if (!speed || speed <= 0) return ''
    return `${formatBytes(speed)}/s`
}

export function formatDuration(totalSeconds: number): string {
    const s = Math.max(0, Math.floor(totalSeconds))
    if (s < 60) return `${s}s`
    const m = Math.floor(s / 60)
    const remS = s % 60
    if (m < 60) return `${m}p ${remS}s`
    const h = Math.floor(m / 60)
    const remM = m % 60
    return `${h}g ${remM}p`
}

export function toMs(value?: string | number | null): number | null {
    if (value == null || value === '') return null
    if (typeof value === 'number') return value > 0 ? value : null
    const parsed = Date.parse(value)
    return Number.isNaN(parsed) ? null : parsed
}

function formatClockTime(value?: string | number | null): string {
    const ms = toMs(value)
    if (ms == null) return ''
    const d = new Date(ms)
    const now = new Date()
    const hh = String(d.getHours()).padStart(2, '0')
    const mm = String(d.getMinutes()).padStart(2, '0')
    const ss = String(d.getSeconds()).padStart(2, '0')
    const sameDay =
        d.getFullYear() === now.getFullYear() &&
        d.getMonth() === now.getMonth() &&
        d.getDate() === now.getDate()
    if (sameDay) return `${hh}:${mm}:${ss}`
    const dd = String(d.getDate()).padStart(2, '0')
    const mo = String(d.getMonth() + 1).padStart(2, '0')
    return `${hh}:${mm}:${ss} ${dd}/${mo}`
}

function formatElapsed(value?: string | number | null, nowMs?: number): string {
    const ms = toMs(value)
    if (ms == null) return ''
    const diffSec = ((nowMs ?? Date.now()) - ms) / 1000
    if (diffSec < 0) return ''
    return formatDuration(diffSec)
}

function formatEta(bytes?: number | null, size?: number, speed?: number | null): string {
    if (bytes == null || !size || size <= 0 || !speed || speed <= 0) return ''
    const remaining = size - bytes
    if (remaining <= 0) return ''
    return formatDuration(remaining / speed)
}

function progressPct(bytes?: number | null, size?: number): number | null {
    if (bytes == null || !size || size <= 0) return null
    return Math.max(0, Math.min(100, Math.round((bytes / size) * 100)))
}

export const isPlaceholderCloudItem = (item: Mounts.CloudFilesTransfer): boolean =>
    item.path.startsWith('[Đang ')

export const isActiveCloudState = (state: string): boolean =>
    state === 'Active' || state === 'Running'

export const isDeleteCloudKind = (kind: string): boolean => kind === 'Delete'

export function CloudFilesRow({ item, now }: { item: Mounts.CloudFilesTransfer; now: number }) {
    const isScan = item.path.startsWith(SCAN_PREFIX)
    const displayPath = isScan ? item.path.slice(SCAN_PREFIX.length) : item.path
    const isDelete = isDeleteCloudKind(item.kind)
    const isUpload = item.kind === 'Upload'
    const isWaiting = item.state === 'Waiting'
    const isFailed = item.state === 'Failed'
    const isActive = isActiveCloudState(item.state)
    const pct = isScan || isDelete ? null : progressPct(item.bytes, item.size)
    const speed = isScan || isDelete ? '' : formatSpeed(item.speed)
    const clock = formatClockTime(item.time)
    const elapsed = isActive ? formatElapsed(item.time, now) : ''
    const eta = isActive && !isScan && !isDelete ? formatEta(item.bytes, item.size, item.speed) : ''
    const ago = !isActive && item.time ? timeAgo(item.time, now) : ''

    const tone = isFailed
        ? 'danger'
        : isDelete
          ? isActive
              ? 'warning'
              : 'success'
          : isScan
            ? isActive
                ? 'primary'
                : 'success'
            : isWaiting
              ? 'warning'
              : isUpload
                ? 'success'
                : 'primary'

    const label = isFailed
        ? isScan
            ? 'Lỗi lập chỉ mục'
            : isDelete
              ? 'Lỗi xóa / Thùng rác'
              : 'Lỗi'
        : isDelete
          ? isActive
              ? 'Đang xóa / Chuyển thùng rác'
              : 'Đã xóa / Chuyển thùng rác'
          : isScan
            ? isActive
                ? 'Đang quét (lập chỉ mục)'
                : 'Đã quét (lập chỉ mục)'
            : isWaiting
              ? 'Đang chờ'
              : isUpload
                ? 'Tải lên'
                : 'Tải xuống'

    const icon = isFailed
        ? ExclamationTriangleIcon
        : isDelete
          ? TrashIcon
          : isScan
            ? ArrowsRotateIcon
            : isWaiting
              ? ArrowsRotateIcon
              : isUpload
                ? CloudArrowUpIcon
                : DownloadBracketIcon

    const semanticChip = isActive || isFailed || isWaiting

    const timeText = clock
        ? isActive
            ? `${clock}${elapsed ? ` · ${elapsed}` : ''}${eta ? ` · còn ~${eta}` : ''}`
            : `${clock}${ago ? ` (${ago})` : ''}`
        : ''

    return (
        <div className="flex flex-col gap-2 px-4 py-3.5 transition-colors duration-150 hover:bg-default-100/40 dark:hover:bg-white/[0.025]">
            <div className="flex items-center justify-between gap-3 min-w-0">
                <div className="flex items-center gap-3.5 min-w-0 flex-1">
                    <IconTile
                        icon={icon}
                        tone={isUpload ? 'green' : isDelete ? 'red' : 'blue'}
                        size="md"
                    />
                    <div className="flex flex-col flex-1 min-w-0 gap-0.5">
                        <div className="flex items-center gap-2 min-w-0">
                            <span className="text-sm font-semibold truncate">
                                {isScan
                                    ? baseName(displayPath) || displayPath
                                    : baseName(displayPath)}
                            </span>
                            {semanticChip ? (
                                <Chip
                                    size="sm"
                                    variant="flat"
                                    color={tone}
                                    className="shrink-0 h-5"
                                >
                                    {label}
                                </Chip>
                            ) : (
                                <span className="shrink-0 text-xs text-default-500">{label}</span>
                            )}
                        </div>
                        <div className="font-mono text-xs text-default-500 truncate">
                            {item.mountPoint} · {displayPath}
                        </div>
                        {item.problem ? (
                            <div className="text-xs text-danger line-clamp-2">{item.problem}</div>
                        ) : null}
                    </div>
                </div>

                <div className="flex items-center gap-2.5 shrink-0">
                    <div className="flex flex-col items-end gap-0.5 text-right text-xs tabular-nums">
                        {isScan ? (
                            <>
                                <span className="font-semibold text-foreground">
                                    {isActive
                                        ? 'Đang quét...'
                                        : isFailed
                                          ? 'Thất bại'
                                          : `${item.size.toLocaleString('vi-VN')} mục`}
                                </span>
                                <span className="text-default-500">
                                    {!isActive && !isFailed && item.bytes != null && item.bytes > 0
                                        ? `+${item.bytes.toLocaleString('vi-VN')} placeholder mới`
                                        : isActive
                                          ? 'Đang lấy danh sách từ Cloud'
                                          : ''}
                                </span>
                            </>
                        ) : (
                            <>
                                <span className="font-semibold text-foreground">
                                    {pct === null
                                        ? isActive
                                            ? 'Đang xử lý'
                                            : formatBytes(item.size)
                                        : `${pct}%`}
                                </span>
                                <span className="text-default-500">
                                    {item.bytes != null && item.size > 0
                                        ? `${formatBytes(item.bytes)} / ${formatBytes(item.size)}`
                                        : item.size > 0
                                          ? formatBytes(item.size)
                                          : ''}
                                    {speed ? ` · ${speed}` : ''}
                                </span>
                            </>
                        )}
                        {timeText ? (
                            <span className="text-[11px] text-default-400">{timeText}</span>
                        ) : null}
                    </div>
                    <Button
                        size="sm"
                        variant="flat"
                        isIconOnly={true}
                        aria-label="Mở thư mục"
                        onPress={() => {
                            const target = joinLocalPath(item.mountPoint, item.path)
                            revealPath(target).catch(() => {
                                const parent = target.replace(/[\\/][^\\/]+$/, '')
                                return revealPath(parent || item.mountPoint).catch(() =>
                                    revealPath(item.mountPoint)
                                )
                            })
                        }}
                    >
                        <FolderIcon className="size-3.5" />
                    </Button>
                </div>
            </div>
            {isActive && pct !== null && (
                <ToneProgress
                    value={pct / 100}
                    tone={isUpload ? 'green' : 'blue'}
                    label={baseName(item.path)}
                />
            )}
        </div>
    )
}

function offlinePinActivity(pin: OfflinePin, nowMs: number): { stalled: boolean; label: string } {
    const ms = toMs(pin.updatedAt) ?? toMs(pin.pinnedAt)
    if (ms == null) return { stalled: false, label: '' }
    const ageMs = Math.max(0, nowMs - ms)
    if (ageMs < 5_000) return { stalled: false, label: 'vừa cập nhật' }
    if (ageMs < 30_000) {
        return { stalled: false, label: `cập nhật ${Math.floor(ageMs / 1000)}s trước` }
    }
    return { stalled: true, label: `chưa cập nhật ${formatDuration(ageMs / 1000)}` }
}

function offlinePinProgressText(pin: OfflinePin): string {
    const files = pin.files ?? 0
    const bytes = pin.bytes ?? 0
    const totalFiles = pin.totalFiles ?? 0
    const totalBytes = pin.totalBytes ?? 0
    const downloading = pin.state === 'downloading'

    if (downloading && files <= 0) {
        if (totalFiles > 0) {
            return `Đang quét thư mục... (đã phát hiện ${totalFiles.toLocaleString('vi-VN')} file)`
        }
        return 'Đang quét thư mục...'
    }
    if (!downloading && files <= 0) return ''

    const hasTotals = totalFiles > 0 || totalBytes > 0
    const showFraction = hasTotals && (totalFiles > files || totalBytes > bytes)
    if (!showFraction) {
        return `${files.toLocaleString('vi-VN')} file (${formatBytes(bytes)})`
    }

    const pct =
        totalBytes > 0
            ? Math.min(100, Math.floor((bytes / totalBytes) * 100))
            : totalFiles > 0
              ? Math.min(100, Math.floor((files / totalFiles) * 100))
              : null
    const filesPart =
        totalFiles > 0
            ? `${files.toLocaleString('vi-VN')}/${totalFiles.toLocaleString('vi-VN')}`
            : files.toLocaleString('vi-VN')
    const bytesPart =
        totalBytes > 0 ? `${formatBytes(bytes)}/${formatBytes(totalBytes)}` : formatBytes(bytes)
    const prefix = downloading ? 'Đã tải ' : ''
    return `${prefix}${filesPart} file (${bytesPart})${pct == null ? '' : ` · ${pct}%`}`
}

export function OfflinePinRow({
    pin,
    now,
    pinNow,
    paused,
    actions = true,
    onChanged,
}: {
    pin: OfflinePin
    now: number
    pinNow: number
    paused: boolean
    actions?: boolean
    onChanged?: () => Promise<unknown>
}) {
    const [unpinning, setUnpinning] = useState(false)
    const isDownloading = pin.state === 'downloading'
    const activity = isDownloading && !paused ? offlinePinActivity(pin, pinNow) : null
    const progressText = offlinePinProgressText(pin)

    const unpin = async () => {
        setUnpinning(true)
        try {
            const res = await unpinOffline(pin.path)
            toastSuccess(`Đã chuyển Chỉ Online: ${res.name} (giải phóng ${formatBytes(res.bytes)})`)
            await onChanged?.()
        } catch (err) {
            toastWarning(err instanceof Error ? err.message : 'Không thể giải phóng Cache')
        } finally {
            setUnpinning(false)
        }
    }

    return (
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-xs">
            <div className="flex items-center gap-3.5 min-w-0 flex-1">
                <IconTile
                    icon={isDownloading ? DownloadBracketIcon : FolderIcon}
                    tone="blue"
                    size="md"
                />
                <div className="flex flex-col gap-1 min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2 min-w-0">
                        <Chip
                            size="sm"
                            variant="flat"
                            color={
                                isDownloading
                                    ? paused || activity?.stalled
                                        ? 'warning'
                                        : 'primary'
                                    : 'success'
                            }
                            className="shrink-0 h-5"
                        >
                            {isDownloading
                                ? paused
                                    ? 'Tạm dừng'
                                    : activity?.stalled
                                      ? 'Chưa có cập nhật'
                                      : 'Đang tải vào Cache...'
                                : 'Đã giữ offline'}
                        </Chip>
                        <span className="text-sm font-semibold text-foreground truncate">
                            {pin.name || baseName(pin.path)}
                        </span>
                        {progressText && (
                            <span className="text-default-500 tabular-nums shrink-0">
                                · {progressText}
                            </span>
                        )}
                        {paused ? (
                            <span className="shrink-0 text-warning">· Tạm dừng theo ổ đĩa</span>
                        ) : isDownloading && activity?.label ? (
                            <span className={cn('shrink-0', activity.stalled && 'text-warning')}>
                                · {activity.label}
                            </span>
                        ) : null}
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-[11px] text-default-500">
                        <span className="font-mono truncate">{pin.path}</span>
                        {pin.source && <span className="shrink-0">· {pin.source}</span>}
                        {pin.pinnedAt && (
                            <span className="shrink-0">· Ghim {timeAgo(pin.pinnedAt, now)}</span>
                        )}
                    </div>
                </div>
            </div>
            {actions && (
                <div className="flex items-center gap-1.5 shrink-0">
                    <Button
                        size="sm"
                        variant="flat"
                        className="h-7 px-2.5 text-xs"
                        startContent={<FolderIcon className="size-3.5" />}
                        onPress={() => revealPath(pin.path)}
                    >
                        Mở vị trí
                    </Button>
                    <Button
                        size="sm"
                        variant="flat"
                        color="warning"
                        className="h-7 px-2.5 text-xs"
                        isLoading={unpinning}
                        onPress={unpin}
                    >
                        Giải phóng (Chỉ Online)
                    </Button>
                </div>
            )}
        </div>
    )
}

export function OfflinePinsView({
    pins,
    search,
    now,
    pinNow,
    pausedMounts,
    onRefresh,
    refreshing,
    onChanged,
}: {
    pins: OfflinePin[]
    search: string
    now: number
    pinNow: number
    pausedMounts: Set<string>
    onRefresh: () => void
    refreshing: boolean
    onChanged: () => Promise<unknown>
}) {
    const q = search.trim().toLowerCase()
    const shown = pins.filter(
        (pin) =>
            !q ||
            `${pin.name} ${pin.path} ${pin.source} ${pin.mountPoint}`.toLowerCase().includes(q)
    )

    return (
        <section className="flex flex-col gap-3">
            <div className="flex items-center justify-between gap-2">
                <h2 className="text-[13px] font-semibold text-default-500">
                    File &amp; thư mục đang giữ offline ({shown.length})
                </h2>
                <Button
                    size="sm"
                    variant="flat"
                    className="h-7 px-2.5 text-xs"
                    startContent={<ArrowsRotateIcon className="size-3.5" />}
                    isLoading={refreshing}
                    onPress={onRefresh}
                >
                    Làm mới
                </Button>
            </div>
            {shown.length === 0 ? (
                <Panel className="flex items-center gap-3 px-4 py-6 text-small text-default-500">
                    <FolderIcon className="size-4 shrink-0 text-default-400" />
                    <span>
                        Chưa có file/thư mục nào được ghim offline. Chuột phải vào file hoặc thư mục
                        trên ổ WinFsp → Z-Cloud → Giữ offline (Tải vào Cache).
                    </span>
                </Panel>
            ) : (
                <Panel>
                    <ul className="flex flex-col divide-y divide-divider">
                        {shown.map((pin) => (
                            <li key={pin.path}>
                                <OfflinePinRow
                                    pin={pin}
                                    now={now}
                                    pinNow={pinNow}
                                    paused={pausedMounts.has(pin.mountPoint.trim().toLowerCase())}
                                    onChanged={onChanged}
                                />
                            </li>
                        ))}
                    </ul>
                </Panel>
            )}
        </section>
    )
}

export function PreindexRow({ item }: { item: Mounts.CloudFilesPreindex }) {
    const isRunning = item.state === 'running'
    const isPaused = item.state === 'paused'
    const isDone = item.state === 'done'
    const totalWork = item.foldersIndexed + item.foldersPending
    const pct = isDone
        ? 100
        : totalWork > 0
          ? Math.min(99, Math.round((item.foldersIndexed / totalWork) * 100))
          : 0

    return (
        <div className="flex flex-col gap-2 px-4 py-3.5">
            <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-3.5 min-w-0">
                    <IconTile icon={ArrowsRotateIcon} tone="violet" size="md" />
                    <div className="min-w-0">
                        <div className="flex items-center gap-2 min-w-0">
                            <span className="text-sm font-semibold truncate">
                                Lập chỉ mục · {item.mountPoint}
                            </span>
                            <Chip
                                size="sm"
                                variant="flat"
                                color={
                                    isDone
                                        ? 'success'
                                        : isPaused
                                          ? 'warning'
                                          : isRunning
                                            ? 'primary'
                                            : 'default'
                                }
                                className="shrink-0 h-5"
                            >
                                {isDone
                                    ? 'Đã lập chỉ mục xong'
                                    : isPaused
                                      ? 'Tạm dừng lập chỉ mục'
                                      : isRunning
                                        ? 'Đang lập chỉ mục'
                                        : 'Chờ lập chỉ mục'}
                            </Chip>
                            {(item.errorsCount ?? 0) > 0 && (
                                <Chip
                                    size="sm"
                                    variant="flat"
                                    color="danger"
                                    className="shrink-0 h-5"
                                >
                                    {item.errorsCount} thư mục lỗi
                                </Chip>
                            )}
                        </div>
                        <div className="text-xs text-default-500 font-mono truncate mt-0.5">
                            {item.source}
                        </div>
                    </div>
                </div>

                <div className="text-right text-xs tabular-nums shrink-0">
                    <div className="font-semibold text-foreground">
                        Đã lập chỉ mục: {item.filesIndexed.toLocaleString('vi-VN')} tệp ·{' '}
                        {item.foldersIndexed.toLocaleString('vi-VN')} thư mục
                    </div>
                    <div className="text-default-500">
                        {isDone
                            ? `Tổng cộng ${item.itemsIndexed.toLocaleString('vi-VN')} mục`
                            : `Còn ${item.foldersPending.toLocaleString('vi-VN')} thư mục đang chờ`}
                    </div>
                </div>
            </div>
            {(isRunning || isPaused) && (
                <ToneProgress
                    value={pct / 100}
                    tone={isPaused ? 'violet' : 'blue'}
                    label={`Lập chỉ mục ${item.mountPoint}`}
                />
            )}
            {item.failedFolders && item.failedFolders.length > 0 && (
                <details className="rounded-lg border border-danger/25 bg-danger/5 px-3 py-2 text-xs">
                    <summary className="cursor-pointer font-medium text-danger select-none">
                        Xem {item.failedFolders.length} thư mục bị lỗi khi lập chỉ mục
                        {(item.errorsCount ?? 0) > item.failedFolders.length
                            ? ` (tổng ${item.errorsCount} lỗi)`
                            : ''}
                    </summary>
                    <ul className="mt-2 flex flex-col gap-1.5 max-h-48 overflow-y-auto font-mono text-[11px]">
                        {item.failedFolders.map((err, idx) => (
                            <li
                                key={`${err.path}-${idx}`}
                                className="flex flex-col border-t border-danger/15 pt-1 first:border-t-0 first:pt-0"
                            >
                                <span className="text-foreground break-all">{err.path}</span>
                                <span className="text-danger/90 break-all">{err.reason}</span>
                            </li>
                        ))}
                    </ul>
                </details>
            )}
        </div>
    )
}

export function LogsView({ logs, search }: { logs: Mounts.CloudFilesLogEntry[]; search: string }) {
    const q = search.trim().toLowerCase()
    const shown = logs.filter(
        (entry) => !q || `${entry.time} ${entry.level} ${entry.message}`.toLowerCase().includes(q)
    )

    return (
        <section className="flex flex-col gap-3">
            <div className="flex items-center justify-between gap-2">
                <h2 className="text-[13px] font-semibold text-default-500">
                    Lỗi &amp; cảnh báo từ Z-Cloud ({shown.length})
                </h2>
                {shown[0]?.file && (
                    <Button
                        size="sm"
                        variant="flat"
                        className="h-7 px-2.5 text-xs"
                        startContent={<FolderIcon className="size-3.5" />}
                        onPress={() => revealPath(shown[0].file)}
                    >
                        Mở tệp nhật ký
                    </Button>
                )}
            </div>
            {shown.length === 0 ? (
                <Panel className="flex items-center gap-3 px-4 py-6 text-small text-default-500">
                    <ArrowsRotateIcon className="size-4 shrink-0 text-default-400" />
                    <span>Chưa ghi nhận lỗi hoặc cảnh báo nào từ Z-Cloud.</span>
                </Panel>
            ) : (
                <Panel>
                    <ul className="flex flex-col divide-y divide-divider">
                        {shown.map((entry, idx) => (
                            <li
                                key={`${entry.time}-${idx}`}
                                className="flex items-start gap-2.5 px-4 py-2 text-xs"
                            >
                                <Chip
                                    size="sm"
                                    variant="flat"
                                    color={
                                        entry.level === 'ERROR'
                                            ? 'danger'
                                            : entry.level === 'WARNING'
                                              ? 'warning'
                                              : 'default'
                                    }
                                    className="shrink-0 h-5 text-[11px]"
                                >
                                    {entry.level}
                                </Chip>
                                <span className="text-default-400 tabular-nums shrink-0 font-mono">
                                    {entry.time}
                                </span>
                                <span className="font-mono text-foreground break-all">
                                    {entry.message}
                                </span>
                            </li>
                        ))}
                    </ul>
                </Panel>
            )}
        </section>
    )
}
