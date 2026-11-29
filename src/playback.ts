import type { AddonApi } from '@pulsesync/addon-sdk'
import { playlistPath } from './folders'
import { ENTITY_CARD, playlistLinkFrom } from './playlist-covers'

const playlistRoutes = new Set(['/playlist', '/playlists', '/users/playlists'])
const albumRoutes = new Set(['/album', '/audiobook', '/podcast'])
const ARTIST_TRACKS_LIMIT = 20
type QueueSnapshot = Awaited<ReturnType<AddonApi['client']['getQueueSnapshot']>>
type PlaybackTrack = { id: string; albumId?: string }

export function canPlayPath(path: string) {
    const route = path.split('?')[0]
    return route === '/artist' || route === '/album/track' || albumRoutes.has(route) || playlistRoutes.has(route)
}

async function playlistId(api: AddonApi, params: URLSearchParams, signal: AbortSignal) {
    const id = params.get('playlistId')
    if (id) return id

    const uuid = params.get('playlistUuid')
    const user = params.get('userId')
    const kind = params.get('kind')
    if (user && kind && /^\d+$/.test(user)) return `${user}:${kind}`
    const endpoint = uuid ? `/playlist/${encodeURIComponent(uuid)}` : user && kind ? `/users/${encodeURIComponent(user)}/playlists/${kind}` : ''
    if (!endpoint) throw new Error('Не удалось определить плейлист')

    const { result } = await api.net.json<{ result?: { uid?: number; owner?: { uid?: number }; kind?: number } }>(
        `https://api.music.yandex.net${endpoint}`,
        { credentials: 'include', signal },
    )
    const owner = result?.owner?.uid ?? result?.uid
    if (!owner || !result?.kind) throw new Error('В ответе отсутствует идентификатор плейлиста')
    return `${owner}:${result.kind}`
}

function nativePlayButton(path: string) {
    const selector = '[data-test-id="PLAY_BUTTON"]:not(:disabled)'
    if (playlistPath(location.href, location.origin) === path) {
        const play = document.querySelector<HTMLButtonElement>(`[data-test-id="ENTITY_HEADER"] ${selector}`)
        if (play) return play
    }
    for (const card of document.querySelectorAll(ENTITY_CARD)) {
        const play = card.querySelector<HTMLButtonElement>(selector)
        const link = play && playlistLinkFrom(card)
        if (link && playlistPath(link.href, location.origin) === path) return play
    }
}

function queuedId(queue: QueueSnapshot, index: number) {
    return String(queue.items[index]?.id).split(':')[0]
}

async function waitForQueue(api: AddonApi, signal: AbortSignal, matches: (queue: QueueSnapshot) => boolean) {
    const waiting = AbortSignal.any([signal, AbortSignal.timeout(7000)])
    for (;;) {
        waiting.throwIfAborted()
        const queue = await api.client.getQueueSnapshot()
        if (matches(queue)) return queue
        await new Promise(resolve => setTimeout(resolve, 100))
    }
}

async function playTracks(api: AddonApi, tracks: PlaybackTrack[], signal: AbortSignal) {
    const [first, ...rest] = tracks
    if (!first) throw new Error('Нет доступных треков')
    signal.throwIfAborted()
    await api.client.playTrackById(first.id, first.albumId ? { albumId: first.albumId } : {})
    if (!rest.length) return

    // The play command can complete before Yandex Music has switched queues.
    const onFirstTrack = (queue: QueueSnapshot) => queue.currentIndex !== null && queuedId(queue, queue.currentIndex) === first.id
    let queue = await waitForQueue(api, signal, onFirstTrack)
    const index = queue.currentIndex ?? 0
    if (tracks.every((track, i) => queuedId(queue, index + i) === track.id)) return
    for (const { id, albumId } of rest.reverse()) {
        signal.throwIfAborted()
        const length = queue.items.length
        await api.client.addTrackToQueueById(id, { ...(albumId ? { albumId } : {}), position: 'next' })
        queue = await waitForQueue(
            api,
            signal,
            next => onFirstTrack(next) && next.items.length > length && queuedId(next, (next.currentIndex ?? 0) + 1) === id,
        )
    }
}

export async function playPath(api: AddonApi, path: string, signal: AbortSignal) {
    signal.throwIfAborted()
    const { pathname, searchParams } = new URL(path, location.origin)
    if (pathname === '/album/track') {
        const trackId = searchParams.get('trackId')
        const albumId = searchParams.get('albumId')
        if (trackId) return api.client.playTrackById(trackId, albumId ? { albumId } : {})
    }
    if (playlistRoutes.has(pathname)) {
        const play = nativePlayButton(path)
        if (play) return play.click()
        const id = await playlistId(api, searchParams, signal)
        signal.throwIfAborted()
        const uuid = searchParams.get('playlistUuid')
        return api.client.playPlaylistById(id, uuid ? { uuid } : {})
    }
    if (pathname === '/artist') {
        const play = nativePlayButton(path)
        if (play) return play.click()
        const id = searchParams.get('artistId')
        if (!id) throw new Error('Не удалось определить исполнителя')
        const result = (await api.resources.read(
            { resource: 'artists', method: 'getArtistTracks' },
            { artistId: id, page: 0, pageSize: ARTIST_TRACKS_LIMIT },
        )) as { tracks?: { id?: string | number; available?: boolean; albums?: { id?: string | number }[] }[] } | undefined
        const tracks =
            result?.tracks?.slice(0, ARTIST_TRACKS_LIMIT).flatMap(track => {
                if (track.available === false || !/^\d+$/.test(String(track.id))) return []
                const albumId = track.albums?.[0]?.id
                return [{ id: String(track.id), ...(albumId == null ? {} : { albumId: String(albumId) }) }]
            }) ?? []
        return playTracks(api, tracks, signal)
    }
    if (albumRoutes.has(pathname)) {
        const play = nativePlayButton(path)
        if (play) return play.click()
        const id = searchParams.get('albumId') ?? searchParams.get('audiobookId') ?? searchParams.get('podcastId')
        if (id) {
            const album = (await api.resources.read({ resource: 'albums', method: 'getAlbumWithTracksIds' }, { albumId: id })) as {
                volumes?: { id?: string | number }[][]
            } | null
            const tracks = album?.volumes?.flat().flatMap(track => (track.id == null ? [] : [{ id: String(track.id), albumId: id }])) ?? []
            return playTracks(api, tracks, signal)
        }
    }
    throw new Error('Источник воспроизведения недоступен')
}
