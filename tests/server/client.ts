// Клиент для тестов. Говорит с настоящим сервером по настоящему WebSocket.
import type { ClientMessage, Deed, Hello, RoomState, ServerMessage } from '../../src/shared/protocol'

export const KEY = 'секрет-первого-человека'

export class Client {
  readonly heard: ServerMessage[] = []
  closed = false
  private readonly socket: WebSocket
  readonly opened: Promise<void>
  private n = 0

  constructor(port: number, headers: Record<string, string> = {}) {
    this.socket = new WebSocket(`ws://127.0.0.1:${port}/ws/v3`, { headers } as never)
    this.opened = new Promise((resolve, reject) => {
      this.socket.onopen = () => resolve()
      this.socket.onerror = () => reject(new Error('соединение не открылось'))
    })
    this.opened.catch(() => {})
    this.socket.onmessage = event => void this.heard.push(JSON.parse(String(event.data)))
    this.socket.onclose = () => void (this.closed = true)
  }

  async raw(text: string | Uint8Array): Promise<void> {
    await this.opened
    this.socket.send(text)
  }

  say(message: ClientMessage): Promise<void> {
    return this.raw(JSON.stringify(message))
  }

  async hello(room: Hello['room'], key = KEY, name = 'Аня'): Promise<this> {
    await this.say({ t: 'hello', v: 1, name, key, c: 1, room })
    await this.until(() => this.closed || this.heard.length > 0)
    return this
  }

  /** Нажатие прямо сейчас. */
  act(deed: Deed, more: { n?: number; at?: number } = {}): Promise<void> {
    this.n = more.n ?? this.n + 1
    return this.say({ t: 'act', n: this.n, at: more.at ?? Date.now(), deed })
  }

  async status(mode: 'moving' | 'still' | 'loading' | 'ad', position = 0, sel = this.room.sel): Promise<void> {
    await this.say({ t: 'status', sel, mode, position, at: Date.now(), duration: 1400 })
  }

  /** Служебный кадр WebSocket, не наше сообщение. */
  frame(): void {
    ;(this.socket as unknown as { ping(): void }).ping()
  }

  close(): void {
    this.socket.close()
  }

  get welcome(): Extract<ServerMessage, { t: 'welcome' }> {
    const found = this.heard.find(message => message.t === 'welcome')
    if (!found) throw new Error(`не впустили, ${JSON.stringify(this.heard)}`)
    return found
  }

  get bye(): string | null {
    return this.heard.find(message => message.t === 'bye')?.why ?? null
  }

  get room(): RoomState {
    return this.heard.findLast(message => message.t === 'room' || message.t === 'welcome')!.room
  }

  get seen(): number {
    return this.heard.findLast(message => message.t === 'room' || message.t === 'welcome')!.seen
  }

  async until(test: () => boolean, what = 'не дождались'): Promise<void> {
    const end = Date.now() + 2000
    while (!test()) {
      if (Date.now() > end) throw new Error(`${what}. Последнее сообщение ${JSON.stringify(this.heard.at(-1))}`)
      await Bun.sleep(2)
    }
  }
}

export const film = { id: 'animego:1', title: 'Фрирен', url: 'https://animego.test/1' }
export const item = (key: string) => ({ key, label: key })
export const picked = (episode: string) => ({ episode: item(episode), dub: item('dub'), player: item('kodik') })
export const watch = (playing = true, position = 100): Deed => ({ do: 'watch', film, picked: picked('1'), playing, position, duration: 1400 })
