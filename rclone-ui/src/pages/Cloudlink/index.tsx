import { Button, Chip, cn, Spinner, Tooltip } from '@heroui/react'
import {
    ArrowRotateRight as ArrowRotateRightIcon,
    ArrowUpRightSquare as ArrowUpRightSquareIcon,
    Check as CheckIcon,
    Clipboard as ClipboardIcon,
    ExclamationTriangle as ExclamationTriangleIcon,
    Folder as FolderIcon,
    LinkSimple as LinkSimpleIcon,
} from '@zappicon/react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { formatErrorMessage } from '../../../lib/errors'
import { cloudWebURL } from '../../../lib/mounts'
import { clipboard, currentWindow, openUrl, platform, revealPath } from '../../../lib/shell'
import { toneButton } from '../../components/look/buttons'
import { IconTile } from '../../components/look/IconTile'
import { Panel } from '../../components/look/Panel'
import { TIP } from '../../components/look/tip'
import { toastSuccess, toastWarning } from '../../components/toast'
import { usePageQuery } from '../../route'

type LinkState =
    | { status: 'loading' }
    | { status: 'ready'; url: string }
    | { status: 'error'; message: string }

const TRAILING_SEPARATORS = /[\\/]+$/

function basenameOf(path: string): string {
    const trimmed = path.replace(TRAILING_SEPARATORS, '')
    if (!trimmed) return path
    const idx = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'))
    return idx >= 0 ? trimmed.slice(idx + 1) || trimmed : trimmed
}

export default function Cloudlink() {
    const query = usePageQuery()
    const targetPath = query.get('path')?.trim() ?? ''

    const [state, setState] = useState<LinkState>(() =>
        targetPath
            ? { status: 'loading' }
            : { status: 'error', message: 'Không có đường dẫn tệp hoặc thư mục.' }
    )
    const [copiedLink, setCopiedLink] = useState(false)
    const [copiedPath, setCopiedPath] = useState(false)
    const [autoCopied, setAutoCopied] = useState(false)
    const requestId = useRef(0)

    const copyText = useCallback(async (text: string, kind: 'link' | 'path', silent = false) => {
        try {
            await clipboard.setText(text)
            if (kind === 'link') {
                setCopiedLink(true)
                if (!silent) toastSuccess('Đã sao chép link Cloud', text)
            } else {
                setCopiedPath(true)
                if (!silent) toastSuccess('Đã sao chép đường dẫn', text)
            }
            return true
        } catch (err) {
            if (!silent) toastWarning('Không thể sao chép', formatErrorMessage(err))
            return false
        }
    }, [])

    const resolveLink = useCallback(async () => {
        if (!targetPath) {
            setState({ status: 'error', message: 'Không có đường dẫn tệp hoặc thư mục.' })
            return
        }
        const id = ++requestId.current
        setState({ status: 'loading' })
        setAutoCopied(false)
        setCopiedLink(false)
        try {
            const url = await cloudWebURL(targetPath)
            if (requestId.current !== id) return
            setState({ status: 'ready', url })
            const ok = await copyText(url, 'link', true)
            if (requestId.current === id && ok) {
                setAutoCopied(true)
            }
        } catch (err) {
            if (requestId.current !== id) return
            setState({ status: 'error', message: formatErrorMessage(err) })
        }
    }, [targetPath, copyText])

    useEffect(() => {
        resolveLink()
    }, [resolveLink])

    useEffect(() => {
        if (!copiedLink) return
        const timer = setTimeout(() => setCopiedLink(false), 1800)
        return () => clearTimeout(timer)
    }, [copiedLink])

    useEffect(() => {
        if (!copiedPath) return
        const timer = setTimeout(() => setCopiedPath(false), 1800)
        return () => clearTimeout(timer)
    }, [copiedPath])

    useEffect(() => {
        const onKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'Escape') {
                e.preventDefault()
                currentWindow.close().catch(() => undefined)
            }
        }
        window.addEventListener('keydown', onKeyDown)
        return () => window.removeEventListener('keydown', onKeyDown)
    }, [])

    const itemName = targetPath ? basenameOf(targetPath) : 'Link Cloud'
    const resolvedUrl = state.status === 'ready' ? state.url : ''

    const handleOpenBrowser = async () => {
        if (!resolvedUrl) return
        try {
            await openUrl(resolvedUrl)
        } catch (err) {
            toastWarning('Không mở được trình duyệt', formatErrorMessage(err))
        }
    }

    const handleReveal = async () => {
        if (!targetPath) return
        try {
            await revealPath(targetPath)
        } catch (err) {
            toastWarning('Không mở được vị trí tệp', formatErrorMessage(err))
        }
    }

    return (
        <div
            className={cn(
                'flex flex-col w-screen h-screen select-none',
                platform() === 'macos' && 'pt-7'
            )}
        >
            <div className="flex flex-col flex-1 min-h-0 px-6 py-5 overflow-y-auto gap-4">
                <header className="flex items-center gap-3.5">
                    <IconTile icon={LinkSimpleIcon} tone="blue" size="xl" />
                    <div className="flex flex-col flex-1 min-w-0 gap-1">
                        <div className="flex items-center gap-2 min-w-0">
                            <h1 className="text-lg font-semibold leading-tight tracking-tight truncate font-rounded">
                                {itemName}
                            </h1>
                            {state.status === 'ready' && autoCopied && (
                                <Chip
                                    size="sm"
                                    color="success"
                                    variant="flat"
                                    startContent={<CheckIcon className="size-3.5 ml-0.5" />}
                                    className="h-6 px-2 text-xs font-medium shrink-0"
                                >
                                    Đã chép vào Clipboard
                                </Chip>
                            )}
                            {state.status === 'loading' && (
                                <Chip
                                    size="sm"
                                    color="primary"
                                    variant="flat"
                                    className="h-6 px-2 text-xs font-medium shrink-0"
                                >
                                    Đang lấy link…
                                </Chip>
                            )}
                        </div>
                        <p className="text-xs leading-snug text-default-500">
                            {state.status === 'ready'
                                ? 'Đường dẫn Cloud trực tiếp đã sẵn sàng để dán hoặc mở trên trình duyệt.'
                                : state.status === 'loading'
                                  ? 'Đang truy vấn liên kết từ Google Drive…'
                                  : 'Không thể lấy đường dẫn trực tiếp cho mục này.'}
                        </p>
                    </div>
                </header>

                <Panel className="flex flex-col gap-3 p-4">
                    <div className="flex items-center justify-between gap-2">
                        <span className="flex items-center gap-1.5 text-xs font-semibold tracking-wide uppercase text-default-500">
                            <FolderIcon className="size-3.5 text-default-400" />
                            Đường dẫn trên máy
                        </span>
                        <div className="flex items-center gap-1.5">
                            <Tooltip content="Mở trong Explorer" {...TIP}>
                                <Button
                                    size="sm"
                                    variant="light"
                                    isDisabled={!targetPath}
                                    onPress={() => handleReveal()}
                                    className="h-7 px-2.5 text-xs text-default-600"
                                >
                                    Mở vị trí
                                </Button>
                            </Tooltip>
                            <Button
                                size="sm"
                                variant="flat"
                                isDisabled={!targetPath}
                                onPress={() => copyText(targetPath, 'path')}
                                startContent={
                                    copiedPath ? (
                                        <CheckIcon className="size-3.5 text-success" />
                                    ) : (
                                        <ClipboardIcon className="size-3.5" />
                                    )
                                }
                                className="h-7 px-2.5 text-xs font-medium"
                            >
                                {copiedPath ? 'Đã chép' : 'Chép'}
                            </Button>
                        </div>
                    </div>
                    <div className="px-3 py-2 font-mono text-xs break-all rounded-xl bg-default-100/80 dark:bg-default-100/50 text-default-700 select-text">
                        {targetPath || '—'}
                    </div>
                </Panel>

                <Panel className="flex flex-col gap-3 p-4">
                    <div className="flex items-center justify-between gap-2">
                        <span className="flex items-center gap-1.5 text-xs font-semibold tracking-wide uppercase text-default-500">
                            <LinkSimpleIcon className="size-3.5 text-primary" />
                            Link Cloud
                        </span>
                        {state.status === 'ready' && (
                            <Button
                                size="sm"
                                variant="flat"
                                color={copiedLink ? 'success' : 'primary'}
                                onPress={() => copyText(state.url, 'link')}
                                startContent={
                                    copiedLink ? (
                                        <CheckIcon className="size-3.5" />
                                    ) : (
                                        <ClipboardIcon className="size-3.5" />
                                    )
                                }
                                className="h-7 px-2.5 text-xs font-medium"
                            >
                                {copiedLink ? 'Đã chép' : 'Chép lại'}
                            </Button>
                        )}
                        {state.status === 'error' && (
                            <Button
                                size="sm"
                                variant="flat"
                                onPress={() => resolveLink()}
                                startContent={<ArrowRotateRightIcon className="size-3.5" />}
                                className="h-7 px-2.5 text-xs font-medium"
                            >
                                Thử lại
                            </Button>
                        )}
                    </div>

                    {state.status === 'loading' && (
                        <div className="flex items-center gap-3 px-3.5 py-3 rounded-xl bg-default-100/70 dark:bg-default-100/40">
                            <Spinner size="sm" color="primary" />
                            <span className="text-sm text-default-600">
                                Đang xác định ID và liên kết trên Google Drive…
                            </span>
                        </div>
                    )}

                    {state.status === 'ready' && (
                        <div className="px-3 py-2.5 font-mono text-xs leading-relaxed break-all rounded-xl bg-primary/10 dark:bg-primary/15 text-primary-700 dark:text-primary-300 ring-1 ring-primary/20 select-text">
                            {state.url}
                        </div>
                    )}

                    {state.status === 'error' && (
                        <div className="flex items-start gap-2.5 px-3 py-2.5 rounded-xl bg-danger/10 text-danger text-xs leading-relaxed select-text">
                            <ExclamationTriangleIcon className="size-4 mt-0.5 shrink-0" />
                            <span>{state.message}</span>
                        </div>
                    )}
                </Panel>
            </div>

            <footer className="flex items-center justify-between gap-2 px-6 py-3.5 border-t border-divider/60 bg-content1/60 backdrop-blur-md">
                <Button
                    variant="light"
                    size="sm"
                    onPress={() => currentWindow.close().catch(() => undefined)}
                    className="text-default-600"
                >
                    Đóng
                </Button>
                <div className="flex items-center gap-2">
                    <Button
                        size="sm"
                        variant="flat"
                        isDisabled={!resolvedUrl}
                        onPress={() => handleOpenBrowser()}
                        startContent={<ArrowUpRightSquareIcon className="size-4" />}
                    >
                        Mở trình duyệt
                    </Button>
                    <Button
                        size="sm"
                        isDisabled={!resolvedUrl}
                        onPress={() => copyText(resolvedUrl, 'link')}
                        startContent={
                            copiedLink ? (
                                <CheckIcon className="size-4" />
                            ) : (
                                <ClipboardIcon className="size-4" />
                            )
                        }
                        className={toneButton('blue')}
                    >
                        {copiedLink ? 'Đã sao chép' : 'Sao chép link'}
                    </Button>
                </div>
            </footer>
        </div>
    )
}
