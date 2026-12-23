// Чужие серверы, как их обычно пишут. Здесь проверяются только типы, запускать файл незачем. Каждый из них
// собирается прямо в Bun.serve, значит должен собраться и через withRooms без единой правки.
import type { Server, ServerWebSocket, WebSocketHandler } from 'bun'
import { withRooms } from '../../src/server/rooms'

interface ClientData {
  roomCode: string
  clientId: string
}

const dataOf = (request: Request): ClientData => ({ roomCode: new URL(request.url).searchParams.get('room') ?? '', clientId: '1' })
const nope = new Response('нужен WebSocket', { status: 400 })

/** Тип данных назван у serve и у каждого обработчика. */
export const signed = Bun.serve<ClientData>(
  withRooms({
    port: 0,
    fetch(request, server) {
      if (server.upgrade(request, { data: dataOf(request) })) return
      return nope
    },
    websocket: {
      maxPayloadLength: 16 * 1024,
      open(ws: ServerWebSocket<ClientData>) {
        ws.data.roomCode.trim()
      },
      message(ws: ServerWebSocket<ClientData>, message) {
        ws.send(ws.data.clientId + message)
      },
      close(ws: ServerWebSocket<ClientData>) {
        ws.data.roomCode.trim()
      },
    },
  }),
)

/** Только у serve. */
export const named = Bun.serve<ClientData>(
  withRooms({
    port: 0,
    async fetch(request, server) {
      return server.upgrade(request, { data: dataOf(request) }) ? undefined : nope
    },
    websocket: {
      message: (ws, message) => void ws.send(ws.data.clientId + message),
      close: (ws, code, reason) => console.log(ws.data.roomCode, code, reason),
    },
  }),
)

/** Обработчики объявлены отдельно. */
const websocket: WebSocketHandler<ClientData> = { idleTimeout: 120, message: (ws, message) => void ws.send(ws.data.clientId + message) }
const answer = (request: Request, server: Server<ClientData>) => (server.upgrade(request, { data: dataOf(request) }) ? undefined : nope)
export const apart = Bun.serve(withRooms({ hostname: '127.0.0.1', fetch: answer, websocket, error: () => new Response('беда', { status: 500 }) }))

/** Тип данных полем data, пути отдельно, fetch нет. */
export const routed = Bun.serve(
  withRooms({
    port: 0,
    routes: { '/health': new Response('ok'), '/ws': (request, server) => (server.upgrade(request, { data: dataOf(request) }) ? undefined : nope) },
    websocket: { data: {} as ClientData, message: (ws, message) => void ws.send(ws.data.clientId + message) },
  }),
)

/** Данных у сокета нет. */
export const plain = Bun.serve(
  withRooms({
    port: 0,
    fetch: (request, server) => (server.upgrade(request) ? undefined : nope),
    websocket: { message: (ws, message) => void ws.send(message) },
  }),
)

export const servers: Server<ClientData>[] = [signed, named, apart, routed]
