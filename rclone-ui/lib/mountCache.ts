import type { GroupDefaults } from './catalog'
import type { Settings } from './settings'

/**
 * The shared cache settings as mount-form defaults for the VFS group. They work like the app's
 * defaults: a mount starts from them and sends an option only when the user picks something else,
 * so a mount that keeps them keeps inheriting the shared settings.
 */
export function mountCacheDefaults(
    cache: Settings['mounts'] | undefined
): GroupDefaults | undefined {
    if (!cache) return undefined
    const vfs: Record<string, string> = {}
    if (cache.cacheMode) vfs.vfs_cache_mode = cache.cacheMode
    if (cache.cacheMaxSize) vfs.vfs_cache_max_size = cache.cacheMaxSize
    if (cache.cacheMaxAge) vfs.vfs_cache_max_age = cache.cacheMaxAge
    return Object.keys(vfs).length > 0 ? { vfs } : undefined
}

export function mountCacheVfs(
    cache: Settings['mounts'] | undefined
): Readonly<Record<string, string>> {
    return (mountCacheDefaults(cache)?.vfs ?? {}) as Readonly<Record<string, string>>
}
