import { cn } from '@heroui/react'

export type StatusKind = 'active' | 'success' | 'warning' | 'danger' | 'idle'

const DOT: Record<StatusKind, string> = {
    active: 'bg-primary',
    success: 'bg-success',
    warning: 'bg-warning',
    danger: 'bg-danger',
    idle: 'bg-default-400',
}

/** A static state dot. No pulse or glow: the colour and label carry the meaning. */
export function StatusDot({ kind, className }: { kind: StatusKind; className?: string }) {
    return (
        <span
            aria-hidden={true}
            className={cn('inline-flex size-2 shrink-0 rounded-full', DOT[kind], className)}
        />
    )
}
