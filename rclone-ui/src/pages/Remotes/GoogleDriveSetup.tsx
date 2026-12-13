import { Button, cn, Input, Select, SelectItem, Spinner } from '@heroui/react'
import { useQuery } from '@tanstack/react-query'
import {
    AngleDownSmall as AngleDownSmallIcon,
    ArrowsRotate as ArrowsRotateIcon,
    ArrowUpRightSquare as ArrowUpRightSquareIcon,
    CheckCircle as CheckCircleIcon,
    HardDrive as HardDriveIcon,
    KeySimpleSquare as KeySimpleSquareIcon,
    LinkSimple as LinkSimpleIcon,
    Page as PageIcon,
    Share as ShareIcon,
    Users as UsersIcon,
} from '@zappicon/react'
import {
    type ChangeEvent,
    type ComponentType,
    type Dispatch,
    type SetStateAction,
    useMemo,
    useRef,
    useState,
} from 'react'
import type { Option } from '../../../lib/catalog'
import { formatErrorMessage, reportError } from '../../../lib/errors'
import { formatNumber } from '../../../lib/format'
import { getRemoteConfig, listTeamDrives, useRemotes } from '../../../lib/remotes'
import { openUrl } from '../../../lib/shell'
import { toastSuccess } from '../../components/toast'
import {
    applyDriveMode,
    DRIVE_MANAGED_FIELDS,
    DRIVE_SCOPES,
    type DriveMode,
    detectDriveMode,
    extractDriveId,
    suggestDriveRemoteName,
} from './driveConfig'
import { parseOAuthClientJson } from './oauthClientJson'
import RemoteField, { type RemoteValues } from './RemoteField'

interface ModeCard {
    id: DriveMode
    title: string
    description: string
    icon: ComponentType<{ className?: string }>
}

const DRIVE_MODES: readonly ModeCard[] = [
    {
        id: 'my_drive',
        title: 'Ổ đĩa của tôi',
        description: 'Toàn bộ file & thư mục cá nhân trên Google Drive',
        icon: HardDriveIcon,
    },
    {
        id: 'shared_with_me',
        title: 'Được chia sẻ với tôi',
        description: 'Tất cả file & thư mục người khác chia sẻ (Share)',
        icon: ShareIcon,
    },
    {
        id: 'team_drive',
        title: 'Team Drive',
        description: 'Kết nối trực tiếp vào Bộ nhớ dùng chung (Shared Drive)',
        icon: UsersIcon,
    },
    {
        id: 'shared_folder',
        title: 'Thư mục cụ thể',
        description: 'Dán link hoặc ID của 1 thư mục Drive bất kỳ',
        icon: LinkSimpleIcon,
    },
]

const STAY_OPEN = { shouldCloseOnScroll: false }

export default function GoogleDriveSetup({
    mode,
    editingRemoteName,
    fields,
    values,
    saved,
    setValues,
    disabledFields = [],
    showMore,
    onToggleMore,
    onSuggestName,
}: {
    mode: 'create' | 'edit'
    editingRemoteName?: string
    fields: { normal: Option[]; advanced: Option[] }
    values: RemoteValues
    saved?: RemoteValues
    setValues: Dispatch<SetStateAction<RemoteValues>>
    disabledFields?: readonly string[]
    showMore: boolean
    onToggleMore: () => void
    onSuggestName?: (suggestedName: string) => void
}) {
    const [selectedMode, setSelectedMode] = useState<DriveMode>(() => detectDriveMode(values))
    const [reusedRemote, setReusedRemote] = useState<string>('')
    const [reusedHasToken, setReusedHasToken] = useState(false)
    const [loadingSource, setLoadingSource] = useState(false)
    const [extractedHint, setExtractedHint] = useState<string | null>(null)

    const hasClientId = Boolean(String(values.client_id ?? '').trim())
    const hasClientSecret = Boolean(String(values.client_secret ?? '').trim())
    const hasCredentials = hasClientId && hasClientSecret
    const hasPartialCredentials = hasClientId !== hasClientSecret
    const [showCredentials, setShowCredentials] = useState(hasPartialCredentials)
    const fileInputRef = useRef<HTMLInputElement>(null)

    const { remotes } = useRemotes()
    const existingDriveRemotes = useMemo(
        () => remotes.filter((r) => r.type === 'drive'),
        [remotes]
    )

    const teamDriveSource = mode === 'edit' ? editingRemoteName : reusedRemote || undefined

    const teamDrivesQuery = useQuery({
        queryKey: ['remotes', 'teamDrives', teamDriveSource],
        queryFn: () => listTeamDrives(teamDriveSource!),
        enabled: selectedMode === 'team_drive' && !!teamDriveSource,
        staleTime: 60_000,
        retry: false,
    })

    const extraFields = useMemo(
        () =>
            [...fields.normal, ...fields.advanced].filter(
                (opt) => !opt.hidden && !DRIVE_MANAGED_FIELDS.has(opt.name)
            ),
        [fields]
    )

    const handleModeSelect = (nextMode: DriveMode) => {
        setSelectedMode(nextMode)
        setExtractedHint(null)
        setValues((prev) => applyDriveMode(prev, nextMode))
        if (mode === 'create' && reusedRemote && onSuggestName) {
            const suggested = suggestDriveRemoteName(reusedRemote, nextMode)
            if (suggested) onSuggestName(suggested)
        }
    }

    const handleReuseRemoteChange = async (sourceName: string) => {
        setReusedRemote(sourceName)
        if (!sourceName) {
            setReusedHasToken(false)
            setValues((prev) => {
                const next = { ...prev }
                delete next.token
                return next
            })
            return
        }
        setLoadingSource(true)
        try {
            const sourceCfg = await getRemoteConfig(sourceName)
            const hasTok = Boolean((sourceCfg.token || '').trim())
            setReusedHasToken(hasTok)
            setValues((prev) => ({
                ...prev,
                ...(sourceCfg.client_id ? { client_id: sourceCfg.client_id } : {}),
                ...(sourceCfg.client_secret ? { client_secret: sourceCfg.client_secret } : {}),
                scope: sourceCfg.scope || prev.scope || 'drive',
                ...(hasTok ? { token: sourceCfg.token } : {}),
            }))
            if (sourceCfg.client_id && sourceCfg.client_secret) {
                setShowCredentials(false)
            }
            if (onSuggestName) {
                const suggested = suggestDriveRemoteName(sourceName, selectedMode)
                if (suggested) onSuggestName(suggested)
            }
            toastSuccess(`Đã lấy cấu hình từ tài khoản "${sourceName}"`)
        } catch (error) {
            await reportError(error, { title: 'Không thể đọc tài khoản nguồn' })
        } finally {
            setLoadingSource(false)
        }
    }

    const handleTeamDriveInput = (raw: string) => {
        const parsed = extractDriveId(raw)
        setExtractedHint(parsed.extractedFromUrl ? parsed.id : null)
        setValues((prev) => applyDriveMode(prev, 'team_drive', { teamDriveId: parsed.id }))
    }

    const handleFolderInput = (raw: string) => {
        const parsed = extractDriveId(raw)
        setExtractedHint(parsed.extractedFromUrl ? parsed.id : null)
        setValues((prev) => applyDriveMode(prev, 'shared_folder', { folderId: parsed.id }))
    }

    const onSelectJson = async (e: ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0]
        e.target.value = ''
        if (!file) return
        try {
            const creds = parseOAuthClientJson(await file.text())
            setValues((prev) => ({
                ...prev,
                client_id: creds.clientId,
                ...(creds.clientSecret ? { client_secret: creds.clientSecret } : {}),
            }))
            if (creds.clientId && creds.clientSecret) {
                setShowCredentials(false)
            }
            toastSuccess(`Đã nhập khóa kết nối từ ${file.name}`)
        } catch (error) {
            await reportError(error, { title: 'Không đọc được file JSON' })
        }
    }

    const currentScope = String(values.scope || 'drive')
    const currentTeamDriveId = String(values.team_drive ?? '')
    const currentFolderId = String(values.root_folder_id ?? '')
    const teamDrives = teamDrivesQuery.data ?? []
    const selectedTeamDriveKey = teamDrives.some((d) => d.id === currentTeamDriveId)
        ? [currentTeamDriveId]
        : []

    return (
        <div className="flex flex-col gap-5">
            {mode === 'create' && existingDriveRemotes.length > 0 && (
                <div className="flex flex-col gap-2.5 p-3.5 rounded-xl bg-primary/5 border border-primary/20">
                    <div className="flex flex-col gap-0.5">
                        <span className="text-small font-medium text-foreground">
                            Tạo nhanh từ tài khoản Google Drive có sẵn
                        </span>
                        <span className="text-tiny text-default-500">
                            Tự động dùng lại khóa kết nối, đăng nhập và tải danh sách Team Drive —
                            rất tiện khi tạo thêm remote Share hoặc Team Drive.
                        </span>
                    </div>
                    <Select
                        aria-label="Chọn tài khoản Google Drive có sẵn"
                        size="sm"
                        placeholder="Đăng nhập tài khoản Google mới"
                        selectedKeys={reusedRemote ? [reusedRemote] : []}
                        isDisabled={loadingSource}
                        popoverProps={STAY_OPEN}
                        onSelectionChange={(keys) => {
                            const key = Array.from(keys)[0]
                            handleReuseRemoteChange(key ? String(key) : '')
                        }}
                    >
                        {existingDriveRemotes.map((r) => (
                            <SelectItem key={r.name} textValue={r.name}>
                                {r.name}
                            </SelectItem>
                        ))}
                    </Select>
                    {reusedRemote && (
                        <div className="flex items-center gap-1.5 text-tiny text-success">
                            <CheckCircleIcon className="size-3.5 shrink-0" />
                            <span>
                                {reusedHasToken
                                    ? `Đã sao chép khóa & đăng nhập từ "${reusedRemote}" — tạo xong dùng ngay.`
                                    : `Đã sao chép khóa từ "${reusedRemote}".`}
                            </span>
                        </div>
                    )}
                </div>
            )}

            {/* Step 1: Choose what this Google Drive remote connects to */}
            <div className="flex flex-col gap-2.5">
                <div className="flex flex-col gap-0.5">
                    <span className="text-small font-medium text-foreground">
                        Chọn dữ liệu muốn kết nối
                    </span>
                    <span className="text-tiny text-default-500">
                        Chọn 1 trong 4 chế độ phổ biến bên dưới — hệ thống tự điền đúng cấu hình
                        Rclone cho bạn.
                    </span>
                </div>

                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    {DRIVE_MODES.map((item) => {
                        const Icon = item.icon
                        const active = selectedMode === item.id
                        return (
                            <button
                                key={item.id}
                                type="button"
                                onClick={() => handleModeSelect(item.id)}
                                aria-pressed={active}
                                className={cn(
                                    'flex items-start gap-3 p-3.5 rounded-xl border text-left outline-none transition-all duration-150',
                                    'focus-visible:ring-2 focus-visible:ring-primary',
                                    active
                                        ? 'border-primary bg-primary/10 shadow-xs'
                                        : 'border-default-200/80 bg-default-50/50 hover:border-default-300 hover:bg-default-100/70'
                                )}
                            >
                                <div
                                    className={cn(
                                        'flex items-center justify-center size-9 rounded-lg shrink-0 mt-0.5',
                                        active
                                            ? 'bg-primary text-primary-foreground'
                                            : 'bg-default-100 text-default-600'
                                    )}
                                >
                                    <Icon className="size-4.5" />
                                </div>
                                <div className="flex flex-col gap-0.5 min-w-0">
                                    <span className="text-small font-medium text-foreground leading-snug">
                                        {item.title}
                                    </span>
                                    <span className="text-tiny text-default-500 leading-snug">
                                        {item.description}
                                    </span>
                                </div>
                            </button>
                        )
                    })}
                </div>

                {/* Contextual detail panel for the chosen mode */}
                {selectedMode === 'my_drive' && (
                    <p className="text-tiny text-default-500 px-1">
                        Mặc định hiển thị toàn bộ thư mục & tệp trong <strong>Ổ đĩa của tôi</strong>{' '}
                        (My Drive).
                    </p>
                )}

                {selectedMode === 'shared_with_me' && (
                    <div className="flex items-start gap-2 p-3 rounded-xl bg-default-100/70 border border-default-200/70 text-tiny text-default-600">
                        <ShareIcon className="size-4 shrink-0 mt-0.5 text-primary" />
                        <span>
                            Tài khoản này sẽ kết nối vào mục{' '}
                            <strong>Được chia sẻ với tôi (Shared with me)</strong> — hiển thị tất cả
                            thư mục và file mà người khác chia sẻ với Google Drive của bạn.
                        </span>
                    </div>
                )}

                {selectedMode === 'team_drive' && (
                    <div className="flex flex-col gap-3 p-3.5 rounded-xl bg-default-100/60 border border-default-200/70">
                        {teamDriveSource && (
                            <div className="flex flex-col gap-2">
                                <div className="flex items-center justify-between gap-2">
                                    <span className="text-tiny font-medium text-default-700">
                                        Chọn nhanh từ danh sách Team Drive của &ldquo;
                                        {teamDriveSource}&rdquo;
                                    </span>
                                    <Button
                                        size="sm"
                                        variant="light"
                                        isLoading={teamDrivesQuery.isFetching}
                                        startContent={
                                            !teamDrivesQuery.isFetching && (
                                                <ArrowsRotateIcon className="size-3.5" />
                                            )
                                        }
                                        onPress={() => teamDrivesQuery.refetch()}
                                        data-focus-visible="false"
                                    >
                                        Tải lại
                                    </Button>
                                </div>

                                {teamDrivesQuery.isLoading ? (
                                    <div className="flex items-center gap-2 py-2 text-tiny text-default-500">
                                        <Spinner size="sm" />
                                        <span>Đang tải danh sách Team Drive...</span>
                                    </div>
                                ) : teamDrivesQuery.isError ? (
                                    <p className="text-tiny text-warning">
                                        Không tải được danh sách tự động (
                                        {formatErrorMessage(teamDrivesQuery.error)}). Bạn vẫn có thể
                                        dán link hoặc ID Team Drive bên dưới.
                                    </p>
                                ) : teamDrives.length > 0 ? (
                                    <Select
                                        aria-label="Chọn Team Drive"
                                        placeholder="Chọn một Team Drive..."
                                        selectedKeys={selectedTeamDriveKey}
                                        popoverProps={STAY_OPEN}
                                        onSelectionChange={(keys) => {
                                            const id = Array.from(keys)[0]
                                            if (!id) return
                                            const chosenId = String(id)
                                            const found = teamDrives.find((d) => d.id === chosenId)
                                            setExtractedHint(null)
                                            setValues((prev) =>
                                                applyDriveMode(prev, 'team_drive', {
                                                    teamDriveId: chosenId,
                                                })
                                            )
                                            if (mode === 'create' && found && onSuggestName) {
                                                const suggested = suggestDriveRemoteName(
                                                    reusedRemote,
                                                    'team_drive',
                                                    found.name
                                                )
                                                if (suggested) onSuggestName(suggested)
                                            }
                                        }}
                                    >
                                        {teamDrives.map((drive) => (
                                            <SelectItem
                                                key={drive.id}
                                                textValue={drive.name}
                                                description={drive.id}
                                            >
                                                {drive.name}
                                            </SelectItem>
                                        ))}
                                    </Select>
                                ) : (
                                    <p className="text-tiny text-default-500">
                                        Không tìm thấy Team Drive nào trong tài khoản này. Bạn có
                                        thể dán link hoặc ID Team Drive bên dưới.
                                    </p>
                                )}
                            </div>
                        )}

                        <Input
                            id="drive-team-drive-id"
                            label={
                                teamDriveSource
                                    ? 'Hoặc dán link / ID Team Drive'
                                    : 'Link hoặc ID Team Drive'
                            }
                            labelPlacement="outside"
                            placeholder="https://drive.google.com/drive/folders/0A... hoặc 0ABcDeFg..."
                            value={currentTeamDriveId}
                            onValueChange={handleTeamDriveInput}
                            description={
                                extractedHint
                                    ? `Đã tự tách ID từ đường dẫn: ${extractedHint}`
                                    : 'Mở Team Drive trên trình duyệt, copy đường dẫn rồi dán thẳng vào ô này.'
                            }
                            classNames={extractedHint ? { description: 'text-success' } : undefined}
                            autoComplete="off"
                            autoCapitalize="off"
                            autoCorrect="off"
                            spellCheck="false"
                        />
                    </div>
                )}

                {selectedMode === 'shared_folder' && (
                    <div className="flex flex-col gap-2 p-3.5 rounded-xl bg-default-100/60 border border-default-200/70">
                        <Input
                            id="drive-root-folder-id"
                            label="Link hoặc ID thư mục Google Drive"
                            labelPlacement="outside"
                            placeholder="https://drive.google.com/drive/folders/1AbC..."
                            value={currentFolderId}
                            onValueChange={handleFolderInput}
                            description={
                                extractedHint
                                    ? `Đã tự tách ID thư mục: ${extractedHint}`
                                    : 'Mở thư mục bất kỳ trên Google Drive (của bạn hoặc được chia sẻ), copy đường dẫn trên trình duyệt rồi dán vào đây.'
                            }
                            classNames={extractedHint ? { description: 'text-success' } : undefined}
                            autoComplete="off"
                            autoCapitalize="off"
                            autoCorrect="off"
                            spellCheck="false"
                        />
                    </div>
                )}
            </div>

            {/* Step 2: Scope */}
            <Select
                id="field-scope"
                name="scope"
                label="Quyền truy cập"
                labelPlacement="outside-top"
                popoverProps={STAY_OPEN}
                disallowEmptySelection={true}
                selectedKeys={[currentScope]}
                onSelectionChange={(keys) => {
                    const value = Array.from(keys)[0]
                    if (value !== undefined) {
                        setValues((prev) => ({ ...prev, scope: String(value) }))
                    }
                }}
            >
                {DRIVE_SCOPES.map((item) => (
                    <SelectItem key={item.value} textValue={item.label} description={item.hint}>
                        {item.label}
                    </SelectItem>
                ))}
            </Select>

            {/* Step 3: Google OAuth Client credentials (optional) */}
            <div className="flex flex-col gap-3 pt-2 border-t border-divider">
                <input
                    ref={fileInputRef}
                    type="file"
                    accept=".json,application/json"
                    className="hidden"
                    onChange={onSelectJson}
                />

                <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                        {hasCredentials ? (
                            <CheckCircleIcon className="size-4 text-success shrink-0" />
                        ) : (
                            <KeySimpleSquareIcon
                                className={cn(
                                    'size-4 shrink-0',
                                    hasPartialCredentials ? 'text-warning' : 'text-default-400'
                                )}
                            />
                        )}
                        <div className="flex flex-col">
                            <span className="text-small font-medium text-foreground">
                                {hasCredentials
                                    ? 'Đã cấu hình khóa Google riêng (Client ID & Secret)'
                                    : 'Khóa kết nối Google riêng — Tùy chọn'}
                            </span>
                            <span className="text-tiny text-default-500">
                                {hasPartialCredentials
                                    ? 'Vui lòng điền đủ cả Client ID và Client Secret, hoặc để trống cả hai.'
                                    : hasCredentials
                                      ? 'Đang dùng Client ID riêng để đồng bộ nhanh và ổn định hơn.'
                                      : 'Không bắt buộc — để trống sẽ dùng mặc định của Rclone.'}
                            </span>
                        </div>
                    </div>

                    <div className="flex items-center gap-1.5">
                        <Button
                            size="sm"
                            variant="flat"
                            color="primary"
                            startContent={<PageIcon className="size-3.5" />}
                            onPress={() => fileInputRef.current?.click()}
                            data-focus-visible="false"
                        >
                            Nhập file JSON
                        </Button>
                        <Button
                            size="sm"
                            variant="light"
                            onPress={() => setShowCredentials((prev) => !prev)}
                            data-focus-visible="false"
                        >
                            {showCredentials
                                ? 'Ẩn bớt'
                                : hasCredentials
                                  ? 'Thay đổi'
                                  : 'Tự nhập'}
                        </Button>
                    </div>
                </div>

                {(showCredentials || hasPartialCredentials) && (
                    <div className="flex flex-col gap-3.5 pt-1">
                        <Input
                            id="field-client_id"
                            name="client_id"
                            label="Client ID (không bắt buộc)"
                            labelPlacement="outside"
                            placeholder="Để trống để dùng mặc định, hoặc dán xxxx.apps.googleusercontent.com"
                            value={String(values.client_id ?? '')}
                            onValueChange={(value) =>
                                setValues((prev) => ({ ...prev, client_id: value }))
                            }
                            classNames={{ inputWrapper: 'pr-0' }}
                            endContent={
                                <Button
                                    size="sm"
                                    className="h-full gap-1 rounded-l-none"
                                    color="warning"
                                    endContent={
                                        <ArrowUpRightSquareIcon className="mb-0.5 size-4 shrink-0" />
                                    }
                                    onPress={() =>
                                        openUrl(
                                            'https://rclone.org/drive/#making-your-own-client-id'
                                        )
                                    }
                                >
                                    Hướng dẫn
                                </Button>
                            }
                            autoComplete="off"
                            autoCapitalize="off"
                            autoCorrect="off"
                            spellCheck="false"
                        />

                        <Input
                            id="field-client_secret"
                            name="client_secret"
                            label="Client Secret (không bắt buộc)"
                            labelPlacement="outside"
                            placeholder="Để trống để dùng mặc định, hoặc dán GOCSPX-..."
                            value={String(values.client_secret ?? '')}
                            onValueChange={(value) =>
                                setValues((prev) => ({ ...prev, client_secret: value }))
                            }
                            classNames={{ inputWrapper: 'pr-0' }}
                            endContent={
                                <Button
                                    size="sm"
                                    className="h-full gap-1 rounded-l-none"
                                    color="warning"
                                    endContent={
                                        <ArrowUpRightSquareIcon className="mb-0.5 size-4 shrink-0" />
                                    }
                                    onPress={() =>
                                        openUrl(
                                            'https://rclone.org/drive/#making-your-own-client-id'
                                        )
                                    }
                                >
                                    Hướng dẫn
                                </Button>
                            }
                            autoComplete="off"
                            autoCapitalize="off"
                            autoCorrect="off"
                            spellCheck="false"
                        />
                    </div>
                )}
            </div>

            {/* Step 4: Advanced Rclone options (collapsed by default) */}
            {extraFields.length > 0 && (
                <div className="flex flex-col gap-4 pt-1 border-t border-divider">
                    <button
                        type="button"
                        onClick={onToggleMore}
                        aria-expanded={showMore}
                        className="flex items-center self-start gap-2 -mx-2 px-2 py-1.5 rounded-lg text-small font-medium text-default-600 outline-none transition-colors duration-150 hover:bg-default-100 hover:text-foreground focus-visible:ring-2 focus-visible:ring-primary"
                    >
                        <AngleDownSmallIcon
                            className={cn(
                                'size-4 transition-transform duration-150 motion-reduce:transition-none',
                                !showMore && '-rotate-90'
                            )}
                        />
                        <span>Tùy chọn nâng cao (dành cho chuyên gia)</span>
                        <span className="px-1.5 rounded-full text-tiny tabular-nums bg-default-100 text-default-500">
                            {formatNumber(extraFields.length)}
                        </span>
                    </button>

                    {showMore &&
                        extraFields.map((opt) => (
                            <RemoteField
                                key={opt.name}
                                option={opt}
                                config={values}
                                saved={saved}
                                setConfig={setValues}
                                isDisabled={disabledFields.includes(opt.name)}
                            />
                        ))}
                </div>
            )}
        </div>
    )
}
