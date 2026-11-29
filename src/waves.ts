import type { AddonApi } from '@pulsesync/addon-sdk'
import type { Playlist } from './folders'
import { coverForCard } from './playlist-covers'

const WAVE_PIN = '[data-test-id="PIN_ITEM"]'
const ROOM_CARD = '[data-test-id="VIBE_ROOM_CARD"]'
const WHEEL_CARD = '[data-test-id="WHEEL_VIBE_ITEM"], [data-test-id="VIBE_AGENT_CONTEXT_MENU_BUTTON"]'
const SEARCH_CARD = '[data-test-id="SEARCH_VIBE_CARD"]'
const DISCOVERY_WAVE_CARD = '[data-test-id="VIBE_DISCOVERY_ITEM"]'

function cleanTitle(title: string) {
    return title.replace(/\s+/g, ' ').trim()
}

function makeWave(title: string, subtitle: string, source: NonNullable<Playlist['wave']>['source'], artwork?: Element): Playlist {
    const name = cleanTitle(title)
    const cover = artwork ? coverForCard(artwork) : undefined
    const color = artwork?.querySelector<HTMLImageElement>('[data-test-id="ENTITY_COVER_IMAGE"]')?.style.backgroundColor
    return {
        path: `wave:${JSON.stringify([name, subtitle])}`,
        title: name,
        wave: { subtitle, ...(source ? { source } : {}), ...(color ? { color } : {}) },
        ...(cover ? { cover } : {}),
    }
}

export function waveFromPin(pin: Element): Playlist | null {
    const subtitle = pin.querySelector('[data-test-id="PIN_SUBTITLE"]')?.textContent?.trim()
    const title = pin.querySelector('[data-test-id="PIN_TITLE"]')?.textContent?.trim()
    if (!title || !subtitle || !/^(?:Моя волна|My Wave)(?:\s|$)/i.test(subtitle)) return null
    return makeWave(title, subtitle, /на двоих/i.test(subtitle) ? 'room' : 'wheel', pin)
}

export function waveFromTarget(target: Element) {
    const pin = target.closest(WAVE_PIN)
    if (pin) return waveFromPin(pin)
    const room = target.closest(ROOM_CARD)
    const roomTitle = room?.querySelector('[data-test-id="VIBE_ROOM_NAME"]')?.textContent
    if (room && roomTitle?.trim()) return makeWave(roomTitle, 'Моя волна на двоих', 'room', room)
    const search = target.closest(SEARCH_CARD)
    if (search) {
        const title = search.querySelector('[data-test-id="ENTITY_CARD_ENTITY_META_TITLE"]')?.textContent?.trim()
        const subtitle = search.querySelector('[data-test-id="ENTITY_CARD_ENTITY_META_DESCRIPTION"]')?.textContent?.trim()
        if (title) return makeWave(title, subtitle || 'Моя волна', 'wheel', search)
    }
    const discovery = target.closest(DISCOVERY_WAVE_CARD)
    if (discovery) {
        const title = discovery.querySelector('[class*="VibeButton_title"]')?.textContent?.trim()
        const subtitle = discovery.querySelector('[class*="VibeButton_subtitle"]')?.textContent?.trim()
        if (title) return makeWave(title, subtitle || 'Моя волна', 'discovery', discovery)
    }
    const wheel = target.closest(WHEEL_CARD)
    const wheelTitle = wheel?.querySelector('[data-test-id="WHEEL_ITEM_TITLE"]')?.textContent
    if (wheel && wheelTitle?.trim()) return makeWave(wheelTitle, 'Моя волна', 'wheel', wheel)
    return null
}

export function waveFromTitle(title: string) {
    const name = cleanTitle(title)
    if (!name || /^(?:Контекстное меню|Context menu)$/i.test(name)) return null
    const pinned = pinnedWaves().filter(wave => wave.title === name)
    if (pinned.length === 1) return pinned[0]
    for (const card of document.querySelectorAll(WHEEL_CARD)) {
        const entry = waveFromTarget(card)
        if (entry?.title === name) return entry
    }
    return makeWave(name, 'Моя волна', 'wheel')
}

export function pinnedWaves() {
    return [...document.querySelectorAll(WAVE_PIN)].flatMap(pin => {
        const entry = waveFromPin(pin)
        return entry ? [entry] : []
    })
}

function waveControl(entry: Playlist) {
    const pin = [...document.querySelectorAll(WAVE_PIN)].find(item => waveFromPin(item)?.path === entry.path)
    const play = pin?.querySelector<HTMLButtonElement>('[data-test-id="PLAY_BUTTON"]')
    if (play && !play.disabled) return play
    const source = entry.wave?.source
    const selector = source === 'room' ? ROOM_CARD : source === 'discovery' ? DISCOVERY_WAVE_CARD : `${SEARCH_CARD}, [data-test-id="WHEEL_VIBE_ITEM"]`
    const name = cleanTitle(entry.title)
    if (source !== 'room' && source !== 'discovery' && location.pathname === '/') {
        const active = document.querySelector('[data-test-id="VIBE_PAGE_CONTEXT_MENU_BUTTON"]')
        const label = active?.getAttribute('aria-label')?.replace(/(?:^|: )(?:Контекстное меню|Context menu)$/i, '')
        const button = document.querySelector<HTMLButtonElement>('[data-test-id="MY_VIBE_PLAY_BUTTON"]')
        if (label && cleanTitle(label) === name && button && !button.disabled) return button
    }
    for (const card of document.querySelectorAll<HTMLElement>(selector)) {
        if (card.closest('[inert], [aria-hidden="true"]') || !card.getBoundingClientRect().width) continue
        const candidate = waveFromTarget(card)
        if (card.matches(`${SEARCH_CARD}, ${DISCOVERY_WAVE_CARD}`) ? candidate?.path !== entry.path : candidate?.title !== name) continue
        const button = card.querySelector<HTMLButtonElement>('[data-test-id="PLAY_BUTTON"]')
        if (!button?.disabled) return button ?? card
    }
    return null
}

export async function enrichWave(api: AddonApi, entry: Playlist): Promise<Playlist> {
    if (!entry.wave || entry.wave.source === 'room' || entry.wave.source === 'discovery' || entry.wave.seeds?.length) return entry
    try {
        const data = (await api.resources.read(
            { resource: 'search', method: 'getInstantMixedSearch' },
            {
                text: entry.title,
                type: 'album,artist,playlist,track,wave,podcast,podcast_episode,clip,concert',
                page: 0,
                pageSize: 36,
                withLikesCount: true,
                withBestResults: true,
            },
        )) as { results?: { wave?: { title?: string; seeds?: string[]; subTitle?: string; color?: string; image?: string } }[] }
        const candidates = data.results?.filter(
            item =>
                typeof item.wave?.title === 'string' &&
                cleanTitle(item.wave.title).toLowerCase() === entry.title.toLowerCase() &&
                Array.isArray(item.wave.seeds) &&
                item.wave.seeds.length &&
                item.wave.seeds.every(seed => typeof seed === 'string'),
        )
        const bySubtitle = candidates?.filter(item => item.wave?.subTitle?.trim() === entry.wave?.subtitle)
        const wave = bySubtitle?.length === 1 ? bySubtitle[0].wave : candidates?.length === 1 ? candidates[0].wave : undefined
        if (wave?.seeds?.length) {
            let cover = entry.cover
            if (!cover && typeof wave.image === 'string' && /^(?:https:\/\/)?[\w.-]+\.yandex\.net\//i.test(wave.image)) {
                cover = ('https://' + wave.image.replace(/^https:\/\//, '')).replace('%%', '100x100')
            }
            return {
                ...entry,
                ...(cover ? { cover } : {}),
                wave: {
                    ...entry.wave,
                    seeds: wave.seeds,
                    subtitle: wave.subTitle || entry.wave.subtitle,
                    ...(!entry.wave.color && wave.color ? { color: wave.color } : {}),
                },
            }
        }
    } catch (error) {
        if (!api.signal.aborted) api.logger.warn('Не удалось уточнить настройки волны', error)
    }
    return entry
}

export async function playWave(api: AddonApi, entry: Playlist, signal: AbortSignal) {
    signal.throwIfAborted()
    const saved = entry.wave?.seeds
    if (saved?.length) return api.client.playVibe({ seeds: saved, screen: 'landing' })

    const control = waveControl(entry)
    if (control) return control.click()

    const resolved = await enrichWave(api, entry)
    signal.throwIfAborted()
    if (resolved.wave?.seeds?.length) {
        return api.client.playVibe({ seeds: resolved.wave.seeds, screen: 'landing' })
    }
    await api.notifications.info('Эта настройка волны сейчас недоступна для запуска.')
}
