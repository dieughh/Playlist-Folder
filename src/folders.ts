import type { AddonApi, PlaylistMenuContext } from '@pulsesync/addon-sdk'

export type Playlist = {
    path: string
    title: string
    cover?: string
    subtitle?: string
    wave?: { subtitle: string; color?: string; seeds?: string[]; source?: 'room' | 'wheel' | 'discovery' }
}
export type FolderDetails = { name: string; cover?: string }
export type Folder = FolderDetails & { id: string; playlists: Playlist[]; expanded?: boolean }

const PLAYLIST_ROUTES = new Set(['/playlist', '/playlists', '/users/playlists'])
const ENTITY_ROUTES: Record<string, string> = { artist: 'artistId', album: 'albumId', audiobook: 'audiobookId', podcast: 'podcastId' }

export function playlistPath(value: string, origin: string): string | null {
    try {
        const url = new URL(value, origin)
        const app = new URL(origin)
        const sameSite = url.protocol === app.protocol && url.host === app.host
        const musicSite = /^https:\/\/music\.yandex\.(?:ru|com|kz|by|uz|az|am|kg|md|tj|tm|ge)$/.test(url.origin)
        if (!sameSite && !musicSite) return null

        const uuid = url.searchParams.get('playlistUuid') ?? url.pathname.match(/^\/playlists\/([^/]+)\/?$/)?.[1]
        if (uuid && /^[\w.-]+$/.test(uuid) && (PLAYLIST_ROUTES.has(url.pathname) || /^\/playlists\/[^/]+\/?$/.test(url.pathname))) {
            return `/playlists?playlistUuid=${encodeURIComponent(uuid)}`
        }

        const userPath = url.pathname.match(/^\/users\/([^/]+)\/playlists\/(\d+)\/?$/)
        const userId = decodeURIComponent(userPath?.[1] ?? url.searchParams.get('userId') ?? '')
        const kind = userPath?.[2] ?? url.searchParams.get('kind')
        if ((userPath || PLAYLIST_ROUTES.has(url.pathname)) && userId && /^[\w.@-]+$/.test(userId) && kind && /^\d+$/.test(kind)) {
            return `/users/playlists?userId=${encodeURIComponent(userId)}&kind=${kind}`
        }

        if (url.pathname === '/playlist') {
            const id = url.searchParams.get('playlistId')
            if (id && /^[\w:-]+$/.test(id)) return `/playlist?playlistId=${encodeURIComponent(id)}`
        }
        const track = url.pathname.match(/^\/album\/(\d+)\/track\/(\d+)\/?$/)
        if (track || url.pathname === '/album/track' || url.pathname === '/track') {
            const albumId = track?.[1] ?? url.searchParams.get('albumId')
            const trackId = track?.[2] ?? url.searchParams.get('trackId')
            if (trackId && /^\d+$/.test(trackId) && (!albumId || /^\d+$/.test(albumId))) {
                return `/album/track?${albumId ? `albumId=${albumId}&` : ''}trackId=${trackId}`
            }
        }
        const entity = url.pathname.match(/^\/(artist|album|audiobook|podcast)(?:\/(\d+))?\/?$/)
        if (entity) {
            const key = ENTITY_ROUTES[entity[1]]
            const id = entity[2] ?? url.searchParams.get(key)
            if (id && /^\d+$/.test(id)) return `/${entity[1]}?${key}=${id}`
        }
    } catch {
        return null
    }
    return null
}

export function playlistFromMenu(playlist: PlaylistMenuContext, origin: string): Playlist | null {
    const path =
        (playlist.url && playlistPath(playlist.url, origin)) ||
        (playlist.uuid && playlistPath(`/playlists?playlistUuid=${encodeURIComponent(playlist.uuid)}`, origin))
    return path ? { path, title: playlist.title?.trim() || 'Плейлист' } : null
}

export function movePlaylist(
    folders: Folder[],
    playlist: Playlist,
    destination: string,
    { before, expand }: { before?: string; expand?: boolean } = {},
): Folder[] {
    const target = folders.find(folder => folder.id === destination)
    if (!target || before === playlist.path) return folders
    const existing = folders.flatMap(folder => folder.playlists).find(item => item.path === playlist.path)
    const entry = !playlist.cover && existing?.cover ? { ...playlist, cover: existing.cover } : playlist
    return folders.map(folder => {
        const playlists = folder.playlists.filter(item => item.path !== playlist.path)
        if (folder !== target) return playlists.length === folder.playlists.length ? folder : { ...folder, playlists }
        const index = before ? playlists.findIndex(item => item.path === before) : -1
        playlists.splice(index < 0 ? playlists.length : index, 0, entry)
        return { ...folder, playlists, ...(expand ? { expanded: true } : {}) }
    })
}

export function moveFolderTo(folders: Folder[], id: string, target: string): Folder[] {
    const sourceIndex = folders.findIndex(folder => folder.id === id)
    const targetIndex = folders.findIndex(folder => folder.id === target)
    if (sourceIndex < 0 || targetIndex < 0 || sourceIndex === targetIndex) return folders
    const reordered = [...folders]
    const [folder] = reordered.splice(sourceIndex, 1)
    reordered.splice(targetIndex, 0, folder)
    return reordered
}

export function createFolderStore(api: AddonApi) {
    const listeners = new Set<() => void>()
    let folders: Folder[] = []
    let storageKey = ''
    let loading: Promise<void> | undefined
    let writes = Promise.resolve()

    function load() {
        loading ??= (async () => {
            const login = await api.user.getLogin()
            const key = `folders-v1:${login ?? 'local'}`
            const saved = await api.storage.get<Folder[]>(key)
            api.signal.throwIfAborted()
            folders = saved ?? []
            storageKey = key
            listeners.forEach(listener => listener())
        })().catch(error => {
            loading = undefined
            throw error
        })
        return loading
    }

    function update(edit: (current: Folder[]) => Folder[]) {
        const write = writes.then(async () => {
            await load()
            api.signal.throwIfAborted()
            const next = edit(folders)
            if (next === folders) return
            await api.storage.set(storageKey, next)
            folders = next
            listeners.forEach(listener => listener())
        })
        writes = write.catch(() => undefined)
        return write
    }

    return {
        load,
        update,
        getSnapshot: () => folders,
        subscribe(listener: () => void) {
            listeners.add(listener)
            return () => {
                listeners.delete(listener)
            }
        },
    }
}
