import { cn } from '@heroui/react'
import type { ReactNode } from 'react'

export const SURFACE = [
    'rounded-xl bg-content1',
    'shadow-[0_0_0_1px_rgb(0_0_0/0.06)]',
    'dark:shadow-[0_0_0_1px_rgb(255_255_255/0.08)]',
].join(' ')

export const SURFACE_HOVER = [
    'transition-[background-color,box-shadow] duration-150',
    'hover:shadow-[0_0_0_1px_rgb(0_0_0/0.12)]',
    'dark:hover:bg-white/[0.035] dark:hover:shadow-[0_0_0_1px_rgb(255_255_255/0.14)]',
].join(' ')

export function Panel({ children, className }: { children: ReactNode; className?: string }) {
    return <div className={cn('relative', SURFACE, className)}>{children}</div>
}
