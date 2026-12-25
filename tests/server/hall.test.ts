// Сроки. Часы здесь ненастоящие, поэтому шесть часов проходят сразу.
import { describe, expect, test } from 'bun:test'
import type { Guest } from '../../src/server/guest'
import { Hall } from '../../src/server/hall'
import { CAPACITY, KEEP, PATIENCE } from '../../src/server/rules'
import { LIMITS, type ClientMessage, type Deed, type Hello, type Mode, type RoomState, type ServerMessage } from '../../src/shared/protocol'
import { positionAt } from '../../src/shared/room'
import { film, item, picked, watch } from './client'

const SECOND = 1000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE

class World {
  time = 1_700_000_000_000
  readonly hall = new Hall(() => this.time)
  private readonly people: Person[] = []

  /** Идёт время. Все, кто на связи, пингуют сервер, как это делает расширение. */
  pass(ms: number): void {
    for (const end = this.time + ms; this.time < end; ) {
      this.time = Math.min(end, this.time + (ms > MINUTE ? 10 * SECOND : 250))
      for (const person of this.people) if (!person.closed && !person.isSilent) person.say({ t: 'ping', c: 1, rtt: 40 })
      this.hall.tick()
    }
  }

  person(key: string, room: Hello['room'], address?: string): Person {
    const person = new Person(this, key, room, address)
    this.people.push(person)
    return person
  }

  pair(): [Person, Person] {
    const a = this.person('первый', { do: 'create' })
    const b = this.person('второй', { do: 'join', code: a.code })
    a.act(watch())
    this.pass(100)
    a.status('moving', 100)
    b.status('moving', 100)
    return [a, b]
  }
}

class Person {
  readonly heard: ServerMessage[] = []
  closed = false
  /** Связь жива, а человек замолчал. */
  isSilent = false
  private readonly guest: Guest
  private n = 0

  constructor(
    private readonly world: World,
    key: string,
    room: Hello['room'],
    address = '203.0.113.1',
  ) {
    const line = {
      send: (message: ServerMessage) => void this.heard.push(structuredClone(message)),
      close: () => {
        this.closed = true
        world.hall.close(this.guest)
      },
    }
    this.guest = world.hall.open(line, address)
    this.say({ t: 'hello', v: 1, name: key, key: `секрет для теста ${key}`, c: 1, room })
    // Вернувшийся продолжает прежний счёт своих действий.
    this.n = this.heard.find(message => message.t === 'welcome')?.seen ?? 0
  }

  say(message: ClientMessage): void {
    this.guest.hear(JSON.stringify(message))
  }

  act(deed: Deed): void {
    this.say({ t: 'act', n: ++this.n, at: this.world.time, deed })
  }

  status(mode: Mode, position: number | null = null): void {
    this.say({ t: 'status', sel: this.room.sel, mode, position, at: this.world.time, duration: 1400 })
  }

  disconnect(): void {
    this.closed = true
    this.world.hall.close(this.guest)
  }

  get code(): string {
    return this.heard.find(message => message.t === 'welcome')!.code
  }

  get bye(): string | null {
    return this.heard.find(message => message.t === 'bye')?.why ?? null
  }

  get room(): RoomState {
    return this.heard.findLast(message => message.t === 'room' || message.t === 'welcome')!.room
  }

  /** Кто попал в него снежком. */
  get hits(): string[] {
    return this.heard.filter(message => message.t === 'snowball').map(message => message.from)
  }

  get second(): number {
    return positionAt(this.room, this.world.time)
  }
}

describe('сколько всё живёт', () => {
  test('пустая комната ждёт шесть часов, через пять минут встаёт на паузу', () => {
    const world = new World()
    const [a, b] = world.pair()
    a.disconnect()
    b.disconnect()
    world.pass(KEEP.playingAloneMs + MINUTE)
    const back = world.person('первый', { do: 'return', code: a.code, backup: null })
    expect(back.room.playing).toBe(false)
    expect(Math.abs(back.second - 100)).toBeLessThan(2)
    back.disconnect()
    world.pass(5 * HOUR)
    expect(world.person('первый', { do: 'return', code: a.code, backup: null }).bye).toBe(null)
    expect(world.hall.find(a.code)).toBeDefined()
  })

  test('пустая комната пропадает', () => {
    const world = new World()
    const [a, b] = world.pair()
    a.disconnect()
    b.disconnect()
    world.pass(KEEP.emptyRoomMs + MINUTE)
    expect(world.hall.find(a.code)).toBeUndefined()

    const empty = world.person('первый', { do: 'create' })
    empty.disconnect()
    world.pass(KEEP.blankRoomMs + MINUTE)
    expect(world.hall.find(empty.code)).toBeUndefined()
  })

  test('место без связи освобождается через час, а живому человеку сразу', () => {
    const world = new World()
    const [a, b] = world.pair()
    b.disconnect()
    world.pass(KEEP.offlineSeatMs - MINUTE)
    expect(a.room.people.length).toBe(2)
    world.pass(2 * MINUTE)
    expect(a.room.people.length).toBe(1)

    const crowd = Array.from({ length: 9 }, (_, i) => world.person(`гость ${i}`, { do: 'join', code: a.code }))
    expect(world.person('лишний', { do: 'join', code: a.code }).bye).toBe('full')
    crowd[4]!.disconnect()
    expect(world.person('лишний', { do: 'join', code: a.code }).bye).toBe(null)
    expect(a.room.people.map(one => one.name)).not.toContain('гость 4')
  })

  test('соединение, которое молчит и не здоровается, закрываем', () => {
    const world = new World()
    let closed = false
    world.hall.open({ send: () => {}, close: () => (closed = true) }, '203.0.113.2')
    world.pass(KEEP.silentMs - SECOND)
    expect(closed).toBe(false)
    world.pass(2 * SECOND)
    expect(closed).toBe(true)
  })

  test('человек замолчал, соединение закрываем, а место остаётся за ним', () => {
    const world = new World()
    const [a, b] = world.pair()
    b.isSilent = true
    world.pass(KEEP.silentMs + SECOND)
    expect(b.closed).toBe(true)
    // Он не виноват, его компьютер мог уснуть. Прощание значило бы, что возвращаться не надо.
    expect(b.bye).toBe(null)
    expect(a.closed).toBe(false)
    expect(a.room.people.map(one => one.online)).toEqual([true, false])
    expect(a.room.playing).toBe(true)
  })
})

describe('кого ждём', () => {
  test('ждём того, кто перемотал последним, а не всех, кто перематывал', () => {
    const world = new World()
    const [a, b] = world.pair()
    a.act({ do: 'seek', to: 500, sel: a.room.sel, loading: true })
    expect(b.room.wait?.who.map(one => one.id)).toEqual(['p1'])
    // У второго его место уже скачано, и он едет.
    b.act({ do: 'seek', to: 110, sel: b.room.sel, loading: false })
    expect(b.room.wait).toBe(null)
    expect(Math.abs(b.second - 110)).toBeLessThan(0.5)

    a.act({ do: 'seek', to: 700, sel: a.room.sel, loading: true })
    b.act({ do: 'seek', to: 800, sel: b.room.sel, loading: true })
    expect(a.room.wait?.who.map(one => one.id)).toEqual(['p2'])
  })

  test('перемотка во время загрузки серии ожидания не отменяет', () => {
    const world = new World()
    const [a, b] = world.pair()
    a.act({ do: 'pick', part: 'episode', item: item('2') })
    b.status('still', 0)
    // Перемотал и тот, у кого серия ещё грузится. Его ждали бы и без этого.
    a.act({ do: 'seek', to: 50, sel: a.room.sel, loading: true })
    b.act({ do: 'seek', to: 90, sel: b.room.sel, loading: false })
    expect(b.room.wait?.who.map(one => one.id)).toEqual(['p1'])
  })
})

describe('пределы', () => {
  test('новых комнат с одного адреса двадцать в минуту, через минуту снова можно', () => {
    const world = new World()
    const create = (address?: string) => world.person('хозяин', { do: 'create' }, address).bye
    const answers = Array.from({ length: CAPACITY.newRoomsPerMinute + 1 }, () => create())
    expect(answers.filter(why => why === null).length).toBe(CAPACITY.newRoomsPerMinute)
    expect(answers.at(-1)).toBe('busy')
    expect(create('203.0.113.2')).toBe(null)
    world.pass(MINUTE + SECOND)
    expect(create()).toBe(null)
  })

  test('комнаты из резервных копий идут в тот же счёт', () => {
    const world = new World()
    const backup = { film, picked: picked('1'), playing: true, position: 0, speed: 1 }
    const code = (i: number) => `AAAAA${LIMITS.codeAlphabet[i]}`
    const revive = (i: number) => world.person('гость', { do: 'return', code: code(i), backup }).bye
    for (let i = 0; i < CAPACITY.newRoomsPerMinute; i++) expect(revive(i)).toBe(null)
    expect(revive(CAPACITY.newRoomsPerMinute)).toBe('busy')
    expect(world.person('хозяин', { do: 'create' }).bye).toBe('busy')
    // В живую комнату вернуться можно и сейчас.
    expect(revive(0)).toBe(null)
  })

  test('подбирать коды, притворяясь вернувшимся, тоже нельзя', () => {
    const world = new World()
    const [a] = world.pair()
    const guess = (code: string) => world.person('вор', { do: 'return', code, backup: null }, '198.51.100.7').bye
    for (let i = 0; i < CAPACITY.wrongCodesPerMinute; i++) expect(guess('ZZZZZZ')).toBe('no-room')
    expect(guess('ZZZZZZ')).toBe('busy')
    expect(guess(a.code)).toBe('busy')
    world.pass(MINUTE + SECOND)
    expect(guess('ZZZZZZ')).toBe('no-room')
  })

  test('мест под комнаты не осталось, новую не заводим, старые работают', () => {
    const world = new World()
    const [a, b] = world.pair()
    while (world.hall.create());
    expect(world.person('хозяин', { do: 'create' }).bye).toBe('busy')
    a.act({ do: 'pause', position: null })
    expect(b.room.playing).toBe(false)
  })
})

describe('замена соединения', () => {
  test('старое ничего не меняет, а его закрытие нового не касается', () => {
    const world = new World()
    const [a, b] = world.pair()
    const twin = world.person('первый', { do: 'return', code: a.code, backup: null })
    expect(a.bye).toBe('replaced')
    a.act({ do: 'pause', position: null })
    expect(b.room.playing).toBe(true)
    a.disconnect()
    expect(b.room.people[0]!.online).toBe(true)
    twin.act({ do: 'speed', value: 2 })
    expect(b.room.speed).toBe(2)
  })
})

describe('кого и сколько ждём', () => {
  test('новую серию ждём недолго, первый готовый торопит', () => {
    const world = new World()
    const [a, b] = world.pair()
    a.act({ do: 'pick', part: 'episode', item: item('2') })
    expect(b.room.wait?.who.length).toBe(2)
    world.pass(SECOND)
    a.status('still', 0)
    expect(b.room.wait?.who.map(one => one.id)).toEqual(['p2'])
    world.pass(PATIENCE.afterFirstMs - 500)
    expect(b.room.wait).not.toBe(null)
    a.status('still', 0)
    world.pass(SECOND)
    expect(b.room.wait).toBe(null)
    expect(b.room.playing).toBe(true)
  })

  test('рекламу ждём, но не дольше трёх минут', () => {
    const world = new World()
    const [a, b] = world.pair()
    b.status('ad')
    expect(a.room.wait).toEqual({ for: 'everyone', who: [{ id: 'p2', why: 'ad' }] })
    for (let passed = 0; passed < PATIENCE.adMs - 5 * SECOND; passed += 2 * SECOND) {
      world.pass(2 * SECOND)
      a.status('still', a.second)
      b.status('ad')
      expect(a.room.wait).not.toBe(null)
    }
    for (let passed = 0; passed < 10 * SECOND; passed += SECOND) {
      world.pass(SECOND)
      a.status(a.room.wait ? 'still' : 'moving', a.second)
      b.status('ad')
    }
    expect(a.room.wait).toBe(null)
  })

  test('итог сайта ждём от автора выбора недолго, а от того, кто ушёл, не ждём', () => {
    const world = new World()
    const [a, b] = world.pair()
    a.act({ do: 'pick', part: 'episode', item: item('2') })
    a.disconnect()
    world.pass(PATIENCE.settleMs - SECOND)
    // Связь моргнула, итог ещё может прийти.
    expect(b.room.settled).toBe(false)
    world.pass(2 * SECOND)
    expect(b.room.settled).toBe(true)
    const c = world.person('третий', { do: 'join', code: b.code })
    c.act({ do: 'pick', part: 'episode', item: item('3') })
    expect(b.room.settled).toBe(false)
    c.say({ t: 'leave' })
    world.pass(SECOND)
    expect(b.room.settled).toBe(true)
  })

  test('связь пропала у обоих, секунда стоит', () => {
    const world = new World()
    const [a, b] = world.pair()
    a.disconnect()
    b.disconnect()
    world.pass(MINUTE)
    const back = world.person('первый', { do: 'return', code: a.code, backup: null })
    expect(back.room.playing).toBe(true)
    expect(Math.abs(back.second - 100)).toBeLessThan(2)
  })

  test('показания старше последнего нажатия комнату не двигают', () => {
    const world = new World()
    const [a, b] = world.pair()
    a.act({ do: 'pick', part: 'episode', item: item('2') })
    const { sel } = a.room
    // Снято до выбора, пришло после. Это готовность прошлой серии.
    a.say({ t: 'status', sel, mode: 'moving', position: 500, at: world.time - 100, duration: 1400 })
    expect(b.room.wait?.who.length).toBe(2)
    expect(b.second).toBe(0)
  })
})

describe('снежки', () => {
  /** p1 и p2 снежки показывают, у p3 старое расширение, оно о них молчит. */
  function three(world: World): [Person, Person, Person] {
    const a = world.person('первый', { do: 'create' })
    const b = world.person('второй', { do: 'join', code: a.code })
    const c = world.person('третий', { do: 'join', code: a.code })
    for (const one of [a, b]) one.say({ t: 'snow', on: true })
    return [a, b, c]
  }

  test('снежок видит только тот, в кого бросили, комната его не замечает', () => {
    const [a, b, c] = three(new World())
    const before = [a, b, c].map(one => one.heard.length)
    a.say({ t: 'snowball', to: 'p2' })
    expect(b.heard.at(-1)).toEqual({ t: 'snowball', from: 'p1' })
    expect([a, b, c].map(one => one.heard.length)).toEqual([before[0]!, before[1]! + 1, before[2]!])
  })

  test('бросают не чаще раза в полторы секунды, но каждый сам по себе', () => {
    const world = new World()
    const [a, b, c] = three(world)
    a.say({ t: 'snowball', to: 'p2' })
    world.pass(LIMITS.snowballGapMs - 100)
    a.say({ t: 'snowball', to: 'p2' })
    c.say({ t: 'snowball', to: 'p2' })
    expect(b.hits).toEqual(['p1', 'p3'])
    // В другого человека тоже рано. А лишняя попытка срока не продлила.
    c.say({ t: 'snowball', to: 'p1' })
    world.pass(100)
    a.say({ t: 'snowball', to: 'p2' })
    expect(a.hits).toEqual([])
    expect(b.hits).toEqual(['p1', 'p3', 'p1'])
  })

  test('в себя, в старое расширение и в пустоту снежок не летит, и руку такой бросок не занимает', () => {
    const [a, b, c] = three(new World())
    for (const to of ['p1', 'p3', 'p77']) a.say({ t: 'snowball', to })
    expect([...a.hits, ...c.hits]).toEqual([])
    expect(a.closed).toBe(false)
    a.say({ t: 'snowball', to: 'p2' })
    expect(b.hits).toEqual(['p1'])
  })

  test('видно, в кого можно бросить, и это меняется на ходу', () => {
    const world = new World()
    const [a, b] = three(world)
    expect(a.heard[0]).toMatchObject({ t: 'welcome', snow: true })
    expect(a.room.people.map(one => one.snow)).toEqual([true, true, undefined])
    const { rev } = a.room
    b.say({ t: 'snow', on: true })
    expect(a.room.rev).toBe(rev)
    b.say({ t: 'snow', on: false })
    expect(a.room.people[1]).toEqual({ id: 'p2', name: 'второй', online: true })
    a.say({ t: 'snowball', to: 'p2' })
    expect(b.hits).toEqual([])
  })

  test('связь пропала, снежок ловить некому, а вернувшемуся рассказывать о себе заново не нужно', () => {
    const world = new World()
    const [a, b] = three(world)
    b.disconnect()
    a.say({ t: 'snowball', to: 'p2' })
    const again = world.person('второй', { do: 'return', code: a.code, backup: null })
    expect(a.room.people[1]).toEqual({ id: 'p2', name: 'второй', online: true, snow: true })
    a.say({ t: 'snowball', to: 'p2' })
    expect(b.hits).toEqual([])
    expect(again.hits).toEqual(['p1'])
  })
})

describe('резервная копия', () => {
  test('выбор и секунда возвращаются, людей и чужих ожиданий в ней нет', () => {
    const world = new World()
    const backup = { film, picked: picked('4'), playing: false, position: 77, speed: 2 }
    const back = world.person('первый', { do: 'return', code: 'QWERTY', backup })
    expect(back.room).toMatchObject({ picked: picked('4'), position: 77, speed: 2, playing: false, wait: null })
    expect(back.room.people.length).toBe(1)
  })
})
