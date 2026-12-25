// Разбор сообщений клиента. Берём только известные поля и только в допустимых пределах, всё прочее отбрасываем.
import {
  cleanName,
  LIMITS,
  PROTOCOL,
  type Act,
  type Backup,
  type ClientMessage,
  type Deed,
  type Film,
  type Hello,
  type Item,
  type Mode,
  type Part,
  type Selection,
} from '../shared/protocol'

const MODES: Mode[] = ['moving', 'still', 'idle', 'loading', 'ad', 'blocked', 'away', 'stuck']
const PARTS: Part[] = ['episode', 'dub', 'player']
const CODE = new RegExp(`^[${LIMITS.codeAlphabet}]{${LIMITS.codeLength}}$`)

type Fields = Record<string, unknown>

/** null - это мусор. version - расширение говорит на другой версии протокола. */
export function parseMessage(data: string): ClientMessage | 'version' | null {
  try {
    const message = fields(JSON.parse(data))
    if (message.t === 'hello' && message.v !== PROTOCOL) return 'version'
    return read(message)
  } catch {
    return null
  }
}

function read(m: Fields): ClientMessage {
  switch (m.t) {
    case 'hello':
      return { t: 'hello', v: PROTOCOL, name: name(m.name), key: text(m.key, LIMITS.seatKeyMin, LIMITS.seatKeyMax), c: time(m.c), room: request(m.room) }
    case 'act':
      return act(m)
    case 'status':
      return {
        t: 'status',
        sel: whole(m.sel),
        mode: oneOf(MODES, m.mode),
        position: maybe(m.position, second),
        at: time(m.at),
        duration: maybe(m.duration, second),
      }
    case 'ping':
      return { t: 'ping', c: time(m.c), rtt: maybe(m.rtt, value => number(value, 0, 60_000)) }
    case 'name':
      return { t: 'name', name: name(m.name) }
    case 'snow':
      return { t: 'snow', on: flag(m.on) }
    case 'snowball':
      return { t: 'snowball', to: text(m.to, 1, LIMITS.key) }
    case 'kick':
      return { t: 'kick', id: text(m.id, 1, LIMITS.key) }
    case 'leave':
      return { t: 'leave' }
    default:
      throw new Error('неизвестное сообщение')
  }
}

function request(value: unknown): Hello['room'] {
  const room = fields(value)
  if (room.do === 'create') return { do: 'create' }
  if (room.do === 'join') return { do: 'join', code: code(room.code) }
  if (room.do === 'return') return { do: 'return', code: code(room.code), backup: maybe(room.backup, backup) }
  throw new Error('неизвестная просьба')
}

function act(m: Fields): Act {
  return { t: 'act', n: whole(m.n), at: time(m.at), deed: deed(fields(m.deed)) }
}

function deed(d: Fields): Deed {
  switch (d.do) {
    case 'play':
      return { do: 'play', go: flag(d.go) }
    case 'pause':
      return { do: 'pause', position: maybe(d.position, second) }
    case 'seek':
      return { do: 'seek', to: second(d.to), sel: whole(d.sel), loading: flag(d.loading) }
    case 'speed':
      return { do: 'speed', value: speed(d.value) }
    case 'pick':
      return { do: 'pick', part: oneOf(PARTS, d.part), item: item(d.item) }
    case 'watch':
      return {
        do: 'watch',
        film: film(d.film),
        picked: selection(d.picked),
        playing: flag(d.playing),
        position: second(d.position),
        duration: maybe(d.duration, second),
      }
    case 'next':
      return { do: 'next', sel: whole(d.sel), episode: item(d.episode) }
    case 'settle':
      return { do: 'settle', sel: whole(d.sel), shown: selection(d.shown) }
    default:
      throw new Error('неизвестное действие')
  }
}

function backup(value: unknown): Backup {
  const b = fields(value)
  return {
    film: film(b.film),
    picked: selection(b.picked),
    playing: flag(b.playing),
    position: second(b.position),
    speed: speed(b.speed),
  }
}

function film(value: unknown): Film {
  const f = fields(value)
  return { id: text(f.id, 1, LIMITS.key), title: text(f.title, 0, LIMITS.label), url: address(f.url) }
}

function selection(value: unknown): Selection {
  const s = fields(value)
  return { episode: maybe(s.episode, item), dub: maybe(s.dub, item), player: maybe(s.player, item) }
}

function item(value: unknown): Item {
  const i = fields(value)
  return { key: text(i.key, 1, LIMITS.key), label: text(i.label, 0, LIMITS.label) }
}

function address(value: unknown): string {
  const url = new URL(text(value, 1, LIMITS.url))
  if (url.protocol !== 'https:' || url.username || url.password) throw new Error('такой адрес другу не откроем')
  return url.href
}

function name(value: unknown): string {
  const clean = cleanName(text(value, 1, LIMITS.name))
  if (!clean) throw new Error('пустое имя')
  return clean
}

function code(value: unknown): string {
  if (typeof value !== 'string' || !CODE.test(value)) throw new Error('не код')
  return value
}

function speed(value: unknown): number {
  return number(value, LIMITS.speedMin, LIMITS.speedMax)
}

function second(value: unknown): number {
  return number(value, 0, LIMITS.positionSeconds)
}

function time(value: unknown): number {
  return number(value, 0, Number.MAX_SAFE_INTEGER)
}

function whole(value: unknown): number {
  const result = number(value, 0, Number.MAX_SAFE_INTEGER)
  if (!Number.isInteger(result)) throw new Error('нужно целое')
  return result
}

function number(value: unknown, min: number, max: number): number {
  if (typeof value !== 'number' || !(value >= min && value <= max)) throw new Error('не то число')
  return value
}

function text(value: unknown, min: number, max: number): string {
  if (typeof value !== 'string' || value.length < min || value.length > max) throw new Error('не та строка')
  return value
}

function flag(value: unknown): boolean {
  if (typeof value !== 'boolean') throw new Error('нужно да или нет')
  return value
}

function oneOf<T>(known: readonly T[], value: unknown): T {
  const found = known.find(one => one === value)
  if (found === undefined) throw new Error('неизвестное значение')
  return found
}

function maybe<T>(value: unknown, parse: (value: unknown) => T): T | null {
  return value === null ? null : parse(value)
}

function fields(value: unknown): Fields {
  if (typeof value !== 'object' || value === null) throw new Error('нужен объект')
  return value as Fields
}
