import { Button, cn } from '@heroui/react'
import { AngleDownSmall as AngleDownSmallIcon, Page as PageIcon } from '@zappicon/react'
import {
    type ChangeEvent,
    type Dispatch,
    type SetStateAction,
    useMemo,
    useRef,
    useState,
} from 'react'
import { type Option, useBackends, useProviderOptions } from '../../../lib/catalog'
import { reportError } from '../../../lib/errors'
import { formatNumber } from '../../../lib/format'
import { OVERRIDES, OWN_OAUTH_TYPES } from '../../../lib/rclone/overrides'
import { toastSuccess } from '../../components/toast'
import GoogleDriveSetup from './GoogleDriveSetup'
import { parseOAuthClientJson } from './oauthClientJson'
import RemoteField, { type RemoteValues } from './RemoteField'

export function useRemoteForm({ saved }: { saved?: RemoteValues } = {}) {
    const [pending, setPending] = useState<RemoteValues>({})

    const catalog = useBackends()
    const savedType = saved?.type
    const backends = useMemo(
        () =>
            (catalog ?? [])
                .filter((backend) => !backend.hidden || backend.name === savedType)
                .map((backend) => {
                    const override = OVERRIDES[backend.name as keyof typeof OVERRIDES]
                    return {
                        ...backend,
                        description: override?.Description || backend.description,
                    }
                })
                .sort((a, b) => a.name.localeCompare(b.name)),
        [catalog, savedType]
    )

    const effective = useMemo<RemoteValues>(
        () => ({ ...(saved ?? {}), ...pending }),
        [saved, pending]
    )

    const { options, current: fieldsReady } = useProviderOptions(effective.type, effective.provider)
    const fields = useMemo(() => {
        const all = options ?? []
        return {
            normal: all.filter((opt) => !opt.advanced),
            advanced: all.filter((opt) => opt.advanced),
        }
    }, [options])

    const missingCredentials = useMemo(() => {
        const type = effective.type ?? ''
        if (!OWN_OAUTH_TYPES.includes(type)) return []
        const hasId = Boolean((effective.client_id || '').trim())
        const hasSecret = Boolean((effective.client_secret || '').trim())
        if (type === 'drive') {
            // Google Drive works with rclone's built-in default OAuth client when both are blank.
            // Only require the pair when one of the two is filled in.
            if (!hasId && !hasSecret) return []
            return ['client_id', 'client_secret'].filter((f) => !(effective[f] || '').trim())
        }
        return ['client_id', 'client_secret'].filter((f) => !(effective[f] || '').trim())
    }, [effective])

    return { backends, fields, fieldsReady, pending, setPending, effective, missingCredentials }
}

export function shownValues(
    values: RemoteValues,
    fields: { normal: readonly Option[]; advanced: readonly Option[] }
): RemoteValues {
    const shown = new Set([...fields.normal, ...fields.advanced].map((opt) => opt.name))
    return Object.fromEntries(Object.entries(values).filter(([name]) => shown.has(name)))
}

export function valuesAsText(values: RemoteValues): Record<string, string> {
    const out: Record<string, string> = {}
    for (const [k, v] of Object.entries(values)) {
        if (v === undefined || v === null) continue
        out[k] = String(v)
    }
    return out
}

export default function RemoteFields({
    mode = 'create',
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
    mode?: 'create' | 'edit'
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
    const extra = fields.advanced.filter((opt) => !opt.hidden).length
    const supportsOAuthJson = OWN_OAUTH_TYPES.includes(values?.type ?? '')
    const fileInputRef = useRef<HTMLInputElement>(null)

    if (values?.type === 'drive') {
        return (
            <GoogleDriveSetup
                mode={mode}
                editingRemoteName={editingRemoteName}
                fields={fields}
                values={values}
                saved={saved}
                setValues={setValues}
                disabledFields={disabledFields}
                showMore={showMore}
                onToggleMore={onToggleMore}
                onSuggestName={onSuggestName}
            />
        )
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
            toastSuccess(`Đã nhập khóa kết nối từ ${file.name}`)
        } catch (error) {
            await reportError(error, { title: 'Không đọc được file JSON' })
        }
    }

    return (
        <>
            {supportsOAuthJson && (
                <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-divider">
                    <div className="text-xs text-default-500">
                        Có sẵn file OAuth JSON từ Google Cloud?
                    </div>
                    <input
                        ref={fileInputRef}
                        type="file"
                        accept=".json,application/json"
                        className="hidden"
                        onChange={onSelectJson}
                    />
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
                </div>
            )}
            {fields.normal.map((opt) => (
                <RemoteField
                    key={opt.name}
                    option={opt}
                    config={values}
                    saved={saved}
                    setConfig={setValues}
                    isDisabled={disabledFields.includes(opt.name)}
                />
            ))}

            {extra > 0 && (
                <div className="flex flex-col gap-4 pt-1">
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
                        <span>Tùy chọn nâng cao</span>
                        <span className="px-1.5 rounded-full text-tiny tabular-nums bg-default-100 text-default-500">
                            {formatNumber(extra)}
                        </span>
                    </button>

                    {showMore &&
                        fields.advanced.map((opt) => (
                            <RemoteField
                                key={opt.name}
                                option={opt}
                                config={values}
                                saved={saved}
                                setConfig={setValues}
                            />
                        ))}
                </div>
            )}
        </>
    )
}
