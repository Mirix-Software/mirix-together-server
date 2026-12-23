// Сколько с одного адреса держат соединений, завели комнат и ошиблись кодом. Адреса может не быть, если nginx
// его не передал. Всех таких за одного не считаем, для них действуют только общие пределы.
import { CAPACITY } from './rules'

const MINUTE_MS = 60_000

interface Visitor {
  connections: number
  since: number
  rooms: number
  wrongCodes: number
}

export class Visitors {
  private readonly known = new Map<string, Visitor>()

  constructor(private readonly now: () => number) {}

  mayCome(address: string | null): boolean {
    return this.visitor(address).connections < CAPACITY.connectionsPerAddress
  }

  come(address: string | null): void {
    this.visitor(address).connections++
  }

  go(address: string | null): void {
    this.visitor(address).connections--
  }

  mayCreate(address: string | null): boolean {
    return ++this.visitor(address).rooms <= CAPACITY.newRoomsPerMinute
  }

  mayGuess(address: string | null): boolean {
    return this.visitor(address).wrongCodes < CAPACITY.wrongCodesPerMinute
  }

  missed(address: string | null): void {
    this.visitor(address).wrongCodes++
  }

  /** Забывает тех, кого давно нет. */
  sweep(): void {
    for (const [address, visitor] of this.known) {
      if (visitor.connections <= 0 && this.now() - visitor.since > MINUTE_MS) this.known.delete(address)
    }
  }

  private visitor(address: string | null): Visitor {
    const now = this.now()
    const fresh = { connections: 0, since: now, rooms: 0, wrongCodes: 0 }
    if (address === null) return fresh
    const visitor = this.known.get(address) ?? fresh
    if (now - visitor.since > MINUTE_MS) Object.assign(visitor, { since: now, rooms: 0, wrongCodes: 0 })
    this.known.set(address, visitor)
    return visitor
  }
}
