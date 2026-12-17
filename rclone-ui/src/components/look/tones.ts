// Tone names are still used by routes and data to describe meaning, but the interface itself
// stays quiet: one signal accent (Z-Cloud blue) plus semantic colours for real states. The maps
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

/** Flat, low-chroma colours for charts and status marks. Never gradients. */
export const TONE_GRADIENT: Record<Tone, string> = {
    blue: 'bg-sky-500',
    indigo: 'bg-sky-600',
    violet: 'bg-slate-400',
    fuchsia: 'bg-slate-500',
    pink: 'bg-slate-300',
    red: 'bg-red-500',
    orange: 'bg-amber-500',
    lime: 'bg-slate-500',
    green: 'bg-emerald-500',
    cyan: 'bg-cyan-500',
    sky: 'bg-sky-400',
    graphite: 'bg-zinc-500',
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

export const TONE_RGB: Record<Tone, string> = {
    blue: '14 165 233',
    indigo: '99 102 241',
    violet: '139 92 246',
    fuchsia: '217 70 239',
    pink: '236 72 153',
    red: '239 68 68',
    orange: '249 115 22',
    lime: '132 204 22',
    green: '16 185 129',
    cyan: '6 182 212',
    sky: '14 165 233',
    graphite: '113 113 122',
}

/** Retained for callers that still import it; surfaces are flat now, with no gloss. */
export const GLOSS = ''
