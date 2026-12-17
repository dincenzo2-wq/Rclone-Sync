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
import { message, openUrl, updater } from '../../../lib/shell'
import { ToneProgress } from '../../components/look/ToneProgress'
import { SwitchRow } from './SettingsGroup'

const UPDATE_FLOW_TEXT: Record<string, string> = {
    downloading: t`Downloading…`,
    installing: t`Installing…`,
}

type Found =
    | { kind: 'none' }
    | { kind: 'checking' }
    | { kind: 'current' }
    | { kind: 'failed' }
    | { kind: 'release'; version: string; page: string }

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
                        setFound({
                            kind: 'release',
                            version: state.version,
                            page: `https://github.com/dincenzo2-wq/Rclone-Sync/releases/tag/v${state.version}`,
                        })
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
                    setFound(
                        release
                            ? { kind: 'release', version: release.version, page: release.page }
                            : { kind: 'current' }
                    )
                })
            })
            .catch(() => {
                // Silent on background check; user can still click manually.
            })
        return () => {
            cancelled = true
        }
    }, [availableQuery.data?.ok, availableQuery.data?.manual])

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
            setFound(
                release
                    ? { kind: 'release', version: release.version, page: release.page }
                    : { kind: 'current' }
            )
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
