import { Button, Chip, cn, Tab, Tabs } from '@heroui/react'
import { t } from '@lingui/core/macro'
import {
    ArrowsRotate as ArrowsRotateIcon,
    Clock as ClockIcon,
    CloudArrowUp as CloudArrowUpIcon,
    DownloadBracket as DownloadBracketIcon,
    ExclamationTriangle as ExclamationTriangleIcon,
    Folder as FolderIcon,
    XmarkCircle as XmarkCircleIcon,
} from '@zappicon/react'
import { useMemo, useState } from 'react'
import type { Mounts, Transfers } from '../../../lib/core/types'
import { formatBytes, formatDate, timeAgo, useNow } from '../../../lib/format'
import {
    clearRecentMountTransfers,
    type OfflinePin,
    unpinOffline,
    useCloudFilesLogs,
    useCloudFilesTransfers,
    useMounts,
    useOfflinePins,
} from '../../../lib/mounts'
import { revealPath } from '../../../lib/shell'
import {
    stopTransfer,
    useActiveTransfers,
    useEndedTransfers,
    useLiveNumbers,
} from '../../../lib/transfers'
import { isVerifying } from '../../../lib/transfers/rows'
import { Panel, SURFACE } from '../../components/look/Panel'
import { StatusDot } from '../../components/look/Status'
import { ToneProgress } from '../../components/look/ToneProgress'
import { toastSuccess, toastWarning } from '../../components/toast'

type TaskFilter =
    | 'all'
    | 'upload'
    | 'download'
    | 'delete'
    | 'offline'
    | 'issues'
    | 'recent'
    | 'logs'

function baseName(path: string): string {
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

function formatSpeed(speed?: number | null): string {
    if (!speed || speed <= 0) return ''
    return `${formatBytes(speed)}/s`
}

function formatDuration(totalSeconds: number): string {
    const s = Math.max(0, Math.floor(totalSeconds))
    if (s < 60) return `${s}s`
    const m = Math.floor(s / 60)
    const remS = s % 60
    if (m < 60) return `${m}p ${remS}s`
    const h = Math.floor(m / 60)
    const remM = m % 60
    return `${h}g ${remM}p`
}

function toMs(value?: string | number | null): number | null {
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
    return `${prefix}${filesPart} file (${bytesPart})${pct != null ? ` · ${pct}%` : ''}`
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

function operationLabel(op: string): string {
    switch (op) {
        case 'bisync':
            return 'Đồng bộ 2 chiều'
        case 'sync':
            return 'Đồng bộ'
        case 'copy':
            return 'Sao chép'
        case 'move':
            return 'Di chuyển'
        case 'download':
            return 'Tải xuống'
        case 'delete':
        case 'deletefile':
            return 'Đã xóa / Thùng rác'
        case 'purge':
        case 'deleteFolder':
            return 'Xóa thư mục'
        default:
            return op
    }
}

export default function TaskManager({
    search,
    hasCloudFiles,
    onOpenHistory,
    compact = false,
}: {
    search: string
    hasCloudFiles: boolean
    onOpenHistory: (id: string) => void
    compact?: boolean
}) {
    const [filter, setFilter] = useState<TaskFilter>('all')
    const [stoppingId, setStoppingId] = useState<string | null>(null)
    const [unpinningPath, setUnpinningPath] = useState<string | null>(null)
    const [clearingRecent, setClearingRecent] = useState(false)
    const [clearedEndedBefore, setClearedEndedBefore] = useState<string>(() => {
        try {
            return localStorage.getItem('studio.taskManager.clearedEndedBefore') ?? ''
        } catch {
            return ''
        }
    })
    const now = useNow()
    const pinNow = useNow(5_000)

    const { transfers: cf, query: cfQuery } = useCloudFilesTransfers(hasCloudFiles)
    const { logs: rcloneLogs } = useCloudFilesLogs(hasCloudFiles || filter === 'logs', 100)
    const { pins: offlinePins, query: offlineQuery } = useOfflinePins(true)
    const { mounts } = useMounts()
    const pausedMounts = useMemo(
        () =>
            new Set(
                mounts
                    .filter((mount) => mount.paused)
                    .map((mount) => mount.mountPoint.trim().toLowerCase())
            ),
        [mounts]
    )
    const isPinPaused = (pin: OfflinePin) => pausedMounts.has(pin.mountPoint.trim().toLowerCase())
    const { transfers: activeRclone } = useActiveTransfers()
    const live = useLiveNumbers()
    const ended = useEndedTransfers({ state: '', search: search.trim() })

    const q = search.trim().toLowerCase()

    const matchesQuery = (text: string) => !q || text.toLowerCase().includes(q)

    const filteredOfflinePins = useMemo(() => {
        return offlinePins.filter((pin) =>
            matchesQuery(`${pin.name} ${pin.path} ${pin.source} ${pin.mountPoint}`)
        )
    }, [offlinePins, q])

    const offlineDownloadingPins = useMemo(() => {
        return filteredOfflinePins.filter((pin) => pin.state === 'downloading')
    }, [filteredOfflinePins])

    const filteredCfActive = useMemo(() => {
        return cf.active.filter((item) => {
            if (item.path.startsWith('[Đang ')) return false
            if (
                !matchesQuery(
                    `${item.path} ${item.mountPoint} ${item.source} ${item.problem ?? ''}`
                )
            ) {
                return false
            }
            if (filter === 'upload') return item.kind === 'Upload' && item.state !== 'Waiting'
            if (filter === 'download') return item.kind === 'Download'
            if (filter === 'delete') return item.kind === 'Delete'
            if (filter === 'issues') return item.state === 'Waiting' || item.state === 'Failed'
            if (filter === 'recent') return false
            return true
        })
    }, [cf.active, filter, q])

    const isDeleteOp = (op: string) =>
        op === 'delete' || op === 'deletefile' || op === 'purge' || op === 'deleteFolder'

    const filteredRcloneActive = useMemo(() => {
        if (filter === 'recent' || filter === 'issues') return []
        return activeRclone.filter((t) => {
            if (filter === 'download' && t.operation !== 'download') return false
            if (filter === 'delete' && !isDeleteOp(t.operation)) return false
            if (filter === 'upload' && (t.operation === 'download' || isDeleteOp(t.operation))) {
                return false
            }
            const files = live[t.id]?.transferring ?? []
            const hay = [
                t.operation,
                ...t.sources,
                t.destination,
                ...files.map((f) => f.name),
            ].join(' ')
            return matchesQuery(hay)
        })
    }, [activeRclone, filter, live, q])

    const filteredCfRecent = useMemo(() => {
        if (filter === 'logs' || filter === 'offline') return []
        return cf.recent.filter((item) => {
            if (item.path.startsWith('[Đang ')) return false
            if (
                !matchesQuery(
                    `${item.path} ${item.mountPoint} ${item.source} ${item.problem ?? ''}`
                )
            ) {
                return false
            }
            if (filter === 'upload') return item.kind === 'Upload'
            if (filter === 'download') return item.kind === 'Download'
            if (filter === 'delete') return item.kind === 'Delete'
            if (filter === 'issues') return item.state === 'Failed' || item.state === 'Waiting'
            return true
        })
    }, [cf.recent, filter, q])

    const filteredRcloneEnded = useMemo(() => {
        if (filter === 'logs' || filter === 'offline') return []
        const clearedMs = clearedEndedBefore ? toMs(clearedEndedBefore) : null
        return ended.items.slice(0, 15).filter((t) => {
            if (clearedMs != null) {
                const endMs = toMs(t.endedAt || t.startedAt)
                if (endMs != null && endMs <= clearedMs) return false
            }
            if (filter === 'download') return t.operation === 'download'
            if (filter === 'delete') return isDeleteOp(t.operation)
            if (filter === 'upload') return t.operation !== 'download' && !isDeleteOp(t.operation)
            if (filter === 'issues') return t.state === 'failed'
            return true
        })
    }, [ended.items, filter, clearedEndedBefore])

    const filteredLogs = useMemo(() => {
        return rcloneLogs.filter((entry) =>
            matchesQuery(`${entry.time} ${entry.level} ${entry.message}`)
        )
    }, [rcloneLogs, q])

    const logErrorCount = useMemo(
        () => rcloneLogs.filter((e) => e.level === 'ERROR').length,
        [rcloneLogs]
    )

    // Summary counters
    const isRunningState = (state: string) => state === 'Active' || state === 'Running'
    const uploadCount =
        cf.active.filter((i) => i.kind === 'Upload' && isRunningState(i.state)).length +
        activeRclone.filter((t) => t.operation !== 'download' && !isDeleteOp(t.operation)).length
    const downloadCount =
        cf.active.filter((i) => i.kind === 'Download' && isRunningState(i.state)).length +
        activeRclone.filter((t) => t.operation === 'download').length +
        offlinePins.filter((p) => p.state === 'downloading').length
    const issueCount =
        cf.active.filter((i) => i.state === 'Waiting' || i.state === 'Failed').length +
        cf.recent.filter((i) => i.state === 'Failed').length

    const uploadSpeed = cf.active
        .filter((i) => i.kind === 'Upload' && i.speed)
        .reduce((sum, i) => sum + (i.speed ?? 0), 0)
    const downloadSpeed = cf.active
        .filter((i) => i.kind === 'Download' && i.speed)
        .reduce((sum, i) => sum + (i.speed ?? 0), 0)

    const showOfflineDownloads = filter === 'download' && offlineDownloadingPins.length > 0
    const activeCount =
        filteredCfActive.length +
        filteredRcloneActive.length +
        (showOfflineDownloads ? offlineDownloadingPins.length : 0)
    const hasActive = activeCount > 0
    const hasRecent = filteredCfRecent.length > 0 || filteredRcloneEnded.length > 0

    const handleStopRclone = async (id: string) => {
        setStoppingId(id)
        try {
            await stopTransfer(id)
            toastSuccess('Đã dừng tác vụ')
        } finally {
            setStoppingId(null)
        }
    }

    const handleUnpinOffline = async (pin: OfflinePin) => {
        setUnpinningPath(pin.path)
        try {
            const res = await unpinOffline(pin.path)
            await offlineQuery.refetch()
            toastSuccess(`Đã chuyển Chỉ Online: ${res.name} (giải phóng ${formatBytes(res.bytes)})`)
        } catch (err) {
            toastWarning(err instanceof Error ? err.message : 'Không thể giải phóng Cache')
        } finally {
            setUnpinningPath(null)
        }
    }

    const offlineDownloadingCount = offlinePins.filter((p) => p.state === 'downloading').length

    return (
        <div className={cn('flex flex-col', compact ? 'gap-3' : 'gap-5')}>
            {/* Compact live counters + filter tabs */}
            <div className="flex flex-wrap items-center justify-between gap-2.5">
                <div className="flex flex-wrap items-center gap-2.5">
                    <Panel className="flex items-center gap-2.5 px-3.5 py-2">
                        <CloudArrowUpIcon className="size-4 text-success shrink-0" />
                        <div className="text-xs">
                            <span className="text-default-500">Tải lên: </span>
                            <span className="font-semibold tabular-nums">{uploadCount}</span>
                            {uploadSpeed > 0 ? (
                                <span className="text-success tabular-nums ml-1.5">
                                    · {formatSpeed(uploadSpeed)}
                                </span>
                            ) : null}
                        </div>
                    </Panel>
                    <Panel className="flex items-center gap-2.5 px-3.5 py-2">
                        <DownloadBracketIcon className="size-4 text-primary shrink-0" />
                        <div className="text-xs">
                            <span className="text-default-500">Tải xuống: </span>
                            <span className="font-semibold tabular-nums">{downloadCount}</span>
                            {downloadSpeed > 0 ? (
                                <span className="text-primary tabular-nums ml-1.5">
                                    · {formatSpeed(downloadSpeed)}
                                </span>
                            ) : null}
                        </div>
                    </Panel>
                    <Panel className="flex items-center gap-2.5 px-3.5 py-2">
                        <StatusDot
                            kind={
                                offlineDownloadingCount > 0
                                    ? 'active'
                                    : offlinePins.length > 0
                                      ? 'success'
                                      : 'idle'
                            }
                        />
                        <div className="text-xs">
                            <span className="text-default-500">Giữ Offline: </span>
                            <span className="font-semibold tabular-nums">{offlinePins.length}</span>
                        </div>
                    </Panel>
                    <Panel className="flex items-center gap-2.5 px-3.5 py-2">
                        <StatusDot kind={issueCount > 0 ? 'warning' : 'idle'} />
                        <div className="text-xs">
                            <span className="text-default-500">Chờ / Lỗi: </span>
                            <span className="font-semibold tabular-nums">{issueCount}</span>
                        </div>
                    </Panel>
                </div>

                <Tabs
                    size="sm"
                    selectedKey={filter}
                    onSelectionChange={(k) => setFilter(k as TaskFilter)}
                    aria-label="Lọc tác vụ"
                >
                    <Tab key="all" title="Tất cả" />
                    <Tab key="upload" title="Tải lên" />
                    <Tab key="download" title="Tải xuống" />
                    <Tab key="delete" title="Xóa / Thùng rác" />
                    <Tab
                        key="offline"
                        title={
                            offlinePins.length > 0
                                ? `Giữ Offline (${offlinePins.length})`
                                : 'Giữ Offline'
                        }
                    />
                    <Tab key="issues" title="Chờ / Lỗi" />
                    <Tab key="recent" title="Gần đây" />
                    <Tab
                        key="logs"
                        title={
                            logErrorCount > 0
                                ? `Nhật ký Z-Cloud (${logErrorCount})`
                                : 'Nhật ký Z-Cloud'
                        }
                    />
                </Tabs>
            </div>

            {/* Pinned Offline files & folders (WinFsp Smart Offline) */}
            {filter === 'offline' && (
                <section className="flex flex-col gap-2.5">
                    <div className="flex items-center justify-between gap-2">
                        <h2 className="text-[13px] font-semibold text-default-500">
                            File &amp; thư mục đang giữ Offline ({filteredOfflinePins.length})
                        </h2>
                        <Button
                            size="sm"
                            variant="flat"
                            className="h-7 px-2.5 text-xs"
                            startContent={<ArrowsRotateIcon className="size-3.5" />}
                            onPress={() => offlineQuery.refetch()}
                        >
                            Làm mới
                        </Button>
                    </div>
                    {filteredOfflinePins.length === 0 ? (
                        <Panel className="flex items-center gap-3 px-4 py-6 text-small text-default-500">
                            <FolderIcon className="size-4 shrink-0 text-default-400" />
                            <span>
                                Chưa có file/thư mục nào được ghim Offline. Chuột phải vào file hoặc
                                thư mục trên ổ WinFsp → Z-Cloud → Giữ Offline (Tải vào Cache).
                            </span>
                        </Panel>
                    ) : (
                        <div className={cn(SURFACE, 'flex flex-col divide-y divide-divider')}>
                            {filteredOfflinePins.map((pin) => {
                                const isDownloading = pin.state === 'downloading'
                                const paused = isDownloading && isPinPaused(pin)
                                const activity =
                                    isDownloading && !paused
                                        ? offlinePinActivity(pin, pinNow)
                                        : null
                                return (
                                    <div
                                        key={pin.path}
                                        className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-xs"
                                    >
                                        <div className="flex flex-col gap-1 min-w-0 flex-1">
                                            <div className="flex items-center gap-2 min-w-0">
                                                <Chip
                                                    size="sm"
                                                    variant="flat"
                                                    color={
                                                        !isDownloading
                                                            ? 'success'
                                                            : paused || activity?.stalled
                                                              ? 'warning'
                                                              : 'primary'
                                                    }
                                                    className="shrink-0 h-5 text-[11px]"
                                                >
                                                    {!isDownloading
                                                        ? 'Đã giữ Offline'
                                                        : paused
                                                          ? 'Tạm dừng'
                                                          : activity?.stalled
                                                            ? 'Chưa có cập nhật'
                                                            : 'Đang tải vào Cache...'}
                                                </Chip>
                                                <span className="font-semibold text-foreground truncate">
                                                    {pin.name || baseName(pin.path)}
                                                </span>
                                                {offlinePinProgressText(pin) && (
                                                    <span className="text-default-500 tabular-nums shrink-0">
                                                        · {offlinePinProgressText(pin)}
                                                    </span>
                                                )}
                                                {paused ? (
                                                    <span className="shrink-0 text-warning">
                                                        · Tạm dừng theo ổ đĩa
                                                    </span>
                                                ) : isDownloading && activity?.label ? (
                                                    <span
                                                        className={cn(
                                                            'shrink-0',
                                                            activity.stalled && 'text-warning'
                                                        )}
                                                    >
                                                        · {activity.label}
                                                    </span>
                                                ) : null}
                                            </div>
                                            <div className="flex flex-wrap items-center gap-2 text-[11px] text-default-500">
                                                <span className="font-mono truncate">
                                                    {pin.path}
                                                </span>
                                                {pin.source && (
                                                    <span className="shrink-0">· {pin.source}</span>
                                                )}
                                                {pin.pinnedAt && (
                                                    <span className="shrink-0">
                                                        · Ghim {timeAgo(pin.pinnedAt, now)}
                                                    </span>
                                                )}
                                            </div>
                                        </div>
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
                                                isLoading={unpinningPath === pin.path}
                                                onPress={() => handleUnpinOffline(pin)}
                                            >
                                                Giải phóng (Chỉ Online)
                                            </Button>
                                        </div>
                                    </div>
                                )
                            })}
                        </div>
                    )}
                </section>
            )}

            {/* Rclone error / notice log view */}
            {filter === 'logs' && (
                <section className="flex flex-col gap-2.5">
                    <div className="flex items-center justify-between gap-2">
                        <h2 className="text-[13px] font-semibold text-default-500">
                            Lỗi &amp; cảnh báo từ Z-Cloud ({filteredLogs.length})
                        </h2>
                        {filteredLogs[0]?.file && (
                            <Button
                                size="sm"
                                variant="flat"
                                className="h-7 px-2.5 text-xs"
                                startContent={<FolderIcon className="size-3.5" />}
                                onPress={() => revealPath(filteredLogs[0].file)}
                            >
                                Mở tệp nhật ký
                            </Button>
                        )}
                    </div>
                    {filteredLogs.length === 0 ? (
                        <Panel className="flex items-center gap-3 px-4 py-6 text-small text-default-500">
                            <ArrowsRotateIcon className="size-4 shrink-0 text-default-400" />
                            <span>Chưa ghi nhận lỗi hoặc cảnh báo nào từ Z-Cloud.</span>
                        </Panel>
                    ) : (
                        <div className={cn(SURFACE, 'flex flex-col divide-y divide-divider')}>
                            {filteredLogs.map((entry, idx) => (
                                <div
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
                                </div>
                            ))}
                        </div>
                    )}
                </section>
            )}

            {/* Dedicated Pre-index status card (kept separate from downloads) */}
            {filter !== 'logs' && filter !== 'offline' && cf.preindex && cf.preindex.length > 0 && (
                <section className="flex flex-col gap-2">
                    <h2 className="text-[13px] font-semibold text-default-500">
                        Lập chỉ mục ổ đĩa ({cf.preindex.length})
                    </h2>
                    <div className={cn(SURFACE, 'flex flex-col divide-y divide-divider')}>
                        {cf.preindex.map((pi) => {
                            const isRunning = pi.state === 'running'
                            const isPaused = pi.state === 'paused'
                            const isDone = pi.state === 'done'
                            const totalWork = pi.foldersIndexed + pi.foldersPending
                            const pct = isDone
                                ? 100
                                : totalWork > 0
                                  ? Math.min(99, Math.round((pi.foldersIndexed / totalWork) * 100))
                                  : 0
                            return (
                                <div key={pi.mountId} className="flex flex-col gap-2 px-4 py-3">
                                    <div className="flex flex-wrap items-center justify-between gap-3">
                                        <div className="flex items-center gap-2.5 min-w-0">
                                            <StatusDot
                                                kind={
                                                    isDone
                                                        ? 'success'
                                                        : isPaused
                                                          ? 'warning'
                                                          : isRunning
                                                            ? 'active'
                                                            : 'idle'
                                                }
                                            />
                                            <div className="min-w-0">
                                                <div className="flex items-center gap-2">
                                                    <span className="text-small font-medium truncate">
                                                        {pi.mountPoint}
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
                                                    >
                                                        {isDone
                                                            ? 'Đã lập chỉ mục xong'
                                                            : isPaused
                                                              ? 'Tạm dừng lập chỉ mục'
                                                              : isRunning
                                                                ? 'Đang lập chỉ mục'
                                                                : 'Chờ lập chỉ mục'}
                                                    </Chip>
                                                    {(pi.errorsCount ?? 0) > 0 && (
                                                        <Chip
                                                            size="sm"
                                                            variant="flat"
                                                            color="danger"
                                                        >
                                                            {pi.errorsCount} thư mục lỗi
                                                        </Chip>
                                                    )}
                                                </div>
                                                <div className="text-xs text-default-500 font-mono truncate mt-0.5">
                                                    {pi.source}
                                                </div>
                                            </div>
                                        </div>

                                        <div className="text-right text-xs tabular-nums shrink-0">
                                            <div className="font-semibold text-foreground">
                                                Đã lập chỉ mục: {pi.filesIndexed.toLocaleString()}{' '}
                                                tệp · {pi.foldersIndexed.toLocaleString()} thư mục
                                            </div>
                                            <div className="text-default-500">
                                                {isDone
                                                    ? `Tổng cộng ${pi.itemsIndexed.toLocaleString()} mục`
                                                    : `Còn ${pi.foldersPending.toLocaleString()} thư mục đang chờ`}
                                            </div>
                                        </div>
                                    </div>
                                    {(isRunning || isPaused) && (
                                        <ToneProgress
                                            value={pct / 100}
                                            tone={isPaused ? 'violet' : 'blue'}
                                            label={`Lập chỉ mục ${pi.mountPoint}`}
                                        />
                                    )}
                                    {pi.failedFolders && pi.failedFolders.length > 0 && (
                                        <details className="rounded-lg border border-danger/25 bg-danger/5 px-3 py-2 text-xs">
                                            <summary className="cursor-pointer font-medium text-danger select-none">
                                                Xem {pi.failedFolders.length} thư mục bị lỗi khi lập
                                                chỉ mục
                                                {(pi.errorsCount ?? 0) > pi.failedFolders.length
                                                    ? ` (tổng ${pi.errorsCount} lỗi)`
                                                    : ''}
                                            </summary>
                                            <ul className="mt-2 flex flex-col gap-1.5 max-h-48 overflow-y-auto font-mono text-[11px]">
                                                {pi.failedFolders.map((err, idx) => (
                                                    <li
                                                        key={`${err.path}-${idx}`}
                                                        className="flex flex-col border-t border-danger/15 pt-1 first:border-t-0 first:pt-0"
                                                    >
                                                        <span className="text-foreground break-all">
                                                            {err.path}
                                                        </span>
                                                        <span className="text-danger/90 break-all">
                                                            {err.reason}
                                                        </span>
                                                    </li>
                                                ))}
                                            </ul>
                                        </details>
                                    )}
                                </div>
                            )
                        })}
                    </div>
                </section>
            )}

            {/* Active transfers */}
            {filter !== 'recent' && filter !== 'logs' && filter !== 'offline' && (
                <section className="flex flex-col gap-2.5">
                    <h2 className="text-[13px] font-semibold text-default-500">
                        Đang chạy ({activeCount})
                    </h2>

                    {hasActive ? (
                        <div className={cn(SURFACE, 'flex flex-col divide-y divide-divider')}>
                            {showOfflineDownloads &&
                                offlineDownloadingPins.map((pin) => {
                                    const paused = isPinPaused(pin)
                                    const activity = paused ? null : offlinePinActivity(pin, pinNow)
                                    return (
                                        <div
                                            key={`offline-dl-${pin.path}`}
                                            className="flex items-center justify-between gap-3 px-4 py-2.5 text-xs"
                                        >
                                            <div className="flex items-center gap-3 min-w-0">
                                                <StatusDot
                                                    kind={
                                                        paused || activity?.stalled
                                                            ? 'warning'
                                                            : 'active'
                                                    }
                                                />
                                                <div className="min-w-0">
                                                    <div className="flex flex-wrap items-center gap-2 min-w-0">
                                                        <Chip
                                                            size="sm"
                                                            variant="flat"
                                                            color={
                                                                paused || activity?.stalled
                                                                    ? 'warning'
                                                                    : 'primary'
                                                            }
                                                            className="shrink-0 h-5 text-[11px]"
                                                        >
                                                            {paused
                                                                ? 'Tạm dừng'
                                                                : activity?.stalled
                                                                  ? 'Chưa có cập nhật'
                                                                  : 'Đang tải vào Cache...'}
                                                        </Chip>
                                                        <span className="font-semibold text-foreground truncate">
                                                            {pin.name || baseName(pin.path)}
                                                        </span>
                                                        <span className="text-default-500 tabular-nums shrink-0">
                                                            · {offlinePinProgressText(pin)}
                                                        </span>
                                                        {paused ? (
                                                            <span className="shrink-0 text-warning">
                                                                · Tạm dừng theo ổ đĩa
                                                            </span>
                                                        ) : activity?.label ? (
                                                            <span
                                                                className={cn(
                                                                    'shrink-0',
                                                                    activity.stalled
                                                                        ? 'text-warning'
                                                                        : 'text-default-500'
                                                                )}
                                                            >
                                                                · {activity.label}
                                                            </span>
                                                        ) : null}
                                                    </div>
                                                    <div className="text-xs text-default-500 font-mono truncate mt-0.5">
                                                        {pin.path}
                                                    </div>
                                                </div>
                                            </div>
                                        </div>
                                    )
                                })}
                            {filteredCfActive.map((item) => (
                                <CloudFilesTaskRow
                                    key={`active-${item.mountId}-${item.kind}-${item.path}-${item.id}`}
                                    item={item}
                                    now={now}
                                />
                            ))}
                            {filteredRcloneActive.map((t) => (
                                <RcloneActiveRow
                                    key={t.id}
                                    transfer={t}
                                    progress={live[t.id]}
                                    stopping={stoppingId === t.id}
                                    now={now}
                                    onStop={() => handleStopRclone(t.id)}
                                    onOpen={() => onOpenHistory(t.id)}
                                />
                            ))}
                        </div>
                    ) : (
                        <Panel className="flex items-center gap-3 px-4 py-6 text-small text-default-500">
                            <ArrowsRotateIcon className="size-4 shrink-0 text-default-400" />
                            <span>
                                {hasCloudFiles
                                    ? 'Hiện không có tệp nào đang tải lên hoặc tải xuống.'
                                    : 'Chưa có tác vụ đồng bộ nào đang chạy.'}
                            </span>
                        </Panel>
                    )}
                </section>
            )}

            {/* Recent completed / failed transfers */}
            {filter !== 'logs' && filter !== 'offline' && hasRecent && (
                <section className="flex flex-col gap-2.5">
                    <div className="flex items-center justify-between gap-2">
                        <h2 className="text-[13px] font-semibold text-default-500">
                            Gần đây ({filteredCfRecent.length + filteredRcloneEnded.length})
                        </h2>
                        <Button
                            size="sm"
                            variant="flat"
                            className="h-6 px-2.5 text-[11px]"
                            isLoading={clearingRecent}
                            onPress={async () => {
                                setClearingRecent(true)
                                try {
                                    await clearRecentMountTransfers()
                                    const nowIso = new Date().toISOString()
                                    try {
                                        localStorage.setItem(
                                            'studio.taskManager.clearedEndedBefore',
                                            nowIso
                                        )
                                    } catch {
                                        // ignore storage quota errors
                                    }
                                    setClearedEndedBefore(nowIso)
                                    await cfQuery.refetch()
                                    toastSuccess('Đã dọn danh sách gần đây')
                                } catch (e) {
                                    toastWarning(String(e))
                                } finally {
                                    setClearingRecent(false)
                                }
                            }}
                        >
                            Dọn lịch sử
                        </Button>
                    </div>
                    <div className={cn(SURFACE, 'flex flex-col divide-y divide-divider')}>
                        {filteredCfRecent.map((item, idx) => (
                            <CloudFilesTaskRow
                                key={`recent-${item.mountId}-${item.kind}-${item.path}-${item.time}-${idx}`}
                                item={item}
                                now={now}
                            />
                        ))}
                        {filteredRcloneEnded.map((t) => {
                            const startClock = formatClockTime(t.startedAt)
                            const endClock = formatClockTime(t.endedAt)
                            const startMs = toMs(t.startedAt)
                            const endMs = toMs(t.endedAt)
                            const dur =
                                startMs != null && endMs != null && endMs >= startMs
                                    ? formatDuration((endMs - startMs) / 1000)
                                    : ''
                            return (
                                <div
                                    key={t.id}
                                    className="flex items-center justify-between gap-3 px-4 py-2.5"
                                >
                                    <div className="flex items-center gap-3 min-w-0">
                                        <StatusDot
                                            kind={
                                                t.state === 'failed'
                                                    ? 'danger'
                                                    : t.state === 'stopped'
                                                      ? 'warning'
                                                      : 'success'
                                            }
                                        />
                                        <div className="min-w-0">
                                            <div className="flex items-center gap-2 text-small font-medium truncate">
                                                <Chip size="sm" variant="flat">
                                                    {operationLabel(t.operation)}
                                                </Chip>
                                                <span className="truncate font-mono text-xs">
                                                    {t.sources.join(', ')} → {t.destination}
                                                </span>
                                            </div>
                                            <div className="text-xs text-default-500 mt-0.5 tabular-nums">
                                                {startClock && endClock
                                                    ? `${startClock} → ${endClock}${dur ? ` (${dur})` : ''}`
                                                    : t.endedAt
                                                      ? formatDate(t.endedAt)
                                                      : ''}
                                                {t.stats?.bytes
                                                    ? ` · ${formatBytes(t.stats.bytes)}`
                                                    : ''}
                                                {t.error ? ` · ${t.error}` : ''}
                                            </div>
                                        </div>
                                    </div>
                                    <Button
                                        size="sm"
                                        variant="flat"
                                        onPress={() => onOpenHistory(t.id)}
                                    >
                                        Chi tiết
                                    </Button>
                                </div>
                            )
                        })}
                    </div>
                </section>
            )}
        </div>
    )
}

function CloudFilesTaskRow({ item, now }: { item: Mounts.CloudFilesTransfer; now: number }) {
    const isScan = item.path.startsWith('[Đang quét thư mục] ')
    const displayPath = isScan ? item.path.slice('[Đang quét thư mục] '.length) : item.path
    const isDelete = item.kind === 'Delete'
    const isUpload = item.kind === 'Upload'
    const isWaiting = item.state === 'Waiting'
    const isFailed = item.state === 'Failed'
    const isActive = item.state === 'Active' || item.state === 'Running'
    const pct = isScan || isDelete ? null : progressPct(item.bytes, item.size)
    const speed = isScan || isDelete ? '' : formatSpeed(item.speed)
    const clock = formatClockTime(item.time)
    const elapsed = isActive ? formatElapsed(item.time, now) : ''
    const eta = isActive && !isScan && !isDelete ? formatEta(item.bytes, item.size, item.speed) : ''
    const ago = !isActive && item.time ? timeAgo(item.time, now) : ''

    return (
        <div className="flex flex-col gap-1.5 px-4 py-2.5">
            <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                    {isScan && isActive ? (
                        <ArrowsRotateIcon className="size-4 text-secondary shrink-0" />
                    ) : isFailed ? (
                        <ExclamationTriangleIcon className="size-4 text-danger shrink-0" />
                    ) : isDelete ? (
                        <XmarkCircleIcon
                            className={`size-4 shrink-0 ${isActive ? 'text-warning' : 'text-success'}`}
                        />
                    ) : isScan ? (
                        <ArrowsRotateIcon className="size-4 text-success shrink-0" />
                    ) : isWaiting ? (
                        <ClockIcon className="size-4 text-warning shrink-0" />
                    ) : isUpload ? (
                        <CloudArrowUpIcon className="size-4 text-success shrink-0" />
                    ) : (
                        <DownloadBracketIcon className="size-4 text-primary shrink-0" />
                    )}
                    <div className="min-w-0">
                        <div className="flex items-center gap-2 min-w-0">
                            <span className="text-small font-medium truncate">
                                {isScan
                                    ? baseName(displayPath) || displayPath
                                    : baseName(displayPath)}
                            </span>
                            <Chip
                                size="sm"
                                variant="flat"
                                color={
                                    isFailed
                                        ? 'danger'
                                        : isDelete
                                          ? isActive
                                              ? 'warning'
                                              : 'success'
                                          : isScan
                                            ? isActive
                                                ? 'secondary'
                                                : 'success'
                                            : isWaiting
                                              ? 'warning'
                                              : isUpload
                                                ? 'success'
                                                : 'primary'
                                }
                            >
                                {isFailed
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
                                            : 'Tải xuống'}
                            </Chip>
                            {clock ? (
                                <span className="inline-flex items-center gap-1 text-[11px] text-default-400 tabular-nums shrink-0">
                                    <ClockIcon className="size-3" />
                                    {isActive
                                        ? `${clock}${elapsed ? ` · ${elapsed}` : ''}${eta ? ` · còn ~${eta}` : ''}`
                                        : `${clock}${ago ? ` (${ago})` : ''}`}
                                </span>
                            ) : null}
                        </div>
                        <div className="text-xs text-default-500 font-mono truncate mt-0.5">
                            {item.mountPoint} · {displayPath}
                        </div>
                        {item.problem ? (
                            <div className="text-xs text-danger mt-0.5 line-clamp-2">
                                {item.problem}
                            </div>
                        ) : null}
                    </div>
                </div>

                <div className="flex items-center gap-2.5 shrink-0">
                    <div className="text-right text-xs tabular-nums">
                        {isScan ? (
                            <>
                                <div className="font-medium">
                                    {isActive
                                        ? 'Đang quét...'
                                        : isFailed
                                          ? 'Thất bại'
                                          : `${item.size.toLocaleString()} mục`}
                                </div>
                                <div className="text-default-500">
                                    {!isActive && !isFailed && item.bytes != null && item.bytes > 0
                                        ? `+${item.bytes.toLocaleString()} placeholder mới`
                                        : isActive
                                          ? 'Đang lấy danh sách từ Cloud'
                                          : ''}
                                </div>
                            </>
                        ) : (
                            <>
                                <div className="font-medium">
                                    {pct === null
                                        ? isActive
                                            ? 'Đang xử lý'
                                            : formatBytes(item.size)
                                        : `${pct}%`}
                                </div>
                                <div className="text-default-500">
                                    {item.bytes != null && item.size > 0
                                        ? `${formatBytes(item.bytes)} / ${formatBytes(item.size)}`
                                        : item.size > 0
                                          ? formatBytes(item.size)
                                          : ''}
                                    {speed ? ` · ${speed}` : ''}
                                </div>
                            </>
                        )}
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

function RcloneActiveRow({
    transfer,
    progress,
    stopping,
    now,
    onStop,
    onOpen,
}: {
    transfer: Transfers.Transfer
    progress?: Transfers.Transfer['live']
    stopping: boolean
    now: number
    onStop: () => void
    onOpen: () => void
}) {
    const pct = progress?.pct ?? 0
    const speed = formatSpeed(progress?.speed)
    const files = progress?.transferring ?? []
    const startClock = formatClockTime(transfer.startedAt)
    const elapsed = formatElapsed(transfer.startedAt, now)
    const eta = progress?.eta && progress.eta > 0 ? formatDuration(progress.eta) : ''
    const verifying = isVerifying(progress)

    return (
        <div className="flex flex-col gap-2 px-4 py-2.5">
            <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                    <StatusDot kind="active" />
                    <div className="min-w-0">
                        <div className="flex items-center gap-2 min-w-0">
                            <Chip size="sm" variant="flat" color="primary">
                                {operationLabel(transfer.operation)}
                            </Chip>
                            <span className="text-small font-medium font-mono truncate">
                                {transfer.sources.join(', ')} → {transfer.destination}
                            </span>
                        </div>
                        <div className="text-xs text-default-500 tabular-nums mt-0.5">
                            {progress
                                ? `${pct}% · ${formatBytes(progress.bytes)} / ${formatBytes(progress.totalBytes)}`
                                : 'Đang chuẩn bị...'}
                            {verifying ? (
                                <span className="text-primary">
                                    {' '}
                                    · {t`Verifying and finishing…`}
                                </span>
                            ) : (
                                <>
                                    {speed ? ` · ${speed}` : ''}
                                    {eta ? ` · còn ~${eta}` : ''}
                                </>
                            )}
                            {startClock ? ` · Bắt đầu ${startClock}` : ''}
                            {elapsed ? ` (${elapsed})` : ''}
                        </div>
                    </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                    <Button size="sm" variant="flat" onPress={onOpen}>
                        Chi tiết
                    </Button>
                    <Button
                        size="sm"
                        variant="flat"
                        color="danger"
                        isLoading={stopping}
                        startContent={<XmarkCircleIcon className="size-3.5" />}
                        onPress={onStop}
                    >
                        Dừng
                    </Button>
                </div>
            </div>
            {progress && (
                <ToneProgress
                    value={pct / 100}
                    tone="blue"
                    label={`${transfer.sources.join(', ')} → ${transfer.destination}`}
                />
            )}
            {files.length > 0 && (
                <div className="flex flex-col gap-1 pl-5 border-l border-divider">
                    {files.slice(0, 6).map((f) => (
                        <div
                            key={f.name}
                            className="flex items-center justify-between gap-3 text-xs text-default-600"
                        >
                            <span className="truncate font-mono">{f.name}</span>
                            <span className="shrink-0 tabular-nums text-default-500">
                                {f.pct}% · {formatBytes(f.bytes)} / {formatBytes(f.size)}
                                {verifying ? (
                                    <span className="text-primary">
                                        {' '}
                                        · {t`Verifying and finishing…`}
                                    </span>
                                ) : f.speed > 0 ? (
                                    ` · ${formatSpeed(f.speed)}`
                                ) : null}
                            </span>
                        </div>
                    ))}
                    {files.length > 6 && (
                        <div className="text-xs text-default-400">
                            +{files.length - 6} tệp khác đang truyền...
                        </div>
                    )}
                </div>
            )}
        </div>
    )
}
