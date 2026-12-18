import {
    Button,
    cn,
    Dropdown,
    DropdownItem,
    DropdownMenu,
    DropdownTrigger,
    Input,
    Skeleton,
    Spinner,
    Tab,
    Tabs,
    Tooltip,
} from '@heroui/react'
import { plural, t } from '@lingui/core/macro'
import { Trans } from '@lingui/react/macro'
import {
    ArrowsRotate as ArrowsRotateIcon,
    CloudArrowUp as CloudArrowUpIcon,
    DownloadBracket as DownloadBracketIcon,
    Plus as PlusIcon,
    Search as SearchIcon,
    Trash as TrashIcon,
} from '@zappicon/react'
import {
    type ReactNode,
    useCallback,
    useEffect,
    useId,
    useLayoutEffect,
    useMemo,
    useRef,
    useState,
} from 'react'
import type { Mounts } from '../../../lib/core/types'
import { formatErrorMessage, onErrorDialog } from '../../../lib/errors'
import { useNow } from '../../../lib/format'
import {
    clearRecentMountTransfers,
    useCloudFilesLogs,
    useCloudFilesTransfers,
    useMounts,
    useOfflinePins,
} from '../../../lib/mounts'
import type { OperationName } from '../../../lib/operations'
import { openWindow, platform } from '../../../lib/shell'
import {
    pauseTransfer,
    resumeTransfer,
    stopTransfer,
    useActiveTransfers,
    useEndedTransfers,
    useLiveNumbers,
} from '../../../lib/transfers'
import { matches, newestFirst } from '../../../lib/transfers/ended'
import EmptyState from '../../components/EmptyState'
import { Steps } from '../../components/list/ListWindow'
import { toneButton } from '../../components/look/buttons'
import { IconTile } from '../../components/look/IconTile'
import { Panel } from '../../components/look/Panel'
import { SectionTitle } from '../../components/look/SectionTitle'
import { StatusDot } from '../../components/look/Status'
import { WindowHeader } from '../../components/look/WindowHeader'
import { toastSuccess, toastWarning } from '../../components/toast'
import { WINDOWS } from '../../routes'
import { byDay, operationLabel } from './describe'
import { type Handoff, nextHandoff } from './handoff'
import { EndedRow, type Row, RunningCard, toRow } from './rows'
import { endedStateOf, isStatus, readShown, STATUSES, type Status, saveShown } from './shown'
import {
    CloudFilesRow,
    formatSpeed,
    isActiveCloudState,
    isPlaceholderCloudItem,
    LogsView,
    OfflinePinRow,
    OfflinePinsView,
    PreindexRow,
    toMs,
} from './tasks'

type Transfer = Parameters<typeof toRow>[0]

const LOOK = WINDOWS.history

const SEARCH_PAUSE = 250

const CLEARED_KEY = 'studio.taskManager.clearedEndedBefore'

type TimelineEntry =
    | { kind: 'rclone'; at: number; row: Row }
    | { kind: 'cloud'; at: number; item: Mounts.CloudFilesTransfer }

function useHandoff(
    active: Transfer[],
    ended: Transfer[],
    askedAt: number,
    askNewer: () => void
): Transfer[] {
    const [seen, setSeen] = useState<Handoff>({ active, leaving: [], exits: 0 })
    const next = nextHandoff(seen, active, ended, askedAt, Date.now())
    if (next !== seen) setSeen(next)
    const { exits } = seen
    useEffect(() => {
        if (exits > 0) askNewer()
    }, [exits, askNewer])
    return useMemo(() => seen.leaving.map((l) => l.item), [seen.leaving])
}

function readClearedBefore(): string {
    try {
        return localStorage.getItem(CLEARED_KEY) ?? ''
    } catch {
        return ''
    }
}

export default function HistoryList({
    onSelect,
    onRetry,
    embedded = false,
}: {
    onSelect: (id: string) => void
    onRetry: (id: string) => void
    embedded?: boolean
}) {
    const [initial] = useState(readShown)
    const [status, setStatus] = useState<Status>(initial.status)
    const [search, setSearch] = useState(initial.search)
    const [asked, setAsked] = useState(initial.search.trim())
    const [clearedBefore, setClearedBefore] = useState(readClearedBefore)
    const [clearing, setClearing] = useState(false)
    const [busy, setBusy] = useState<{
        id: string
        action: 'pause' | 'resume' | 'stop'
    } | null>(null)
    useEffect(() => {
        const timer = setTimeout(() => setAsked(search.trim()), SEARCH_PAUSE)
        return () => clearTimeout(timer)
    }, [search])
    useEffect(() => saveShown({ status, search }), [status, search])

    const { transfers: active, query: activeQuery } = useActiveTransfers()
    const ended = useEndedTransfers({ state: endedStateOf(status), search: asked })
    const leaving = useHandoff(active, ended.items, ended.askedAt, ended.list.newer)
    const progress = useLiveNumbers()
    const now = useNow()
    const pinNow = useNow(5_000)
    const runningId = useId()

    const { mounts } = useMounts()
    const hasRunningMounts = useMemo(
        () => mounts.some((mount) => mount.state === 'running'),
        [mounts]
    )
    const pausedMounts = useMemo(
        () =>
            new Set(
                mounts
                    .filter((mount) => mount.paused)
                    .map((mount) => mount.mountPoint.trim().toLowerCase())
            ),
        [mounts]
    )
    const { transfers: cf, query: cfQuery } = useCloudFilesTransfers(hasRunningMounts)
    const { pins: offlinePins, query: offlineQuery } = useOfflinePins(true)
    const { logs: cloudLogs, query: logsQuery } = useCloudFilesLogs(
        hasRunningMounts || status === 'logs',
        100
    )

    const q = asked.trim().toLowerCase()
    const matchesQuery = useCallback((text: string) => !q || text.toLowerCase().includes(q), [q])
    const isDeleteOp = useCallback(
        (op: string) =>
            op === 'delete' || op === 'deletefile' || op === 'purge' || op === 'deleteFolder',
        []
    )

    const cfActiveAll = useMemo(
        () => cf.active.filter((item) => !isPlaceholderCloudItem(item)),
        [cf.active]
    )
    const cfRecentAll = useMemo(
        () => cf.recent.filter((item) => !isPlaceholderCloudItem(item)),
        [cf.recent]
    )
    const downloadingPins = useMemo(
        () => offlinePins.filter((pin) => pin.state === 'downloading'),
        [offlinePins]
    )

    const runningRows = useMemo(() => {
        if (status !== 'all' && status !== 'running') return []
        return [...active, ...(status === 'all' ? leaving : [])]
            .filter((transfer) => matches(transfer, asked, operationLabel(transfer.operation)))
            .sort(newestFirst)
            .map((transfer) =>
                toRow(
                    transfer,
                    transfer.state === 'paused'
                        ? undefined
                        : (progress[transfer.id] ?? transfer.live)
                )
            )
    }, [status, active, leaving, asked, progress])

    const runningCf = useMemo(() => {
        if (
            status === 'completed' ||
            status === 'stopped' ||
            status === 'offline' ||
            status === 'logs'
        ) {
            return []
        }
        return cfActiveAll.filter((item) => {
            if (
                !matchesQuery(
                    `${item.path} ${item.mountPoint} ${item.source} ${item.problem ?? ''} ${item.kind}`
                )
            ) {
                return false
            }
            if (status === 'failed') return item.state === 'Waiting' || item.state === 'Failed'
            return true
        })
    }, [status, cfActiveAll, matchesQuery])

    const runningOfflinePins = useMemo(() => {
        if (status !== 'all' && status !== 'running') return []
        return downloadingPins.filter((pin) =>
            matchesQuery(`${pin.name} ${pin.path} ${pin.source} ${pin.mountPoint}`)
        )
    }, [status, downloadingPins, matchesQuery])

    const runningPreindex = useMemo(() => {
        if (status !== 'all' && status !== 'running') return []
        return cf.preindex.filter((item) => {
            if (item.state !== 'running' && item.state !== 'paused') return false
            return matchesQuery(`${item.mountPoint} ${item.source}`)
        })
    }, [status, cf.preindex, matchesQuery])

    const clearedMs = useMemo(() => (clearedBefore ? toMs(clearedBefore) : null), [clearedBefore])
    const endedRows = useMemo(() => {
        if (status === 'running' || status === 'offline' || status === 'logs') return []
        const running = new Set(active.map((transfer) => transfer.id))
        return ended.items
            .filter((transfer) => !running.has(transfer.id))
            .filter(
                (transfer) =>
                    clearedMs == null || (transfer.endedAt ?? transfer.createdAt) > clearedMs
            )
            .map((transfer) => toRow(transfer, undefined))
    }, [status, active, ended.items, clearedMs])

    const cfRecentRows = useMemo(() => {
        if (
            status === 'running' ||
            status === 'stopped' ||
            status === 'offline' ||
            status === 'logs'
        ) {
            return []
        }
        return cfRecentAll.filter((item) => {
            if (
                !matchesQuery(
                    `${item.path} ${item.mountPoint} ${item.source} ${item.problem ?? ''} ${item.kind}`
                )
            ) {
                return false
            }
            if (status === 'failed') return item.state === 'Failed' || item.state === 'Waiting'
            if (status === 'completed') return item.state !== 'Failed' && item.state !== 'Waiting'
            return true
        })
    }, [status, cfRecentAll, matchesQuery])

    const timeline = useMemo(() => {
        const entries: TimelineEntry[] = [
            ...endedRows.map((row) => ({
                kind: 'rclone' as const,
                at: row.endedAt ?? row.createdAt,
                row,
            })),
            ...cfRecentRows.map((item) => ({
                kind: 'cloud' as const,
                at: toMs(item.time) ?? now,
                item,
            })),
        ]
        return entries.sort((a, b) => b.at - a.at)
    }, [endedRows, cfRecentRows, now])

    const days = useMemo(
        () =>
            byDay(
                timeline.map((entry) => ({
                    at: entry.at,
                    createdAt: entry.at,
                    endedAt: entry.at,
                    entry,
                })),
                now
            ),
        [timeline, now]
    )

    const uploadCf = useMemo(
        () =>
            cfActiveAll.filter((item) => item.kind === 'Upload' && isActiveCloudState(item.state)),
        [cfActiveAll]
    )
    const downloadCf = useMemo(
        () =>
            cfActiveAll.filter(
                (item) => item.kind === 'Download' && isActiveCloudState(item.state)
            ),
        [cfActiveAll]
    )
    const rcloneUploads = useMemo(
        () =>
            active.filter(
                (transfer) => transfer.operation !== 'download' && !isDeleteOp(transfer.operation)
            ),
        [active, isDeleteOp]
    )
    const rcloneDownloads = useMemo(
        () => active.filter((transfer) => transfer.operation === 'download'),
        [active]
    )
    const uploadCount = uploadCf.length + rcloneUploads.length
    const downloadCount = downloadCf.length + rcloneDownloads.length + downloadingPins.length
    const issueCount =
        cfActiveAll.filter((item) => item.state === 'Waiting' || item.state === 'Failed').length +
        cfRecentAll.filter((item) => item.state === 'Failed').length
    const uploadSpeed =
        uploadCf.reduce((sum, item) => sum + (item.speed ?? 0), 0) +
        rcloneUploads.reduce((sum, transfer) => sum + (progress[transfer.id]?.speed ?? 0), 0)
    const downloadSpeed =
        downloadCf.reduce((sum, item) => sum + (item.speed ?? 0), 0) +
        rcloneDownloads.reduce((sum, transfer) => sum + (progress[transfer.id]?.speed ?? 0), 0)
    const logErrorCount = cloudLogs.filter((entry) => entry.level === 'ERROR').length
    const runningTotal = active.length + cfActiveAll.length + downloadingPins.length

    const [shown, setShown] = useState(false)
    if (
        !shown &&
        (active.length > 0 ||
            ended.items.length > 0 ||
            cfActiveAll.length > 0 ||
            cfRecentAll.length > 0 ||
            offlinePins.length > 0)
    ) {
        setShown(true)
    }

    const [refreshing, setRefreshing] = useState(false)
    const { list } = ended
    const refresh = useCallback(async () => {
        setRefreshing(true)
        try {
            await Promise.all([
                list.refresh(),
                activeQuery.refetch(),
                cfQuery.refetch(),
                offlineQuery.refetch(),
                logsQuery.refetch(),
            ])
        } finally {
            setRefreshing(false)
        }
    }, [list, activeQuery, cfQuery, offlineQuery, logsQuery])

    const runTransferAction = useCallback(
        async (id: string, action: 'pause' | 'resume' | 'stop') => {
            setBusy({ id, action })
            try {
                if (action === 'pause') {
                    await pauseTransfer(id)
                    toastSuccess('Đã tạm dừng tác vụ')
                } else if (action === 'resume') {
                    await resumeTransfer(id)
                    toastSuccess('Đã tiếp tục tác vụ')
                } else {
                    await stopTransfer(id)
                    toastSuccess('Đã dừng tác vụ')
                }
            } catch (error) {
                toastWarning(formatErrorMessage(error))
            } finally {
                setBusy((current) =>
                    current?.id === id && current.action === action ? null : current
                )
            }
        },
        []
    )

    const handleStop = useCallback(
        async (id: string) => runTransferAction(id, 'stop'),
        [runTransferAction]
    )
    const handlePause = useCallback(
        async (id: string) => runTransferAction(id, 'pause'),
        [runTransferAction]
    )
    const handleResume = useCallback(
        async (id: string) => runTransferAction(id, 'resume'),
        [runTransferAction]
    )

    const clearHistory = useCallback(async () => {
        setClearing(true)
        try {
            await clearRecentMountTransfers()
            const nowIso = new Date().toISOString()
            try {
                localStorage.setItem(CLEARED_KEY, nowIso)
            } catch {
                // ignore storage errors
            }
            setClearedBefore(nowIso)
            await Promise.all([cfQuery.refetch(), list.refresh()])
            toastSuccess('Đã dọn lịch sử gần đây')
        } catch (error) {
            toastWarning(formatErrorMessage(error))
        } finally {
            setClearing(false)
        }
    }, [cfQuery, list])

    const filtered = status !== 'all' || search.trim() !== ''
    const clear = () => {
        setStatus('all')
        setSearch('')
        setAsked('')
    }

    const runningCount =
        runningRows.length + runningCf.length + runningOfflinePins.length + runningPreindex.length
    const nothing = runningCount === 0 && timeline.length === 0
    const error = activeQuery.error ?? ended.error
    const tab = STATUSES.find((s) => s.key === status) ?? STATUSES[0]

    const historyActions = (
        <div className="flex items-center gap-1">
            <Tooltip content="Dọn lịch sử gần đây" color="foreground">
                <Button
                    isIconOnly={true}
                    variant="flat"
                    aria-label="Dọn lịch sử gần đây"
                    isLoading={clearing}
                    onPress={clearHistory}
                    data-focus-visible="false"
                >
                    <TrashIcon className="size-4" />
                </Button>
            </Tooltip>
            <Tooltip content={t`Refresh`} color="foreground">
                <Button
                    isIconOnly={true}
                    variant="flat"
                    aria-label={t`Refresh`}
                    onPress={refresh}
                    data-focus-visible="false"
                >
                    <ArrowsRotateIcon className={cn('size-4', refreshing && 'animate-spin')} />
                </Button>
            </Tooltip>
        </div>
    )

    const header = !embedded && (
        <WindowHeader
            look={LOOK}
            description={
                <span className="tabular-nums">
                    {runningTotal > 0
                        ? plural(runningTotal, {
                              one: '# running now. See every transfer with its progress and result.',
                              other: '# running now. See every transfer with its progress and result.',
                          })
                        : t`See your transfers with their progress and result.`}
                </span>
            }
            actions={historyActions}
        />
    )

    if (!shown && !filtered) {
        if (nothing && error) {
            return (
                <EmptyState
                    icon={LOOK.icon}
                    tone={LOOK.tone}
                    title={t`Couldn't load the transfers`}
                    description={formatErrorMessage(error)}
                    actions={
                        <Button
                            onPress={refresh}
                            isLoading={refreshing}
                            variant="flat"
                            data-focus-visible="false"
                        >
                            <Trans>Retry</Trans>
                        </Button>
                    }
                />
            )
        }
        if (activeQuery.isLoading || !ended.settled) {
            return <HistorySkeleton />
        }
        return (
            <EmptyState
                icon={LOOK.icon}
                tone={LOOK.tone}
                title={t`Nothing has moved yet`}
                description={t`Every operation you start shows up here. Your history stays after a restart.`}
                actions={
                    <>
                        <StartTransfer />
                        <Button
                            variant="flat"
                            startContent={
                                <ArrowsRotateIcon
                                    className={cn('size-4', refreshing && 'animate-spin')}
                                />
                            }
                            onPress={refresh}
                            data-focus-visible="false"
                        >
                            <Trans>Refresh</Trans>
                        </Button>
                    </>
                }
            >
                <Steps steps={STEPS} tone={LOOK.tone} />
            </EmptyState>
        )
    }

    const settling =
        status !== 'running' &&
        status !== 'offline' &&
        status !== 'logs' &&
        (ended.loading || !ended.settled) &&
        endedRows.length === 0 &&
        cfRecentRows.length === 0

    return (
        <div className="flex flex-col flex-1 min-h-0">
            <div className="flex flex-col gap-4 px-6 pt-5 pb-4 shrink-0">
                {header}
                <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 text-xs text-default-500 tabular-nums">
                    <span className="inline-flex items-center gap-1.5">
                        <CloudArrowUpIcon className="size-3.5 shrink-0 text-success" />
                        <span>Tải lên</span>
                        <span className="font-semibold text-foreground">{uploadCount}</span>
                        {uploadSpeed > 0 && (
                            <span className="text-success">· {formatSpeed(uploadSpeed)}</span>
                        )}
                    </span>
                    <span className="inline-flex items-center gap-1.5">
                        <DownloadBracketIcon className="size-3.5 shrink-0 text-primary" />
                        <span>Tải xuống</span>
                        <span className="font-semibold text-foreground">{downloadCount}</span>
                        {downloadSpeed > 0 && (
                            <span className="text-primary">· {formatSpeed(downloadSpeed)}</span>
                        )}
                    </span>
                    <span className="inline-flex items-center gap-1.5">
                        <StatusDot
                            kind={
                                downloadingPins.length > 0
                                    ? 'active'
                                    : offlinePins.length > 0
                                      ? 'success'
                                      : 'idle'
                            }
                        />
                        <span>Giữ Offline</span>
                        <span className="font-semibold text-foreground">{offlinePins.length}</span>
                    </span>
                    <span className="inline-flex items-center gap-1.5">
                        <StatusDot kind={issueCount > 0 ? 'warning' : 'idle'} />
                        <span>Chờ / Lỗi</span>
                        <span className="font-semibold text-foreground">{issueCount}</span>
                    </span>
                </div>
                <div className="flex flex-wrap items-center gap-3">
                    <Input
                        aria-label={t`Search transfers`}
                        placeholder={t`Search by number, path or error`}
                        value={search}
                        onValueChange={setSearch}
                        isClearable={true}
                        onClear={() => setSearch('')}
                        startContent={<SearchIcon className="size-4 shrink-0 text-default-400" />}
                        className="flex-1 min-w-56 max-w-sm"
                        autoCapitalize="off"
                        autoComplete="off"
                        autoCorrect="off"
                        spellCheck="false"
                    />
                    <Tabs
                        aria-label={t({
                            message: 'Status',
                            comment: 'The tabs that show the transfers in one state.',
                        })}
                        size="sm"
                        radius="full"
                        selectedKey={status}
                        onSelectionChange={(key) => isStatus(key) && setStatus(key)}
                        classNames={{ tab: 'h-8 px-3' }}
                    >
                        {STATUSES.map((s) => (
                            <Tab
                                key={s.key}
                                title={
                                    s.key === 'running' && runningTotal > 0 ? (
                                        <span className="flex items-center gap-1.5">
                                            <StatusDot kind="active" />
                                            {s.label}
                                            <span className="tabular-nums opacity-60">
                                                {runningTotal}
                                            </span>
                                        </span>
                                    ) : s.key === 'offline' && offlinePins.length > 0 ? (
                                        <span>
                                            {s.label}
                                            <span className="tabular-nums opacity-60 ml-1">
                                                {offlinePins.length}
                                            </span>
                                        </span>
                                    ) : s.key === 'logs' && logErrorCount > 0 ? (
                                        <span>
                                            {s.label}
                                            <span className="tabular-nums opacity-60 ml-1">
                                                {logErrorCount}
                                            </span>
                                        </span>
                                    ) : (
                                        s.label
                                    )
                                }
                            />
                        ))}
                    </Tabs>
                    {embedded && <div className="ml-auto shrink-0">{historyActions}</div>}
                </div>
            </div>

            <div className="flex flex-col flex-1 min-h-0 gap-8 px-6 pt-1 pb-10 overflow-y-auto">
                {status === 'offline' ? (
                    <OfflinePinsView
                        pins={offlinePins}
                        search={asked}
                        now={now}
                        pinNow={pinNow}
                        pausedMounts={pausedMounts}
                        onRefresh={() => offlineQuery.refetch()}
                        refreshing={offlineQuery.isFetching}
                        onChanged={() => offlineQuery.refetch()}
                    />
                ) : status === 'logs' ? (
                    <LogsView logs={cloudLogs} search={asked} />
                ) : (
                    <>
                        {runningCount > 0 && (
                            <section aria-labelledby={runningId} className="flex flex-col gap-3">
                                <SectionTitle
                                    id={runningId}
                                    title={
                                        <span className="flex items-center gap-2">
                                            {status === 'failed' ? (
                                                'Đang chờ / Lỗi'
                                            ) : (
                                                <Trans>Running now</Trans>
                                            )}
                                            <span className="font-normal tabular-nums text-default-400">
                                                {runningCount}
                                            </span>
                                        </span>
                                    }
                                    className="px-1"
                                />
                                <Panel>
                                    <ul className="flex flex-col divide-y divide-divider">
                                        {runningRows.map((row) => (
                                            <li key={row.id}>
                                                <RunningCard
                                                    row={row}
                                                    onSelect={onSelect}
                                                    onStop={handleStop}
                                                    onPause={handlePause}
                                                    onResume={handleResume}
                                                    busy={busy?.id === row.id ? busy.action : null}
                                                />
                                            </li>
                                        ))}
                                        {runningCf.map((item) => (
                                            <li
                                                key={`cf-${item.mountId}-${item.kind}-${item.path}-${item.id}`}
                                            >
                                                <CloudFilesRow item={item} now={now} />
                                            </li>
                                        ))}
                                        {runningOfflinePins.map((pin) => (
                                            <li key={`pin-${pin.path}`}>
                                                <OfflinePinRow
                                                    pin={pin}
                                                    now={now}
                                                    pinNow={pinNow}
                                                    paused={pausedMounts.has(
                                                        pin.mountPoint.trim().toLowerCase()
                                                    )}
                                                    actions={false}
                                                />
                                            </li>
                                        ))}
                                        {runningPreindex.map((item) => (
                                            <li key={`preindex-${item.mountId}`}>
                                                <PreindexRow item={item} />
                                            </li>
                                        ))}
                                    </ul>
                                </Panel>
                            </section>
                        )}
                        {activeQuery.isError && (
                            <ListError
                                error={activeQuery.error}
                                retrying={activeQuery.isFetching}
                                onRetry={() => activeQuery.refetch()}
                            />
                        )}
                        {timeline.length > 0 && (
                            <section
                                aria-label={t({
                                    message: 'Ended',
                                    comment: 'The list of the transfers that have ended.',
                                })}
                                className="flex flex-col gap-6"
                            >
                                {days.map(({ day, items }) => (
                                    <Day key={day} day={day} count={items.length}>
                                        {items.map(({ entry }) =>
                                            entry.kind === 'rclone' ? (
                                                <li key={entry.row.id}>
                                                    <EndedRow
                                                        row={entry.row}
                                                        onSelect={onSelect}
                                                        onRetry={onRetry}
                                                    />
                                                </li>
                                            ) : (
                                                <li
                                                    key={`cf-${entry.item.mountId}-${entry.item.kind}-${entry.item.path}-${entry.item.id}-${entry.at}`}
                                                >
                                                    <CloudFilesRow item={entry.item} now={now} />
                                                </li>
                                            )
                                        )}
                                    </Day>
                                ))}
                            </section>
                        )}
                        {status !== 'running' &&
                            (ended.error && !nothing ? (
                                <ListError
                                    error={ended.error}
                                    retrying={ended.loading}
                                    onRetry={list.retry}
                                />
                            ) : ended.hasOlder && endedRows.length > 0 ? (
                                <LoadOlder loading={ended.loading} onLoad={list.older} />
                            ) : null)}

                        {nothing &&
                            (settling ? (
                                <RowsSkeleton />
                            ) : error ? (
                                <ListError
                                    error={error}
                                    retrying={refreshing}
                                    onRetry={() => {
                                        refresh()
                                    }}
                                />
                            ) : (
                                <EmptyState
                                    icon={SearchIcon}
                                    tone={LOOK.tone}
                                    title={asked ? t`No transfers match` : tab.empty}
                                    description={asked ? tab.noMatch(asked) : tab.none}
                                    className="flex-1 min-h-0"
                                    actions={
                                        <Button
                                            variant="flat"
                                            onPress={clear}
                                            data-focus-visible="false"
                                        >
                                            {asked ? t`Clear search` : t`Show all transfers`}
                                        </Button>
                                    }
                                />
                            ))}
                    </>
                )}
            </div>
        </div>
    )
}

const STEPS = [
    t`Start a copy, a sync or another operation.`,
    t`Follow its progress here while it runs.`,
    t`Come back to see what moved or failed, and retry.`,
]

const OPERATIONS = [
    'copy',
    'move',
    'sync',
    'bisync',
    'download',
    'delete',
    'purge',
] as const satisfies readonly OperationName[]

function StartTransfer() {
    return (
        <Dropdown shadow={platform() === 'windows' ? 'none' : undefined}>
            <DropdownTrigger>
                <Button
                    color="primary"
                    className={toneButton(LOOK.tone)}
                    startContent={<PlusIcon className="size-4" />}
                >
                    <Trans>Start a transfer</Trans>
                </Button>
            </DropdownTrigger>
            <DropdownMenu
                aria-label={t`Which operation to start`}
                onAction={(key) => {
                    openWindow(`/${String(key)}`).catch(onErrorDialog(t`Couldn't open the window`))
                }}
            >
                {OPERATIONS.map((operation) => {
                    const look = WINDOWS[operation]
                    return (
                        <DropdownItem
                            key={operation}
                            startContent={<IconTile icon={look.icon} tone={look.tone} size="sm" />}
                        >
                            {look.title}
                        </DropdownItem>
                    )
                })}
            </DropdownMenu>
        </Dropdown>
    )
}

function Day({ day, count, children }: { day: string; count: number; children: ReactNode }) {
    return (
        <div className="flex flex-col gap-2.5">
            <h3 className="flex items-baseline gap-2 px-1 text-xs font-semibold text-default-500">
                {day}
                <span className="font-medium tabular-nums text-default-400">{count}</span>
            </h3>
            <Panel className="overflow-hidden">
                <ul className="flex flex-col divide-y divide-divider">{children}</ul>
            </Panel>
        </div>
    )
}

function RowsSkeleton({ rows = 4 }: { rows?: number }) {
    return (
        <Panel className="flex flex-col divide-y divide-divider" aria-busy={true}>
            {Array.from({ length: rows }, (_, i) => (
                <div key={i} className="flex items-center gap-3.5 py-3.5 pl-4 pr-3">
                    <Skeleton className="rounded-lg size-7" />
                    <div className="flex flex-col flex-1 gap-2">
                        <Skeleton className="w-64 h-3.5 rounded-md" />
                        <Skeleton className="w-40 h-3 rounded-md" />
                    </div>
                    <Skeleton className="w-20 h-3.5 rounded-md" />
                    <Skeleton className="w-10 h-3 rounded-md" />
                </div>
            ))}
        </Panel>
    )
}

function HistorySkeleton() {
    return (
        <div aria-busy={true} aria-label={t`Loading`} className="flex flex-col gap-5 px-6 pt-5">
            <div className="flex items-center gap-3.5">
                <Skeleton className="size-12 rounded-[14px]" />
                <div className="flex flex-col gap-2">
                    <Skeleton className="w-32 h-5 rounded-md" />
                    <Skeleton className="h-3.5 rounded-md w-72" />
                </div>
            </div>
            <div className="flex gap-3">
                <Skeleton className="w-full h-10 max-w-sm rounded-xl" />
                <Skeleton className="h-10 rounded-full w-80" />
            </div>
            <RowsSkeleton />
        </div>
    )
}

function ListError({
    error,
    retrying,
    onRetry,
}: {
    error: unknown
    retrying: boolean
    onRetry: () => void
}) {
    return (
        <div className="flex flex-col items-center gap-3 px-10 py-6 text-center">
            <p className="text-sm text-danger">{formatErrorMessage(error)}</p>
            <Button
                size="sm"
                variant="flat"
                isLoading={retrying}
                onPress={onRetry}
                data-focus-visible="false"
            >
                <Trans>Retry</Trans>
            </Button>
        </div>
    )
}

function LoadOlder({ loading, onLoad }: { loading: boolean; onLoad: () => void }) {
    const sentinel = useRef<HTMLDivElement>(null)
    const load = useRef(onLoad)
    useLayoutEffect(() => {
        load.current = onLoad
    })
    useEffect(() => {
        const node = sentinel.current
        if (!node) return
        const observer = new IntersectionObserver((entries) => {
            if (entries.some((entry) => entry.isIntersecting)) load.current()
        })
        observer.observe(node)
        return () => observer.disconnect()
    }, [])
    return (
        <div ref={sentinel} className="flex justify-center py-4">
            {loading ? (
                <Spinner size="sm" />
            ) : (
                <Button size="sm" variant="light" onPress={onLoad} data-focus-visible="false">
                    <Trans>Show older transfers</Trans>
                </Button>
            )}
        </div>
    )
}
