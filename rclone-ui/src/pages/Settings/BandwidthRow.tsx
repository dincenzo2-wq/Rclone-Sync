import { Button, Input } from '@heroui/react'
import { t } from '@lingui/core/macro'
import { Trans } from '@lingui/react/macro'
import { Speedometer as SpeedometerIcon } from '@zappicon/react'
import { startTransition, useEffect, useState } from 'react'
import { formatErrorMessage, refusedFields } from '../../../lib/errors'
import { updateSettings, useSettings } from '../../../lib/settings'
import { toastSuccess } from '../../components/toast'
import { SettingsCard } from './SettingsGroup'

const FIELD = 'transfers.bw_limit'

export default function BandwidthRow() {
    const { settings } = useSettings()
    const saved = settings?.transfers?.bwLimit ?? ''

    const [value, setValue] = useState('')
    const [problem, setProblem] = useState('')
    const [isSaving, setIsSaving] = useState(false)

    useEffect(() => {
        startTransition(() => setValue(saved))
    }, [saved])

    const save = async (limit: string) => {
        setIsSaving(true)
        try {
            await updateSettings({ bwLimit: limit })
            setProblem('')
            const shown = limit.trim()
            setValue(shown)
            toastSuccess(shown ? t`Bandwidth limited to ${shown}` : t`Bandwidth limit removed`)
        } catch (error) {
            setProblem(refusedFields(error)[FIELD] ?? formatErrorMessage(error))
        } finally {
            setIsSaving(false)
        }
    }

    const changed = value.trim() !== saved

    return (
        <SettingsCard
            icon={SpeedometerIcon}
            tone="indigo"
            title={t`Bandwidth limit`}
            description={t`Limit how fast Z-Cloud uploads and downloads across every transfer, mount and serve together. Changes apply immediately.`}
        >
            <div className="flex flex-col gap-3 px-5 py-4 sm:px-6">
                <div className="flex flex-row flex-wrap items-start gap-2">
                    <Input
                        aria-label={t`Bandwidth limit`}
                        placeholder={t`No limit`}
                        value={value}
                        onChange={(e) => {
                            setValue(e.target.value)
                            setProblem('')
                        }}
                        onKeyDown={(e) => {
                            if (e.key === 'Enter' && changed && !isSaving) {
                                save(value)
                            }
                        }}
                        isInvalid={!!problem}
                        errorMessage={problem}
                        className="flex-1 min-w-60"
                        classNames={{ input: 'font-mono text-small' }}
                        data-focus-visible="false"
                        autoCapitalize="off"
                        autoComplete="off"
                        autoCorrect="off"
                        spellCheck="false"
                    />
                    <div className="flex flex-row gap-2">
                        <Button
                            color="primary"
                            className="min-w-28"
                            onPress={() => save(value)}
                            isDisabled={!changed || isSaving}
                            isLoading={isSaving}
                            data-focus-visible="false"
                        >
                            <Trans>Save</Trans>
                        </Button>
                        {saved && (
                            <Button
                                color="danger"
                                variant="flat"
                                onPress={() => save('')}
                                isDisabled={isSaving}
                                data-focus-visible="false"
                            >
                                <Trans>Remove limit</Trans>
                            </Button>
                        )}
                    </div>
                </div>
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11.5px] leading-relaxed text-default-500">
                    <span>{t`Examples:`}</span>
                    <code className="rounded-md bg-default-100 px-1.5 py-0.5 font-mono text-[10.5px] text-foreground dark:bg-white/[0.06]">
                        10M
                    </code>
                    <span>{t`= 10 MiB/s for upload and download`}</span>
                    <span className="text-default-300 dark:text-default-600">·</span>
                    <code className="rounded-md bg-default-100 px-1.5 py-0.5 font-mono text-[10.5px] text-foreground dark:bg-white/[0.06]">
                        10M:2M
                    </code>
                    <span>{t`= upload 10 MiB/s, download 2 MiB/s`}</span>
                </div>
            </div>
        </SettingsCard>
    )
}
