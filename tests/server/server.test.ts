// Сервер целиком. Поднимаем его на свободном порту и говорим с ним, как это делали бы люди и хулиганы.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { connect } from 'node:net'
import { listen } from '../../src/server/listen'
import { CAPACITY } from '../../src/server/rules'
import { LIMITS } from '../../src/shared/protocol'
import { positionAt } from '../../src/shared/room'
import { Client, film, item, KEY, picked, watch } from './client'

let server: ReturnType<typeof listen>
let port = 0
/** У каждого теста свой адрес, чтобы пределы одного не мешали другому. */
let lastAddress = 0
const from = (address: string) => ({ 'x-real-ip': address })
const someone = () => new Client(port, from(`203.0.113.${(++lastAddress % 250) + 1}`))

beforeAll(() => {
  server = listen({ port: 0, hostname: '127.0.0.1' })
  port = server.port!
})
afterAll(() => void server.stop(true))

/** Двое в одной комнате, смотрят. */
async function pair(): Promise<[Client, Client]> {
  const a = await someone().hello({ do: 'create' })
  const b = await someone().hello({ do: 'join', code: a.welcome.code }, 'секрет-второго-человека', 'Боря')
  await a.act(watch())
  await b.until(() => b.room.film !== null)
  await a.status('moving', 100)
  await b.status('moving', 100)
  return [a, b]
}

describe('вход', () => {
  test('живой сервер отвечает на /health, остальное не отдаёт', async () => {
    expect((await fetch(`http://127.0.0.1:${port}/health`)).status).toBe(200)
    expect((await fetch(`http://127.0.0.1:${port}/`)).status).toBe(404)
    expect((await fetch(`http://127.0.0.1:${port}/ws/v3`)).status).toBe(426)
  })

  test('сайт к серверу не подключится, расширение подключится', async () => {
    const tryFrom = (origin: string) => fetch(`http://127.0.0.1:${port}/ws/v3`, { headers: { origin } }).then(answer => answer.status)
    expect(await tryFrom('https://evil.example')).toBe(403)
    expect(await tryFrom('null')).toBe(403)
    expect(await tryFrom('chrome-extension://abcdef')).toBe(426)
    expect(await tryFrom('moz-extension://1b2c')).toBe(426)
  })

  test('создал, второй вошёл, оба видят друг друга', async () => {
    const [a, b] = await pair()
    expect(a.welcome.code).toMatch(/^[2-9A-HJ-NP-Z]{6}$/)
    expect(a.room.people.map(one => [one.name, one.online])).toEqual([['Аня', true], ['Боря', true]])
    expect(b.room.film).toEqual(film)
  })

  test('нет такой комнаты, другая версия, полная комната', async () => {
    expect((await someone().hello({ do: 'join', code: 'AAAAAA' })).bye).toBe('no-room')
    const old = someone()
    await old.raw(JSON.stringify({ t: 'hello', v: 99, что: 'угодно' }))
    await old.until(() => old.closed)
    expect(old.bye).toBe('version')

    const host = await someone().hello({ do: 'create' })
    const guests = await Promise.all(
      Array.from({ length: LIMITS.people }, (_, i) => someone().hello({ do: 'join', code: host.welcome.code }, `секрет-гостя-номер-${i}`)),
    )
    expect(guests.filter(guest => guest.bye === 'full').length).toBe(1)
  })

  test('вход повторили с тем же ключом, второго человека не появилось', async () => {
    const a = await someone().hello({ do: 'create' })
    const first = await someone().hello({ do: 'join', code: a.welcome.code }, 'секрет-второго-человека')
    const second = await someone().hello({ do: 'join', code: a.welcome.code }, 'секрет-второго-человека')
    await first.until(() => first.closed)
    expect(first.bye).toBe('replaced')
    expect(second.welcome.me).toBe(first.welcome.me)
    expect(second.room.people.length).toBe(2)
  })
})

describe('мусор и хулиганы', () => {
  const hello = { t: 'hello', v: 1, name: 'Аня', key: KEY, c: 1, room: { do: 'create' } }
  const garbage: [string, string][] = [
    ['не JSON', '{'],
    ['пустота', ''],
    ['не объект', '7'],
    ['null', 'null'],
    ['неизвестное сообщение', '{"t":"drop-tables"}'],
    ['действие до приветствия', JSON.stringify({ t: 'ping', c: 1, rtt: null })],
    ['короткий ключ', JSON.stringify({ ...hello, key: 'короткий' })],
    ['пустое имя', JSON.stringify({ ...hello, name: ' \u202e ' })],
    ['имя не строка', JSON.stringify({ ...hello, name: { toString: 1 } })],
    ['код не тех знаков', JSON.stringify({ ...hello, room: { do: 'join', code: 'O0I1!!' } })],
    ['бесконечное время', '{"t":"hello","v":1,"name":"А","key":"12345678901234567890","c":1e999,"room":{"do":"create"}}'],
  ]
  test.each(garbage)('до входа, %s', async (_, text) => {
    const client = someone()
    await client.raw(text)
    await client.until(() => client.closed)
    expect(client.bye).toBe('rude')
  })

  const seek = { do: 'seek', to: 5, sel: 1, loading: false }
  const deeds: [string, unknown][] = [
    ['нет действия', undefined],
    ['неизвестное действие', { do: 'format' }],
    ['перемотка в минус', { ...seek, to: -1 }],
    ['перемотка в бесконечность', { ...seek, to: 1e12 }],
    ['номер выбора дробный', { ...seek, sel: 0.5 }],
    ['скорость сто', { do: 'speed', value: 100 }],
    ['выбор неизвестной части', { do: 'pick', part: 'price', item: item('1') }],
    ['огромное название', { do: 'pick', part: 'dub', item: { key: '1', label: 'я'.repeat(LIMITS.label + 1) } }],
    ['адрес с паролем', { ...watch(), film: { ...film, url: 'https://user:pass@animego.test/' } }],
    ['адрес без https', { ...watch(), film: { ...film, url: 'http://animego.test/' } }],
    ['адрес со скриптом', { ...watch(), film: { ...film, url: 'javascript:alert(1)' } }],
  ]
  test.each(deeds)('в комнате, %s', async (_, deed) => {
    const client = await someone().hello({ do: 'create' })
    await client.raw(JSON.stringify({ t: 'act', n: 1, at: Date.now(), deed }))
    await client.until(() => client.closed)
    expect(client.bye).toBe('rude')
  })

  const snow: [string, unknown][] = [
    ['ни в кого', { t: 'snowball' }],
    ['не в строку', { t: 'snowball', to: 7 }],
    ['в пустую строку', { t: 'snowball', to: '' }],
    ['ни да ни нет', { t: 'snow', on: 'yes' }],
  ]
  test.each(snow)('снежок %s', async (_, message) => {
    const client = await someone().hello({ do: 'create' })
    await client.raw(JSON.stringify(message))
    await client.until(() => client.closed)
    expect(client.bye).toBe('rude')
  })

  test('двоичный кадр и кадр больше 8 КБ', async () => {
    const binary = await someone().hello({ do: 'create' })
    await binary.raw(new Uint8Array([1, 2, 3]))
    await binary.until(() => binary.closed)
    const huge = await someone().hello({ do: 'create' })
    await huge.raw(JSON.stringify({ t: 'leave', more: 'x'.repeat(LIMITS.messageBytes) }))
    await huge.until(() => huge.closed)
  })

  test('лишние поля не доходят до других, невидимые знаки в имени тоже', async () => {
    const a = someone()
    await a.raw(JSON.stringify({ ...hello, name: 'Аня\u202e\u0007', admin: true }))
    await a.until(() => a.heard.length > 0)
    await a.raw(JSON.stringify({ t: 'act', n: 1, at: Date.now(), deed: { ...watch(), secret: 'x', film: { ...film, cookie: 'x' } } }))
    await a.until(() => a.room.film !== null)
    expect(a.room.film).toEqual(film)
    expect(a.room.people[0]!.name).toBe('Аня')
    expect(JSON.stringify(a.room)).not.toContain('secret')
  })

  test('поток сообщений обрывается, соседи по комнате этого не замечают', async () => {
    const [a, b] = await pair()
    for (let i = 0; i < 500; i++) void a.say({ t: 'ping', c: i, rtt: null })
    await a.until(() => a.closed)
    expect(a.bye).toBe('rude')
    expect(a.heard.filter(message => message.t === 'pong').length).toBeLessThanOrEqual(LIMITS.messagesBurst)
    await b.until(() => b.room.people.some(one => !one.online), 'второй не увидел, что первый пропал')
    expect(b.closed).toBe(false)
    expect(b.room.playing).toBe(true)
  })

  test('обычная работа под предел не попадает', async () => {
    const [a] = await pair()
    // Быстрее человек не нажимает. Семь нажатий в секунду и к каждому пинг и показания.
    for (let i = 0; i < 20; i++) {
      await a.act({ do: 'seek', to: 10 + i, sel: a.room.sel, loading: false })
      await a.say({ t: 'ping', c: i, rtt: 40 })
      await a.status('moving', 10 + i)
      await Bun.sleep(140)
    }
    expect(a.closed).toBe(false)
  })

  test('перебор кодов останавливается, другим адресам он не мешает', async () => {
    const home = await someone().hello({ do: 'create' })
    const thief = '198.51.100.7'
    const answers: (string | null)[] = []
    for (let i = 0; i < CAPACITY.wrongCodesPerMinute + 1; i++) {
      answers.push((await new Client(port, from(thief)).hello({ do: 'join', code: 'ZZZZZZ' })).bye)
    }
    expect(answers.slice(0, -1).every(why => why === 'no-room')).toBe(true)
    expect(answers.at(-1)).toBe('busy')
    expect((await new Client(port, from(thief)).hello({ do: 'join', code: home.welcome.code })).bye).toBe('busy')
    expect((await someone().hello({ do: 'join', code: home.welcome.code }, 'секрет-второго-человека')).welcome.code).toBe(home.welcome.code)
  })

  test('с одного адреса не больше ста соединений, закрытые не считаются', async () => {
    const address = from('198.51.100.8')
    const knock = () => fetch(`http://127.0.0.1:${port}/ws/v3`, { headers: address }).then(answer => answer.status)
    const held = Array.from({ length: CAPACITY.connectionsPerAddress }, () => new Client(port, address))
    await Promise.all(held.map(client => client.opened))
    expect(await knock()).toBe(429)
    held.forEach(client => client.close())
    await Promise.all(held.map(client => client.until(() => client.closed)))
    expect(await knock()).toBe(426)
  })

  test('nginx не передал адрес, все люди за один не считаются', async () => {
    const crowd = Array.from({ length: CAPACITY.connectionsPerAddress + 5 }, () => new Client(port))
    await Promise.all(crowd.map(client => client.opened))
    const creators = crowd.slice(0, CAPACITY.newRoomsPerMinute + 5)
    await Promise.all(creators.map(client => client.hello({ do: 'create' })))
    expect(creators.every(client => client.welcome.me === 'p1')).toBe(true)
    crowd.forEach(client => client.close())
  })
})

describe('комната', () => {
  test('чужой ключ чужого места не даёт', async () => {
    const [a, b] = await pair()
    const thief = await someone().hello({ do: 'return', code: a.welcome.code, backup: null }, 'угаданный-чужой-секрет')
    expect(thief.welcome.me).not.toBe(a.welcome.me)
    expect(a.closed).toBe(false)
    expect(b.room.people.length).toBe(3)
    // Ключей в сообщениях сервера нет ни у кого.
    expect(JSON.stringify([a.heard, b.heard, thief.heard])).not.toContain('секрет')
  })

  test('исключённый по своему ключу не вернётся', async () => {
    const [a, b] = await pair()
    await a.say({ t: 'kick', id: b.welcome.me })
    await b.until(() => b.closed)
    expect(b.bye).toBe('kicked')
    await a.until(() => a.room.people.length === 1)
    const again = await someone().hello({ do: 'return', code: a.welcome.code, backup: null }, 'секрет-второго-человека')
    expect(again.bye).toBe('kicked')
  })

  test('имя меняется только своё, остальные видят его сразу', async () => {
    const [a, b] = await pair()
    await b.until(() => b.room.wait === null, 'комната так и не поехала')
    const { people, rev, ...before } = b.room
    // Чужой номер в сообщении ничего не значит.
    await a.raw(JSON.stringify({ t: 'name', name: ' Аня \u202eновая', id: b.welcome.me }))
    await b.until(() => b.room.people[0]!.name === 'Аня новая', 'второй не увидел новое имя')
    await a.until(() => a.room.people[0]!.name === 'Аня новая', 'сам не увидел своё новое имя')
    expect(b.room.people.map(one => one.name)).toEqual(['Аня новая', 'Боря'])
    expect(b.room.people.map(one => one.id)).toEqual(people.map(one => one.id))
    // Комната при этом идёт как шла.
    const { people: _, rev: next, ...after } = b.room
    expect(after).toEqual(before)
    expect(next).toBeGreaterThan(rev)
    // Вошедший позже видит уже новое имя.
    const late = await someone().hello({ do: 'join', code: a.welcome.code }, 'секрет-третьего-человека', 'Вова')
    expect(late.room.people.map(one => one.name)).toEqual(['Аня новая', 'Боря', 'Вова'])
  })

  test('снежок долетает, комната от него не дрогнет', async () => {
    const [a, b] = await pair()
    await b.say({ t: 'snow', on: true })
    await a.until(() => a.room.people[1]!.snow === true, 'первый не узнал, что во второго можно бросить')
    const { rev } = b.room
    await a.say({ t: 'snowball', to: b.welcome.me })
    await b.until(() => b.heard.some(message => message.t === 'snowball' && message.from === a.welcome.me), 'снежок не долетел')
    expect(b.room.rev).toBe(rev)
    expect(a.closed).toBe(false)
  })

  test.each([['пустое', ' \u202e '], ['длинное', 'я'.repeat(LIMITS.name + 1)], ['не строка', 7]])('негодное имя, %s', async (_, name) => {
    const [a, b] = await pair()
    await a.raw(JSON.stringify({ t: 'name', name }))
    await a.until(() => a.closed)
    expect(a.bye).toBe('rude')
    expect(b.room.people[0]!.name).toBe('Аня')
  })

  test('повтор номера ничего не меняет, пропуск номера не мешает', async () => {
    const [a, b] = await pair()
    await a.act({ do: 'pause', position: null }, { n: 5 })
    await b.until(() => !b.room.playing)
    const { rev } = b.room
    await a.act({ do: 'play', go: true }, { n: 5 })
    await a.act({ do: 'play', go: true }, { n: 4 })
    await Bun.sleep(50)
    expect(b.room.rev).toBe(rev)
    expect(b.room.playing).toBe(false)
    await a.act({ do: 'play', go: true }, { n: 9 })
    await b.until(() => b.room.playing)
    expect(a.seen).toBe(9)
  })

  test('побеждает более позднее нажатие, даже если пришло раньше', async () => {
    const [a, b] = await pair()
    const now = Date.now()
    await a.act({ do: 'seek', to: 700, sel: a.room.sel, loading: false }, { at: now })
    await b.until(() => b.room.position === 700)
    await b.act({ do: 'seek', to: 300, sel: a.room.sel, loading: false }, { at: now - 500 })
    await b.until(() => b.seen === 1)
    expect(b.room.position).toBe(700)
  })

  test('нажатию старше минуты и нажатию из будущего веры нет', async () => {
    const [a, b] = await pair()
    await a.act({ do: 'pause', position: null }, { at: Date.now() - LIMITS.actAgeMs - 1000 })
    await a.until(() => a.seen === 2)
    expect(a.room.playing).toBe(true)
    await a.act({ do: 'pause', position: null }, { at: Date.now() + 3_600_000 })
    await b.until(() => !b.room.playing)
    // Время из будущего приведено к нынешнему, поэтому следующий пуск не пропадёт.
    await Bun.sleep(5)
    await b.act({ do: 'play', go: true })
    await a.until(() => a.room.playing)
  })

  test('серия, выбранная двумя плеерами в конце прошлой, меняется один раз', async () => {
    const [a, b] = await pair()
    const { sel } = a.room
    await Promise.all([a.act({ do: 'next', sel, episode: item('2') }), b.act({ do: 'next', sel, episode: item('2') })])
    await a.until(() => a.room.sel === sel + 1)
    await b.act({ do: 'next', sel, episode: item('3') })
    await b.until(() => b.seen === 2)
    expect(b.room.picked.episode).toEqual(item('2'))
    expect(b.room.sel).toBe(sel + 1)
  })

  test('связь пропала, место осталось, вернулся с тем же ключом', async () => {
    const [a, b] = await pair()
    b.close()
    await a.until(() => a.room.people[1]!.online === false)
    const again = await someone().hello({ do: 'return', code: a.welcome.code, backup: null }, 'секрет-второго-человека', 'Боря')
    expect(again.welcome.me).toBe(b.welcome.me)
    await a.until(() => a.room.people[1]!.online)
    expect(again.room.playing).toBe(true)
  })

  test('последний ушёл сам, код больше никого не держит за дверью', async () => {
    const a = await someone().hello({ do: 'create' })
    await a.say({ t: 'leave' })
    await a.until(() => a.closed)
    const back = await someone().hello({ do: 'join', code: a.welcome.code })
    expect(back.room.people.length).toBe(1)
  })
})

describe('беда с сервером', () => {
  test('перезапуск. Первый вернувшийся поднимает комнату, остальные садятся в неё же', async () => {
    const second = listen({ port: 0, hostname: '127.0.0.1' })
    const backup = { film, picked: picked('7'), playing: true, position: 612.5, speed: 1.25 }
    const back = (key: string) => new Client(second.port!).hello({ do: 'return', code: 'QWERTY', backup }, key)
    const a = await back('секрет-первого-человека')
    const b = await back('секрет-второго-человека')
    const twice = await back('секрет-первого-человека')
    expect(a.welcome.code).toBe('QWERTY')
    expect(b.room.picked.episode).toEqual(item('7'))
    expect(b.room.speed).toBe(1.25)
    expect(positionAt(b.room, b.welcome.s)).toBeGreaterThanOrEqual(612.5)
    expect(positionAt(b.room, b.welcome.s)).toBeLessThan(614)
    // Вернулся дважды по двум соединениям, человек всё равно один.
    expect(twice.welcome.me).toBe(a.welcome.me)
    expect(twice.room.people.length).toBe(2)
    void second.stop(true)
  })

  test('получатель перестал читать, его отключают, остальные работают', async () => {
    const [a, b] = await pair()
    const code = a.welcome.code
    // Обычный клиент читает сам, поэтому берём голый TCP и не читаем из него ничего после входа.
    const deaf = connect(port, '127.0.0.1')
    let closed = false
    deaf.on('close', () => (closed = true)).on('error', () => {})
    await new Promise(resolve => deaf.once('connect', resolve))
    deaf.write(`GET /ws/v3 HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n`)
    await new Promise(resolve => deaf.once('data', resolve))
    deaf.write(frame(JSON.stringify({ t: 'hello', v: 1, name: 'Глухой', key: 'секрет-глухого-человека', c: 1, room: { do: 'join', code } })))
    await a.until(() => a.room.people.length === 3)
    deaf.pause()

    // Все говорят как обычно, просто долго. Ядро Linux само копит за глухого до четырёх мегабайт, и только потом
    // очередь растёт у нас. Поэтому комната полная, а сообщения самые длинные.
    const wide = '語'.repeat(LIMITS.label)
    const long = (key: string) => ({ key: key.padEnd(LIMITS.key, '語'), label: wide })
    const talkers = [a, b, ...(await Promise.all([1, 2, 3, 4, 5, 6, 7].map(i => someone().hello({ do: 'join', code }, `секрет-болтуна-номер-${i}`))))]
    const longFilm = { id: wide, title: wide, url: `https://animego.test/${'1'.repeat(900)}` }
    const longPick = { episode: long('1'), dub: long('1'), player: long('1') }
    await a.act({ do: 'watch', film: longFilm, picked: longPick, playing: true, position: 100, duration: 1400 })
    const end = Date.now() + 15_000
    for (let i = 0; a.room.people.find(one => one.name === 'Глухой')?.online && Date.now() < end; i++) {
      await Promise.all(talkers.map((one, j) => one.act({ do: 'pick', part: 'dub', item: long(`${i}-${j}`) })))
      await Bun.sleep(60)
    }
    expect(a.room.people.find(one => one.name === 'Глухой')!.online).toBe(false)
    expect(talkers.every(one => !one.closed)).toBe(true)
    deaf.resume()
    await a.until(() => closed)
  }, 20_000)

  test('тысяча комнат по двое', async () => {
    const rooms = 1000
    const memory = process.memoryUsage().rss
    const pairs: [Client, Client][] = []
    for (let i = 0; i < rooms; i += 50) {
      const batch = Array.from({ length: 50 }, async (_, j): Promise<[Client, Client]> => {
        const address = from(`10.${Math.floor((i + j) / 200)}.${(i + j) % 200}.7`)
        const a = await new Client(port, address).hello({ do: 'create' })
        const b = await new Client(port, address).hello({ do: 'join', code: a.welcome.code }, 'секрет-второго-человека')
        await a.act(watch())
        return [a, b]
      })
      pairs.push(...(await Promise.all(batch)))
    }
    expect(new Set(pairs.map(([a]) => a.welcome.code)).size).toBe(rooms)

    // Все разом поставили на паузу. Сколько идёт весть до второго.
    const delays = await Promise.all(
      pairs.map(async ([a, b]) => {
        await Bun.sleep(Math.random() * 1000)
        const start = performance.now()
        await a.act({ do: 'pause', position: null })
        await b.until(() => !b.room.playing, 'пауза не дошла')
        return performance.now() - start
      }),
    )
    delays.sort((x, y) => x - y)
    const grown = (process.memoryUsage().rss - memory) / 1024 ** 2
    console.log(`тысяча комнат, пауза дошла обычно за ${delays[500]!.toFixed(1)} мс, 99 % за ${delays[990]!.toFixed(1)} мс, память вместе с клиентами +${grown.toFixed(0)} МБ`)
    expect(delays[990]!).toBeLessThan(50)
    // Соседняя комната чужого не слышала.
    expect(pairs[0]![1].heard.every(message => message.t !== 'room' || message.room.people.length <= 2)).toBe(true)
    pairs.flat().forEach(client => client.close())
  }, 30_000)
})

/** Кадр WebSocket от клиента. Маска из нулей протоколу не противоречит. */
function frame(text: string): Buffer {
  const body = Buffer.from(text)
  return Buffer.concat([Buffer.from([0x81, 0x80 | 126, body.length >> 8, body.length & 255, 0, 0, 0, 0]), body])
}
