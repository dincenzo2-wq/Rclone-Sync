import { Button, Chip, cn, Input, Switch, Tooltip } from '@heroui/react'
import {
    ArrowsRotate as ArrowsRotateIcon,
    Cloud as CloudIcon,
    DownloadBracket as DownloadBracketIcon,
    ExclamationTriangle as ExclamationTriangleIcon,
    FolderConnection as FolderConnectionIcon,
    Folder as FolderIcon,
    Gear as GearIcon,
    HardDrive as HardDriveIcon,
    Inbox as InboxIcon,
    Layout1 as Layout1Icon,
    Page as PageIcon,
    Pause as PauseIcon,
    Pen as PenIcon,
    Play as PlayIcon,
    Plus as PlusIcon,
    Search as SearchIcon,
    Trash as TrashIcon,
} from '@zappicon/react'
import { type ChangeEvent, useEffect, useMemo, useRef, useState } from 'react'
import { reportError } from '../../../lib/errors'
import { timeAgo, useNow } from '../../../lib/format'
import {
    deleteAutomount,
    mountAutomount,
    pauseMount,
    resumeMount,
    saveAutomount,
    stopMount,
    useAutomounts,
    useCloudFilesTransfers,
    useMounts,
} from '../../../lib/mounts'
import { OWN_OAUTH_TYPES } from '../../../lib/rclone/overrides'
import { followSession, sessionFailure } from '../../../lib/reconnect'
import { cancelSession, startSession, useRemotes } from '../../../lib/remotes'
import { ask, openUrl, openWindow, revealPath, updater } from '../../../lib/shell'
import { useActiveTransfers } from '../../../lib/transfers'
import { BackendTile, backendLabel } from '../../components/BackendIcon'
import { toneButton } from '../../components/look/buttons'
import { IconTile } from '../../components/look/IconTile'
import { Panel, SURFACE, SURFACE_HOVER } from '../../components/look/Panel'
import { StatusDot } from '../../components/look/Status'
import { toastSuccess } from '../../components/toast'
import { sourceOf } from '../Automounts/source'
import { canMountNow, statusOf as mountStatusOf } from '../Automounts/status'
import Commander from '../Commander'
import HistoryList from '../History/HistoryList'
import { parseOAuthClientJson } from '../Remotes/oauthClientJson'
import { firstLine, statusOf as watcherStatusOf } from '../Watchers/status'
import {
    deleteWatcher,
    forceWatcher,
    resyncWatcher,
    setWatcherPaused,
    syncWatcherNow,
    useWatchers,
} from '../Watchers/watchers'
import TaskManager from './TaskManager'

type TabId = 'sync' | 'mounts' | 'commander' | 'remotes' | 'history'

const DOCK_HEIGHT_KEY = 'studio.taskDockHeight'
const DOCK_MIN_HEIGHT = 150
const DOCK_DEFAULT_HEIGHT = 270

function isLocalPath(p: string): boolean {
    return /^[a-zA-Z]:[\\/]/.test(p) || p.startsWith('/') || p.startsWith('\\\\')
}

export default function Studio() {
    const [tab, setTab] = useState<TabId>('sync')
    const [search, setSearch] = useState('')
    const [busyId, setBusyId] = useState<string | null>(null)
    const [jsonTargetRemote, setJsonTargetRemote] = useState<string | null>(null)
    const jsonInputRef = useRef<HTMLInputElement>(null)
    const [dockOpen, setDockOpen] = useState(true)
    const [dockHeight, setDockHeight] = useState<number>(() => {
        try {
            const saved = Number(localStorage.getItem(DOCK_HEIGHT_KEY))
            if (saved >= DOCK_MIN_HEIGHT) return saved
        } catch {
            // ignore storage errors
        }
        return DOCK_DEFAULT_HEIGHT
    })
    const [draggingDock, setDraggingDock] = useState(false)
    const dragStartRef = useRef<{ y: number; height: number } | null>(null)

    useEffect(() => {
        if (!draggingDock) return
        const onMove = (e: PointerEvent) => {
            const start = dragStartRef.current
            if (!start) return
            const maxH = Math.max(320, Math.floor(window.innerHeight * 0.78))
            const next = Math.max(
                DOCK_MIN_HEIGHT,
                Math.min(maxH, start.height + (start.y - e.clientY))
            )
            setDockHeight(next)
        }
        const onUp = () => {
            setDraggingDock(false)
            dragStartRef.current = null
            try {
                localStorage.setItem(DOCK_HEIGHT_KEY, String(dockHeight))
            } catch {
                // ignore storage errors
            }
        }
        window.addEventListener('pointermove', onMove)
        window.addEventListener('pointerup', onUp)
        return () => {
            window.removeEventListener('pointermove', onMove)
            window.removeEventListener('pointerup', onUp)
        }
    }, [draggingDock, dockHeight])

    const watchersQuery = useWatchers()
    const mountsState = useMounts()
    const automountsQuery = useAutomounts()
    const remotesState = useRemotes()
    const now = useNow()

    const watchers = watchersQuery.data ?? []
    const runningMounts = mountsState.mounts
    const automounts = automountsQuery.data ?? []
    const remotes = remotesState.remotes

    const activeWatchersCount = useMemo(
        () => watchers.filter((w) => !w.paused && !w.attention).length,
        [watchers]
    )

    const hasRunningMounts = useMemo(
        () => runningMounts.some((m) => m.state === 'running'),
        [runningMounts]
    )
    const { transfers: cfTransfers } = useCloudFilesTransfers(hasRunningMounts)

    // In-app update indicator: reacts immediately to backend update detection,
    // window focus, and a lightweight 60-second fallback check so the 1-click
    // "Cập nhật vX.Y.Z" button appears right away once a release is published.
    const [availableUpdate, setAvailableUpdate] = useState<{
        version: string
        page: string
        manual: boolean
    } | null>(null)
    const [updatePhase, setUpdatePhase] = useState<string | null>(null)
    const [updatePct, setUpdatePct] = useState<number | null>(null)

    useEffect(() => {
        let cancelled = false
        let lastCheckAt = 0
        const runCheck = async (force = false) => {
            const now = Date.now()
            if (!force && now - lastCheckAt < 25_000) return
            lastCheckAt = now
            try {
                const avail = await updater.available()
                if (!avail?.ok && !avail?.manual) return
                const rel = await updater.check()
                if (cancelled) return
                setAvailableUpdate(
                    rel ? { version: rel.version, page: rel.page, manual: !!avail.manual } : null
                )
            } catch {
                // Silent on background check
            }
        }
        const off = updater.onState((st) => {
            if (st.phase === 'downloading') {
                const pct =
                    st.total && st.total > 0
                        ? Math.min(100, Math.round(((st.done ?? 0) / st.total) * 100))
                        : null
                setUpdatePct(pct)
                setUpdatePhase(pct === null ? 'Đang tải…' : `Đang tải ${pct}%…`)
            } else if (st.phase === 'installing') {
                setUpdatePct(100)
                setUpdatePhase('Đang cài đặt ngầm…')
            } else {
                setUpdatePct(null)
                setUpdatePhase(null)
                if (st.phase === 'idle' && st.version) {
                    setAvailableUpdate((prev) =>
                        prev?.version === st.version
                            ? prev
                            : {
                                  version: st.version,
                                  page: `https://github.com/dincenzo2-wq/Rclone-Sync/releases/tag/v${st.version}`,
                                  manual: prev?.manual ?? false,
                              }
                    )
                }
            }
        })
        const onFocus = () => {
            if (document.visibilityState === 'visible') {
                void runCheck(false)
            }
        }
        void runCheck(true)
        const timer = window.setInterval(() => void runCheck(true), 60 * 1000)
        window.addEventListener('focus', onFocus)
        document.addEventListener('visibilitychange', onFocus)
        return () => {
            cancelled = true
            window.clearInterval(timer)
            window.removeEventListener('focus', onFocus)
            document.removeEventListener('visibilitychange', onFocus)
            off()
        }
    }, [])

    const handleInstallUpdate = async () => {
        if (!availableUpdate) return
        if (availableUpdate.manual) {
            await openUrl(availableUpdate.page)
            return
        }
        try {
            setUpdatePhase('Đang tải…')
            await updater.install()
        } catch (err) {
            setUpdatePhase(null)
            reportError(err, { title: 'Cập nhật thất bại' })
        }
    }
    const { transfers: activeTransfers } = useActiveTransfers()
    const activeTasksCount = cfTransfers.active.length + activeTransfers.length
    const activeMounts = useMemo(() => runningMounts.filter((m) => !m.paused), [runningMounts])
    const activeWatchers = useMemo(() => watchers.filter((w) => !w.paused), [watchers])
    const hasSyncTargets = runningMounts.length > 0 || watchers.length > 0
    const allSyncPaused = hasSyncTargets && activeMounts.length === 0 && activeWatchers.length === 0
    const pausedMountsCount = useMemo(
        () => runningMounts.filter((m) => m.paused).length,
        [runningMounts]
    )

    const toggleAllSync = () => {
        if (allSyncPaused) {
            const pausedMounts = runningMounts.filter((m) => m.paused)
            const pausedWatchers = watchers.filter((w) => w.paused)
            return runAction(
                '__sync_all__',
                async () => {
                    await Promise.all([
                        ...pausedMounts.map((m) => resumeMount(m.id)),
                        ...pausedWatchers.map((w) => setWatcherPaused(w.id, false)),
                    ])
                },
                'Đã tiếp tục đồng bộ'
            )
        }
        return runAction(
            '__sync_all__',
            async () => {
                await Promise.all([
                    ...activeMounts.map((m) => pauseMount(m.id)),
                    ...activeWatchers.map((w) => setWatcherPaused(w.id, true)),
                ])
            },
            'Đã tạm dừng đồng bộ'
        )
    }

    const filteredWatchers = useMemo(() => {
        const q = search.trim().toLowerCase()
        if (!q) return watchers
        return watchers.filter(
            (w) =>
                w.name.toLowerCase().includes(q) ||
                w.pathA.toLowerCase().includes(q) ||
                w.pathB.toLowerCase().includes(q)
        )
    }, [watchers, search])

    const filteredAutomounts = useMemo(() => {
        const q = search.trim().toLowerCase()
        if (!q) return automounts
        return automounts.filter(
            (a) =>
                a.remote.toLowerCase().includes(q) ||
                a.mountPoint.toLowerCase().includes(q) ||
                sourceOf(a).toLowerCase().includes(q)
        )
    }, [automounts, search])

    const filteredRemotes = useMemo(() => {
        const q = search.trim().toLowerCase()
        if (!q) return remotes
        return remotes.filter(
            (r) => r.name.toLowerCase().includes(q) || r.type.toLowerCase().includes(q)
        )
    }, [remotes, search])

    const runAction = async (id: string, fn: () => Promise<void>, okMsg?: string) => {
        setBusyId(id)
        try {
            await fn()
            if (okMsg) toastSuccess(okMsg)
        } catch (error) {
            await reportError(error, { title: 'Thao tác không thành công' })
        } finally {
            setBusyId(null)
        }
    }

    const handleImportRemoteJson = async (e: ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0]
        const target = jsonTargetRemote
        e.target.value = ''
        setJsonTargetRemote(null)
        if (!file || !target) return
        await runAction(
            `json:${target}`,
            async () => {
                const creds = parseOAuthClientJson(await file.text())
                const values: Record<string, string> = { client_id: creds.clientId }
                if (creds.clientSecret) values.client_secret = creds.clientSecret
                const first = await startSession({
                    kind: 'update',
                    name: target,
                    newName: '',
                    values,
                })
                try {
                    const end = await followSession(first, target)
                    if (end?.state === 'failed') {
                        throw new Error(sessionFailure(end, 'Không thể lưu cấu hình OAuth'))
                    }
                } catch (err) {
                    cancelSession(first.id)
                    throw err
                }
            },
            `Đã nhập Client JSON cho ${target}`
        )
    }

    const navItems: Array<{
        id: TabId
        label: string
        icon: typeof FolderConnectionIcon
        tone: 'green' | 'violet' | 'blue' | 'indigo'
        badge?: number
    }> = [
        {
            id: 'sync',
            label: 'Đồng bộ thư mục',
            icon: FolderConnectionIcon,
            tone: 'green',
            badge: watchers.length,
        },
        {
            id: 'mounts',
            label: 'Ổ đĩa ảo',
            icon: HardDriveIcon,
            tone: 'violet',
            badge: runningMounts.length,
        },
        {
            id: 'commander',
            label: 'Trình duyệt 2 khung',
            icon: Layout1Icon,
            tone: 'blue',
        },
        {
            id: 'remotes',
            label: 'Tài khoản Cloud',
            icon: CloudIcon,
            tone: 'blue',
            badge: remotes.length,
        },
        {
            id: 'history',
            label: 'Lịch sử đồng bộ',
            icon: InboxIcon,
            tone: 'indigo',
        },
    ]

    return (
        <div className="flex w-screen h-screen text-foreground select-none overflow-hidden">
            {/* Sidebar — native Z-Cloud translucent/surface moodboard */}
            <aside className="flex flex-col w-64 shrink-0 border-r border-default-200/60 dark:border-white/[0.07] bg-content1/60 dark:bg-[#161616]/80 px-3 py-4 justify-between">
                <div className="flex flex-col gap-5">
                    <div className="flex items-center gap-3 px-2">
                        <IconTile icon={FolderConnectionIcon} tone="blue" size="lg" />
                        <div className="min-w-0">
                            <div className="text-sm font-semibold tracking-tight truncate">
                                Z-Cloud
                            </div>
                            <div className="text-xs text-default-500 truncate">
                                Sync Studio • Local ↔ Cloud
                            </div>
                        </div>
                    </div>

                    <nav className="flex flex-col gap-1" aria-label="Điều hướng chính">
                        {navItems.map((item) => {
                            const active = tab === item.id
                            return (
                                <button
                                    key={item.id}
                                    type="button"
                                    onClick={() => setTab(item.id)}
                                    className={cn(
                                        'flex items-center justify-between w-full px-2.5 py-2 rounded-xl text-small font-medium transition-colors cursor-pointer text-left',
                                        active
                                            ? 'bg-default-200/70 dark:bg-white/[0.09] text-foreground'
                                            : 'text-default-600 hover:bg-default-100/80 dark:hover:bg-white/[0.04]'
                                    )}
                                >
                                    <span className="flex items-center gap-2.5 min-w-0">
                                        <IconTile icon={item.icon} tone={item.tone} size="sm" />
                                        <span className="truncate">{item.label}</span>
                                    </span>
                                    {item.badge !== undefined && (
                                        <span className="text-xs px-2 py-0.5 rounded-full bg-default-200/80 dark:bg-white/[0.08] text-default-600 tabular-nums">
                                            {item.badge}
                                        </span>
                                    )}
                                </button>
                            )
                        })}
                    </nav>
                </div>

                <div className="flex flex-col gap-1 pt-3 border-t border-default-200/60 dark:border-white/[0.07]">
                    {availableUpdate && (
                        <button
                            type="button"
                            disabled={!!updatePhase}
                            onClick={handleInstallUpdate}
                            className="flex flex-col gap-1.5 px-2.5 py-2 rounded-xl text-xs font-semibold text-success bg-success/15 hover:bg-success/25 border border-success/30 transition-colors cursor-pointer disabled:opacity-80"
                        >
                            <div className="flex items-center justify-between gap-2 w-full">
                                <span className="flex items-center gap-2 min-w-0">
                                    <DownloadBracketIcon className="size-4 shrink-0" />
                                    <span className="truncate">
                                        {updatePhase ?? `Cập nhật v${availableUpdate.version}`}
                                    </span>
                                </span>
                                <StatusDot kind={updatePhase ? 'active' : 'success'} />
                            </div>
                            {updatePhase && (
                                <div className="w-full h-1.5 rounded-full bg-success/20 overflow-hidden">
                                    <div
                                        className="h-full bg-success transition-all duration-200"
                                        style={{ width: `${updatePct ?? 100}%` }}
                                    />
                                </div>
                            )}
                        </button>
                    )}
                    <button
                        type="button"
                        onClick={() => openWindow('/settings')}
                        className="flex items-center gap-2.5 px-2.5 py-2 rounded-xl text-xs font-medium text-default-600 hover:bg-default-100/80 dark:hover:bg-white/[0.04] transition-colors cursor-pointer"
                    >
                        <IconTile icon={GearIcon} tone="graphite" size="xs" />
                        <span>Cài đặt hệ thống</span>
                    </button>
                </div>
            </aside>

            {/* Main content */}
            <div className="flex flex-col flex-1 min-w-0 h-full overflow-hidden">
                {/* Header */}
                <header className={cn('shrink-0 px-7 pt-6', tab === 'commander' ? 'pb-3' : 'pb-4')}>
                    <div className="flex flex-wrap items-center justify-between gap-4">
                        <div>
                            <h1 className="text-xl font-semibold tracking-tight">
                                {tab === 'sync' && 'Đồng bộ thư mục'}
                                {tab === 'mounts' && 'Ổ đĩa ảo (Mount)'}
                                {tab === 'commander' && 'Trình duyệt 2 khung'}
                                {tab === 'remotes' && 'Tài khoản Cloud'}
                                {tab === 'history' && 'Lịch sử đồng bộ'}
                            </h1>
                            <p className="text-small text-default-500 mt-0.5">
                                {tab === 'sync' &&
                                    'Giữ đồng bộ 2 chiều giữa thư mục trên máy và Google Drive / Dropbox.'}
                                {tab === 'mounts' &&
                                    'Gắn tài khoản Cloud thành ổ đĩa Windows với VFS Cache.'}
                                {tab === 'commander' &&
                                    'Duyệt, kéo thả sao chép và quản lý file trực tiếp giữa máy tính và Cloud.'}
                                {tab === 'remotes' &&
                                    'Các kết nối trong rclone.conf (sử dụng Client ID riêng tốc độ cao).'}
                                {tab === 'history' &&
                                    'Theo dõi trạng thái các phiên đồng bộ và chi tiết lỗi.'}
                            </p>
                        </div>

                        <div className="flex items-center gap-2.5">
                            {tab !== 'history' && tab !== 'commander' && (
                                <Input
                                    size="sm"
                                    value={search}
                                    onValueChange={setSearch}
                                    placeholder="Tìm kiếm..."
                                    startContent={
                                        <SearchIcon className="size-4 text-default-400" />
                                    }
                                    className="w-56"
                                    isClearable={true}
                                    onClear={() => setSearch('')}
                                />
                            )}
                            {hasSyncTargets && (
                                <Button
                                    size="sm"
                                    variant="flat"
                                    color={allSyncPaused ? 'primary' : 'warning'}
                                    startContent={
                                        allSyncPaused ? (
                                            <PlayIcon className="size-3.5" />
                                        ) : (
                                            <PauseIcon className="size-3.5" />
                                        )
                                    }
                                    isLoading={busyId === '__sync_all__'}
                                    isDisabled={busyId !== null && busyId !== '__sync_all__'}
                                    onPress={toggleAllSync}
                                >
                                    {allSyncPaused ? 'Tiếp tục đồng bộ' : 'Tạm dừng đồng bộ'}
                                </Button>
                            )}
                            {tab === 'sync' && (
                                <Button
                                    color="primary"
                                    size="sm"
                                    className={toneButton('green')}
                                    startContent={<PlusIcon className="size-4" />}
                                    onPress={() => openWindow('/watchers?action=create')}
                                >
                                    Thêm cặp đồng bộ
                                </Button>
                            )}
                            {tab === 'mounts' && (
                                <Button
                                    color="primary"
                                    size="sm"
                                    className={toneButton('violet')}
                                    startContent={<PlusIcon className="size-4" />}
                                    onPress={() => openWindow('/automounts?action=create')}
                                >
                                    Thêm ổ đĩa ảo
                                </Button>
                            )}
                            {tab === 'remotes' && (
                                <Button
                                    color="primary"
                                    size="sm"
                                    className={toneButton('blue')}
                                    startContent={<PlusIcon className="size-4" />}
                                    onPress={() => openWindow('/remotes?action=create')}
                                >
                                    Thêm tài khoản
                                </Button>
                            )}
                        </div>
                    </div>

                    {/* Summary strip using native Panel */}
                    {tab !== 'commander' && (
                        <div className="grid grid-cols-3 gap-3 mt-4">
                            <Panel className="flex items-center justify-between px-4 py-3">
                                <div>
                                    <div className="text-xs text-default-500">
                                        Cặp đồng bộ đang bật
                                    </div>
                                    <div className="text-base font-semibold tabular-nums mt-0.5">
                                        {activeWatchersCount} / {watchers.length}
                                    </div>
                                </div>
                                <StatusDot kind={activeWatchersCount > 0 ? 'success' : 'idle'} />
                            </Panel>
                            <Panel className="flex items-center justify-between px-4 py-3">
                                <div>
                                    <div className="text-xs text-default-500">Ổ đĩa đang gắn</div>
                                    <div className="text-base font-semibold tabular-nums mt-0.5">
                                        {runningMounts.length} ổ
                                        {pausedMountsCount > 0 ? (
                                            <span className="text-xs font-normal text-warning ml-1.5">
                                                ({pausedMountsCount} tạm dừng)
                                            </span>
                                        ) : null}
                                    </div>
                                </div>
                                <StatusDot
                                    kind={
                                        runningMounts.length === 0
                                            ? 'idle'
                                            : pausedMountsCount === runningMounts.length
                                              ? 'warning'
                                              : 'active'
                                    }
                                />
                            </Panel>
                            <Panel className="flex items-center justify-between px-4 py-3">
                                <div>
                                    <div className="text-xs text-default-500">Tài khoản Cloud</div>
                                    <div className="text-base font-semibold tabular-nums mt-0.5">
                                        {remotes.length} kết nối
                                    </div>
                                </div>
                                <IconTile icon={CloudIcon} tone="blue" size="sm" />
                            </Panel>
                        </div>
                    )}
                </header>

                {/* Scrollable Body */}
                <div
                    className={cn(
                        'flex-1 min-h-0 px-7',
                        tab === 'commander' ? 'overflow-hidden pb-4' : 'overflow-y-auto pb-7'
                    )}
                >
                    {tab === 'commander' && <Commander embedded={true} />}
                    {tab === 'sync' && (
                        <div className="flex flex-col gap-3">
                            {filteredWatchers.length === 0 ? (
                                <Panel className="flex flex-col items-center justify-center text-center py-16 px-6">
                                    <IconTile
                                        icon={FolderConnectionIcon}
                                        tone="green"
                                        size="xl"
                                        className="mb-3"
                                    />
                                    <h2 className="text-base font-semibold">
                                        {watchers.length === 0
                                            ? 'Chưa có cặp thư mục đồng bộ nào'
                                            : 'Không tìm thấy cặp đồng bộ phù hợp'}
                                    </h2>
                                    <p className="text-small text-default-500 max-w-md mt-1.5 mb-4">
                                        Tạo một cặp đồng bộ để giữ thư mục trên ổ F:\ (hoặc C:\)
                                        luôn khớp 2 chiều với Google Drive / Dropbox — tắt app hay
                                        mất mạng vẫn còn nguyên file thật trên máy.
                                    </p>
                                    <Button
                                        color="primary"
                                        size="sm"
                                        className={toneButton('green')}
                                        startContent={<PlusIcon className="size-4" />}
                                        onPress={() => openWindow('/watchers?action=create')}
                                    >
                                        Tạo cặp đồng bộ đầu tiên
                                    </Button>
                                </Panel>
                            ) : (
                                filteredWatchers.map((w) => {
                                    const st = watcherStatusOf(w)
                                    const isBusy = busyId === w.id
                                    const localSide = isLocalPath(w.pathA)
                                        ? w.pathA
                                        : isLocalPath(w.pathB)
                                          ? w.pathB
                                          : null
                                    return (
                                        <div
                                            key={w.id}
                                            className={cn(
                                                'flex flex-col gap-3 p-4 transition-shadow',
                                                SURFACE,
                                                SURFACE_HOVER
                                            )}
                                        >
                                            <div className="flex flex-wrap items-center justify-between gap-3">
                                                <div className="flex items-center gap-3 min-w-0">
                                                    <StatusDot kind={st.kind} />
                                                    <span className="font-semibold text-small truncate">
                                                        {w.name || 'Cặp đồng bộ'}
                                                    </span>
                                                    <Chip
                                                        size="sm"
                                                        variant="flat"
                                                        color={
                                                            st.kind === 'success'
                                                                ? 'success'
                                                                : st.kind === 'danger'
                                                                  ? 'danger'
                                                                  : st.kind === 'warning'
                                                                    ? 'warning'
                                                                    : st.kind === 'active'
                                                                      ? 'primary'
                                                                      : 'default'
                                                        }
                                                    >
                                                        {st.label}
                                                    </Chip>
                                                    {w.lastChangeAt && (
                                                        <span className="text-xs text-default-400">
                                                            Cập nhật{' '}
                                                            {timeAgo(
                                                                w.lastChangeAt,
                                                                Math.max(now, w.lastChangeAt)
                                                            )}
                                                        </span>
                                                    )}
                                                </div>

                                                <div className="flex items-center gap-1.5">
                                                    <Button
                                                        size="sm"
                                                        variant="flat"
                                                        color="primary"
                                                        isLoading={isBusy}
                                                        startContent={
                                                            !isBusy && (
                                                                <ArrowsRotateIcon className="size-3.5" />
                                                            )
                                                        }
                                                        onPress={() =>
                                                            runAction(
                                                                w.id,
                                                                () => syncWatcherNow(w.id),
                                                                `Đã kích hoạt đồng bộ "${w.name}"`
                                                            )
                                                        }
                                                    >
                                                        Đồng bộ ngay
                                                    </Button>
                                                    <Tooltip
                                                        content={w.paused ? 'Tiếp tục' : 'Tạm dừng'}
                                                    >
                                                        <Button
                                                            size="sm"
                                                            variant="flat"
                                                            isIconOnly={true}
                                                            aria-label={
                                                                w.paused ? 'Tiếp tục' : 'Tạm dừng'
                                                            }
                                                            onPress={() =>
                                                                runAction(w.id, () =>
                                                                    setWatcherPaused(
                                                                        w.id,
                                                                        !w.paused
                                                                    )
                                                                )
                                                            }
                                                        >
                                                            {w.paused ? (
                                                                <PlayIcon className="size-3.5" />
                                                            ) : (
                                                                <PauseIcon className="size-3.5" />
                                                            )}
                                                        </Button>
                                                    </Tooltip>
                                                    {localSide && (
                                                        <Tooltip content="Mở thư mục trên máy">
                                                            <Button
                                                                size="sm"
                                                                variant="flat"
                                                                isIconOnly={true}
                                                                aria-label="Mở thư mục trên máy"
                                                                onPress={() =>
                                                                    revealPath(localSide)
                                                                }
                                                            >
                                                                <FolderIcon className="size-3.5" />
                                                            </Button>
                                                        </Tooltip>
                                                    )}
                                                    <Tooltip content="Chỉnh sửa">
                                                        <Button
                                                            size="sm"
                                                            variant="flat"
                                                            isIconOnly={true}
                                                            aria-label="Chỉnh sửa"
                                                            onPress={() => openWindow('/watchers')}
                                                        >
                                                            <PenIcon className="size-3.5" />
                                                        </Button>
                                                    </Tooltip>
                                                    <Tooltip content="Xóa cặp đồng bộ">
                                                        <Button
                                                            size="sm"
                                                            variant="flat"
                                                            color="danger"
                                                            isIconOnly={true}
                                                            aria-label="Xóa cặp đồng bộ"
                                                            onPress={async () => {
                                                                const ok = await ask(
                                                                    `Xóa cặp đồng bộ "${w.name}"? (Chỉ gỡ liên kết, không xóa file của bạn.)`
                                                                )
                                                                if (ok) {
                                                                    await runAction(
                                                                        w.id,
                                                                        () => deleteWatcher(w.id),
                                                                        'Đã xóa cặp đồng bộ'
                                                                    )
                                                                }
                                                            }}
                                                        >
                                                            <TrashIcon className="size-3.5" />
                                                        </Button>
                                                    </Tooltip>
                                                </div>
                                            </div>

                                            <div className="grid grid-cols-1 md:grid-cols-2 gap-2 text-xs">
                                                <div className="flex items-center gap-2 px-3 py-2 rounded-xl bg-default-100/70 dark:bg-white/[0.04] min-w-0">
                                                    <span className="font-medium text-default-500 shrink-0">
                                                        Đầu A:
                                                    </span>
                                                    <span className="truncate font-mono text-[11px]">
                                                        {w.pathA}
                                                    </span>
                                                </div>
                                                <div className="flex items-center gap-2 px-3 py-2 rounded-xl bg-default-100/70 dark:bg-white/[0.04] min-w-0">
                                                    <span className="font-medium text-default-500 shrink-0">
                                                        Đầu B:
                                                    </span>
                                                    <span className="truncate font-mono text-[11px]">
                                                        {w.pathB}
                                                    </span>
                                                </div>
                                            </div>

                                            {(w.attention || w.lastError) && (
                                                <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-xl bg-warning/10 border border-warning/30 text-xs text-warning-700 dark:text-warning-300">
                                                    <span className="flex items-center gap-2 min-w-0">
                                                        <ExclamationTriangleIcon className="size-4 shrink-0" />
                                                        <span className="truncate">
                                                            {w.lastError
                                                                ? firstLine(w.lastError)
                                                                : 'Cần xác nhận đồng bộ lại (phát hiện thay đổi lớn)'}
                                                        </span>
                                                    </span>
                                                    {w.attention && (
                                                        <div className="flex items-center gap-1.5">
                                                            <Button
                                                                size="sm"
                                                                color="warning"
                                                                variant="flat"
                                                                onPress={() =>
                                                                    runAction(w.id, () =>
                                                                        resyncWatcher(w.id)
                                                                    )
                                                                }
                                                            >
                                                                Resync an toàn
                                                            </Button>
                                                            <Button
                                                                size="sm"
                                                                color="danger"
                                                                variant="flat"
                                                                onPress={() =>
                                                                    runAction(w.id, () =>
                                                                        forceWatcher(w.id)
                                                                    )
                                                                }
                                                            >
                                                                Ép đồng bộ
                                                            </Button>
                                                        </div>
                                                    )}
                                                </div>
                                            )}
                                        </div>
                                    )
                                })
                            )}
                        </div>
                    )}

                    {tab === 'mounts' && (
                        <div className="flex flex-col gap-5">
                            {runningMounts.length > 0 && (
                                <section className="flex flex-col gap-2.5">
                                    <h2 className="text-xs font-semibold uppercase tracking-wider text-default-500">
                                        Ổ đĩa đang chạy ({runningMounts.length})
                                    </h2>
                                    {runningMounts.map((m) => (
                                        <Panel
                                            key={m.id}
                                            className="flex flex-wrap items-center justify-between gap-3 p-4"
                                        >
                                            <div className="flex items-center gap-3 min-w-0">
                                                <StatusDot
                                                    kind={
                                                        m.paused
                                                            ? 'warning'
                                                            : m.state === 'running'
                                                              ? 'success'
                                                              : 'active'
                                                    }
                                                />
                                                <div className="min-w-0">
                                                    <div className="flex items-center gap-2 text-small font-semibold truncate">
                                                        <span className="truncate">
                                                            {m.source} → {m.mountPoint}
                                                        </span>
                                                        {m.cloudFiles && (
                                                            <Chip
                                                                size="sm"
                                                                variant="flat"
                                                                color="primary"
                                                            >
                                                                Cloud Files
                                                            </Chip>
                                                        )}
                                                        {m.paused && (
                                                            <Chip
                                                                size="sm"
                                                                variant="flat"
                                                                color="warning"
                                                            >
                                                                Tạm dừng
                                                            </Chip>
                                                        )}
                                                    </div>
                                                    <div className="text-xs text-default-500 tabular-nums">
                                                        {m.paused
                                                            ? `Đồng bộ đang tạm dừng (giữ tạm ở Cache) · Đang chờ tải lên: ${m.uploadsPending} file`
                                                            : `Đang chờ tải lên: ${m.uploadsPending} file`}
                                                    </div>
                                                </div>
                                            </div>
                                            <div className="flex items-center gap-2">
                                                <Button
                                                    size="sm"
                                                    variant="flat"
                                                    startContent={
                                                        <FolderIcon className="size-3.5" />
                                                    }
                                                    onPress={() => revealPath(m.mountPoint)}
                                                >
                                                    Mở ổ đĩa
                                                </Button>
                                                <Button
                                                    size="sm"
                                                    variant="flat"
                                                    color={m.paused ? 'primary' : 'warning'}
                                                    startContent={
                                                        m.paused ? (
                                                            <PlayIcon className="size-3.5" />
                                                        ) : (
                                                            <PauseIcon className="size-3.5" />
                                                        )
                                                    }
                                                    isLoading={busyId === `${m.id}:sync`}
                                                    isDisabled={
                                                        m.state !== 'running' ||
                                                        (busyId !== null &&
                                                            busyId !== `${m.id}:sync`)
                                                    }
                                                    onPress={() =>
                                                        runAction(
                                                            `${m.id}:sync`,
                                                            () =>
                                                                m.paused
                                                                    ? resumeMount(m.id)
                                                                    : pauseMount(m.id),
                                                            m.paused
                                                                ? `Đã tiếp tục đồng bộ ${m.mountPoint}`
                                                                : `Đã tạm dừng đồng bộ ${m.mountPoint}`
                                                        )
                                                    }
                                                >
                                                    {m.paused ? 'Tiếp tục' : 'Tạm dừng'}
                                                </Button>
                                                <Button
                                                    size="sm"
                                                    color="danger"
                                                    variant="flat"
                                                    isLoading={busyId === m.id}
                                                    isDisabled={busyId !== null && busyId !== m.id}
                                                    onPress={() =>
                                                        runAction(
                                                            m.id,
                                                            () => stopMount(m.id),
                                                            `Đã ngắt ổ ${m.mountPoint}`
                                                        )
                                                    }
                                                >
                                                    Ngắt ổ
                                                </Button>
                                            </div>
                                        </Panel>
                                    ))}
                                </section>
                            )}

                            <section className="flex flex-col gap-2.5">
                                <h2 className="text-xs font-semibold uppercase tracking-wider text-default-500">
                                    Cấu hình ổ đĩa ảo đã lưu ({filteredAutomounts.length})
                                </h2>
                                {filteredAutomounts.length === 0 ? (
                                    <Panel className="flex flex-col items-center justify-center text-center py-14 px-6">
                                        <IconTile
                                            icon={HardDriveIcon}
                                            tone="violet"
                                            size="xl"
                                            className="mb-3"
                                        />
                                        <div className="text-base font-semibold">
                                            Chưa có cấu hình ổ đĩa ảo nào
                                        </div>
                                        <p className="text-small text-default-500 mt-1 mb-4">
                                            Bấm "Thêm ổ đĩa ảo" để gắn Google Drive / Dropbox thành
                                            ổ Z:\ hoặc M:\ (chọn VFS Cache Mode = full).
                                        </p>
                                        <Button
                                            color="primary"
                                            size="sm"
                                            className={toneButton('violet')}
                                            startContent={<PlusIcon className="size-4" />}
                                            onPress={() => openWindow('/automounts?action=create')}
                                        >
                                            Thêm ổ đĩa ảo
                                        </Button>
                                    </Panel>
                                ) : (
                                    filteredAutomounts.map((a) => {
                                        const st = mountStatusOf(a)
                                        const canStart = canMountNow(a)
                                        return (
                                            <div
                                                key={a.id}
                                                className={cn(
                                                    'flex flex-wrap items-center justify-between gap-3 p-4 transition-shadow',
                                                    SURFACE,
                                                    SURFACE_HOVER
                                                )}
                                            >
                                                <div className="flex items-center gap-3 min-w-0">
                                                    <StatusDot kind={st.kind} />
                                                    <div className="min-w-0">
                                                        <div className="flex items-center gap-2 text-small font-semibold truncate">
                                                            <span className="truncate">
                                                                {sourceOf(a)} → {a.mountPoint}
                                                            </span>
                                                            {a.options?.cloudFiles && (
                                                                <Chip
                                                                    size="sm"
                                                                    variant="flat"
                                                                    color="primary"
                                                                >
                                                                    Cloud Files
                                                                </Chip>
                                                            )}
                                                        </div>
                                                        <div className="text-xs text-default-500">
                                                            {st.label}
                                                        </div>
                                                    </div>
                                                </div>
                                                <div className="flex items-center gap-2">
                                                    <Tooltip content="Tự động mount khi mở app">
                                                        <Switch
                                                            size="sm"
                                                            isSelected={a.enabled}
                                                            onValueChange={(enabled) =>
                                                                runAction(a.id, () =>
                                                                    saveAutomount({
                                                                        ...a,
                                                                        enabled,
                                                                    }).then(() => undefined)
                                                                )
                                                            }
                                                        />
                                                    </Tooltip>
                                                    {canStart && (
                                                        <Button
                                                            size="sm"
                                                            color="primary"
                                                            variant="flat"
                                                            isLoading={busyId === a.id}
                                                            startContent={
                                                                <PlayIcon className="size-3.5" />
                                                            }
                                                            onPress={() =>
                                                                runAction(a.id, () =>
                                                                    mountAutomount(a.id).then(
                                                                        () => undefined
                                                                    )
                                                                )
                                                            }
                                                        >
                                                            Mount ngay
                                                        </Button>
                                                    )}
                                                    <Button
                                                        size="sm"
                                                        variant="flat"
                                                        isIconOnly={true}
                                                        aria-label="Sửa ổ đĩa"
                                                        onPress={() => openWindow('/automounts')}
                                                    >
                                                        <PenIcon className="size-3.5" />
                                                    </Button>
                                                    <Button
                                                        size="sm"
                                                        variant="flat"
                                                        color="danger"
                                                        isIconOnly={true}
                                                        aria-label="Xóa cấu hình ổ"
                                                        onPress={async () => {
                                                            const ok = await ask(
                                                                `Xóa cấu hình mount ${sourceOf(a)}?`
                                                            )
                                                            if (ok) {
                                                                await runAction(a.id, () =>
                                                                    deleteAutomount(a.id)
                                                                )
                                                            }
                                                        }}
                                                    >
                                                        <TrashIcon className="size-3.5" />
                                                    </Button>
                                                </div>
                                            </div>
                                        )
                                    })
                                )}
                            </section>
                        </div>
                    )}

                    {tab === 'remotes' && (
                        <>
                            <input
                                ref={jsonInputRef}
                                type="file"
                                accept=".json,application/json"
                                className="hidden"
                                onChange={handleImportRemoteJson}
                            />
                            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                                {filteredRemotes.map((r) => (
                                    <div
                                        key={r.name}
                                        className={cn(
                                            'flex items-center justify-between gap-3 p-4 transition-shadow',
                                            SURFACE,
                                            SURFACE_HOVER
                                        )}
                                    >
                                        <div className="flex items-center gap-3 min-w-0">
                                            <BackendTile type={r.type} />
                                            <div className="min-w-0">
                                                <div className="flex items-center gap-2 min-w-0">
                                                    <span className="text-small font-semibold truncate">
                                                        {r.name}
                                                    </span>
                                                    {OWN_OAUTH_TYPES.includes(r.type) &&
                                                        r.hasClientId && (
                                                            <Chip
                                                                size="sm"
                                                                variant="flat"
                                                                color="success"
                                                                className="shrink-0"
                                                            >
                                                                Đã nhập Client
                                                            </Chip>
                                                        )}
                                                </div>
                                                <div className="text-xs text-default-500 truncate">
                                                    {backendLabel(r.type)}
                                                </div>
                                            </div>
                                        </div>
                                        <div className="flex items-center gap-1.5 shrink-0">
                                            {OWN_OAUTH_TYPES.includes(r.type) && (
                                                <Button
                                                    size="sm"
                                                    variant="flat"
                                                    color={r.hasClientId ? 'default' : 'primary'}
                                                    startContent={<PageIcon className="size-3.5" />}
                                                    isLoading={busyId === `json:${r.name}`}
                                                    isDisabled={
                                                        busyId !== null &&
                                                        busyId !== `json:${r.name}`
                                                    }
                                                    onPress={() => {
                                                        setJsonTargetRemote(r.name)
                                                        jsonInputRef.current?.click()
                                                    }}
                                                >
                                                    {r.hasClientId ? 'Đổi JSON' : 'Nhập JSON'}
                                                </Button>
                                            )}
                                            <Button
                                                size="sm"
                                                variant="flat"
                                                onPress={() =>
                                                    openWindow(
                                                        `/remotes?edit=${encodeURIComponent(r.name)}`
                                                    )
                                                }
                                            >
                                                Chi tiết
                                            </Button>
                                        </div>
                                    </div>
                                ))}
                            </div>
                        </>
                    )}

                    {tab === 'history' && (
                        <Panel className="h-full overflow-hidden">
                            <HistoryList
                                onSelect={(id) => openWindow(`/history?id=${id}`)}
                                onRetry={(id) => openWindow(`/history?id=${id}`)}
                            />
                        </Panel>
                    )}
                </div>

                {/* Bottom Resizable Task Manager Dock */}
                <div
                    className={cn(
                        'shrink-0 flex flex-col border-t border-default-200/80 dark:border-white/[0.1] bg-content1 dark:bg-[#141414]',
                        draggingDock && 'select-none'
                    )}
                    style={dockOpen ? { height: `${dockHeight}px` } : undefined}
                >
                    {/* Drag handle to resize dock height */}
                    {dockOpen && (
                        <div
                            role="separator"
                            aria-orientation="horizontal"
                            aria-label="Kéo để thay đổi chiều cao Quản lý tác vụ"
                            onPointerDown={(e) => {
                                e.preventDefault()
                                dragStartRef.current = { y: e.clientY, height: dockHeight }
                                setDraggingDock(true)
                            }}
                            className={cn(
                                'h-2 w-full cursor-row-resize flex items-center justify-center group shrink-0',
                                draggingDock
                                    ? 'bg-primary/20'
                                    : 'hover:bg-primary/10 transition-colors'
                            )}
                        >
                            <span className="w-10 h-1 rounded-full bg-default-300 dark:bg-white/20 group-hover:bg-primary/70 transition-colors" />
                        </div>
                    )}

                    {/* Dock header bar */}
                    <div className="shrink-0 flex items-center justify-between gap-3 px-5 py-2 border-b border-default-200/50 dark:border-white/[0.06]">
                        <button
                            type="button"
                            onClick={() => setDockOpen((v) => !v)}
                            className="flex items-center gap-2.5 text-left cursor-pointer group"
                        >
                            <ArrowsRotateIcon className="size-4 text-primary shrink-0" />
                            <span className="text-xs font-semibold tracking-tight text-foreground">
                                Quản lý tác vụ
                            </span>
                            <Chip
                                size="sm"
                                variant="flat"
                                color={activeTasksCount > 0 ? 'primary' : 'default'}
                            >
                                {activeTasksCount > 0
                                    ? `${activeTasksCount} đang chạy`
                                    : 'Đang rảnh'}
                            </Chip>
                        </button>

                        <div className="flex items-center gap-1.5">
                            {dockOpen && (
                                <Button
                                    size="sm"
                                    variant="light"
                                    className="h-7 min-w-0 px-2.5 text-xs"
                                    onPress={() => {
                                        const expanded = Math.max(
                                            420,
                                            Math.floor(window.innerHeight * 0.65)
                                        )
                                        const next =
                                            dockHeight >= expanded - 30
                                                ? DOCK_DEFAULT_HEIGHT
                                                : expanded
                                        setDockHeight(next)
                                        try {
                                            localStorage.setItem(DOCK_HEIGHT_KEY, String(next))
                                        } catch {
                                            // ignore
                                        }
                                    }}
                                >
                                    {dockHeight >= Math.floor(window.innerHeight * 0.6)
                                        ? 'Thu vừa'
                                        : 'Xem to'}
                                </Button>
                            )}
                            <Button
                                size="sm"
                                variant="flat"
                                className="h-7 min-w-0 px-2.5 text-xs"
                                onPress={() => setDockOpen((v) => !v)}
                            >
                                {dockOpen ? 'Thu gọn' : 'Mở rộng'}
                            </Button>
                        </div>
                    </div>

                    {/* Dock scrollable body */}
                    {dockOpen && (
                        <div className="flex-1 min-h-0 overflow-y-auto px-5 py-3">
                            <TaskManager
                                compact={true}
                                search={search}
                                hasCloudFiles={hasRunningMounts}
                                onOpenHistory={(id) => openWindow(`/history?id=${id}`)}
                            />
                        </div>
                    )}
                </div>
            </div>
        </div>
    )
}
