import { Button, Chip, cn, Tooltip } from '@heroui/react'
import { t } from '@lingui/core/macro'
import { Trans } from '@lingui/react/macro'
import {
    AngleRightSmall as AngleRightSmallIcon,
    ArchiveBox as ArchiveBoxIcon,
    ArrowRotateRight as ArrowRotateRightIcon,
    ArrowsRotate as ArrowsRotateIcon,
    Clock as ClockIcon,
    CloudArrowUp as CloudArrowUpIcon,
    DiagramTree as DiagramTreeIcon,
    DownloadBracket as DownloadBracketIcon,
    FloppyDisk as FloppyDiskIcon,
    Folder as FolderIcon,
    FolderConnection as FolderConnectionIcon,
    LayerGroup as LayerGroupIcon,
    Page as PageIcon,
    Pause as PauseIcon,
    PenLine as PenLineIcon,
    Play as PlayIcon,
    SparklesAi as SparklesAiIcon,
    Trash as TrashIcon,
    XmarkCircle as XmarkCircleIcon,
} from '@zappicon/react'
import { memo } from 'react'
import type * as Core from '../../../lib/core/types'
import { formatBytes, formatDate, formatNumber } from '../../../lib/format'
import { revealPath } from '../../../lib/shell'
import { useTransferFiles } from '../../../lib/transfers'
import { canPause, percent } from '../../../lib/transfers/rows'
import { IconTile } from '../../components/look/IconTile'
import { StatusDot, type StatusKind } from '../../components/look/Status'
import { ToneProgress } from '../../components/look/ToneProgress'
import { WINDOWS, type WindowLook } from '../../routes'
import {
    fileBaseName,
    fileDirection,
    fileDirectionLabel,
    fileDirPath,
    joinLocalFilePath,
    localRootOf,
    type NamedOrigin,
    operationLabel,
    originOf,
    pathsOf,
    rowTimeOf,
    standingOf,
    statusOf,
} from './describe'

type Transfer = Core.Transfers.Transfer
type Icon = typeof PageIcon

export function ArrowRotateLeftIcon({ className }: { className?: string }) {
    return <ArrowRotateRightIcon className={cn('-scale-x-100', className)} />
}

export function lookOfOperation(operation: string): WindowLook {
    switch (operation) {
        case 'copy':
        case 'move':
        case 'sync':
        case 'bisync':
        case 'delete':
        case 'purge':
        case 'download':
            return WINDOWS[operation]
        case 'delete-folder':
            return { ...WINDOWS.delete, title: operationLabel(operation) }
        case 'cleanup':
            return { title: operationLabel(operation), icon: ArchiveBoxIcon, tone: 'graphite' }
        case 'save':
            return { title: operationLabel(operation), icon: FloppyDiskIcon, tone: 'blue' }
        case 'rename':
            return { title: operationLabel(operation), icon: PenLineIcon, tone: 'graphite' }
        default:
            return { title: operationLabel(operation), icon: PageIcon, tone: 'graphite' }
    }
}

export const ORIGINS: Record<NamedOrigin, { label: string; icon: Icon }> = {
    schedule: {
        label: t({
            message: 'Schedule',
            context: 'where a transfer was started from',
            comment: 'A noun: the schedule that started the transfer.',
        }),
        icon: ClockIcon,
    },
    template: {
        label: t({ message: 'Template', comment: 'A noun: a saved set of paths and options.' }),
        icon: LayerGroupIcon,
    },
    commander: { label: WINDOWS.commander.title, icon: DiagramTreeIcon },
    watcher: {
        label: t({ message: 'Watcher', comment: 'A noun: a watcher runs a transfer on a change.' }),
        icon: FolderConnectionIcon,
    },
    agent: {
        label: t({
            message: 'Agent',
            comment: 'A noun: the AI agent, such as Claude Code, that started the transfer.',
        }),
        icon: SparklesAiIcon,
    },
}

export type Row = Transfer & {
    isActive: boolean
    bytes: number
    totalBytes: number
    speed: number
    progress: number
    status: string
}

export function toRow(transfer: Transfer, live: Core.Bus.TransferProgress | null | undefined): Row {
    const numbers = transfer.state === 'running' ? live : undefined
    const bytes = numbers?.bytes ?? transfer.stats?.bytes ?? 0
    const totalBytes = numbers?.totalBytes ?? transfer.stats?.totalBytes ?? 0
    return {
        ...transfer,
        isActive: transfer.endedAt === null,
        bytes,
        totalBytes,
        speed: numbers?.speed ?? 0,
        progress: transfer.state === 'completed' ? 100 : percent(bytes, totalBytes),
        status: statusOf(transfer, numbers),
    }
}

export const STANDING_KIND: Record<string, StatusKind> = {
    completed: 'success',
    failed: 'danger',
    stopped: 'idle',
    interrupted: 'warning',
}

function Paths({ row }: { row: Row }) {
    const { from, to, arrow, full } = pathsOf(row)
    if (!to) {
        return (
            <span className="truncate text-default-500" title={full}>
                {from}
            </span>
        )
    }
    return (
        <span className="truncate text-default-500" title={full}>
            <span aria-hidden={true}>
                {from}
                <span className="mx-1.5 text-default-400">{arrow}</span>
                {to}
            </span>
            <span className="sr-only">
                {t({
                    message: `${from} to ${to}`,
                    comment: 'The paths of a transfer, read aloud: "Photos to gdrive:Photos".',
                })}
            </span>
        </span>
    )
}

function Origin({ row }: { row: Row }) {
    const key = originOf(row.origin)
    if (!key) return null
    const origin = ORIGINS[key]
    const name = row.origin.name
    return (
        <span className={cn('flex items-center min-w-0 gap-1', name ? 'max-w-[45%]' : 'shrink-0')}>
            <origin.icon className="size-3.5 shrink-0" />
            {key === 'agent' && name ? (
                <span className="truncate" title={name}>
                    {name}
                </span>
            ) : (
                <>
                    <span className="shrink-0">{origin.label}</span>
                    {name && (
                        <span className="truncate" title={name}>
                            · {name}
                        </span>
                    )}
                </>
            )}
        </span>
    )
}

function DryRun() {
    return (
        <Chip size="sm" variant="flat" color="warning" className="h-5 shrink-0">
            <Trans comment="A transfer that only showed what it would do, without changing files.">
                Dry run
            </Trans>
        </Chip>
    )
}

export const RunningCard = memo(function RunningCard({
    row,
    onSelect,
    onStop,
    onPause,
    onResume,
    busy = null,
}: {
    row: Row
    onSelect: (id: string) => void
    onStop?: (id: string) => void
    onPause?: (id: string) => void
    onResume?: (id: string) => void
    busy?: 'pause' | 'resume' | 'stop' | null
}) {
    const look = lookOfOperation(row.operation)
    const queued = row.state === 'queued'
    const paused = row.state === 'paused'
    const pausable = canPause(row)
    const seq = row.seq
    return (
        <div className="flex flex-col gap-3 px-4 py-3.5">
            <div className="flex items-center w-full min-w-0 gap-3">
                <button
                    type="button"
                    onClick={() => onSelect(row.id)}
                    className="flex items-center flex-1 min-w-0 gap-3.5 text-left outline-none rounded-lg focus-visible:ring-2 focus-visible:ring-primary"
                >
                    <IconTile icon={look.icon} tone={look.tone} size="md" />
                    <span className="flex flex-col flex-1 min-w-0 gap-0.5">
                        <span className="flex items-baseline min-w-0 gap-2 text-sm">
                            <span className="font-semibold shrink-0 text-[15px]">
                                {operationLabel(row.operation, row.origin)}
                            </span>
                            <Paths row={row} />
                        </span>
                        <span className="flex items-center min-w-0 text-xs gap-x-2 text-default-500">
                            <span className="font-medium tabular-nums shrink-0">#{row.seq}</span>
                            <Origin row={row} />
                            {row.isDryRun && <DryRun />}
                            {row.status && (
                                <span className="truncate tabular-nums">{row.status}</span>
                            )}
                        </span>
                    </span>
                    <span className="flex flex-col items-end gap-0.5 shrink-0">
                        <span className="text-lg font-semibold leading-none tabular-nums">
                            {queued
                                ? t({ message: 'Queued', context: 'state of a transfer' })
                                : row.totalBytes > 0
                                  ? formatNumber(row.progress / 100, { style: 'percent' })
                                  : null}
                        </span>
                        {!queued && row.speed > 0 && (
                            <span className="text-xs tabular-nums text-default-500">
                                {formatBytes(row.speed)}/s
                            </span>
                        )}
                    </span>
                    <AngleRightSmallIcon className="size-5 shrink-0 text-default-400" />
                </button>
                {onResume && paused && (
                    <Button
                        size="sm"
                        variant="flat"
                        color="primary"
                        isLoading={busy === 'resume'}
                        startContent={
                            busy !== 'resume' && (
                                <PlayIcon className="size-3.5" aria-hidden="true" />
                            )
                        }
                        onPress={() => onResume(row.id)}
                        aria-label={`Tiếp tục #${seq}`}
                        className="shrink-0"
                    >
                        Tiếp tục
                    </Button>
                )}
                {onPause && pausable && (
                    <Button
                        size="sm"
                        variant="flat"
                        isLoading={busy === 'pause'}
                        startContent={
                            busy !== 'pause' && (
                                <PauseIcon className="size-3.5" aria-hidden="true" />
                            )
                        }
                        onPress={() => onPause(row.id)}
                        aria-label={`Tạm dừng #${seq}`}
                        className="shrink-0"
                    >
                        Tạm dừng
                    </Button>
                )}
                {onStop && (
                    <Tooltip content="Dừng tác vụ này" color="foreground" delay={300}>
                        <Button
                            size="sm"
                            variant="flat"
                            color="danger"
                            isLoading={busy === 'stop'}
                            startContent={
                                busy !== 'stop' && (
                                    <XmarkCircleIcon className="size-3.5" aria-hidden="true" />
                                )
                            }
                            onPress={() => onStop(row.id)}
                            aria-label={`Dừng chuyển #${seq}`}
                            className="shrink-0"
                        >
                            Dừng
                        </Button>
                    </Tooltip>
                )}
            </div>
            <ToneProgress
                tone={look.tone}
                label={t`Progress of #${seq}`}
                value={queued || row.totalBytes === 0 ? undefined : row.progress / 100}
            />
        </div>
    )
})

export const EndedRow = memo(function EndedRow({
    row,
    onSelect,
    onRetry,
}: {
    row: Row
    onSelect: (id: string) => void
    onRetry: (id: string) => void
}) {
    const look = lookOfOperation(row.operation)
    const failed = row.state === 'failed'
    const standing = standingOf(row)
    const at = row.endedAt ?? row.createdAt
    const seq = row.seq
    const showWatcherFiles =
        row.origin.kind === 'watcher' &&
        row.state === 'completed' &&
        !row.isDryRun &&
        (row.stats?.transfers ?? 0) + (row.stats?.deletes ?? 0) + (row.stats?.renames ?? 0) > 0
    return (
        <div className="flex flex-col">
            <div className="relative flex items-center gap-3.5 px-4 py-3.5 group/row transition-colors duration-150 ease-out hover:bg-default-100/50 has-[[data-row]:focus-visible]:bg-default-100/50">
                <IconTile icon={look.icon} tone={look.tone} size="md" />
                <span className="flex flex-col flex-1 min-w-0 gap-0.5">
                    <span className="flex items-baseline min-w-0 gap-2 text-sm">
                        <button
                            type="button"
                            data-row={true}
                            onClick={() => onSelect(row.id)}
                            className="font-semibold text-left outline-none shrink-0 after:absolute after:inset-0 after:content-[''] focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-primary"
                        >
                            {operationLabel(row.operation, row.origin)}
                            <span className="sr-only"> #{row.seq}</span>
                        </button>
                        <Paths row={row} />
                    </span>
                    <span className="flex items-center min-w-0 text-xs gap-x-2 text-default-500">
                        <span className="font-medium tabular-nums shrink-0">#{row.seq}</span>
                        <Origin row={row} />
                        {row.isDryRun && <DryRun />}
                        {row.status && (
                            <span
                                className={cn(
                                    'truncate tabular-nums',
                                    failed && 'text-danger-600 dark:text-danger-500'
                                )}
                                title={failed && row.error ? row.error : undefined}
                            >
                                {row.status}
                            </span>
                        )}
                    </span>
                </span>
                {failed && (
                    <Tooltip
                        content={t`Choose failed files to retry`}
                        color="foreground"
                        delay={300}
                    >
                        <Button
                            size="sm"
                            variant="flat"
                            startContent={<ArrowRotateLeftIcon className="size-3.5" />}
                            onPress={() => onRetry(row.id)}
                            aria-label={t`Retry the failures of #${seq}`}
                            className="relative z-10 opacity-0 transition-opacity duration-150 ease-out group-hover/row:opacity-100 group-focus-within/row:opacity-100 motion-reduce:transition-none"
                        >
                            <Trans>Retry</Trans>
                        </Button>
                    </Tooltip>
                )}
                {standing && (
                    <span
                        className={cn(
                            'flex items-center gap-2 text-sm font-medium min-w-32 whitespace-nowrap shrink-0',
                            failed && 'text-danger-600 dark:text-danger-500'
                        )}
                    >
                        <StatusDot kind={STANDING_KIND[row.state] ?? 'idle'} />
                        <span>{standing.label}</span>
                    </span>
                )}
                <time
                    dateTime={new Date(at).toISOString()}
                    title={formatDate(at)}
                    className="min-w-20 text-xs text-right whitespace-nowrap text-default-500 tabular-nums shrink-0"
                >
                    {rowTimeOf(at)}
                </time>
                <AngleRightSmallIcon className="size-5 shrink-0 text-default-400" />
            </div>
            {showWatcherFiles && (
                <WatcherFilePreview
                    transferId={row.id}
                    localRoot={localRootOf(row)}
                    onSelect={onSelect}
                />
            )}
        </div>
    )
})

const WATCHER_PREVIEW_LIMIT = 5

function revealLocalFile(localRoot: string, relPath: string) {
    const target = joinLocalFilePath(localRoot, relPath)
    void revealPath(target).catch(() => {
        const parent = target.replace(/[\\/][^\\/]+$/, '')
        return revealPath(parent || localRoot).catch(() => revealPath(localRoot))
    })
}

function WatcherFilePreview({
    transferId,
    localRoot,
    onSelect,
}: {
    transferId: string
    localRoot: string
    onSelect: (id: string) => void
}) {
    const { files, total } = useTransferFiles(transferId, 'transferred')
    if (files.length === 0) return null
    const shown = files.slice(0, WATCHER_PREVIEW_LIMIT)
    const more = Math.max(0, total - shown.length)
    return (
        <ul className="flex flex-col gap-1.5 pb-3 pl-[4.25rem] pr-4 -mt-1.5">
            {shown.map((item, idx) => {
                const dir = fileDirection(item)
                const sizeBytes = item.size > 0 ? item.size : item.bytes
                const folder = fileDirPath(item.name)
                const DirIcon =
                    dir === 'upload'
                        ? CloudArrowUpIcon
                        : dir === 'download'
                          ? DownloadBracketIcon
                          : dir === 'delete'
                            ? TrashIcon
                            : ArrowsRotateIcon
                return (
                    <li
                        key={`${item.name}-${idx}`}
                        className="flex items-center justify-between gap-3 text-xs text-default-600"
                    >
                        <div className="flex flex-col flex-1 min-w-0 gap-0.5">
                            <span className="flex items-center min-w-0 gap-2">
                                <DirIcon
                                    className={cn(
                                        'size-3.5 shrink-0',
                                        dir === 'upload' && 'text-success',
                                        dir === 'download' && 'text-sky-500',
                                        dir === 'delete' && 'text-danger',
                                        dir !== 'upload' &&
                                            dir !== 'download' &&
                                            dir !== 'delete' &&
                                            'text-default-400'
                                    )}
                                />
                                <span className="truncate font-medium" title={item.name}>
                                    {fileBaseName(item.name)}
                                </span>
                                <span
                                    className={cn(
                                        'shrink-0 text-[11px]',
                                        dir === 'upload' && 'text-success-600 dark:text-success-400',
                                        dir === 'download' && 'text-sky-600 dark:text-sky-400',
                                        dir === 'delete' && 'text-danger-600 dark:text-danger-400',
                                        dir !== 'upload' &&
                                            dir !== 'download' &&
                                            dir !== 'delete' &&
                                            'text-default-500'
                                    )}
                                >
                                    {fileDirectionLabel(dir)}
                                </span>
                            </span>
                            {folder && (
                                <span
                                    className="font-mono text-[11px] text-default-400 truncate pl-5.5"
                                    title={item.name}
                                >
                                    {folder}
                                </span>
                            )}
                        </div>
                        <span className="flex items-center gap-2 shrink-0">
                            {sizeBytes > 0 && (
                                <span className="tabular-nums text-default-500">
                                    {formatBytes(sizeBytes)}
                                </span>
                            )}
                            {localRoot && (
                                <Tooltip content="Mở vị trí tệp" color="foreground" delay={300}>
                                    <Button
                                        size="sm"
                                        variant="flat"
                                        isIconOnly={true}
                                        aria-label="Mở vị trí tệp"
                                        className="size-7 min-w-7"
                                        onPress={() => revealLocalFile(localRoot, item.name)}
                                    >
                                        <FolderIcon className="size-3.5" />
                                    </Button>
                                </Tooltip>
                            )}
                        </span>
                    </li>
                )
            })}
            {more > 0 && (
                <li>
                    <button
                        type="button"
                        onClick={() => onSelect(transferId)}
                        className="text-[11px] font-medium text-primary hover:underline"
                    >
                        +{formatNumber(more)} tệp khác
                    </button>
                </li>
            )}
        </ul>
    )
}
