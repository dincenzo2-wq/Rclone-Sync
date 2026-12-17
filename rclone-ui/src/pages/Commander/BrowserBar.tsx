import { cn } from '@heroui/react'
import {
    ArrowUpRightSquare as ArrowUpRightSquareIcon,
    BookOpen as BookOpenIcon,
    Layout1 as Layout1Icon,
    Pen as PenIcon,
    Repeat as RepeatIcon,
} from '@zappicon/react'
import type { ComponentType } from 'react'
import type { PaneMode } from './snapshot'

function ModeButton({
    selected,
    icon: Icon,
    label,
    hint,
    onSelect,
}: {
    selected: boolean
    icon: ComponentType<{ className?: string }>
    label: string
    hint: string
    onSelect: () => void
}) {
    return (
        <button
            type="button"
            aria-pressed={selected}
            title={hint}
            onClick={onSelect}
            className={cn(
                'flex items-center h-7 gap-2 px-3 text-xs font-medium rounded-lg outline-hidden cursor-pointer',
                'transition-colors duration-150 ease-out focus-visible:ring-2 focus-visible:ring-primary',
                selected
                    ? 'bg-content1 text-foreground shadow-[0_0_0_1px_rgb(0_0_0/0.08),0_1px_2px_rgb(0_0_0/0.06)] dark:bg-white/[0.1] dark:shadow-[0_0_0_1px_rgb(255_255_255/0.08)]'
                    : 'text-default-500 hover:text-foreground'
            )}
        >
            <Icon className="size-4 shrink-0" />
            {label}
        </button>
    )
}

function BarAction({
    icon: Icon,
    label,
    disabledReason,
    onPress,
}: {
    icon: ComponentType<{ className?: string }>
    label: string
    disabledReason?: string
    onPress: () => void
}) {
    return (
        <button
            type="button"
            disabled={!!disabledReason}
            title={disabledReason ?? label}
            onClick={onPress}
            className={cn(
                'flex items-center h-8 gap-2 px-3 text-xs font-medium rounded-lg outline-hidden cursor-pointer',
                'text-default-600 transition-colors duration-150 ease-out hover:bg-default-100/80 hover:text-foreground',
                'dark:hover:bg-white/[0.06] focus-visible:ring-2 focus-visible:ring-primary',
                'disabled:pointer-events-none disabled:opacity-40'
            )}
        >
            <Icon className="size-4 shrink-0" />
            {label}
        </button>
    )
}

export default function BrowserBar({
    embedded,
    mode,
    onModeChange,
    compareDisabledReason,
    onOpenCompare,
    renameCount,
    renameDisabledReason,
    onOpenRename,
    onOpenWindow,
}: {
    embedded: boolean
    mode: PaneMode
    onModeChange: (mode: PaneMode) => void
    compareDisabledReason?: string
    onOpenCompare: () => void
    renameCount: number
    renameDisabledReason?: string
    onOpenRename: () => void
    onOpenWindow?: () => void
}) {
    return (
        <div className="flex items-center h-12 gap-3 mb-3 shrink-0">
            {embedded && (
                <div className="flex flex-col min-w-0">
                    <h1 className="text-[15px] font-medium leading-5 tracking-tight truncate text-foreground">
                        Trình duyệt tệp
                    </h1>
                    <span className="text-[11px] leading-4 truncate text-default-500">
                        Một khung để đọc, hai khung để chép
                    </span>
                </div>
            )}

            {/* biome-ignore lint/a11y/useSemanticElements: a compact segmented control for two view toggles, not form fields. */}
            <div
                role="group"
                aria-label="Cách hiển thị"
                className={cn(
                    'inline-flex items-center p-0.5 rounded-[10px] gap-0.5 shrink-0',
                    'bg-default-100/70 shadow-[inset_0_0_0_1px_rgb(0_0_0/0.04)]',
                    'dark:bg-white/[0.04] dark:shadow-[inset_0_0_0_1px_rgb(255_255_255/0.05)]'
                )}
            >
                <ModeButton
                    selected={mode === 'single'}
                    icon={BookOpenIcon}
                    label="Một khung"
                    hint="Một khung — đọc và xem trước tệp"
                    onSelect={() => onModeChange('single')}
                />
                <ModeButton
                    selected={mode === 'dual'}
                    icon={Layout1Icon}
                    label="Hai khung"
                    hint="Hai khung — sao chép, di chuyển giữa hai nơi"
                    onSelect={() => onModeChange('dual')}
                />
            </div>

            <div className="flex items-center gap-1 ml-auto shrink-0">
                <BarAction
                    icon={RepeatIcon}
                    label="So sánh"
                    disabledReason={compareDisabledReason}
                    onPress={onOpenCompare}
                />
                <BarAction
                    icon={PenIcon}
                    label={renameCount > 0 ? `Đổi tên (${renameCount})` : 'Đổi tên hàng loạt'}
                    disabledReason={renameDisabledReason}
                    onPress={onOpenRename}
                />
                {onOpenWindow && (
                    <BarAction
                        icon={ArrowUpRightSquareIcon}
                        label="Mở cửa sổ riêng"
                        onPress={onOpenWindow}
                    />
                )}
            </div>
        </div>
    )
}
