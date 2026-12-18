import { Button, cn, Modal, ModalBody, ModalContent, ModalFooter, ModalHeader } from '@heroui/react'
import { useQuery } from '@tanstack/react-query'
import {
    ArrowsRotate as ArrowsRotateIcon,
    CheckCircle as CheckCircleIcon,
    DownloadBracket as DownloadBracketIcon,
    ExclamationTriangle as ExclamationTriangleIcon,
    InfoCircle as InfoCircleIcon,
} from '@zappicon/react'
import { type ReactNode, startTransition, useCallback, useEffect, useRef, useState } from 'react'
import { formatErrorMessage } from '../../lib/errors'
import { formatBytes } from '../../lib/format'
import { openUrl, type UpdateRelease, type UpdateState, updater, version } from '../../lib/shell'
import { toneButton } from './look/buttons'
import { IconTile } from './look/IconTile'
import { ToneProgress } from './look/ToneProgress'

type Result =
    | { kind: 'idle' }
    | { kind: 'checking' }
    | { kind: 'current'; version: string; notes?: string }
    | { kind: 'release'; release: UpdateRelease; notes?: string }
    | { kind: 'failed' }

const releaseNotesCache = new Map<string, Promise<string>>()

function loadReleaseNotes(version: string): Promise<string> {
    let pending = releaseNotesCache.get(version)
    if (!pending) {
        pending = fetch(
            `https://api.github.com/repos/dincenzo2-wq/Rclone-Sync/releases/tags/v${encodeURIComponent(version)}`,
            { headers: { Accept: 'application/vnd.github+json' } }
        )
            .then(async (response) => {
                if (!response.ok) throw new Error(`GitHub release ${response.status}`)
                const data = (await response.json()) as { body?: unknown }
                return typeof data.body === 'string' ? data.body : ''
            })
            .catch((error) => {
                releaseNotesCache.delete(version)
                throw error
            })
        releaseNotesCache.set(version, pending)
    }
    return pending
}

function versionLabel(value: string | null | undefined): string {
    if (!value) return '—'
    return /^v/i.test(value) ? value : `v${value}`
}

function flowActive(flow: UpdateState | null): boolean {
    return flow?.phase === 'downloading' || flow?.phase === 'installing'
}

export function UpdateDialog({ isOpen, onClose }: { isOpen: boolean; onClose: () => void }) {
    const availabilityQuery = useQuery({
        queryKey: ['updater', 'available'],
        queryFn: () => updater.available(),
        enabled: isOpen,
    })
    const [result, setResult] = useState<Result>({ kind: 'idle' })
    const [notesLoading, setNotesLoading] = useState(false)
    const [flow, setFlow] = useState<UpdateState | null>(null)
    const [installing, setInstalling] = useState(false)
    const [installError, setInstallError] = useState<string | null>(null)
    const checkId = useRef(0)
    const autoChecked = useRef(false)

    useEffect(
        () =>
            updater.onState((state) => {
                startTransition(() => {
                    if (state.phase === 'downloading' || state.phase === 'installing') {
                        setFlow(state)
                        setInstallError(null)
                    } else if (state.phase === 'error') {
                        setFlow(null)
                        setInstalling(false)
                        setInstallError(state.error || 'Không thể cài đặt bản cập nhật.')
                    } else {
                        setFlow((previous) => (previous ? null : previous))
                        setInstalling(false)
                    }
                })
            }),
        []
    )

    const loadNotesFor = useCallback(async (releaseVersion: string, request: number) => {
        const clean = releaseVersion.trim().replace(/^v/i, '')
        if (!clean || clean === 'dev') return
        setNotesLoading(true)
        try {
            const notes = await loadReleaseNotes(clean)
            if (request !== checkId.current) return
            setResult((previous) => {
                if (previous.kind === 'current' && previous.version === releaseVersion) {
                    return { ...previous, notes }
                }
                if (previous.kind === 'release' && previous.release.version === releaseVersion) {
                    return { ...previous, notes }
                }
                return previous
            })
        } catch {
            // Leave the notes empty; the dialog says there are none to show.
        } finally {
            if (request === checkId.current) setNotesLoading(false)
        }
    }, [])

    const runCheck = useCallback(async () => {
        const request = ++checkId.current
        setInstallError(null)
        setNotesLoading(false)
        setResult({ kind: 'checking' })
        try {
            const release = await updater.check()
            if (request !== checkId.current) return
            if (release) {
                const notes = release.notes?.trim() ? release.notes : undefined
                setResult({ kind: 'release', release, notes })
                if (!notes) void loadNotesFor(release.version, request)
            } else {
                const current = version()
                setResult({ kind: 'current', version: current })
                void loadNotesFor(current, request)
            }
        } catch {
            if (request !== checkId.current) return
            setResult({ kind: 'failed' })
        }
    }, [loadNotesFor])

    const availability = availabilityQuery.data
    const unsupported = !!availability && !availability.ok && !availability.manual
    const manual = !!availability?.manual
    const busy = flowActive(flow) || installing

    useEffect(() => {
        if (!isOpen) {
            autoChecked.current = false
            return
        }
        if (availability === undefined && !availabilityQuery.isError) return
        if (autoChecked.current) return
        autoChecked.current = true
        if (unsupported || busy) return
        void runCheck()
    }, [isOpen, availability, availabilityQuery.isError, unsupported, busy, runCheck])

    const install = async () => {
        if (result.kind !== 'release') return
        if (manual) {
            try {
                await openUrl(result.release.page)
            } catch (error) {
                setInstallError(formatErrorMessage(error, String(error)))
            }
            return
        }
        setInstallError(null)
        setInstalling(true)
        try {
            await updater.install()
        } catch (error) {
            setInstallError(formatErrorMessage(error, String(error)))
        } finally {
            setInstalling(false)
        }
    }

    const currentVersion =
        result.kind === 'release' ? result.release.current || version() : version()
    const latestVersion =
        result.kind === 'release'
            ? result.release.version
            : result.kind === 'current'
              ? result.version
              : flow?.version || null
    const checking =
        !unsupported &&
        !availabilityQuery.isError &&
        result.kind !== 'failed' &&
        (availabilityQuery.isLoading ||
            result.kind === 'checking' ||
            (result.kind === 'idle' && !busy))
    const flowPct =
        flow?.phase === 'downloading' && flow.total > 0
            ? Math.min(100, Math.round(((flow.done ?? 0) / flow.total) * 100))
            : flow?.phase === 'installing'
              ? 100
              : null

    const status = (() => {
        if (availabilityQuery.isError && (result.kind === 'idle' || result.kind === 'failed')) {
            return {
                icon: <ExclamationTriangleIcon className="size-4 shrink-0 text-danger" />,
                text: 'Không thể kiểm tra cập nhật.',
                tone: 'text-danger',
                detail: 'Kiểm tra kết nối mạng rồi thử lại.',
            }
        }
        if (unsupported) {
            return {
                icon: <InfoCircleIcon className="size-4 shrink-0 text-default-500" />,
                text: 'Bản Z-Cloud này không tự cập nhật được.',
                tone: 'text-foreground',
                detail:
                    availability?.why || 'Hãy tải phiên bản mới từ trang phát hành của Z-Cloud.',
            }
        }
        if (flowActive(flow)) {
            const downloading = flow?.phase === 'downloading'
            return {
                icon: (
                    <ArrowsRotateIcon className="size-4 shrink-0 animate-spin motion-reduce:animate-none text-primary" />
                ),
                text: downloading
                    ? `Đang tải bản cập nhật${flow?.version ? ` ${versionLabel(flow.version)}` : ''}…`
                    : 'Đang cài đặt bản cập nhật…',
                tone: 'text-foreground',
                detail: downloading
                    ? flow?.total && flow.total > 0
                        ? `${formatBytes(flow.done ?? 0)} / ${formatBytes(flow.total)} (${flowPct}%)`
                        : undefined
                    : 'Z-Cloud sẽ tự khởi động lại khi hoàn tất.',
            }
        }
        if (checking) {
            return {
                icon: (
                    <ArrowsRotateIcon className="size-4 shrink-0 animate-spin motion-reduce:animate-none text-default-500" />
                ),
                text: 'Đang kiểm tra cập nhật…',
                tone: 'text-default-600',
                detail: undefined,
            }
        }
        if (result.kind === 'current') {
            return {
                icon: <CheckCircleIcon className="size-4 shrink-0 text-success" />,
                text: 'Bạn đang sử dụng phiên bản mới nhất.',
                tone: 'text-success',
                detail: undefined,
            }
        }
        if (result.kind === 'release') {
            return {
                icon: <DownloadBracketIcon className="size-4 shrink-0 text-primary" />,
                text: `Đã có phiên bản mới ${versionLabel(result.release.version)}`,
                tone: 'text-foreground',
                detail: manual
                    ? 'Bản này cần tải và cài đặt thủ công từ GitHub Releases.'
                    : result.release.recommended
                      ? 'Bản cập nhật này được khuyến nghị cài đặt.'
                      : undefined,
            }
        }
        return {
            icon: <ExclamationTriangleIcon className="size-4 shrink-0 text-danger" />,
            text: 'Không thể kiểm tra cập nhật.',
            tone: 'text-danger',
            detail: 'Kiểm tra kết nối mạng rồi thử lại.',
        }
    })()

    const notes = result.kind === 'release' || result.kind === 'current' ? result.notes : undefined
    const showNotes =
        !unsupported && (checking || result.kind === 'current' || result.kind === 'release')

    return (
        <Modal
            isOpen={isOpen}
            onClose={onClose}
            size="md"
            placement="center"
            scrollBehavior="inside"
        >
            <ModalContent>
                <ModalHeader className="flex items-center gap-3.5 pt-6 pr-12">
                    <IconTile icon={DownloadBracketIcon} tone="blue" size="lg" />
                    <div className="flex flex-col min-w-0">
                        <span className="text-[15px] font-semibold leading-snug">
                            Cập nhật Z-Cloud
                        </span>
                        <span className="text-xs font-normal leading-relaxed text-default-500">
                            Tự động tải và cài đặt phiên bản mới từ GitHub Releases
                        </span>
                    </div>
                </ModalHeader>

                <ModalBody className="gap-4 pb-2">
                    <dl className="grid grid-cols-2 gap-3">
                        <div className="flex flex-col gap-1 px-4 py-3.5 rounded-xl bg-default-100/60 shadow-[inset_0_0_0_1px_rgb(0_0_0/0.04)] dark:bg-white/[0.04] dark:shadow-[inset_0_0_0_1px_rgb(255_255_255/0.06)]">
                            <dt className="text-xs text-default-500">Phiên bản hiện tại</dt>
                            <dd className="text-lg font-semibold leading-tight tracking-tight tabular-nums">
                                {versionLabel(currentVersion)}
                            </dd>
                        </div>
                        <div className="flex flex-col gap-1 px-4 py-3.5 rounded-xl bg-default-100/60 shadow-[inset_0_0_0_1px_rgb(0_0_0/0.04)] dark:bg-white/[0.04] dark:shadow-[inset_0_0_0_1px_rgb(255_255_255/0.06)]">
                            <dt className="text-xs text-default-500">Phiên bản mới nhất</dt>
                            <dd
                                className={cn(
                                    'text-lg font-semibold leading-tight tracking-tight tabular-nums',
                                    latestVersion ? 'text-success' : 'text-default-400'
                                )}
                            >
                                {versionLabel(latestVersion)}
                            </dd>
                        </div>
                    </dl>

                    <div className="flex flex-col gap-3 px-4 py-4 rounded-xl bg-default-100/60 shadow-[inset_0_0_0_1px_rgb(0_0_0/0.04)] dark:bg-white/[0.04] dark:shadow-[inset_0_0_0_1px_rgb(255_255_255/0.06)]">
                        <div className="flex items-start gap-2">
                            <span className="mt-0.5">{status.icon}</span>
                            <div className="flex flex-col gap-0.5 min-w-0">
                                <span className={cn('text-sm font-medium', status.tone)}>
                                    {status.text}
                                </span>
                                {status.detail && (
                                    <span className="text-xs leading-relaxed text-default-500 text-pretty">
                                        {status.detail}
                                    </span>
                                )}
                            </div>
                        </div>

                        {flowActive(flow) && (
                            <ToneProgress
                                tone="blue"
                                value={
                                    flow?.phase === 'installing'
                                        ? undefined
                                        : flow?.total && flow.total > 0
                                          ? (flowPct ?? 0) / 100
                                          : undefined
                                }
                                label="Tiến độ cập nhật"
                            />
                        )}

                        {installError && (
                            <div
                                role="alert"
                                className="flex items-start gap-2 text-xs leading-relaxed text-danger"
                            >
                                <ExclamationTriangleIcon className="mt-0.5 size-3.5 shrink-0" />
                                <span className="break-words">{installError}</span>
                            </div>
                        )}

                        {showNotes && (
                            <div className="flex flex-col gap-2 pt-3 border-t border-divider/70">
                                <span className="text-xs font-semibold text-foreground">
                                    Ghi chú phát hành
                                </span>
                                {notesLoading || checking ? (
                                    <p className="text-xs text-default-500">
                                        Đang tải ghi chú phát hành…
                                    </p>
                                ) : notes?.trim() ? (
                                    <ReleaseNotes notes={notes} />
                                ) : (
                                    <p className="text-xs text-default-500">
                                        Không có ghi chú phát hành cho phiên bản này.
                                    </p>
                                )}
                            </div>
                        )}
                    </div>
                </ModalBody>

                <ModalFooter className="justify-between gap-2 pt-4 pb-5 border-t border-divider/70">
                    <Button
                        size="sm"
                        variant="flat"
                        startContent={<ArrowsRotateIcon className="size-4" />}
                        isLoading={checking}
                        isDisabled={unsupported || busy || checking}
                        onPress={() => void runCheck()}
                        data-focus-visible="false"
                    >
                        Kiểm tra lại
                    </Button>
                    <div className="flex items-center gap-2">
                        {result.kind === 'release' && !unsupported && (
                            <Button
                                size="sm"
                                color="primary"
                                className={toneButton('blue')}
                                startContent={
                                    busy ? undefined : (
                                        <DownloadBracketIcon
                                            className="size-4"
                                            aria-hidden="true"
                                        />
                                    )
                                }
                                isLoading={busy}
                                onPress={() => void install()}
                                data-focus-visible="false"
                            >
                                {busy
                                    ? 'Đang cập nhật…'
                                    : manual
                                      ? 'Mở trang tải xuống'
                                      : `Cập nhật lên ${versionLabel(result.release.version)}`}
                            </Button>
                        )}
                        <Button
                            size="sm"
                            variant="flat"
                            onPress={onClose}
                            data-focus-visible="false"
                        >
                            Đóng
                        </Button>
                    </div>
                </ModalFooter>
            </ModalContent>
        </Modal>
    )
}

function renderInline(text: string): ReactNode[] {
    const out: ReactNode[] = []
    const pattern = /(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\([^)]+\)|https?:\/\/[^\s)]+)/g
    let last = 0
    let key = 0
    let match: RegExpExecArray | null
    while ((match = pattern.exec(text))) {
        if (match.index > last) out.push(text.slice(last, match.index))
        const token = match[0]
        if (token.startsWith('**') && token.endsWith('**')) {
            out.push(
                <strong key={key++} className="font-medium text-foreground">
                    {token.slice(2, -2)}
                </strong>
            )
        } else if (token.startsWith('`') && token.endsWith('`')) {
            out.push(
                <code key={key++} className="font-mono text-[11px] text-foreground/90">
                    {token.slice(1, -1)}
                </code>
            )
        } else if (token.startsWith('[')) {
            const link = token.match(/^\[([^\]]+)\]\(([^)]+)\)$/)
            if (link) {
                const url = link[2]
                out.push(
                    <a
                        key={key++}
                        href={url}
                        onClick={(e) => {
                            e.preventDefault()
                            void openUrl(url)
                        }}
                        className="text-primary-700 dark:text-primary-300 underline decoration-primary/40 dark:decoration-primary-300/40 underline-offset-2 hover:decoration-primary dark:hover:decoration-primary-300 break-all"
                    >
                        {link[1]}
                    </a>
                )
            }
        } else {
            let url = token
            let trailing = ''
            while (/[.,;:]$/.test(url)) {
                trailing = url.slice(-1) + trailing
                url = url.slice(0, -1)
            }
            const label = url.includes('/compare/') ? url.split('/compare/')[1] || url : url
            out.push(
                <a
                    key={key++}
                    href={url}
                    onClick={(e) => {
                        e.preventDefault()
                        void openUrl(url)
                    }}
                    className="text-primary-700 dark:text-primary-300 underline decoration-primary/40 dark:decoration-primary-300/40 underline-offset-2 hover:decoration-primary dark:hover:decoration-primary-300 break-all"
                >
                    {label}
                </a>
            )
            if (trailing) out.push(trailing)
        }
        last = match.index + token.length
    }
    if (last < text.length) out.push(text.slice(last))
    return out
}

function ReleaseNotes({ notes }: { notes: string }) {
    const blocks: ReactNode[] = []
    let list: string[] = []
    let key = 0
    const flushList = () => {
        if (list.length === 0) return
        blocks.push(
            <ul key={`list-${key++}`} className="flex flex-col gap-1.5">
                {list.map((item, index) => (
                    <li
                        key={`item-${index}`}
                        className="flex gap-2 text-xs leading-relaxed text-default-600 dark:text-default-300"
                    >
                        <span
                            aria-hidden={true}
                            className="mt-[7px] size-1 shrink-0 rounded-full bg-default-400 dark:bg-default-500"
                        />
                        <span className="min-w-0 text-pretty">{renderInline(item)}</span>
                    </li>
                ))}
            </ul>
        )
        list = []
    }

    for (const raw of notes.replace(/\r\n/g, '\n').split('\n')) {
        const line = raw.trim()
        if (!line) continue
        if (/^[-*]\s+/.test(line)) {
            list.push(line.replace(/^[-*]\s+/, ''))
            continue
        }
        flushList()
        if (/^#{1,6}\s+/.test(line)) {
            blocks.push(
                <h3
                    key={`head-${key++}`}
                    className="text-xs font-semibold leading-snug text-foreground"
                >
                    {renderInline(line.replace(/^#{1,6}\s+/, ''))}
                </h3>
            )
        } else if (/^\*\*[^*]+\*\*$/.test(line)) {
            blocks.push(
                <p
                    key={`group-${key++}`}
                    className="text-xs font-medium text-default-600 dark:text-default-300"
                >
                    {renderInline(line)}
                </p>
            )
        } else {
            const clean = line.startsWith('_') && line.endsWith('_') ? line.slice(1, -1) : line
            blocks.push(
                <p
                    key={`text-${key++}`}
                    className="text-xs leading-relaxed text-default-500 dark:text-default-400 text-pretty"
                >
                    {renderInline(clean)}
                </p>
            )
        }
    }
    flushList()

    if (blocks.length === 0) return null
    return <div className="flex flex-col gap-2 max-h-44 overflow-y-auto pr-1.5">{blocks}</div>
}
