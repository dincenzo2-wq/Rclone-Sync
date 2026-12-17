import { cn } from '@heroui/react'
import type { ReactNode } from 'react'
import type { WindowLook } from '../../routes'
import { IconTile } from '../look/IconTile'
import { Panel } from '../look/Panel'
import { SectionTitle } from '../look/SectionTitle'

export function drawerContentClass(macos: boolean) {
    return cn('bg-default-50 dark:bg-[#121212]', macos && 'pt-5')
}

export function SheetHeader({
    look,
    title,
    description,
}: {
    look: WindowLook
    title: ReactNode
    description?: ReactNode
}) {
    return (
        <div className="relative flex items-center w-full gap-3.5">
            <IconTile icon={look.icon} tone={look.tone} size="xl" className="relative" />
            <div className="relative flex flex-col flex-1 min-w-0 gap-0.5">
                <h2 className="text-xl font-semibold leading-tight tracking-tight truncate">
                    {title}
                </h2>
                {description && (
                    <p className="text-sm font-normal leading-snug text-default-500 text-pretty">
                        {description}
                    </p>
                )}
            </div>
        </div>
    )
}

export function FieldGroup({
    title,
    description,
    actions,
    children,
    className,
}: {
    title: ReactNode
    description?: ReactNode
    actions?: ReactNode
    children: ReactNode
    className?: string
}) {
    return (
        <section className="flex flex-col gap-2.5">
            <SectionTitle
                title={title}
                description={description}
                actions={actions}
                className="px-1"
            />
            <Panel className={cn('flex flex-col gap-5 p-5', className)}>{children}</Panel>
        </section>
    )
}
