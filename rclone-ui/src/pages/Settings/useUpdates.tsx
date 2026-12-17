import { Button } from '@heroui/react'
import { t } from '@lingui/core/macro'
import { useMutation, useQuery } from '@tanstack/react-query'
import {
    ArrowsRotate as ArrowsRotateIcon,
    CheckCircle as CheckCircleIcon,
    DownloadBracket as DownloadBracketIcon,
    InfoCircle as InfoCircleIcon,
} from '@zappicon/react'
import { type ReactNode, startTransition, useEffect, useState } from 'react'
import { formatErrorMessage } from '../../../lib/errors'
import { formatBytes } from '../../../lib/format'
import { saveSettings, useSettings } from '../../../lib/settings'
import { version as appVersion, message, openUrl, updater } from '../../../lib/shell'
import { ToneProgress } from '../../components/look/ToneProgress'
import { SwitchRow } from './SettingsGroup'

const UPDATE_FLOW_TEXT: Record<string, string> = {
    downloading: t`Downloading…`,
    installing: t`Installing…`,
}

type Found =
    | { kind: 'none' }
    | { kind: 'checking' }
    | { kind: 'current'; version: string; notes?: string }
    | { kind: 'failed' }
    | { kind: 'release'; version: string; page: string; notes?: string }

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

function foundRelease(release: { version: string; page: string; notes?: string }): Found {
    return {
        kind: 'release',
        version: release.version,
        page: release.page,
        notes: release.notes?.trim() ? release.notes : undefined,
    }
}

function foundCurrent(): Found {
    return { kind: 'current', version: appVersion() }
}

function checkLabel(found: Found, manual: boolean): string {
    switch (found.kind) {
        case 'release': {
            const version = found.version
            return manual
                ? t({
                      message: `Download ${version}`,
                      comment: 'Button: opens the page of a release, such as "Download 4.1.0".',
                  })
                : t({
                      message: `Update to ${version}`,
                      comment: 'Button: installs a release, such as "Update to 4.1.0".',
                  })
        }
        case 'checking':
            return t`Checking…`
        case 'current':
            return t`Up to date`
        case 'failed':
            return t`Check again`
        default:
            return t`Check for updates`
    }
}

export function useUpdates(): { button: ReactNode; footer: ReactNode } {
    const availableQuery = useQuery({
        queryKey: ['updater', 'available'],
        queryFn: () => updater.available(),
    })
    const { settings } = useSettings()
    const [found, setFound] = useState<Found>({ kind: 'none' })
    const [flowState, setFlowState] = useState<{
        phase: string
        done?: number
        total?: number
    } | null>(null)

    useEffect(
        () =>
            updater.onState((state) => {
                startTransition(() => {
                    setFlowState(
                        state.phase === 'downloading' || state.phase === 'installing'
                            ? { phase: state.phase, done: state.done, total: state.total }
                            : null
                    )
                    if (state.phase === 'idle' && state.version) {
                        setFound((prev) =>
                            prev.kind === 'release' && prev.version === state.version
                                ? prev
                                : {
                                      kind: 'release',
                                      version: state.version,
                                      page: `https://github.com/dincenzo2-wq/Rclone-Sync/releases/tag/v${state.version}`,
                                  }
                        )
                    }
                })
            }),
        []
    )

    // Silently check when Settings opens so if a new release is available,
    // the button immediately shows "Update to x.y.z" (no extra Check click needed).
    useEffect(() => {
        if (!availableQuery.data?.ok && !availableQuery.data?.manual) return
        let cancelled = false
        updater
            .check()
            .then((release) => {
                if (cancelled) return
                startTransition(() => {
                    setFound(release ? foundRelease(release) : foundCurrent())
                })
            })
            .catch(() => {
                // Silent on background check; user can still click manually.
            })
        return () => {
            cancelled = true
        }
    }, [availableQuery.data?.ok, availableQuery.data?.manual])

    // Fill in release notes for the available update, or for the running version when up to date.
    useEffect(() => {
        if (found.kind !== 'release' && found.kind !== 'current') return
        if (found.notes !== undefined) return
        const version = found.version.trim().replace(/^v/i, '')
        if (!version || version === 'dev') {
            setFound((prev) =>
                (prev.kind === 'release' || prev.kind === 'current') &&
                prev.version === found.version
                    ? { ...prev, notes: '' }
                    : prev
            )
            return
        }
        let cancelled = false
        loadReleaseNotes(version)
            .then((notes) => {
                if (cancelled) return
                startTransition(() => {
                    setFound((prev) =>
                        (prev.kind === 'release' || prev.kind === 'current') &&
                        prev.version === found.version
                            ? { ...prev, notes }
                            : prev
                    )
                })
            })
            .catch(() => {
                if (cancelled) return
                setFound((prev) =>
                    (prev.kind === 'release' || prev.kind === 'current') &&
                    prev.version === found.version
                        ? { ...prev, notes: '' }
                        : prev
                )
            })
        return () => {
            cancelled = true
        }
    }, [found])

    const checkMutation = useMutation({
        mutationFn: async () => {
            if (found.kind === 'release') {
                if (availableQuery.data?.manual) {
                    await openUrl(found.page)
                } else {
                    await updater.install()
                }
                return
            }
            setFound({ kind: 'checking' })
            const release = await updater.check()
            setFound(release ? foundRelease(release) : foundCurrent())
        },
        onError: async (error) => {
            setFound({ kind: 'failed' })
            await message(formatErrorMessage(error, String(error)), {
                title: t`Updates`,
                kind: 'error',
            })
        },
    })

    const availability = availableQuery.data
    if (!availability) {
        return { button: null, footer: null }
    }

    const why = (
        <p className="flex items-start gap-2 px-5 py-4 text-xs leading-relaxed text-default-500 sm:px-6">
            <InfoCircleIcon className="size-4 shrink-0" />
            {availability.why || t`This copy of Z-Cloud can't update itself.`}
        </p>
    )
    if (!availability.ok && !availability.manual) {
        return { button: null, footer: why }
    }

    const flowText = flowState ? (UPDATE_FLOW_TEXT[flowState.phase] ?? null) : null
    const pct =
        flowState?.phase === 'downloading' && flowState.total && flowState.total > 0
            ? Math.min(100, Math.round(((flowState.done ?? 0) / flowState.total) * 100))
            : flowState?.phase === 'installing'
              ? 100
              : null
    const label =
        flowState?.phase === 'downloading' && pct !== null
            ? `${pct}%`
            : (flowText ?? checkLabel(found, !!availability.manual))
    const icon =
        found.kind === 'release' ? (
            <DownloadBracketIcon className="size-4" />
        ) : found.kind === 'current' ? (
            <CheckCircleIcon className="size-4" />
        ) : (
            <ArrowsRotateIcon className="size-4" />
        )

    return {
        button: (
            <Button
                color={found.kind === 'release' ? 'success' : 'primary'}
                variant={found.kind === 'current' ? 'flat' : 'solid'}
                isLoading={checkMutation.isPending || !!flowState}
                startContent={checkMutation.isPending || flowState ? undefined : icon}
                onPress={() => setTimeout(() => checkMutation.mutate(), 100)}
                data-focus-visible="false"
                className="font-medium shrink-0"
            >
                {label}
            </Button>
        ),
        footer: (
            <>
                {flowState && (
                    <div className="flex flex-col gap-1.5 px-5 py-4 sm:px-6">
                        <div className="flex items-center justify-between gap-3 text-xs">
                            <span className="font-medium text-foreground">
                                {flowState.phase === 'installing'
                                    ? t`Installing the update in the background…`
                                    : t`Downloading the update…`}
                            </span>
                            <span className="text-default-500 tabular-nums">
                                {flowState.phase === 'downloading' &&
                                flowState.total &&
                                flowState.total > 0
                                    ? `${formatBytes(flowState.done ?? 0)} / ${formatBytes(flowState.total)} (${pct}%)`
                                    : flowState.phase === 'installing'
                                      ? t`Z-Cloud will reopen by itself`
                                      : ''}
                            </span>
                        </div>
                        <ToneProgress
                            tone="green"
                            value={
                                flowState.phase === 'installing'
                                    ? undefined
                                    : pct !== null
                                      ? pct / 100
                                      : undefined
                            }
                            label={t`Update progress`}
                        />
                    </div>
                )}
                {(found.kind === 'release' || found.kind === 'current') && found.notes?.trim() && (
                    <div className="px-5 py-4 sm:px-6">
                        <ReleaseNotes notes={found.notes} />
                    </div>
                )}
                <SwitchRow
                    title={t`Beta releases`}
                    description={t`Get new releases before they're marked stable.`}
                    isSelected={settings?.updates?.channel === 'beta'}
                    onValueChange={(beta) => {
                        setFound({ kind: 'none' })
                        saveSettings({ channel: beta ? 'beta' : 'stable' })
                    }}
                />
                {availability.manual && why}
            </>
        ),
    }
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
            <ul key={`list-${key++}`} className="flex flex-col gap-2">
                {list.map((item, index) => (
                    <li
                        key={`item-${index}`}
                        className="flex gap-2.5 text-[13px] leading-relaxed text-default-700 dark:text-default-200"
                    >
                        <span
                            aria-hidden={true}
                            className="mt-[7px] size-1.5 shrink-0 rounded-full bg-default-400 dark:bg-default-500"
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
                    className="text-sm font-semibold leading-snug text-foreground"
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
    return <div className="flex flex-col gap-2.5 max-h-72 overflow-y-auto pr-1.5">{blocks}</div>
}
