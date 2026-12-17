import { cn } from '@heroui/react'
import type { ComponentType, ReactNode } from 'react'
import { IconTile } from './look/IconTile'
import type { Tone } from './look/tones'

export default function EmptyState({
    icon,
    eyebrow,
    title,
    description,
    actions,
    children,
    className,
}: {
    icon: ComponentType<{ className?: string }>
    tone?: Tone
    eyebrow?: ReactNode
    title: string
    description?: ReactNode
    actions?: ReactNode
    children?: ReactNode
    className?: string
}) {
    return (
        <div
            className={cn(
                'flex flex-col items-center justify-center w-full h-full min-h-[50vh] px-8 py-14',
                className
            )}
        >
            <div className="flex flex-col items-center w-full max-w-lg gap-4 text-center">
                <IconTile icon={icon} size="xl" tone="graphite" />
                <div className="flex flex-col items-center gap-2">
                    {eyebrow}
                    <h1 className="text-xl font-semibold leading-tight tracking-tight text-balance">
                        {title}
                    </h1>
                    {description && (
                        <p className="max-w-md text-sm leading-relaxed text-default-500 text-pretty">
                            {description}
                        </p>
                    )}
                </div>
                {actions && (
                    <div className="flex flex-wrap items-center justify-center gap-2">
                        {actions}
                    </div>
                )}
                {children && <div className="w-full pt-2">{children}</div>}
            </div>
        </div>
    )
}
