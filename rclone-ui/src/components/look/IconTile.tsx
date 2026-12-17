import { cn } from '@heroui/react'
import type { ComponentType } from 'react'
import type { Tone } from './tones'

const SIZES = {
    xs: 'size-5 rounded-md [&>svg]:size-3',
    sm: 'size-6 rounded-md [&>svg]:size-3.5',
    md: 'size-7 rounded-lg [&>svg]:size-4',
    lg: 'size-9 rounded-lg [&>svg]:size-5',
    xl: 'size-11 rounded-xl [&>svg]:size-5',
    '2xl': 'size-14 rounded-xl [&>svg]:size-6',
} as const

export type TileSize = keyof typeof SIZES

/**
 * A quiet monochrome icon surface. `tone` stays in the signature for existing callers, but it no
 * longer paints the icon: colour is reserved for state and the single primary accent.
 */
export function IconTile({
    icon: Icon,
    size = 'md',
    className,
}: {
    icon: ComponentType<{ className?: string }>
    tone: Tone
    size?: TileSize
    className?: string
}) {
    return (
        <span
            aria-hidden={true}
            className={cn(
                'grid shrink-0 place-items-center bg-default-100 text-default-600 dark:bg-white/[0.06] dark:text-default-400',
                SIZES[size],
                className
            )}
        >
            <Icon />
        </span>
    )
}
