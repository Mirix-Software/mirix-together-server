// Комнаты внутри чужого Bun.serve. Порт, настройки, остальные пути и сокеты остаются хозяину.
//   Bun.serve(withRooms({ port, fetch, websocket }))
import type { Serve, Server, ServerWebSocket, WebSocketHandler } from 'bun'
import { LIMITS } from '../shared/protocol'
import { clientAddress, isFromSite } from './address'
import type { Guest } from './guest'
import { Hall } from './hall'
import type { Line } from './seat'

const PATH = '/ws/v3'
const TICK_MS = 250

/** По этому классу отличаем свои сокеты от хозяйских. */
class Visit {
  guest: Guest | null = null
  constructor(readonly address: string | null) {}
}

/** Что мы трогаем в настройках хозяина. Data - его данные сокета, наши он никогда не увидит. */
interface Host<Data> {
  fetch?(this: Server<Data>, request: Request, server: Server<Data>): Answer | Promise<Answer>
  websocket?: Partial<WebSocketHandler<Data>>
}
type Answer = Response | undefined | void

/**
 * Принимает и возвращает то же, что сам Bun.serve, только путь комнат теперь обслуживаем мы. Размер сообщений
 * и молчание клиента проверяем сами. Получателя, который перестал читать, отключает хозяин, для этого у него
 * должны стоять backpressureLimit и closeOnBackpressureLimit.
 */
export function withRooms<Data = undefined, Path extends string = never>(
  options: Serve.Options<Data, Path>,
  hall = new Hall(steadyClock()),
): Serve.Options<Data, Path> {
  setInterval(() => hall.tick(), TICK_MS).unref()
  const { fetch, websocket = {} } = options as Host<Data>
  /** Обработчик хозяина, который наших сокетов не видит. */
  const theirs = <Rest extends unknown[]>(handler?: (socket: ServerWebSocket<Data>, ...rest: Rest) => void | Promise<void>) =>
    handler && ((socket: ServerWebSocket<Data>, ...rest: Rest) => (visitOf(socket) ? undefined : handler(socket, ...rest)))

  const host: Host<Data> = {
    fetch(request, server) {
      const { pathname } = new URL(request.url)
      if (pathname === PATH) return admit(hall, request, server as unknown as Server<Visit>)
      return fetch ? fetch.call(server, request, server) : new Response(null, { status: 404 })
    },
    websocket: {
      ...websocket,
      drain: theirs(websocket.drain),
      ping: theirs(websocket.ping),
      pong: theirs(websocket.pong),
      open(socket) {
        const visit = visitOf(socket)
        if (!visit) return websocket.open?.(socket)
        visit.guest = hall.open(lineTo(socket), visit.address)
      },
      message(socket, data) {
        const visit = visitOf(socket)
        if (!visit) return websocket.message?.(socket, data)
        // Двоичных сообщений в протоколе нет. Вместо негодного отдаём пустую строку, разбор она не пройдёт.
        const fits = typeof data === 'string' && Buffer.byteLength(data) <= LIMITS.messageBytes
        visit.guest!.hear(fits ? data : '')
      },
      close(socket, code, reason) {
        const visit = visitOf(socket)
        if (!visit) return websocket.close?.(socket, code, reason)
        hall.close(visit.guest!)
      },
    },
  }
  return { ...options, ...host } as Serve.Options<Data, Path>
}

function visitOf(socket: ServerWebSocket<unknown>): Visit | null {
  return socket.data instanceof Visit ? socket.data : null
}

/** Пускает в комнаты или объясняет отказ. */
function admit(hall: Hall, request: Request, server: Server<Visit>): Response | undefined {
  if (isFromSite(request.headers.get('origin'))) return new Response('только для расширения', { status: 403 })
  const address = clientAddress(server.requestIP(request)?.address ?? '', request.headers.get('x-real-ip'))
  if (!hall.hasPlaceFor(address)) return new Response('слишком много соединений', { status: 429 })
  const upgraded = server.upgrade(request, { data: new Visit(address) })
  return upgraded ? undefined : new Response('нужен WebSocket', { status: 426 })
}

function lineTo(socket: ServerWebSocket<unknown>): Line {
  return {
    send: message => void socket.send(JSON.stringify(message)),
    close: () => socket.close(),
  }
}

/** Часы сервера. Поправка времени на машине их не двигает, иначе прыгнули бы все комнаты разом. */
function steadyClock(): () => number {
  const start = Date.now() - performance.now()
  return () => start + performance.now()
}
