// Что делает каждое нажатие. Одна и та же чистая функция работает на сервере и в расширении,
// поэтому нажавший видит результат сразу, а ответ сервера его не отменяет.
import { LIMITS, type Deed, type Item, type Part, type RoomState, type Selection, type Wait } from './protocol'

/** Насколько пуск и пауза могут сдвинуть комнату назад, если дошли с опозданием. */
const LATE_MS = 1000
/** Дальше этого от секунды комнаты плеер нажавшего её на паузе за собой не тянет. */
const PAUSE_NEAR_S = 0.5

export function emptyRoom(): RoomState {
  return {
    rev: 0,
    people: [],
    film: null,
    picked: { episode: null, dub: null, player: null },
    sel: 0,
    episodeSel: 0,
    author: null,
    settled: true,
    auto: false,
    playing: false,
    wait: null,
    position: 0,
    at: 0,
    speed: 1,
    duration: null,
    last: { film: 0, episode: 0, dub: 0, player: 0, play: 0, seek: 0, speed: 0 },
  }
}

/** Идёт ли сейчас секунда комнаты. */
export function runs(room: RoomState): boolean {
  return room.playing && room.wait === null
}

/** Секунда комнаты в момент now. */
export function positionAt(room: RoomState, now: number): number {
  const passed = runs(room) ? (Math.max(0, now - room.at) / 1000) * room.speed : 0
  return clampPosition(room, room.position + passed)
}

/** Останавливает отсчёт на том месте, где комната сейчас. */
export function freeze(room: RoomState, now: number): RoomState {
  return { ...room, position: positionAt(room, now), at: now }
}

export function applyDeed(room: RoomState, deed: Deed, by: string, pressedAt: number, now: number): RoomState {
  const at = Math.min(pressedAt, now)
  // Раньше последнего отсчёта вернуться нельзя, иначе пауза отменила бы более позднюю перемотку.
  const moment = Math.max(at, now - LATE_MS, Math.min(room.at, now))

  switch (deed.do) {
    case 'play': {
      if (at < room.last.play) return room
      const next = stamp(room, 'play', at)
      if (deed.go && room.wait) return { ...next, playing: true, wait: null, at: moment }
      return room.playing ? next : { ...next, playing: true, at: moment }
    }

    case 'pause': {
      if (at < room.last.play) return room
      const still = stamp(freeze(room, moment), 'play', at)
      const near = runs(room) && deed.position !== null && Math.abs(deed.position - still.position) < PAUSE_NEAR_S
      return { ...still, playing: false, position: near ? deed.position! : still.position }
    }

    case 'seek': {
      if (at < room.last.seek || deed.sel < room.episodeSel) return room
      const next = { ...stamp(room, 'seek', at), position: clampPosition(room, deed.to) }
      if (!room.playing) return { ...next, at: moment }
      if (!deed.loading || room.wait) return { ...next, at: Math.max(at, room.last.play) }
      return { ...next, at: now, wait: { for: 'everyone', who: [{ id: by, why: 'loading' }] } }
    }

    case 'speed': {
      if (at < room.last.speed) return room
      const value = Math.min(LIMITS.speedMax, Math.max(LIMITS.speedMin, deed.value))
      return { ...stamp(freeze(room, moment), 'speed', at), speed: value }
    }

    case 'pick': {
      if (at < room.last[deed.part]) return room
      const next = stamp(room, deed.part, at)
      if (deed.item.key === room.picked[deed.part]?.key) return next
      return changeSelection(next, deed.part, deed.item, by, moment, now)
    }

    case 'watch': {
      if (at < room.last.film) return room
      const sel = room.sel + 1
      return {
        ...room,
        // Всё, что нажали раньше, относилось к прошлому фильму.
        last: { ...room.last, film: at, episode: at, dub: at, player: at, play: at, seek: at },
        film: deed.film,
        picked: deed.picked,
        sel,
        episodeSel: sel,
        author: by,
        settled: true,
        auto: false,
        playing: deed.playing,
        wait: null,
        position: Math.max(0, deed.position),
        at: moment,
        duration: deed.duration,
      }
    }

    case 'next': {
      if (deed.sel < room.episodeSel || deed.episode.key === room.picked.episode?.key) return room
      return { ...changeSelection(room, 'episode', deed.episode, by, now, now), auto: true }
    }

    case 'settle': {
      if (deed.sel !== room.sel || by !== room.author || room.settled) return room
      return { ...room, picked: { ...room.picked, ...known(deed.shown) }, settled: true }
    }
  }
}

function changeSelection(
  room: RoomState,
  part: Part,
  item: Item,
  by: string,
  moment: number,
  now: number,
): RoomState {
  const sel = room.sel + 1
  const newEpisode = part === 'episode'
  return {
    ...room,
    picked: { ...room.picked, [part]: item },
    sel,
    author: by,
    settled: false,
    auto: false,
    episodeSel: newEpisode ? sel : room.episodeSel,
    // Новая серия идёт с начала, другая озвучка или плеер продолжают с того же места.
    position: newEpisode ? 0 : positionAt(room, moment),
    at: now,
    duration: newEpisode ? null : room.duration,
    wait: room.playing ? { for: 'everyone', who: everyoneLoads(room) } : null,
  }
}

/** После любого выбора у всех новый плеер. Дальше сервер убирает отсюда тех, кто готов. */
function everyoneLoads(room: RoomState): Wait['who'] {
  return room.people.filter(person => person.online).map(person => ({ id: person.id, why: 'loading' as const }))
}

function stamp(room: RoomState, register: keyof RoomState['last'], at: number): RoomState {
  return { ...room, last: { ...room.last, [register]: at } }
}

function known(shown: Selection): Partial<Selection> {
  return Object.fromEntries(Object.entries(shown).filter(([, item]) => item !== null))
}

function clampPosition(room: RoomState, position: number): number {
  return Math.min(Math.max(0, position), room.duration ?? LIMITS.positionSeconds)
}
