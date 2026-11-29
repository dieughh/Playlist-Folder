import { playlistPath } from './folders'
import type { Playlist } from './folders'

export const WAVE_PLAYER_COVER = '[data-test-id="VIBE_ALBUM_COVER"]'
const AUDIOBOOK_CHAPTER = '[data-test-id="TRACK_AUDIOBOOK"]'
const PODCAST_EPISODE = '[data-test-id="TRACK_PODCAST"]'
export const ENTITY_CARD = `[data-test-id="HORIZONTAL_PLAYLIST_CARD"], [data-test-id="HORIZONTAL_ALBUM_CARD"], [data-test-id="HORIZONTAL_ARTIST_CARD"], [data-test-id="NEW_RELEASE_CARD"], [data-test-id="EDITORIAL_PROMOTIONS_CARD"], [data-test-id="LIKES_BLOCK"], [data-test-id="PIN_ITEM"], [data-test-id="PLAYLIST_ITEM"], [data-test-id="ALBUM_ITEM"], [data-test-id="ARTIST_ITEM"], [data-test-id="SEARCH_TRACK_CARD"], [class*="AlbumCard_root"], [class*="ArtistCard_root"], [class*="CommonTrack_root"], ${AUDIOBOOK_CHAPTER}, ${PODCAST_EPISODE}, ${WAVE_PLAYER_COVER}`
const COVER = '[data-test-id="PLAYLIST_CARD"]'
const CARD_TITLE_LINK =
    'a[data-test-id="ALBUM_TITLE_LINK"][href], a[data-test-id="ARTIST_TITLE"][href], a[data-test-id="TRACK_TITLE"][href], [data-test-id="ENTITY_CARD_ENTITY_META_TITLE"] a[href]'

export function coverForLink(link: HTMLAnchorElement) {
    const card = link.closest(ENTITY_CARD)
    const artwork = card && coverForCard(card)
    if (artwork) return artwork
    if (link.pathname !== '/album/track' || location.pathname !== '/album') return undefined
    const album = new URL(location.href).searchParams.get('albumId')
    if (album !== new URL(link.href).searchParams.get('albumId')) return undefined
    const header = document.querySelector('[data-test-id="ENTITY_HEADER"]')
    return header ? coverForCard(header) : undefined
}

export function coverForCard(card: Element) {
    const image = card?.querySelector<HTMLImageElement>(`${COVER} img`) ?? card?.querySelector<HTMLImageElement>('img')
    if (!image) return undefined
    const source = image.currentSrc || image.src
    try {
        const { hostname, protocol } = new URL(source)
        if (protocol === 'https:' && /^(?:[\w-]+\.)*(?:yandex\.net|yastatic\.net|yastatic-net\.ru)$/.test(hostname)) return source
    } catch {
        return undefined
    }
}

export function playlistLinkFrom(target: Element) {
    const closest = target.closest<HTMLAnchorElement>('a[href]')
    if (closest && playlistPath(closest.href, location.origin)) return closest
    const card = target.closest(ENTITY_CARD)
    const title = card?.querySelector<HTMLAnchorElement>(CARD_TITLE_LINK)
    if (title && playlistPath(title.href, location.origin)) return title
    return [...(card?.querySelectorAll<HTMLAnchorElement>('a[href]') ?? [])].find(link => playlistPath(link.href, location.origin)) ?? null
}

export function playlistTitleForLink(link: HTMLAnchorElement) {
    const pin = link.closest('[data-test-id="PIN_ITEM"]')
    if (pin) return pin.querySelector('[data-test-id="PIN_TITLE"]')?.textContent?.trim()
    const card = link.closest(ENTITY_CARD)
    const titleLink = card?.querySelector<HTMLAnchorElement>(CARD_TITLE_LINK)
    if (titleLink?.href === link.href) return titleLink.textContent?.trim()
    const title = card?.querySelector('[data-test-id="NEW_RELEASE_CARD_TITLE"], [data-test-id="LIKES_HISTORY_TITLE"]')?.textContent?.trim()
    if (title) return title
    if (card?.matches('[data-test-id="EDITORIAL_PROMOTIONS_CARD"]')) {
        const titleLink = [...card.querySelectorAll<HTMLAnchorElement>('a[href]')].find(
            candidate => candidate.href === link.href && candidate.textContent?.trim(),
        )
        if (titleLink) return titleLink.textContent?.trim()
    }
    return link.textContent?.trim() || link.getAttribute('aria-label')?.trim() || link.getAttribute('title')?.trim()
}

export function findNativePlaylists(paths: ReadonlySet<string>, cards: Iterable<Element> = document.querySelectorAll(ENTITY_CARD)) {
    const entries = new Map<string, Playlist>()
    for (const card of cards) {
        const link = playlistLinkFrom(card)
        if (!link) continue
        const path = playlistPath(link.href, location.origin)
        if (!path || !paths.has(path)) continue
        const title = playlistTitleForLink(link)
        const cover = coverForLink(link)
        const existing = entries.get(path)
        if (existing) {
            if (!existing.cover && cover) existing.cover = cover
        } else if (title) {
            const subtitle = entitySubtitle(path, card)
            entries.set(path, { path, title, ...(cover ? { cover } : {}), ...(subtitle ? { subtitle } : {}) })
        }
    }
    return entries
}

export function entitySubtitle(path: string, page?: Element) {
    if (path.startsWith('/artist?')) return 'Исполнитель'
    if (path.startsWith('/album/track?')) {
        if (page?.matches(AUDIOBOOK_CHAPTER)) return 'Глава аудиокниги'
        if (page?.matches(PODCAST_EPISODE) || page?.querySelector('[data-test-id="TRACK_PARENT_PODCAST_TITLE"]')) return 'Выпуск подкаста'
        return 'Трек'
    }
    if (path.startsWith('/audiobook?')) return 'Аудиокнига'
    if (path.startsWith('/podcast?')) return 'Подкаст'
    if (!path.startsWith('/album?')) return

    const type = page?.getAttribute('data-test-id') ?? ''
    const label =
        page?.querySelector('[data-test-id="ENTITY_HEADER"]')?.textContent?.trim() ??
        page?.getAttribute('aria-label')?.trim() ??
        page?.textContent?.trim() ??
        ''
    const artworkLabel = page?.querySelector('img')?.alt ?? ''
    const sectionTitle = page?.closest('section')?.querySelector('h2')?.textContent ?? ''
    if (/AUDIOBOOK/.test(type) || label.startsWith('Аудиокнига') || artworkLabel.startsWith('Аудиокнига') || /аудиокниг/i.test(sectionTitle))
        return 'Аудиокнига'
    if (/PODCAST/.test(type) || label.startsWith('Подкаст') || artworkLabel.startsWith('Подкаст') || /подкаст/i.test(sectionTitle)) return 'Подкаст'
    return 'Альбом'
}

export function pageEntry(): Playlist | null {
    const path = playlistPath(location.href, location.origin)
    const header = document.querySelector('[data-test-id="ENTITY_HEADER"]')
    const title =
        header?.querySelector('[data-test-id="ENTITY_TITLE"]')?.textContent?.trim() ?? document.querySelector('main h1')?.textContent?.trim()
    if (!path || !title) return null
    const page = header?.closest('[data-test-id$="_PAGE"]') ?? undefined
    const subtitle = entitySubtitle(path, page)
    const cover = header ? coverForCard(header) : undefined
    return { path, title, ...(subtitle ? { subtitle } : {}), ...(cover ? { cover } : {}) }
}
