import { cn, Switch } from '@heroui/react'
import { InfoCircle as InfoCircleIcon } from '@zappicon/react'
import { type ComponentType, type ReactNode, useId } from 'react'
import { IconTile } from '../../components/look/IconTile'
import type { Tone } from '../../components/look/tones'

type IconType = ComponentType<{ className?: string }>

export const SEGMENTED = {
    tabList: 'p-1 gap-0.5 rounded-xl bg-default-100/80 dark:bg-white/[0.05]',
    tab: 'h-7 px-3 rounded-lg',
    panel: 'hidden',
}

export const CONTROL_WIDTH = 'w-full min-[700px]:w-56'

/** A softly raised card that groups the settings of one topic. */
export function SettingsCard({
    icon,
    tone,
    title,
    description,
    action,
    children,
    className,
}: {
    icon?: IconType
    tone?: Tone
    title?: ReactNode
    description?: ReactNode
    action?: ReactNode
    children: ReactNode
    className?: string
}) {
    const headingId = useId()
    return (
        <section
            aria-labelledby={title ? headingId : undefined}
            className={cn(
                'overflow-hidden rounded-xl bg-content1',
                'ring-1 ring-black/[0.055] dark:ring-white/[0.08]',
                className
            )}
        >
            {title && (
                <header className="flex items-start gap-3 px-5 pt-5 sm:px-6">
                    {icon && tone && <IconTile icon={icon} tone={tone} size="md" />}
                    <div className="flex flex-col flex-1 min-w-0 gap-0.5">
                        <h3
                            id={headingId}
                            className="text-[14px] font-semibold leading-snug text-foreground"
                        >
                            {title}
                        </h3>
                        {description && (
                            <p className="text-xs leading-relaxed text-default-500 text-pretty">
                                {description}
                            </p>
                        )}
                    </div>
                    {action && <div className="shrink-0">{action}</div>}
                </header>
            )}
            <div
                className={cn(
                    'divide-y divide-default-200/60 dark:divide-white/[0.055]',
                    title && 'mt-4'
                )}
            >
                {children}
            </div>
        </section>
    )
}

export function SettingRow({
    title,
    titleId,
    description,
    children,
    stacked,
    className,
}: {
    title: ReactNode
    titleId?: string
    description?: ReactNode
    children?: ReactNode
    stacked?: boolean
    className?: string
}) {
    return (
        <div
            className={cn(
                'flex gap-x-6 gap-y-3.5 px-5 py-4 sm:px-6',
                stacked
                    ? 'flex-col'
                    : 'flex-col min-[700px]:flex-row min-[700px]:items-center min-[700px]:justify-between',
                className
            )}
        >
            <div className="flex flex-col flex-1 min-w-0 gap-1">
                <span
                    id={titleId}
                    className="text-[13.5px] font-semibold leading-snug text-foreground"
                >
                    {title}
                </span>
                {description && (
                    <span className="max-w-[54ch] text-xs leading-relaxed text-default-500 text-pretty">
                        {description}
                    </span>
                )}
            </div>
            {children !== undefined && children !== null && (
                <div
                    className={cn(
                        'flex shrink-0 flex-wrap items-center gap-2',
                        stacked && 'w-full'
                    )}
                >
                    {children}
                </div>
            )}
        </div>
    )
}

export function SwitchRow({
    title,
    description,
    isSelected,
    isDisabled,
    onValueChange,
}: {
    title: string
    description?: ReactNode
    isSelected: boolean
    isDisabled?: boolean
    onValueChange: (value: boolean) => void
}) {
    // HeroUI's Switch drops its aria-label when it has no text, so the row's title names it.
    const titleId = useId()
    return (
        <SettingRow title={title} titleId={titleId} description={description}>
            <Switch
                size="sm"
                color="primary"
                isSelected={isSelected}
                isDisabled={isDisabled}
                onValueChange={onValueChange}
                aria-labelledby={titleId}
                data-focus-visible="false"
                classNames={{ wrapper: 'me-0' }}
            />
        </SettingRow>
    )
}

const CALLOUT_TONES = {
    info: 'bg-default-100/70 ring-default-200/70 text-foreground dark:bg-white/[0.04] dark:ring-white/[0.08]',
    tip: 'bg-default-100/70 ring-default-200/70 text-foreground dark:bg-white/[0.04] dark:ring-white/[0.08]',
    warning:
        'bg-amber-50/80 ring-amber-200/70 text-amber-950 dark:bg-amber-400/[0.08] dark:ring-amber-300/[0.16] dark:text-amber-100',
} as const

const CALLOUT_ICONS = {
    info: 'text-default-500',
    tip: 'text-default-500',
    warning: 'text-warning',
} as const

/** A short explanatory note that sits between cards. */
export function SettingsCallout({
    tone = 'info',
    icon: Icon = InfoCircleIcon,
    title,
    children,
}: {
    tone?: keyof typeof CALLOUT_TONES
    icon?: IconType
    title?: ReactNode
    children: ReactNode
}) {
    return (
        <div
            className={cn(
                'flex items-start gap-3 rounded-xl px-4 py-3.5 ring-1 sm:px-5',
                CALLOUT_TONES[tone]
            )}
        >
            <Icon className={cn('mt-0.5 size-4 shrink-0', CALLOUT_ICONS[tone])} />
            <div className="flex flex-col min-w-0 gap-0.5 text-xs leading-relaxed">
                {title && <span className="font-semibold">{title}</span>}
                <div className="opacity-90 text-pretty">{children}</div>
            </div>
        </div>
    )
}
