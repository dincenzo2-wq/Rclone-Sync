import {
    Button,
    Drawer,
    DrawerBody,
    DrawerContent,
    DrawerFooter,
    DrawerHeader,
    Input,
    Select,
    SelectItem,
    Switch,
    Tooltip,
} from '@heroui/react'
import { t } from '@lingui/core/macro'
import { Trans } from '@lingui/react/macro'
import { useMutation } from '@tanstack/react-query'
import {
    ExclamationTriangle as ExclamationTriangleIcon,
    Folder as FolderIcon,
} from '@zappicon/react'
import { useCallback, useEffect, useId, useMemo, useState } from 'react'
import { useOperationDefaults } from '../../../lib/catalog'
import type { Mounts, Operations } from '../../../lib/core/types'
import { formatErrorMessage, refusedFields } from '../../../lib/errors'
import { mountAutomount, saveAutomount, useDriveLetters } from '../../../lib/mounts'
import { mountCacheDefaults } from '../../../lib/mountCache'
import { pathProblem } from '../../../lib/paths'
import { useRemoteNames } from '../../../lib/remotes'
import { useSettings, type Settings } from '../../../lib/settings'
import { homeDir, platform } from '../../../lib/shell'
import type { FlagValue } from '../../../types/rclone'
import { drawerContentClass, SheetHeader } from '../../components/list/drawer'
import { toneButton } from '../../components/look/buttons'
import { Panel } from '../../components/look/Panel'
import { SectionTitle } from '../../components/look/SectionTitle'
import { TIP } from '../../components/look/tip'
import { CATEGORY_META, OptionsSection } from '../../components/operation/OptionsAccordion'
import { mergeDefaults } from '../../components/operation/defaults'
import { type GroupKey, OPTION_GROUPS } from '../../components/operation/optionGroups'
import { useOptionGroups } from '../../components/operation/useOptionGroups'
import { useOptionItems } from '../../components/operation/useOptionItems'
import { bareField, PathField, RouteLink, RoutePanel, RouteRow } from '../../components/PathFinder'
import PathSelector from '../../components/PathSelector'
import { toastWarning } from '../../components/toast'
import { setActiveDrawerClose, useUnsavedChanges } from '../../components/unsaved'
import { useReportEdited } from '../../route'
import { WINDOWS } from '../../routes'
import {
    cloudFilesPathProblem,
    isDrive,
    isDriveOrRoot,
    mountPointOf,
    suggestedCloudFilesPoint,
    suggestedMountPoint,
} from '../Mount/mountPoint'
import { splitSource } from './source'

const GROUPS = ['mount', 'vfs', 'config', 'filter'] as const satisfies readonly GroupKey[]

type Group = (typeof GROUPS)[number]

const LOOK = WINDOWS.automounts
const MOUNT = WINDOWS.mount

type Field = 'remote' | 'remotePath' | 'mountPoint' | `options.${Group}`

const FIELDS: ReadonlySet<string> = new Set<Field>([
    'remote',
    'remotePath',
    'mountPoint',
    ...GROUPS.map((group) => `options.${group}` as const),
])

type Refused = Partial<Record<Field, string>> & { form?: string }

interface Form {
    remote: string
    remotePath: string
    mountPoint: string | undefined
    enabled: boolean
}

function formOf(
    automount: Mounts.AutomountRow | undefined,
    start: { remote: string; remotePath: string } | undefined
): Form {
    return {
        remote: automount?.remote ?? start?.remote ?? '',
        remotePath: automount?.remotePath ?? start?.remotePath ?? '',
        mountPoint: automount?.mountPoint,
        enabled: automount?.enabled ?? true,
    }
}

const PRESETS = [
    {
        id: 'smart-sync',
        title: 'Cân bằng cho dựng phim (Khuyên dùng)',
        desc: 'Tối ưu tải song song và đệm đọc cho dựng phim, tài liệu. Chế độ cache lấy theo Cài đặt → Gắn ổ.',
        vfs: {
            vfs_read_chunk_size: '64M',
            dir_cache_time: '5m',
            read_only: false,
        },
        config: { transfers: 16, checkers: 16, buffer_size: '32M' },
    },
    {
        id: 'office',
        title: 'Nhẹ máy, tiết kiệm tài nguyên',
        desc: 'Giảm số luồng và kết nối cho máy yếu. Cache vẫn theo cài đặt chung.',
        vfs: {
            dir_cache_time: '5m',
            read_only: false,
        },
        config: { transfers: 8, checkers: 8 },
    },
    {
        id: 'stream',
        title: 'Chỉ xem an toàn (Chỉ đọc)',
        desc: 'Bật Chỉ đọc để tránh lỡ tay xóa/sửa trên Cloud. Muốn không cache, chọn Tắt ở phần tùy chỉnh cache riêng.',
        vfs: {
            dir_cache_time: '5m',
            read_only: true,
        },
        config: { transfers: 8, checkers: 8 },
    },
] as const

const CACHE_VFS_KEYS = [
    'vfs_cache_mode',
    'vfs_cache_max_size',
    'vfs_cache_max_age',
    'vfs_cache_min_free_space',
] as const

function hasOwnCache(automount: Mounts.AutomountRow | undefined): boolean {
    const options = automount?.options
    if (!options) return false
    if (options.cacheDir?.trim()) return true
    const vfs: Record<string, unknown> = options.vfs ?? {}
    return CACHE_VFS_KEYS.some((key) => {
        const value = vfs[key]
        return value !== undefined && value !== null && value !== ''
    })
}

const CACHE_MODE_TEXT: Record<string, string> = {
    full: 'Đầy đủ (Full)',
    writes: 'Chỉ ghi khi lưu (Writes)',
    minimal: 'Tối thiểu (Minimal)',
    off: 'Tắt (Stream, không cache)',
}

const CACHE_SIZE_TEXT: Record<string, string> = {
    off: 'Không giới hạn',
    '10G': '10 GB',
    '25G': '25 GB',
    '50G': '50 GB',
    '100G': '100 GB',
}

const CACHE_AGE_TEXT: Record<string, string> = {
    '1h': '1 giờ',
    '6h': '6 giờ',
    '24h': '24 giờ (1 ngày)',
    '72h': '3 ngày',
    '168h': '7 ngày',
    '720h': '30 ngày',
    '8760h': '1 năm',
}

const CACHE_SIZE_OPTIONS: [string, string][] = [
    ['10G', '10 GB (Nhẹ máy)'],
    ['25G', '25 GB (Vừa phải)'],
    ['50G', '50 GB (Khuyên dùng)'],
    ['100G', '100 GB (Dựng phim lớn)'],
    ['off', 'Không giới hạn'],
]

const CACHE_AGE_OPTIONS: [string, string][] = [
    ['1h', '1 giờ (Mặc định)'],
    ['6h', '6 giờ'],
    ['24h', '24 giờ (1 ngày)'],
    ['72h', '3 ngày'],
    ['168h', '7 ngày'],
    ['720h', '30 ngày'],
    ['8760h', '1 năm (Giữ lâu dài)'],
]

const CACHE_MIN_FREE_OPTIONS: [string, string][] = [
    ['off', 'Tắt (Mặc định)'],
    ['5G', '5 GB'],
    ['10G', '10 GB (Khuyên dùng)'],
    ['20G', '20 GB'],
    ['50G', '50 GB'],
]

function withCurrentChoice(
    options: [string, string][],
    current: string
): [string, string][] {
    return options.some(([key]) => key === current) ? options : [...options, [current, current]]
}

export default function AutomountDrawer(props: {
    isOpen: boolean
    onClose: () => void
    automount?: Mounts.AutomountRow
    start?: { remote: string; remotePath: string }
}) {
    const { settings } = useSettings()
    if (!settings) return null
    return <AutomountDrawerForm {...props} sharedCache={settings.mounts} />
}

function AutomountDrawerForm({
    isOpen,
    onClose,
    automount,
    start,
    sharedCache,
}: {
    isOpen: boolean
    onClose: () => void
    automount?: Mounts.AutomountRow
    start?: { remote: string; remotePath: string }
    sharedCache: Settings['mounts']
}) {
    const editing = !!automount
    const windows = platform() === 'windows'
    const names = useRemoteNames()

    const [initial] = useState(() => formOf(automount, start))
    const [form, setForm] = useState(initial)
    const [cloudFiles, setCloudFiles] = useState<boolean>(Boolean(automount?.options?.cloudFiles))
    const [cfPreindex, setCfPreindex] = useState<boolean>(
        Boolean(automount?.options?.cloudFilesPreindex)
    )
    const [cfPinParallelism, setCfPinParallelism] = useState<number>(
        automount?.options?.cloudFilesPinParallelism ?? 16
    )
    const [cfParallelUploads, setCfParallelUploads] = useState<number>(
        automount?.options?.cloudFilesParallelUploads ?? 3
    )
    const [cfPollSeconds, setCfPollSeconds] = useState<number>(
        automount?.options?.cloudFilesPollSeconds ?? 30
    )
    const [cacheDir, setCacheDir] = useState<string>(automount?.options?.cacheDir ?? '')
    const [ownCache, setOwnCache] = useState<boolean>(() => hasOwnCache(automount))
    const operationDefaults = useOperationDefaults('mount')
    const sharedDefaults = useMemo(() => mountCacheDefaults(sharedCache), [sharedCache])
    const cacheBaseline = useMemo(
        () => mergeDefaults(operationDefaults, sharedDefaults)?.vfs ?? {},
        [operationDefaults, sharedDefaults]
    )
    const effectiveCacheMode =
        typeof cacheBaseline.vfs_cache_mode === 'string' ? cacheBaseline.vfs_cache_mode : 'writes'
    const effectiveCacheSize =
        typeof cacheBaseline.vfs_cache_max_size === 'string'
            ? cacheBaseline.vfs_cache_max_size
            : 'off'
    const effectiveCacheAge =
        typeof cacheBaseline.vfs_cache_max_age === 'string' ? cacheBaseline.vfs_cache_max_age : '1h'
    const driveLetters = useDriveLetters(isOpen && windows && !cloudFiles)
    const optionState = useOptionGroups({
        operation: 'mount',
        groups: GROUPS,
        initial: automount?.options,
        overrides: sharedDefaults,
    })
    const { groups } = optionState
    const [refused, setRefused] = useState<Refused>({})
    const [picking, setPicking] = useState(false)
    const [showAdvanced, setShowAdvanced] = useState(false)
    const startLabel = useId()

    const suggestion = form.remote
        ? cloudFiles && windows
            ? suggestedCloudFilesPoint(form.remote, homeDir())
            : suggestedMountPoint(form.remote, homeDir(), windows)
        : undefined
    const mountPoint =
        cloudFiles && windows
            ? form.mountPoint || suggestion || ''
            : (mountPointOf(form.mountPoint, suggestion, windows) ?? '')

    const remotes = useMemo(
        () => (form.remote && !names.includes(form.remote) ? [form.remote, ...names] : names),
        [names, form.remote]
    )

    const edited =
        optionState.edited ||
        JSON.stringify(form) !== JSON.stringify(initial) ||
        cloudFiles !== Boolean(automount?.options?.cloudFiles) ||
        cacheDir !== (automount?.options?.cacheDir ?? '')
    const unsaved = useUnsavedChanges(isOpen && edited)
    useReportEdited(isOpen && edited)
    const requestClose = useCallback(async () => {
        if (await unsaved.confirm()) onClose()
    }, [unsaved, onClose])

    useEffect(() => {
        if (!isOpen) return
        setActiveDrawerClose(() => {
            unsaved.forget()
            onClose()
        })
        return () => setActiveDrawerClose(null)
    }, [isOpen, onClose, unsaved])

    const save = useMutation({
        mutationFn: saveAutomount,
        onSuccess: (saved) => {
            unsaved.forget()
            onClose()
            if (!automount && saved.enabled && saved.id) {
                mountAutomount(saved.id).catch((err) => {
                    console.error('[AutomountDrawer] auto-mount after save failed', err)
                    toastWarning(
                        `Đã lưu cấu hình nhưng chưa gắn được ổ ${saved.mountPoint}`,
                        formatErrorMessage(err)
                    )
                })
            }
        },
        onError: (error) => {
            const fields = refusedFields(error)
            const names = Object.keys(fields)
            if (names.length > 0 && names.every((name) => FIELDS.has(name))) {
                setRefused(fields as Partial<Record<Field, string>>)
                return
            }
            console.error('[AutomountDrawer] not saved', error)
            setRefused({ form: formatErrorMessage(error, t`The automount could not be saved.`) })
        },
    })

    const submit = () => {
        const broken: Refused = {}
        for (const group of GROUPS) {
            if (groups[group].valid) continue
            const { title } = CATEGORY_META[OPTION_GROUPS[group].category]
            broken[`options.${group}`] = t({
                message: `The ${title} options are not valid JSON.`,
                comment: '{title} is the name of a group of options, such as VFS or Filters.',
            })
        }
        if (Object.keys(broken).length > 0) {
            setRefused(broken)
            return
        }
        if (cloudFiles && isDriveOrRoot(mountPoint, windows)) {
            setRefused({
                mountPoint:
                    'Chế độ Cloud Files cần đường dẫn thư mục thật (ví dụ F:\\CloudDrive), không chọn ổ đĩa trống.',
            })
            return
        }
        const options: Operations.Groups = { ...automount?.options }
        const vfsSent: Record<string, FlagValue | null> = { ...groups.vfs.sent }
        if (!ownCache) {
            for (const key of CACHE_VFS_KEYS) delete vfsSent[key]
        }
        for (const group of GROUPS) {
            options[group] = group === 'vfs' ? vfsSent : groups[group].sent
        }
        options.cloudFiles = cloudFiles && windows ? true : undefined
        options.cloudFilesPreindex = cloudFiles && windows && cfPreindex ? true : undefined
        options.cloudFilesPinParallelism = cloudFiles && windows ? cfPinParallelism : undefined
        options.cloudFilesParallelUploads = cloudFiles && windows ? cfParallelUploads : undefined
        options.cloudFilesPollSeconds = cloudFiles && windows ? cfPollSeconds : undefined
        options.cacheDir =
            !cloudFiles && ownCache && cacheDir.trim() ? cacheDir.trim() : undefined
        save.mutate({
            id: automount?.id ?? '',
            remote: form.remote,
            remotePath: form.remotePath.trim(),
            mountPoint,
            options,
            enabled: form.enabled,
            createdAt: automount?.createdAt ?? 0,
        })
    }

    const clear = useCallback((...fields: Field[]) => {
        setRefused((prev) => {
            const out = { ...prev, form: undefined }
            for (const field of fields) out[field] = undefined
            return out
        })
    }, [])
    const change = (next: Partial<Form>, ...fields: Field[]) => {
        setForm((prev) => ({ ...prev, ...next }))
        clear(...fields)
    }
    const clearGroup = useCallback((group: Group) => clear(`options.${group}`), [clear])
    const resetCacheOverrides = () => {
        const next: Record<string, FlagValue> = { ...groups.vfs.options }
        for (const key of CACHE_VFS_KEYS) delete next[key]
        for (const key of CACHE_VFS_KEYS) {
            const value = cacheBaseline[key]
            if (value !== undefined && value !== null) next[key] = value
        }
        groups.vfs.setJsonString(JSON.stringify(next, null, 2))
        clearGroup('vfs')
        setCacheDir('')
    }

    const errors = useMemo(
        () => Object.fromEntries(GROUPS.map((group) => [group, refused[`options.${group}`]])),
        [refused]
    )
    const optionItems = useOptionItems(optionState, { errors, onEdit: clearGroup })
    const selectedMaxSize = String(groups.vfs.options.vfs_cache_max_size ?? effectiveCacheSize)
    const selectedMaxAge = String(groups.vfs.options.vfs_cache_max_age ?? effectiveCacheAge)
    const selectedMinFree = String(groups.vfs.options.vfs_cache_min_free_space ?? 'off')

    return (
        <Drawer
            isOpen={isOpen}
            placement="bottom"
            size="full"
            onClose={requestClose}
            hideCloseButton={false}
        >
            <DrawerContent className={drawerContentClass(platform() === 'macos')}>
                <DrawerHeader className="px-6 pt-5 pb-4">
                    <div className="w-full max-w-3xl mx-auto">
                        <SheetHeader
                            look={LOOK}
                            title={editing ? t`Edit automount` : t`New automount`}
                            description={t`Mounts a folder of a remote each time Z-Cloud starts.`}
                        />
                    </div>
                </DrawerHeader>
                <DrawerBody className="px-6 pt-2 pb-6">
                    <form
                        className="flex flex-col w-full max-w-3xl gap-6 mx-auto"
                        onSubmit={(e) => {
                            e.preventDefault()
                            submit()
                        }}
                    >
                        <section className="flex flex-col gap-2.5">
                            <SectionTitle
                                title={t`What and where`}
                                description={t`A path on a remote, and where it appears locally on your computer.`}
                                className="px-1"
                            />
                            <RoutePanel
                                tone={MOUNT.tone}
                                note={{
                                    kind: 'info',
                                    text: windows
                                        ? cloudFiles
                                            ? 'Chọn một thư mục thật trên ổ NTFS (vd F:\\CloudDrive). File đã tải vẫn giữ nguyên kể cả khi tắt hoặc văng app.'
                                            : t`A drive letter like M:, or empty for the next free one.`
                                        : t`An empty folder. It is made if it is missing.`,
                                }}
                            >
                                <RouteRow stop="from" tone={MOUNT.tone}>
                                    <div className="flex items-start gap-1">
                                        <Select
                                            label={t`Remote`}
                                            placeholder={t`Choose a remote`}
                                            selectedKeys={form.remote ? [form.remote] : []}
                                            disallowEmptySelection={true}
                                            onSelectionChange={(keys) => {
                                                const picked = [...keys][0]
                                                if (picked !== undefined) {
                                                    change(
                                                        { remote: String(picked) },
                                                        'remote',
                                                        'remotePath'
                                                    )
                                                }
                                            }}
                                            isInvalid={!!refused.remote}
                                            errorMessage={refused.remote}
                                            description={
                                                remotes.length === 0
                                                    ? t`Add a remote in the Remotes window first.`
                                                    : undefined
                                            }
                                            className="w-56 shrink-0"
                                            classNames={{
                                                trigger: bareField(!!refused.remote).inputWrapper,
                                                label: 'font-medium text-default-500',
                                                helperWrapper: 'px-3 pb-1.5',
                                            }}
                                        >
                                            {remotes.map((name) => (
                                                <SelectItem key={name}>{name}</SelectItem>
                                            ))}
                                        </Select>
                                        <Input
                                            label={t`Folder`}
                                            placeholder={t`The whole remote`}
                                            value={form.remotePath}
                                            onValueChange={(remotePath) =>
                                                change({ remotePath }, 'remotePath')
                                            }
                                            isInvalid={!!refused.remotePath}
                                            errorMessage={refused.remotePath}
                                            classNames={bareField(!!refused.remotePath)}
                                            className="flex-1 min-w-0"
                                            autoComplete="off"
                                            autoCapitalize="off"
                                            autoCorrect="off"
                                            spellCheck="false"
                                        />
                                        <Tooltip
                                            content={t`Pick a folder`}
                                            {...TIP}
                                            delay={500}
                                            closeDelay={0}
                                        >
                                            <Button
                                                isIconOnly={true}
                                                variant="flat"
                                                aria-label={t`Pick a folder`}
                                                onPress={() => setPicking(true)}
                                                className="mt-2 size-12 min-w-12 rounded-[10px] shrink-0 text-default-600 data-[hover=true]:text-foreground"
                                                data-focus-visible="false"
                                            >
                                                <FolderIcon className="size-[22px]" />
                                            </Button>
                                        </Tooltip>
                                    </div>
                                </RouteRow>
                                <RouteLink tone={MOUNT.tone} />
                                <RouteRow stop="to" tone={MOUNT.tone}>
                                    {windows && !cloudFiles ? (
                                        <div className="flex flex-col gap-1 px-3 py-2">
                                            <Select
                                                label="Ký tự ổ đĩa ảo (WinFsp)"
                                                size="sm"
                                                selectedKeys={[
                                                    form.mountPoint &&
                                                    isDrive(form.mountPoint, true)
                                                        ? form.mountPoint.toUpperCase()
                                                        : 'AUTO',
                                                ]}
                                                disabledKeys={driveLetters
                                                    .filter(
                                                        (d) =>
                                                            d.used &&
                                                            d.letter.toUpperCase() !==
                                                                (
                                                                    automount?.mountPoint ?? ''
                                                                ).toUpperCase()
                                                    )
                                                    .map((d) => d.letter)}
                                                onSelectionChange={(keys) => {
                                                    const picked = Array.from(keys)[0]
                                                    if (typeof picked !== 'string') return
                                                    change(
                                                        {
                                                            mountPoint:
                                                                picked === 'AUTO' ? '' : picked,
                                                        },
                                                        'mountPoint'
                                                    )
                                                }}
                                            >
                                                {[
                                                    <SelectItem key="AUTO">
                                                        Tự động (ổ trống tiếp theo)
                                                    </SelectItem>,
                                                    ...driveLetters.map((d) => (
                                                        <SelectItem key={d.letter}>
                                                            {d.used
                                                                ? `${d.letter} (Đang dùng)`
                                                                : `${d.letter} (Trống)`}
                                                        </SelectItem>
                                                    )),
                                                ]}
                                            </Select>
                                        </div>
                                    ) : (
                                        <PathField
                                            label={t`Mount point`}
                                            path={form.mountPoint ?? suggestion ?? ''}
                                            setPath={(path) =>
                                                change({ mountPoint: path }, 'mountPoint')
                                            }
                                            placeholder={
                                                windows
                                                    ? cloudFiles
                                                        ? 'Ví dụ F:\\CloudDrive'
                                                        : t`Next free drive letter`
                                                    : t`The folder to mount the remote at`
                                            }
                                            allowedKeys={['LOCAL_FS', 'LOCAL_FS_EXTRA']}
                                            showFiles={false}
                                            problemOf={(path) =>
                                                cloudFiles
                                                    ? cloudFilesPathProblem(
                                                          path,
                                                          windows,
                                                          pathProblem
                                                      )
                                                    : isDrive(path, windows)
                                                      ? undefined
                                                      : pathProblem(path)
                                            }
                                            bare={true}
                                        />
                                    )}
                                    {refused.mountPoint && (
                                        <p className="px-3 pb-2 text-tiny text-danger">
                                            {refused.mountPoint}
                                        </p>
                                    )}
                                </RouteRow>
                            </RoutePanel>
                        </section>

                        <Panel className="flex items-center gap-6 px-5 py-4">
                            <div className="flex flex-col flex-1 gap-0.5">
                                <span id={startLabel} className="font-medium text-small">
                                    <Trans>Mount each time Z-Cloud starts</Trans>
                                </span>
                                {!form.enabled && (
                                    <span className="text-xs leading-relaxed text-default-500">
                                        <Trans>It is saved, but off until you turn it on.</Trans>
                                    </span>
                                )}
                            </div>
                            <Switch
                                size="sm"
                                isSelected={form.enabled}
                                onValueChange={(enabled) =>
                                    change({ enabled }, 'remotePath', 'mountPoint')
                                }
                                aria-labelledby={startLabel}
                                data-focus-visible="false"
                                classNames={{ wrapper: 'me-0' }}
                            />
                        </Panel>

                        {windows && (
                            <Panel className="flex flex-col gap-3 px-5 py-4">
                                <div className="flex flex-col gap-0.5">
                                    <span className="font-medium text-small">
                                        Kiểu gắn kết trên Windows
                                    </span>
                                    <span className="text-xs text-default-500">
                                        Chọn dùng thư mục Windows Cloud Files (giống Dropbox) hoặc ổ
                                        đĩa ảo WinFsp.
                                    </span>
                                </div>
                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                                    <button
                                        type="button"
                                        onClick={() => {
                                            setCloudFiles(true)
                                            if (
                                                form.mountPoint &&
                                                isDriveOrRoot(form.mountPoint, windows)
                                            ) {
                                                change({ mountPoint: undefined }, 'mountPoint')
                                            } else {
                                                clear('mountPoint')
                                            }
                                        }}
                                        className={`flex flex-col gap-1 p-3 rounded-xl border text-left transition-colors cursor-pointer ${
                                            cloudFiles
                                                ? 'border-primary bg-primary/10'
                                                : 'border-default-200/70 dark:border-white/[0.08] hover:bg-default-100/60 dark:hover:bg-white/[0.04]'
                                        }`}
                                    >
                                        <span className="text-xs font-semibold text-foreground">
                                            Cloud Files (Giống Dropbox — OpenCfDrive)
                                        </span>
                                        <span className="text-[11px] leading-snug text-default-500">
                                            Thư mục thật trên ổ NTFS (vd F:\CloudDrive). Tắt/văng
                                            app thư mục &amp; file đã tải vẫn còn nguyên; chuột phải
                                            để giữ offline hoặc giải phóng dung lượng.
                                        </span>
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => {
                                            setCloudFiles(false)
                                            clear('mountPoint')
                                        }}
                                        className={`flex flex-col gap-1 p-3 rounded-xl border text-left transition-colors cursor-pointer ${
                                            cloudFiles
                                                ? 'border-default-200/70 dark:border-white/[0.08] hover:bg-default-100/60 dark:hover:bg-white/[0.04]'
                                                : 'border-primary bg-primary/10'
                                        }`}
                                    >
                                        <span className="text-xs font-semibold text-foreground">
                                            Ổ đĩa ảo (WinFsp)
                                        </span>
                                        <span className="text-[11px] leading-snug text-default-500">
                                            Gắn thành ký tự ổ đĩa (M:, Z:). Hỗ trợ VFS Cache &amp;
                                            Stream, nhưng sẽ ngắt ổ khi đóng Z-Cloud.
                                        </span>
                                    </button>
                                </div>
                            </Panel>
                        )}

                        {cloudFiles && windows ? (
                            <>
                                <Panel className="flex flex-col gap-1.5 px-5 py-4 text-xs text-default-600">
                                    <span className="font-semibold text-small text-foreground">
                                        Cách dùng Cloud Files cho dựng video
                                    </span>
                                    <span>
                                        • Mặc định các file hiện ngay trong Explorer dưới dạng
                                        placeholder (0 MB). Mở file hoặc chuột phải →{' '}
                                        <strong>Always keep on this device</strong> để tải footage
                                        offline về ổ cứng.
                                    </span>
                                    <span>
                                        • Dựng xong muốn làm nhẹ ổ đĩa: chuột phải →{' '}
                                        <strong>Free up space</strong> (chỉ xóa bản trên máy, giữ
                                        nguyên trên Cloud). Tránh bấm Delete nếu không muốn xóa trên
                                        Cloud.
                                    </span>
                                </Panel>

                                <Panel className="flex flex-col gap-4 px-5 py-4">
                                    <div className="flex flex-col gap-0.5">
                                        <span className="font-medium text-small">
                                            Cài đặt hiệu năng Cloud Files (OpenCfDrive)
                                        </span>
                                        <span className="text-xs text-default-500">
                                            Điều chỉnh số luồng tải về, tải lên, băng thông và chu
                                            kỳ đồng bộ cho ổ Cloud Files.
                                        </span>
                                    </div>

                                    <div className="flex items-center justify-between gap-4 pt-3 border-t border-default-200/60 dark:border-white/[0.06]">
                                        <div className="flex flex-col gap-0.5">
                                            <span className="font-medium text-small">
                                                Quét sẵn toàn bộ danh sách tệp khi mount (0 MB)
                                            </span>
                                            <span className="text-xs text-default-500">
                                                Tự động chạy 1 lượt Z-Cloud quét đệ quy lúc mới gắn
                                                ổ để tạo sẵn placeholder 0 MB; mở thư mục &amp; bấm
                                                Always keep sẽ tải ngay lập tức.
                                            </span>
                                        </div>
                                        <Switch
                                            aria-label="Quét sẵn toàn bộ danh sách tệp khi mount"
                                            size="sm"
                                            isSelected={cfPreindex}
                                            onValueChange={setCfPreindex}
                                        />
                                    </div>

                                    <div className="flex items-center justify-between gap-4 pt-3 border-t border-default-200/60 dark:border-white/[0.06]">
                                        <div className="flex flex-col gap-0.5">
                                            <span className="font-medium text-small">
                                                Số luồng tải giữ offline (Always keep on this
                                                device)
                                            </span>
                                            <span className="text-xs text-default-500">
                                                Tăng số luồng giúp tải thư mục nhiều file về máy
                                                nhanh hơn (mặc định gốc là 6).
                                            </span>
                                        </div>
                                        <Select
                                            aria-label="Số luồng tải giữ offline"
                                            size="sm"
                                            className="w-48 shrink-0"
                                            selectedKeys={[String(cfPinParallelism)]}
                                            onSelectionChange={(keys) => {
                                                const v = Number(Array.from(keys)[0])
                                                if (v > 0) setCfPinParallelism(v)
                                            }}
                                        >
                                            <SelectItem key="6">6 luồng (Mặc định)</SelectItem>
                                            <SelectItem key="12">12 luồng</SelectItem>
                                            <SelectItem key="16">16 luồng (Khuyên dùng)</SelectItem>
                                            <SelectItem key="24">24 luồng</SelectItem>
                                            <SelectItem key="32">32 luồng (Tối đa)</SelectItem>
                                        </Select>
                                    </div>

                                    <div className="flex items-center justify-between gap-4 pt-3 border-t border-default-200/60 dark:border-white/[0.06]">
                                        <div className="flex flex-col gap-0.5">
                                            <span className="font-medium text-small">
                                                Số luồng tải lên song song (Upload)
                                            </span>
                                            <span className="text-xs text-default-500">
                                                Số tệp đẩy lên Cloud cùng lúc khi bạn chép file mới
                                                vào thư mục.
                                            </span>
                                        </div>
                                        <Select
                                            aria-label="Số luồng tải lên song song"
                                            size="sm"
                                            className="w-48 shrink-0"
                                            selectedKeys={[String(cfParallelUploads)]}
                                            onSelectionChange={(keys) => {
                                                const v = Number(Array.from(keys)[0])
                                                if (v > 0) setCfParallelUploads(v)
                                            }}
                                        >
                                            <SelectItem key="3">3 luồng (Mặc định)</SelectItem>
                                            <SelectItem key="6">6 luồng</SelectItem>
                                            <SelectItem key="8">8 luồng</SelectItem>
                                            <SelectItem key="12">12 luồng</SelectItem>
                                        </Select>
                                    </div>

                                    <div className="flex items-center justify-between gap-4 pt-3 border-t border-default-200/60 dark:border-white/[0.06]">
                                        <div className="flex flex-col gap-0.5">
                                            <span className="font-medium text-small">
                                                Số luồng Z-Cloud (transfers &amp; checkers)
                                            </span>
                                            <span className="text-xs text-default-500">
                                                Số kết nối truyền tải và kiểm tra tệp của nhân
                                                Z-Cloud chạy nền.
                                            </span>
                                        </div>
                                        <Select
                                            aria-label="Số luồng Z-Cloud"
                                            size="sm"
                                            className="w-48 shrink-0"
                                            selectedKeys={[
                                                String(groups.config.options.transfers ?? 16),
                                            ]}
                                            onSelectionChange={(keys) => {
                                                const v = Number(Array.from(keys)[0])
                                                if (!(v > 0)) return
                                                const next = {
                                                    ...groups.config.options,
                                                    transfers: v,
                                                    checkers: v,
                                                }
                                                groups.config.setJsonString(
                                                    JSON.stringify(next, null, 2)
                                                )
                                                clearGroup('config')
                                            }}
                                        >
                                            <SelectItem key="8">8 luồng</SelectItem>
                                            <SelectItem key="16">16 luồng (Mặc định)</SelectItem>
                                            <SelectItem key="24">24 luồng</SelectItem>
                                            <SelectItem key="32">32 luồng</SelectItem>
                                        </Select>
                                    </div>

                                    <div className="flex items-center justify-between gap-4 pt-3 border-t border-default-200/60 dark:border-white/[0.06]">
                                        <div className="flex flex-col gap-0.5">
                                            <span className="font-medium text-small">
                                                Giới hạn băng thông (--bwlimit)
                                            </span>
                                            <span className="text-xs text-default-500">
                                                Ví dụ: 50M, 20M. Để trống nếu muốn chạy hết tốc độ
                                                mạng.
                                            </span>
                                        </div>
                                        <Input
                                            aria-label="Giới hạn băng thông"
                                            size="sm"
                                            placeholder="Không giới hạn"
                                            className="w-48 shrink-0"
                                            value={String(groups.config.options.bwlimit ?? '')}
                                            onValueChange={(val) => {
                                                const trimmed = val.trim()
                                                const next = { ...groups.config.options }
                                                if (trimmed) {
                                                    next.bwlimit = trimmed
                                                } else {
                                                    delete next.bwlimit
                                                }
                                                groups.config.setJsonString(
                                                    JSON.stringify(next, null, 2)
                                                )
                                                clearGroup('config')
                                            }}
                                        />
                                    </div>

                                    <div className="flex items-center justify-between gap-4 pt-3 border-t border-default-200/60 dark:border-white/[0.06]">
                                        <div className="flex flex-col gap-0.5">
                                            <span className="font-medium text-small">
                                                Chu kỳ đồng bộ nền
                                            </span>
                                            <span className="text-xs text-default-500">
                                                Thời gian kiểm tra thay đổi từ Cloud tự động.
                                            </span>
                                        </div>
                                        <Select
                                            aria-label="Chu kỳ đồng bộ nền"
                                            size="sm"
                                            className="w-48 shrink-0"
                                            selectedKeys={[String(cfPollSeconds)]}
                                            onSelectionChange={(keys) => {
                                                const v = Number(Array.from(keys)[0])
                                                if (v > 0) setCfPollSeconds(v)
                                            }}
                                        >
                                            <SelectItem key="15">15 giây (Nhanh)</SelectItem>
                                            <SelectItem key="30">30 giây (Mặc định)</SelectItem>
                                            <SelectItem key="60">60 giây</SelectItem>
                                            <SelectItem key="120">120 giây (Nhẹ máy)</SelectItem>
                                        </Select>
                                    </div>
                                </Panel>
                            </>
                        ) : (
                            <>
                                <Panel className="flex flex-col gap-3 px-5 py-4">
                                    <div className="flex flex-col gap-0.5">
                                        <span className="font-medium text-small">
                                            Thiết lập nhanh theo nhu cầu (Preset)
                                        </span>
                                        <span className="text-xs text-default-500">
                                            Bấm chọn 1 mẫu bên dưới để tự động điền toàn bộ thông số
                                            tối ưu — không cần chỉnh JSON.
                                        </span>
                                    </div>
                                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                                        {PRESETS.map((preset) => {
                                            const vfsOptions = groups.vfs.options as Record<
                                                string,
                                                FlagValue
                                            >
                                            const configOptions = groups.config.options as Record<
                                                string,
                                                FlagValue
                                            >
                                            const active =
                                                Object.entries(preset.vfs).every(([key, value]) =>
                                                    key === 'read_only'
                                                        ? Boolean(vfsOptions[key]) === Boolean(value)
                                                        : JSON.stringify(vfsOptions[key]) ===
                                                          JSON.stringify(value)
                                                ) &&
                                                Object.entries(preset.config).every(
                                                    ([key, value]) =>
                                                        JSON.stringify(configOptions[key]) ===
                                                        JSON.stringify(value)
                                                )
                                            return (
                                                <button
                                                    key={preset.id}
                                                    type="button"
                                                    onClick={() => {
                                                        const nextVfs: Record<string, unknown> = {
                                                            ...groups.vfs.options,
                                                            ...preset.vfs,
                                                        }
                                                        delete nextVfs.buffer_size
                                                        groups.vfs.setJsonString(
                                                            JSON.stringify(nextVfs, null, 2)
                                                        )
                                                        groups.config.setJsonString(
                                                            JSON.stringify(
                                                                {
                                                                    ...groups.config.options,
                                                                    ...preset.config,
                                                                },
                                                                null,
                                                                2
                                                            )
                                                        )
                                                        if ('read_only' in groups.mount.options) {
                                                            const nextMount = {
                                                                ...groups.mount.options,
                                                            }
                                                            delete nextMount.read_only
                                                            groups.mount.setJsonString(
                                                                JSON.stringify(nextMount, null, 2)
                                                            )
                                                        }
                                                        clearGroup('vfs')
                                                        clearGroup('config')
                                                        clearGroup('mount')
                                                    }}
                                                    className={`flex flex-col gap-1 p-3 rounded-xl border text-left transition-colors cursor-pointer ${
                                                        active
                                                            ? 'border-secondary bg-secondary/10'
                                                            : 'border-default-200/70 dark:border-white/[0.08] hover:bg-default-100/60 dark:hover:bg-white/[0.04]'
                                                    }`}
                                                >
                                                    <span className="text-xs font-semibold text-foreground">
                                                        {preset.title}
                                                    </span>
                                                    <span className="text-[11px] leading-snug text-default-500">
                                                        {preset.desc}
                                                    </span>
                                                </button>
                                            )
                                        })}
                                    </div>
                                </Panel>

                                <Panel className="flex flex-col gap-3 px-5 py-4">
                                    <div className="flex items-start justify-between gap-4">
                                        <div className="flex flex-col gap-0.5">
                                            <span className="font-medium text-small">
                                                Bộ nhớ đệm (Cache)
                                            </span>
                                            <span className="text-xs text-default-500">
                                                {ownCache
                                                    ? 'Ổ này dùng thiết lập cache riêng, ghi đè Cài đặt → Gắn ổ.'
                                                    : 'Ổ này kế thừa thiết lập chung trong Cài đặt → Gắn ổ.'}
                                            </span>
                                        </div>
                                        <div className="flex items-center gap-2 shrink-0 pt-0.5">
                                            <span className="text-xs text-default-500">
                                                Tùy chỉnh riêng
                                            </span>
                                            <Switch
                                                aria-label="Tùy chỉnh cache riêng cho ổ này"
                                                size="sm"
                                                isSelected={ownCache}
                                                onValueChange={(on) => {
                                                    setOwnCache(on)
                                                    clearGroup('vfs')
                                                    if (!on) resetCacheOverrides()
                                                }}
                                                data-focus-visible="false"
                                                classNames={{ wrapper: 'me-0' }}
                                            />
                                        </div>
                                    </div>

                                    {!ownCache ? (
                                        <div className="flex flex-col gap-2 rounded-xl bg-default-100/60 dark:bg-white/[0.03] px-3.5 py-3 text-xs">
                                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-5 gap-y-2">
                                                <div className="flex items-center justify-between gap-3">
                                                    <span className="text-default-500">
                                                        Chế độ
                                                    </span>
                                                    <span className="font-medium text-foreground">
                                                        {CACHE_MODE_TEXT[effectiveCacheMode] ??
                                                            effectiveCacheMode}
                                                    </span>
                                                </div>
                                                <div className="flex items-center justify-between gap-3">
                                                    <span className="text-default-500">
                                                        Giới hạn
                                                    </span>
                                                    <span className="font-medium text-foreground">
                                                        {CACHE_SIZE_TEXT[effectiveCacheSize] ??
                                                            effectiveCacheSize}
                                                    </span>
                                                </div>
                                                <div className="flex items-center justify-between gap-3">
                                                    <span className="text-default-500">
                                                        Giữ cache
                                                    </span>
                                                    <span className="font-medium text-foreground">
                                                        {CACHE_AGE_TEXT[effectiveCacheAge] ??
                                                            effectiveCacheAge}
                                                    </span>
                                                </div>
                                                <div className="flex items-center justify-between gap-3">
                                                    <span className="text-default-500">
                                                        Thư mục
                                                    </span>
                                                    <span
                                                        className="font-medium text-foreground truncate max-w-52"
                                                        title={
                                                            sharedCache.cacheDir || undefined
                                                        }
                                                    >
                                                        {sharedCache.cacheDir ||
                                                            'Mỗi ổ một thư mục riêng'}
                                                    </span>
                                                </div>
                                            </div>
                                            {effectiveCacheMode !== 'full' && (
                                                <p className="text-warning leading-relaxed">
                                                    Ghim file để xem offline cần chế độ Đầy đủ
                                                    (Full). Hãy đổi trong Cài đặt → Gắn ổ hoặc bật
                                                    tùy chỉnh riêng.
                                                </p>
                                            )}
                                        </div>
                                    ) : (
                                        <>
                                            <div className="flex items-center justify-between gap-4 pt-3 border-t border-default-200/60 dark:border-white/[0.06]">
                                                <div className="flex flex-col gap-0.5">
                                                    <span className="font-medium text-small">
                                                        Chế độ bộ nhớ đệm (Cache)
                                                    </span>
                                                    <span className="text-xs text-default-500">
                                                        Chọn “Đầy đủ” nếu bạn cần mở video, ảnh
                                                        hoặc sửa file mượt như ổ thật. Ghim offline
                                                        cần chế độ này.
                                                    </span>
                                                </div>
                                                <Select
                                                    aria-label="Chế độ bộ nhớ đệm"
                                                    size="sm"
                                                    className="w-56 shrink-0"
                                                    selectedKeys={[
                                                        String(
                                                            groups.vfs.options
                                                                .vfs_cache_mode ??
                                                                effectiveCacheMode
                                                        ),
                                                    ]}
                                                    onSelectionChange={(keys) => {
                                                        const mode = Array.from(keys)[0]
                                                        if (typeof mode !== 'string') return
                                                        const next = {
                                                            ...groups.vfs.options,
                                                            vfs_cache_mode: mode,
                                                        }
                                                        groups.vfs.setJsonString(
                                                            JSON.stringify(next, null, 2)
                                                        )
                                                        clearGroup('vfs')
                                                    }}
                                                >
                                                    <SelectItem key="full">
                                                        Đầy đủ (Khuyên dùng)
                                                    </SelectItem>
                                                    <SelectItem key="writes">
                                                        Chỉ ghi khi lưu (Writes)
                                                    </SelectItem>
                                                    <SelectItem key="minimal">
                                                        Tối thiểu (Minimal)
                                                    </SelectItem>
                                                    <SelectItem key="off">
                                                        Tắt / Stream (Không cache)
                                                    </SelectItem>
                                                </Select>
                                            </div>

                                            <div className="flex items-center justify-between gap-4 pt-3 border-t border-default-200/60 dark:border-white/[0.06]">
                                                <div className="flex flex-col gap-0.5">
                                                    <span className="font-medium text-small">
                                                        Giới hạn dung lượng Cache tối đa
                                                    </span>
                                                    <span className="text-xs text-default-500">
                                                        Đầy mức này sẽ tự dọn file cũ để tránh
                                                        tràn ổ cứng. File ghim offline được giữ
                                                        thêm ngoài giới hạn.
                                                    </span>
                                                </div>
                                                <Select
                                                    aria-label="Giới hạn dung lượng Cache"
                                                    size="sm"
                                                    className="w-56 shrink-0"
                                                    selectedKeys={[selectedMaxSize]}
                                                    onSelectionChange={(keys) => {
                                                        const val = Array.from(keys)[0]
                                                        if (typeof val !== 'string') return
                                                        const next = {
                                                            ...groups.vfs.options,
                                                            vfs_cache_max_size: val,
                                                        }
                                                        groups.vfs.setJsonString(
                                                            JSON.stringify(next, null, 2)
                                                        )
                                                        clearGroup('vfs')
                                                    }}
                                                >
                                                    {withCurrentChoice(
                                                        CACHE_SIZE_OPTIONS,
                                                        selectedMaxSize
                                                    ).map(([key, label]) => (
                                                        <SelectItem key={key}>
                                                            {label}
                                                        </SelectItem>
                                                    ))}
                                                </Select>
                                            </div>

                                            <div className="flex items-center justify-between gap-4 pt-3 border-t border-default-200/60 dark:border-white/[0.06]">
                                                <div className="flex flex-col gap-0.5">
                                                    <span className="font-medium text-small">
                                                        Thời gian giữ Cache (tự giải phóng)
                                                    </span>
                                                    <span className="text-xs text-default-500">
                                                        File không mở lại sau thời gian này sẽ
                                                        tự xóa khỏi ổ cứng.
                                                    </span>
                                                </div>
                                                <Select
                                                    aria-label="Thời gian giữ Cache"
                                                    size="sm"
                                                    className="w-56 shrink-0"
                                                    selectedKeys={[selectedMaxAge]}
                                                    onSelectionChange={(keys) => {
                                                        const val = Array.from(keys)[0]
                                                        if (typeof val !== 'string') return
                                                        const next = {
                                                            ...groups.vfs.options,
                                                            vfs_cache_max_age: val,
                                                        }
                                                        groups.vfs.setJsonString(
                                                            JSON.stringify(next, null, 2)
                                                        )
                                                        clearGroup('vfs')
                                                    }}
                                                >
                                                    {withCurrentChoice(
                                                        CACHE_AGE_OPTIONS,
                                                        selectedMaxAge
                                                    ).map(([key, label]) => (
                                                        <SelectItem key={key}>
                                                            {label}
                                                        </SelectItem>
                                                    ))}
                                                </Select>
                                            </div>

                                            <div className="flex items-center justify-between gap-4 pt-3 border-t border-default-200/60 dark:border-white/[0.06]">
                                                <div className="flex flex-col gap-0.5">
                                                    <span className="font-medium text-small">
                                                        Giữ trống tối thiểu trên ổ chứa Cache
                                                    </span>
                                                    <span className="text-xs text-default-500">
                                                        Khi ổ cứng còn trống dưới mức này sẽ tự
                                                        dọn cache cũ ngay.
                                                    </span>
                                                </div>
                                                <Select
                                                    aria-label="Giữ trống tối thiểu"
                                                    size="sm"
                                                    className="w-56 shrink-0"
                                                    selectedKeys={[selectedMinFree]}
                                                    onSelectionChange={(keys) => {
                                                        const val = Array.from(keys)[0]
                                                        if (typeof val !== 'string') return
                                                        const next = {
                                                            ...groups.vfs.options,
                                                            vfs_cache_min_free_space: val,
                                                        }
                                                        groups.vfs.setJsonString(
                                                            JSON.stringify(next, null, 2)
                                                        )
                                                        clearGroup('vfs')
                                                    }}
                                                >
                                                    {withCurrentChoice(
                                                        CACHE_MIN_FREE_OPTIONS,
                                                        selectedMinFree
                                                    ).map(([key, label]) => (
                                                        <SelectItem key={key}>
                                                            {label}
                                                        </SelectItem>
                                                    ))}
                                                </Select>
                                            </div>

                                            <div className="flex flex-col gap-1.5 pt-3 border-t border-default-200/60 dark:border-white/[0.06]">
                                                <div className="flex items-center justify-between gap-2">
                                                    <div className="flex flex-col gap-0.5">
                                                        <span className="font-medium text-small">
                                                            Vị trí lưu bộ nhớ đệm (Cache)
                                                        </span>
                                                        <span className="text-xs text-default-500">
                                                            Để trống sẽ dùng thư mục cache chung
                                                            trong Cài đặt. Nên chọn ổ SSD/HDD
                                                            rộng hơn.
                                                        </span>
                                                    </div>
                                                    {cacheDir && (
                                                        <Button
                                                            size="sm"
                                                            variant="light"
                                                            onPress={() => setCacheDir('')}
                                                        >
                                                            Theo cài đặt chung
                                                        </Button>
                                                    )}
                                                </div>
                                                <PathField
                                                    label=""
                                                    path={cacheDir}
                                                    setPath={setCacheDir}
                                                    placeholder={
                                                        sharedCache.cacheDir
                                                            ? `Theo cài đặt chung: ${sharedCache.cacheDir}`
                                                            : 'Thư mục cache chung — vd: D:\\RcloneCache'
                                                    }
                                                    allowedKeys={['LOCAL_FS', 'LOCAL_FS_EXTRA']}
                                                    showFiles={false}
                                                    bare={false}
                                                />
                                            </div>
                                        </>
                                    )}
                                </Panel>

                                <Panel className="flex flex-col gap-4 px-5 py-4">
                                    <div className="flex items-center justify-between gap-4">
                                        <div className="flex flex-col gap-0.5">
                                            <span className="font-medium text-small">
                                                Số luồng tải song song
                                            </span>
                                            <span className="text-xs text-default-500">
                                                Dùng Client ID riêng nên chọn 16 luồng sẽ tải nhanh
                                                hơn hẳn.
                                            </span>
                                        </div>
                                        <Select
                                            aria-label="Số luồng tải song song"
                                            size="sm"
                                            className="w-56 shrink-0"
                                            selectedKeys={[
                                                String(groups.config.options.transfers ?? '16'),
                                            ]}
                                            onSelectionChange={(keys) => {
                                                const val = Array.from(keys)[0]
                                                if (typeof val !== 'string') return
                                                const next = {
                                                    ...groups.config.options,
                                                    transfers: Number(val),
                                                    checkers: Number(val),
                                                }
                                                groups.config.setJsonString(
                                                    JSON.stringify(next, null, 2)
                                                )
                                                clearGroup('config')
                                            }}
                                        >
                                            <SelectItem key="4">4 luồng (Mạng yếu)</SelectItem>
                                            <SelectItem key="8">8 luồng (Tiêu chuẩn)</SelectItem>
                                            <SelectItem key="16">16 luồng (Khuyên dùng)</SelectItem>
                                            <SelectItem key="32">32 luồng (Tối đa)</SelectItem>
                                        </Select>
                                    </div>

                                    <div className="flex items-center justify-between gap-4 pt-3 border-t border-default-200/60 dark:border-white/[0.06]">
                                        <div className="flex flex-col gap-0.5">
                                            <span className="font-medium text-small">
                                                Chế độ Chỉ đọc (An toàn)
                                            </span>
                                            <span className="text-xs text-default-500">
                                                Bật nếu chỉ muốn xem/copy về, tránh lỡ tay xóa hoặc
                                                sửa file trên Cloud.
                                            </span>
                                        </div>
                                        <Switch
                                            size="sm"
                                            isSelected={Boolean(groups.vfs.options.read_only)}
                                            onValueChange={(read_only) => {
                                                const nextVfs = { ...groups.vfs.options, read_only }
                                                groups.vfs.setJsonString(
                                                    JSON.stringify(nextVfs, null, 2)
                                                )
                                                if ('read_only' in groups.mount.options) {
                                                    const nextMount = { ...groups.mount.options }
                                                    delete nextMount.read_only
                                                    groups.mount.setJsonString(
                                                        JSON.stringify(nextMount, null, 2)
                                                    )
                                                    clearGroup('mount')
                                                }
                                                clearGroup('vfs')
                                            }}
                                            data-focus-visible="false"
                                            classNames={{ wrapper: 'me-0' }}
                                        />
                                    </div>
                                </Panel>

                                <div className="flex flex-col gap-3">
                                    <button
                                        type="button"
                                        onClick={() => setShowAdvanced((v) => !v)}
                                        className="self-start text-xs font-medium text-default-500 hover:text-foreground transition-colors cursor-pointer"
                                    >
                                        {showAdvanced || Object.values(errors).some(Boolean)
                                            ? '▾ Ẩn chế độ kỹ thuật (JSON & Bộ lọc)'
                                            : '▸ Chế độ kỹ thuật (chỉnh JSON thủ công)'}
                                    </button>
                                    {(showAdvanced || Object.values(errors).some(Boolean)) && (
                                        <OptionsSection
                                            items={optionItems}
                                            defaultExpandedKeys={GROUPS.filter(
                                                (group) => errors[group]
                                            )}
                                        />
                                    )}
                                </div>
                            </>
                        )}
                        <button type="submit" hidden={true} />
                    </form>
                    {picking && (
                        <PathSelector
                            isOpen={picking}
                            onClose={() => setPicking(false)}
                            onSelect={(items) => {
                                setPicking(false)
                                const picked = items[0] && splitSource(items[0].path)
                                if (picked) change(picked, 'remote', 'remotePath')
                            }}
                            initialPaths={form.remote ? [`${form.remote}:${form.remotePath}`] : []}
                            allowedKeys={['REMOTES']}
                            mode="folders"
                            allowMultiple={false}
                        />
                    )}
                </DrawerBody>
                <DrawerFooter className="flex-col items-stretch gap-3 px-6">
                    {refused.form && (
                        <div className="flex w-full max-w-3xl gap-2.5 p-3 mx-auto rounded-xl bg-danger/10 text-small">
                            <ExclamationTriangleIcon className="size-4 mt-px shrink-0 text-danger-600 dark:text-danger-400" />
                            <p className="break-words text-danger-700 dark:text-danger-400">
                                {refused.form}
                            </p>
                        </div>
                    )}
                    <div className="flex justify-end w-full max-w-3xl gap-2 mx-auto">
                        <Button variant="light" onPress={requestClose} data-focus-visible="false">
                            <Trans>Cancel</Trans>
                        </Button>
                        <Button
                            color="primary"
                            className={toneButton(LOOK.tone)}
                            isLoading={save.isPending}
                            onPress={submit}
                            data-focus-visible="false"
                        >
                            {editing ? t`Save changes` : t`Add automount`}
                        </Button>
                    </div>
                </DrawerFooter>
            </DrawerContent>
        </Drawer>
    )
}
