import { Button, cn, Tooltip } from '@heroui/react'
import { t } from '@lingui/core/macro'
import {
    ArrowLeftSmall as ArrowLeftSmallIcon,
    DownloadBracket as DownloadBracketIcon,
} from '@zappicon/react'
import { Suspense } from 'react'
import { formatBytes, formatDate } from '../../../lib/format'
import { TIP } from '../../components/look/tip'
import FileIcon, { fileTypeName, getFileType } from '../../components/navigator/FileIcon'
import {
    downloadPreviewItem,
    PreviewSurface,
} from '../../components/navigator/preview/PreviewDrawer'
import { PreviewBoundary, PreviewLoading } from '../../components/navigator/preview/previewStates'
import type { Entry } from '../../components/navigator/types'

const READER_SURFACE =
    'rounded-2xl bg-content1 shadow-[inset_0_0_0_1px_rgb(0_0_0/0.07)] dark:shadow-[inset_0_0_0_1px_rgb(255_255_255/0.08)]'

const DOWNLOAD = t({ message: 'Download', comment: 'Button: downloads the file.' })

function modifiedWords(item: Entry): string | null {
    if (!item.modTime) return null
    return Number.isNaN(Date.parse(item.modTime)) ? item.modTime : formatDate(item.modTime)
}

export default function ReaderStage({ item, onBack }: { item: Entry; onBack: () => void }) {
    const typeName = fileTypeName(getFileType(item))
    const modified = modifiedWords(item)
    const location = item.remote === 'UI_LOCAL_FS' ? 'Máy tính' : (item.remote ?? '')

    return (
        <section
            aria-label="Đọc tệp"
            className={cn(
                'relative flex flex-col flex-1 w-full min-w-0 h-full overflow-hidden',
                READER_SURFACE
            )}
        >
            <header className="flex items-center h-12 gap-2 pl-2 pr-4 border-b shrink-0 border-divider/70">
                <Tooltip content="Quay lại danh sách tệp" {...TIP} closeDelay={0}>
                    <Button
                        isIconOnly={true}
                        size="sm"
                        variant="light"
                        radius="md"
                        aria-label="Quay lại danh sách tệp"
                        onPress={onBack}
                        className="shrink-0 text-default-600"
                    >
                        <ArrowLeftSmallIcon className="size-5" />
                    </Button>
                </Tooltip>
                <span className="grid place-items-center border rounded-lg size-8 shrink-0 border-divider/70 bg-default-100/60 dark:bg-white/[0.04]">
                    <FileIcon entry={item} size="md" />
                </span>
                <div className="flex flex-col flex-1 min-w-0 ml-1">
                    <span
                        className="text-[13px] font-medium leading-5 truncate text-foreground"
                        title={item.name}
                    >
                        {item.name}
                    </span>
                    <span className="text-[11px] leading-4 truncate text-default-500">
                        {typeName}
                        {item.size !== undefined && (
                            <span className="tabular-nums"> · {formatBytes(item.size)}</span>
                        )}
                    </span>
                </div>
                <Tooltip content={DOWNLOAD} {...TIP} closeDelay={0}>
                    <Button
                        isIconOnly={true}
                        size="sm"
                        variant="light"
                        radius="md"
                        aria-label={DOWNLOAD}
                        onPress={() => downloadPreviewItem(item)}
                        className="text-default-500"
                    >
                        <DownloadBracketIcon className="size-4" />
                    </Button>
                </Tooltip>
            </header>

            <div className="flex-1 min-h-0 p-2">
                <div className="relative h-full overflow-hidden border rounded-lg border-black/[0.05] bg-default-100/40 dark:border-white/[0.05] dark:bg-black/25">
                    <PreviewBoundary
                        resetKey={item.fullPath}
                        onDownload={() => downloadPreviewItem(item)}
                    >
                        <Suspense fallback={<PreviewLoading />}>
                            <PreviewSurface
                                key={item.fullPath}
                                item={item}
                                onDownload={() => downloadPreviewItem(item)}
                            />
                        </Suspense>
                    </PreviewBoundary>
                </div>
            </div>

            <footer className="flex items-center justify-between h-9 gap-4 px-4 text-[11px] border-t shrink-0 border-divider/70 text-default-500 tabular-nums">
                <span className="truncate">{location}</span>
                {modified && <span className="shrink-0">{modified}</span>}
            </footer>
        </section>
    )
}
