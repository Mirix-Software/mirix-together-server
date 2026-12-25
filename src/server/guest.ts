// Одно соединение. Проверяет, что клиент ведёт себя прилично, и передаёт его слова комнате.
import { LIMITS, type ByeReason, type Hello } from '../shared/protocol'
import type { Hall } from './hall'
import { parseMessage } from './parse'
import type { Room } from './room'
import { KEEP } from './rules'
import type { Line, Seat } from './seat'

export class Guest {
  private room: Room | null = null
  private seat: Seat | null = null
  private dismissed = false
  private heardAt: number
  /** Сколько сообщений ещё можно прислать разом. Запас восстанавливается со временем. */
  private allowance: number = LIMITS.messagesBurst
  private countedAt: number

  constructor(
    private readonly hall: Hall,
    private readonly line: Line,
    readonly address: string | null,
  ) {
    this.heardAt = this.countedAt = hall.now()
  }

  hear(data: string): void {
    if (this.dismissed) return
    this.heardAt = this.hall.now()
    const message = this.mayTalk() ? parseMessage(data) : null
    if (message === null) return this.dismiss('rude')
    if (message === 'version') return this.dismiss('version')
    if (message.t === 'hello') return this.greet(message)

    const { room, seat } = this
    if (!room || !seat) return this.dismiss('rude')
    // Место уже занято новым соединением или человека исключили.
    if (seat.line !== this.line) return
    switch (message.t) {
      case 'act':
        return room.act(seat, message)
      case 'status':
        return room.status(seat, message)
      case 'ping':
        seat.rtt = message.rtt
        return this.line.send({ t: 'pong', c: message.c, s: this.hall.now() })
      case 'name':
        return room.rename(seat, message.name)
      case 'snow':
        return room.snow(seat, message.on)
      case 'snowball':
        return room.snowball(seat, message.to)
      case 'kick':
        return room.kick(message.id)
      case 'leave':
        room.leave(seat)
        return this.line.close()
    }
  }

  dismiss(why: ByeReason): void {
    this.dismissed = true
    this.line.send({ t: 'bye', why })
    this.line.close()
  }

  /** Соединения больше нет. */
  gone(): void {
    if (this.seat?.line === this.line) this.room?.drop(this.seat)
  }

  /** Живой клиент не молчит. Этот уснул или потерял связь, поэтому без прощания, пусть придёт снова. */
  tick(): void {
    if (this.hall.now() - this.heardAt > KEEP.silentMs) this.line.close()
  }

  private greet(hello: Hello): void {
    if (this.seat) return this.dismiss('rude')
    const room = this.findRoom(hello.room)
    if (!(typeof room === 'object')) return this.dismiss(room)
    const seat = room.enter(hello.key, hello.name, this.line, hello.c)
    if (typeof seat === 'string') return this.dismiss(seat)
    this.room = room
    this.seat = seat
  }

  private findRoom(ask: Hello['room']): Room | ByeReason {
    const { hall, address } = this
    const { visitors } = hall
    if (ask.do === 'create') return (visitors.mayCreate(address) && hall.create()) || 'busy'
    // Вернуться можно с любым кодом и любым ключом, поэтому подбор считаем и здесь.
    if (!visitors.mayGuess(address)) return 'busy'
    const room = hall.find(ask.code)
    if (room) return room
    if (ask.do === 'return' && ask.backup) return (visitors.mayCreate(address) && hall.revive(ask.code, ask.backup)) || 'busy'
    visitors.missed(address)
    return 'no-room'
  }

  private mayTalk(): boolean {
    const now = this.hall.now()
    const earned = ((now - this.countedAt) / 1000) * LIMITS.messagesPerSecond
    this.allowance = Math.min(LIMITS.messagesBurst, this.allowance + earned) - 1
    this.countedAt = now
    return this.allowance >= 0
  }
}
