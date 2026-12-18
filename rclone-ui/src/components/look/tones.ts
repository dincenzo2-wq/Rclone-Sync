// Tone names are still used by routes and data to describe meaning, but the interface itself
// stays quiet: one signal accent (Z-Station green) plus semantic colours for real states. The maps
// below are flat and reserved for the few places that genuinely need a chart or a state colour.

export const TONE_NAMES = [
    'blue',
    'indigo',
    'violet',
    'fuchsia',
    'pink',
    'red',
    'orange',
    'lime',
    'green',
    'cyan',
    'sky',
    'graphite',
] as const

export type Tone = (typeof TONE_NAMES)[number]

/** Flat colours for route dots and status marks. Never gradients. */
export const TONE_GRADIENT: Record<Tone, string> = {
    blue: 'bg-primary',
    indigo: 'bg-primary',
    violet: 'bg-primary',
    fuchsia: 'bg-primary',
    pink: 'bg-primary',
    red: 'bg-danger',
    orange: 'bg-warning',
    lime: 'bg-primary',
    green: 'bg-success',
    cyan: 'bg-primary',
    sky: 'bg-primary',
    graphite: 'bg-default-400',
}

export const TONE_TEXT: Record<Tone, string> = {
    blue: 'text-primary',
    indigo: 'text-primary',
    violet: 'text-primary',
    fuchsia: 'text-primary',
    pink: 'text-primary',
    red: 'text-danger',
    orange: 'text-warning',
    lime: 'text-primary',
    green: 'text-success',
    cyan: 'text-primary',
    sky: 'text-primary',
    graphite: 'text-default-500',
}

/** RGB triples for inline rails/dots; the signal entries follow the active theme. */
export const TONE_RGB: Record<Tone, string> = {
    blue: 'var(--z-signal-rgb)',
    indigo: 'var(--z-signal-rgb)',
    violet: 'var(--z-signal-rgb)',
    fuchsia: 'var(--z-signal-rgb)',
    pink: 'var(--z-signal-rgb)',
    red: '229 103 108',
    orange: '214 162 74',
    lime: 'var(--z-signal-rgb)',
    green: 'var(--z-signal-rgb)',
    cyan: 'var(--z-signal-rgb)',
    sky: 'var(--z-signal-rgb)',
    graphite: '133 138 147',
}

/** Retained for callers that still import it; surfaces are flat now, with no gloss. */
export const GLOSS = ''
