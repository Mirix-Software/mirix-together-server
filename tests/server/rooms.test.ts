// Комнаты внутри чужого сервера. Настройки WebSocket у порта одни, и хозяин выбирал их не для нас.
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { Hall } from '../../src/server/hall'
import { withRooms } from '../../src/server/rooms'
import { KEEP } from '../../src/server/rules'
import { LIMITS } from '../../src/shared/protocol'
import { Client, watch } from './client'

interface OldData {
  roomCode: string
  clientId: string
  name: string
  create: boolean
}

/** Часы сервера. Перевод вперёд избавляет от настоящего ожидания. */
let skipped = 0
const clock = () => Date.now() + skipped
let server: Bun.Server<OldData>
/** Кого обработчики хозяина видели за это время. */
const seenByOld: OldData[] = []

beforeAll(() => {
  server = Bun.serve<OldData>(
    withRooms(
      {
        port: 0,
        hostname: '127.0.0.1',
        fetch(request: Request, server: Bun.Server<OldData>) {
          const url = new URL(request.url)
          if (url.pathname === '/health') return new Response('старый жив')
          if (url.pathname !== '/ws') return new Response('старый не знает', { status: 404 })
          const data = { roomCode: url.searchParams.get('room') ?? '', clientId: '1', name: 'Старый', create: true }
          return server.upgrade(request, { data }) ? undefined : new Response('нужен WebSocket', { status: 400 })
        },
        websocket: {
          maxPayloadLength: 16 * 1024,
          idleTimeout: 120,
          backpressureLimit: 256 * 1024,
          closeOnBackpressureLimit: true,
          open: socket => void seenByOld.push(socket.data),
          message: (socket, text) => void socket.send(`${socket.data.roomCode} ${text}`),
          ping: socket => void seenByOld.push(socket.data),
          close: socket => void seenByOld.push(socket.data),
        },
      },
      new Hall(clock),
    ),
  )
})
afterAll(() => void server.stop(true))

const join = async (code: string, key: string) => new Client(server.port!).hello({ do: 'join', code }, key)

test('старые люди живут как жили, их сервер наших не замечает', async () => {
  const text = (path: string) => fetch(`http://127.0.0.1:${server.port}${path}`).then(answer => answer.text())
  expect(await text('/health')).toBe('старый жив')
  expect(await text('/что-то')).toBe('старый не знает')

  const old = new WebSocket(`ws://127.0.0.1:${server.port}/ws?room=ABC`)
  const answer = new Promise(resolve => (old.onmessage = event => resolve(event.data)))
  await new Promise(resolve => (old.onopen = resolve))
  old.send('привет')
  expect(await answer).toBe('ABC привет')

  const ours = await new Client(server.port!).hello({ do: 'create' })
  await ours.act(watch())
  await ours.until(() => ours.room.film !== null)
  ours.frame()
  ours.close()
  old.close()
  await Bun.sleep(100)
  expect(seenByOld.length).toBeGreaterThan(1)
  expect(seenByOld.every(data => data.roomCode === 'ABC')).toBe(true)
})

test('сообщение больше нашего предела отвергнуто, хотя хозяину такое годится', async () => {
  const a = await new Client(server.port!).hello({ do: 'create' })
  const b = await join(a.welcome.code, 'секрет-второго-человека')
  // Лишнее поле разбор просто отбросил бы, так что дело здесь только в размере.
  await b.raw(JSON.stringify({ t: 'ping', c: 1, rtt: 40, more: 'я'.repeat(LIMITS.messageBytes / 2) }))
  await b.until(() => b.closed)
  expect(b.bye).toBe('rude')
  expect(a.closed).toBe(false)
})

test('молчащий клиент отключён, хотя сервер ему всё время что-то шлёт', async () => {
  const a = await new Client(server.port!).hello({ do: 'create' })
  const silent = await join(a.welcome.code, 'секрет-молчащего-человека')
  const since = clock()
  await a.act(watch())
  while (!silent.closed && clock() - since < 2 * KEEP.silentMs) {
    const heard = silent.heard.length
    await a.act({ do: 'speed', value: 1 + (heard % 2) })
    await silent.until(() => silent.closed || silent.heard.length > heard, 'сервер ему ничего не прислал')
    skipped += 2000
    // Сервер смотрит на часы четыре раза в секунду.
    await Bun.sleep(300)
  }
  expect(silent.closed).toBe(true)
  expect(clock() - since).toBeGreaterThan(KEEP.silentMs)
  expect(silent.heard.length).toBeGreaterThan(6)
  await a.until(() => a.room.people.some(one => !one.online))
  expect(a.closed).toBe(false)
}, 10_000)

test('хозяин без своего WebSocket и без fetch', async () => {
  const host = Bun.serve(withRooms({ port: 0, hostname: '127.0.0.1', routes: { '/health': new Response('жив') } }))
  const answer = (path: string) => fetch(`http://127.0.0.1:${host.port}${path}`)
  expect(await (await answer('/health')).text()).toBe('жив')
  expect((await answer('/что-то')).status).toBe(404)
  const a = await new Client(host.port!).hello({ do: 'create' })
  expect(a.welcome.code.length).toBeGreaterThan(0)
  a.close()
  host.stop(true)
})
