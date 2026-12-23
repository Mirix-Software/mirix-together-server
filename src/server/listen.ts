// Отдельный сервер, в котором нет ничего, кроме комнат.
import { LIMITS } from '../shared/protocol'
import { withRooms } from './rooms'

/** Столько неполученного копим одному человеку, потом отключаем. */
const BACKLOG_BYTES = 256 * 1024

export function listen(options: { port: number; hostname: string }): Bun.Server<unknown> {
  return Bun.serve(
    withRooms({
      ...options,
      fetch(request: Request) {
        const isHealth = new URL(request.url).pathname === '/health'
        return isHealth ? new Response('ok') : new Response('нет такой страницы', { status: 404 })
      },
      websocket: {
        message() {},
        maxPayloadLength: LIMITS.messageBytes,
        backpressureLimit: BACKLOG_BYTES,
        closeOnBackpressureLimit: true,
      },
    }),
  )
}
