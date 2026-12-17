import { Button, Kbd } from '@heroui/react'
import { t } from '@lingui/core/macro'
import { Trans } from '@lingui/react/macro'
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion'
import { useEffect, useMemo, useState } from 'react'
import { useSettings } from '../../lib/settings'
import {
    CoreState,
    type CoreStatus,
    core,
    currentWindow,
    launcher,
    platform,
    quit,
} from '../../lib/shell'
import { toneButton } from '../components/look/buttons'
import { StatusDot } from '../components/look/Status'

export default function Startup() {
    const [coreStatus, setCoreStatus] = useState<CoreStatus | null>(null)
    useEffect(() => core.onState(setCoreStatus), [])
    const state =
        coreStatus?.state === CoreState.CoreReady || coreStatus?.state === CoreState.CoreFailed
            ? coreStatus.state
            : CoreState.CoreStarting
    const { settings } = useSettings()
    const launcherShortcut = settings?.general?.launcherShortcut

    const shortcutKeys = useMemo(() => {
        const raw = launcherShortcut || launcher.defaultShortcut()
        return raw
            .split('+')
            .map((part) =>
                part === 'CmdOrCtrl'
                    ? platform() === 'macos'
                        ? '⌘'
                        : 'Ctrl'
                    : part === 'Command'
                      ? '⌘'
                      : part
            )
    }, [launcherShortcut])
    const keys = shortcutKeys.map((key) => (
        <Kbd key={key} className="px-2 py-0.5 font-sans text-base font-semibold">
            {key}
        </Kbd>
    ))
    const reduceMotion = useReducedMotion()

    const isError = state === CoreState.CoreFailed

    // Linux is skipped, because Wayland can report a brief focus loss while the window is being
    // shown.
    useEffect(() => {
        if (state === CoreState.CoreFailed) return
        return currentWindow.onBlur(async () => {
            if (platform() !== 'linux') {
                await currentWindow.hide()
                await currentWindow.close()
            }
        })
    }, [state])

    const fade = reduceMotion
        ? { initial: false as const }
        : {
              initial: { opacity: 0, y: 6 },
              animate: { opacity: 1, y: 0 },
              exit: { opacity: 0, y: -6 },
              transition: { type: 'spring' as const, duration: 0.4, bounce: 0 },
          }

    return (
        <div
            className={`relative flex flex-col h-screen overflow-hidden bg-content1 ${platform() === 'macos' ? 'rounded-2xl' : ''}`}
        >
            <img src="/banner.png" alt="Z-Cloud" className="relative w-full h-auto px-5 pt-5" />

            <div className="relative flex flex-col items-center justify-center flex-1 gap-5 px-10 pb-8 text-center">
                <div className="flex flex-col items-center justify-center gap-2 min-h-16">
                    <AnimatePresence mode="wait">
                        {isError && (
                            <motion.div
                                key="error"
                                {...fade}
                                className="flex flex-col items-center gap-1.5"
                            >
                                <p className="text-xl font-semibold tracking-tight">
                                    <Trans>Could not complete the operation</Trans>
                                </p>
                                <p className="max-w-md text-sm leading-relaxed text-default-500 text-pretty">
                                    {coreStatus?.error || t`Please try again later.`}
                                </p>
                            </motion.div>
                        )}
                        {state === CoreState.CoreReady && (
                            <motion.p
                                key="initialized"
                                {...fade}
                                className="flex flex-wrap items-center justify-center gap-x-2 gap-y-1 text-lg font-medium tracking-tight"
                            >
                                <Trans comment="{keys} is the launcher's keyboard shortcut, shown as key caps.">
                                    Use the{' '}
                                    <span className="inline-flex items-center gap-1">{keys}</span>{' '}
                                    shortcut to open the Launcher!
                                </Trans>
                            </motion.p>
                        )}
                        {state === CoreState.CoreStarting && (
                            <motion.p
                                key="initializing"
                                {...fade}
                                className="text-xl font-medium tracking-tight text-default-600"
                            >
                                <Trans>Getting Z-Cloud ready</Trans>
                            </motion.p>
                        )}
                    </AnimatePresence>
                </div>
                <div className="flex flex-col items-center w-full">
                    <AnimatePresence mode="wait">
                        {state === CoreState.CoreReady && (
                            <motion.div key="start-button" {...fade} className="w-full max-w-sm">
                                <Button
                                    className={`w-full h-11 text-[15px] font-semibold rounded-xl ${toneButton('blue')}`}
                                    color="primary"
                                    size="lg"
                                    onPress={async () => {
                                        await currentWindow.hide()

                                        await launcher.show()

                                        await new Promise((resolve) => setTimeout(resolve, 690))

                                        await currentWindow.close()
                                    }}
                                >
                                    <Trans>Tap to start</Trans>
                                </Button>
                            </motion.div>
                        )}
                        {isError && (
                            <motion.div key="error-button" {...fade} className="w-full max-w-sm">
                                <Button
                                    className="w-full h-11 text-[15px] font-semibold rounded-xl"
                                    variant="flat"
                                    size="lg"
                                    onPress={() => quit()}
                                >
                                    <Trans comment="Button: quits the app.">Quit</Trans>
                                </Button>
                            </motion.div>
                        )}
                        {state === CoreState.CoreStarting && (
                            <motion.p
                                key="initializing"
                                {...fade}
                                className="flex items-center gap-2 text-sm text-default-500"
                            >
                                <StatusDot kind="active" />
                                <Trans>Z-Cloud is initializing…</Trans>
                            </motion.p>
                        )}
                    </AnimatePresence>
                </div>
            </div>
        </div>
    )
}
