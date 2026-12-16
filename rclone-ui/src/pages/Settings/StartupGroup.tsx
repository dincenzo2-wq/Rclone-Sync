import { t } from '@lingui/core/macro'
import { PowerOff as PowerOffIcon } from '@zappicon/react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { formatErrorMessage } from '../../../lib/errors'
import { shellKeys } from '../../../lib/live'
import { saveSettings, useSettings } from '../../../lib/settings'
import { autostart, message, platform } from '../../../lib/shell'
import { SettingsCard, SwitchRow } from './SettingsGroup'

export default function StartupGroup() {
    const { settings } = useSettings()

    return (
        <SettingsCard
            icon={PowerOffIcon}
            tone="green"
            title={t`Startup behavior`}
            description={t`Decide what Z-Cloud does when you log in or open the app.`}
        >
            <StartOnBootRow />

            <SwitchRow
                title={t`Show the welcome screen`}
                description={t`Show the welcome window with the launcher shortcut each time Z-Cloud starts.`}
                isSelected={!settings?.general?.hideStartup}
                onValueChange={(value) => saveSettings({ hideStartup: !value })}
            />

            {platform() !== 'linux' && (
                <SwitchRow
                    title={t`Resume where you left off`}
                    description={t`Mounts, serves and transfers that were running when you logged out or restarted start again when Z-Cloud opens.`}
                    isSelected={!!settings?.general?.resumeAfterLogout}
                    onValueChange={(value) => saveSettings({ resumeAfterLogout: value })}
                />
            )}
        </SettingsCard>
    )
}

function StartOnBootRow() {
    const queryClient = useQueryClient()
    const enabledQuery = useQuery({ queryKey: shellKeys.autostart, queryFn: () => autostart.get() })

    return (
        <SwitchRow
            title={t`Start at login`}
            description={t`Open Z-Cloud automatically when you log in to this computer.`}
            isSelected={!!enabledQuery.data}
            onValueChange={async (value) => {
                try {
                    await autostart.set(value)
                } catch (error) {
                    const reason = formatErrorMessage(error)
                    await message(
                        t`Z-Cloud couldn't change whether it starts at login. ${reason}`,
                        {
                            title: t`Start at login`,
                            kind: 'error',
                        }
                    )
                    await queryClient.invalidateQueries({ queryKey: shellKeys.autostart })
                }
            }}
        />
    )
}
