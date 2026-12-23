// Все комнаты и все соединения. Про WebSocket ничего не знает, поэтому тесты и модель гоняют его же.
import { LIMITS, type Backup } from '../shared/protocol'
import { Guest } from './guest'
import { Room } from './room'
import { CAPACITY } from './rules'
import type { Line } from './seat'
import { Visitors } from './visitors'

export class Hall {
  readonly visitors: Visitors
  private readonly rooms = new Map<string, Room>()
  private readonly guests = new Set<Guest>()

  constructor(readonly now: () => number) {
    this.visitors = new Visitors(now)
  }

  hasPlaceFor(address: string | null): boolean {
    return this.guests.size < CAPACITY.connections && this.visitors.mayCome(address)
  }

  /** Новое соединение. */
  open(line: Line, address: string | null): Guest {
    const guest = new Guest(this, line, address)
    this.guests.add(guest)
    this.visitors.come(address)
    return guest
  }

  /** Соединение закрылось. */
  close(guest: Guest): void {
    if (!this.guests.delete(guest)) return
    this.visitors.go(guest.address)
    guest.gone()
  }

  find(code: string): Room | undefined {
    return this.rooms.get(code)
  }

  create(): Room | null {
    if (this.rooms.size >= CAPACITY.rooms) return null
    let code = newCode()
    while (this.rooms.has(code)) code = newCode()
    return this.add(code)
  }

  /** Комнату потерял перезапуск сервера, поднимаем её под прежним кодом. */
  revive(code: string, backup: Backup): Room | null {
    if (this.rooms.size >= CAPACITY.rooms) return null
    const room = this.add(code)
    room.restore(backup)
    return room
  }

  /** Звать несколько раз в секунду. */
  tick(): void {
    for (const guest of this.guests) guest.tick()
    for (const [code, room] of this.rooms) {
      if (room.isExpired()) this.rooms.delete(code)
      else room.tick()
    }
    this.visitors.sweep()
  }

  private add(code: string): Room {
    const room = new Room(code, this.now)
    this.rooms.set(code, room)
    return room
  }
}

function newCode(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(LIMITS.codeLength))
  // В алфавите 32 знака, поэтому остаток от деления не перекашивает вероятности.
  return Array.from(bytes, byte => LIMITS.codeAlphabet[byte % LIMITS.codeAlphabet.length]).join('')
}
