// PORT=8080 HOST=127.0.0.1 bun run src/server/main.ts
import { listen } from './listen'

const server = listen({ port: Number(process.env.PORT ?? 8080), hostname: process.env.HOST ?? '127.0.0.1' })
console.log(`Сервер комнат слушает ${server.hostname}:${server.port}`)

// В контейнере процесс первый, и без этого docker ждал бы его десять секунд.
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => process.exit(0))
