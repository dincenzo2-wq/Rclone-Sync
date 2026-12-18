import { t } from '@lingui/core/macro'
import type { Bus, Transfers } from '../core/types'

export const ENDED: Partial<
    Record<Transfers.State, { label: string; color: 'primary' | 'danger' | 'warning' | 'default' }>
> = {
    completed: {
        label: t({ message: 'Finished', context: 'state of a transfer' }),
        color: 'primary',
    },
    failed: { label: t({ message: 'Failed', context: 'state of a transfer' }), color: 'danger' },
    stopped: { label: t({ message: 'Stopped', context: 'state of a transfer' }), color: 'default' },
    interrupted: {
        label: t({
            message: 'Interrupted',
            context: 'state of a transfer',
            comment: 'The app stopped while the transfer was running.',
        }),
        color: 'warning',
    },
}

export function percent(bytes: number, totalBytes: number) {
    return totalBytes > 0 ? Math.min(100, Math.floor((bytes * 100) / totalBytes)) : 0
}

export function isLive(state: string) {
    return state === 'running'
}

/**
 * True when a running transfer can be paused and resumed later. Mirrors the core's rule: a
 * transfer started from a page, the Commander or a template, except a bisync.
 */
export function canPause(
    transfer: Pick<Transfers.Transfer, 'state' | 'operation' | 'origin'>
): boolean {
    if (transfer.state !== 'running') return false
    const origin = transfer.origin.kind
    const fromPages = origin === 'page' || origin === 'commander' || origin === 'template'
    return fromPages && transfer.operation !== 'bisync'
}

export type TransferPhase = 'preparing' | 'checking' | 'transferring' | 'verifying'

/** True once every byte has moved but the job is still verifying or finalizing files. */
export function isVerifying(progress: Bus.TransferProgress | null | undefined) {
    return (
        !!progress &&
        progress.state === 'running' &&
        progress.totalBytes > 0 &&
        progress.bytes >= progress.totalBytes
    )
}

export function phaseOf(
    state: string,
    progress: Bus.TransferProgress | null | undefined
): TransferPhase | null {
    if (!isLive(state)) return null
    if (isVerifying(progress)) return 'verifying'
    if (progress && (progress.transferring.length > 0 || progress.bytes > 0)) return 'transferring'
    if (progress && progress.checking.length > 0) return 'checking'
    return 'preparing'
}
