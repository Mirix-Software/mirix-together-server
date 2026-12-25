// Комната. Упорядочивает нажатия, ведёт секунду и решает, кого и сколько ждать.
import { LIMITS, type Act, type Backup, type RoomState, type ServerMessage, type StatusMessage, type Wait } from '../shared/protocol'
import { applyDeed, emptyRoom, freeze, positionAt } from '../shared/room'
import { KEEP, PATIENCE } from './rules'
import { Seat, type Line } from './seat'

export class Room {
  state: RoomState = emptyRoom()
  /** Когда связь пропала у последнего. null, пока кто-то есть. */
  private emptySince: number | null
  private readonly seats = new Map<string, Seat>()
  /** Ключи исключённых. Вернуться на своё место после обрыва им нельзя. */
  private readonly expelled = new Set<string>()
  private seatsMade = 0
  /** Когда последний раз сменился выбор. */
  private selectedAt = 0
  /** Нынешнее уже начали смотреть. До этого ждём и тех, кто вошёл только что. */
  private started = false
  private told = { at: 0, text: '', modes: '' }

  constructor(
    readonly code: string,
    private readonly now: () => number,
  ) {
    this.emptySince = now()
  }

  /** Сервер перезапустили, комнату помнит вкладка. */
  restore(backup: Backup): void {
    this.state = { ...this.state, ...backup, at: this.now() }
  }

  isExpired(): boolean {
    if (this.emptySince === null) return false
    return this.now() - this.emptySince > (this.state.film ? KEEP.emptyRoomMs : KEEP.blankRoomMs)
  }

  // Люди

  /** Сажает на своё место, если ключ знаком, иначе на новое. */
  enter(key: string, name: string, line: Line, sent: number): Seat | 'full' | 'kicked' {
    if (this.expelled.has(key)) return 'kicked'
    const seat = [...this.seats.values()].find(one => one.key === key) ?? this.addSeat(key, name)
    if (!seat) return 'full'
    this.replaceLine(seat, line)
    seat.name = name
    this.emptySince = null
    this.told.text = ''
    this.refreshPeople()
    this.publish(seat)
    line.send({ t: 'welcome', code: this.code, me: seat.id, c: sent, s: this.now(), seen: seat.seen, snow: true, room: this.state })
    return seat
  }

  /** Соединение закрылось. Место остаётся за человеком. */
  drop(seat: Seat): void {
    const before = this.state
    seat.lose(this.now())
    this.afterSomeoneLeft(before)
  }

  leave(seat: Seat): void {
    const before = this.state
    seat.line = null
    this.seats.delete(seat.id)
    this.afterSomeoneLeft(before)
  }

  /** Место остаётся тем же, поэтому секунду и ожидания смена имени не трогает. */
  rename(seat: Seat, name: string): void {
    seat.name = name
    this.refreshPeople()
    this.publish()
  }

  kick(id: string): void {
    const seat = this.seats.get(id)
    if (!seat) return
    this.expelled.add(seat.key)
    const { line } = seat
    this.leave(seat)
    line?.send({ t: 'bye', why: 'kicked' })
    line?.close()
  }

  // Снежки

  snow(seat: Seat, on: boolean): void {
    if (seat.snow === on) return
    seat.snow = on
    this.refreshPeople()
    this.publish()
  }

  /** Летит только тому, в кого бросили. Состояния комнаты не меняет. */
  snowball(from: Seat, to: string): void {
    const now = this.now()
    const seat = this.seats.get(to)
    if (!seat?.line || !seat.snow || seat === from || now - from.threwAt < LIMITS.snowballGapMs) return
    from.threwAt = now
    seat.line.send({ t: 'snowball', from: from.id })
  }

  // Что говорят люди

  act(seat: Seat, { n, at, deed }: Act): void {
    if (n <= seat.seen) return
    const now = this.now()
    const before = this.state
    seat.seen = n
    // Два своих нажатия идут в том порядке, в каком человек их сделал, даже если его часы только что поправились.
    seat.actedAt = Math.max(seat.actedAt, Math.min(at, now))
    if (now - at < LIMITS.actAgeMs) this.state = applyDeed(before, deed, seat.id, seat.actedAt, now)

    if (this.state.sel !== before.sel) {
      this.selectedAt = now
      this.started = false
      for (const one of this.seats.values()) one.startOver(now, one === seat)
    }
    if (deed.do === 'play' && deed.go) this.excuseUnready()
    else if (deed.do === 'play' && !before.playing) for (const one of this.seats.values()) one.awaitStart(now)
    if (deed.do === 'seek' && this.state !== before) {
      for (const one of this.seats.values()) one.forgetSeek()
      if (deed.loading) seat.awaitLoading(now)
    }

    this.review()
    if (this.state === before) this.tellState(seat)
    else this.publish()
  }

  status(seat: Seat, status: StatusMessage): void {
    if (status.at < seat.actedAt) return
    const before = this.state
    const now = this.now()
    const isFirst = seat.mode === null
    if (seat.hear(status, before.sel, now)) this.hurryOthers(now)
    if (isFirst && !this.started) seat.awaitStart(now)
    if (status.sel === before.sel && status.duration !== null) {
      // У разных плееров бывает разный монтаж, длину берём по самому длинному.
      const duration = Math.max(status.duration, before.duration ?? 0)
      if (duration !== before.duration) this.state = { ...before, duration }
    }
    this.review()
    if (this.state !== before) this.publish()
  }

  /** Сроки проходят и без сообщений. */
  tick(): void {
    const now = this.now()
    const before = this.state
    this.forgetLost(now)
    this.settleForAuthor(now)
    if (this.state.playing && this.emptySince !== null && now - this.emptySince > KEEP.playingAloneMs) {
      this.state = { ...freeze(this.state, now), playing: false, wait: null }
    }
    this.review()
    if (this.state !== before) this.publish()
    this.tellModes(now)
  }

  // Ожидание

  /** Нажавший уже едет. Всех, кто не готов, больше не ждём, пока они не догонят. */
  private excuseUnready(): void {
    for (const seat of this.seats.values()) if (!seat.isReady(this.state.sel)) seat.excuse()
  }

  private hurryOthers(now: number): void {
    const pressed = this.state.last.play > this.selectedAt
    const until = now + (pressed ? PATIENCE.afterPressMs : PATIENCE.afterFirstMs)
    for (const seat of this.seats.values()) seat.hurry(until)
  }

  /** Приводит ожидание к тому, что с людьми сейчас. */
  private review(): void {
    const now = this.now()
    const room = this.state
    const wait = this.whoWeWaitFor(now)
    if (wait && !room.wait) this.state = { ...freeze(room, now), wait }
    else if (wait && JSON.stringify(wait) !== JSON.stringify(room.wait)) this.state = { ...room, wait }
    else if (!wait && room.wait) {
      this.state = this.followRunner(now) ?? { ...room, wait: null, at: now }
    }
    if (room.playing && !this.state.wait) this.started = true
  }

  private whoWeWaitFor(now: number): Wait | null {
    const room = this.state
    const over = room.duration !== null && positionAt(room, now) >= room.duration - 0.3
    if (!room.playing || !room.film || over) return null

    const seats = [...this.seats.values()]
    const held = seats.map(seat => ({ id: seat.id, why: seat.holds(room.sel, now) }))
    const who = held.filter((one): one is Wait['who'][number] => one.why !== null)
    if (who.length > 0) return { for: 'everyone', who }

    if (this.isAnyoneWatching(now)) return null
    // Не смотрит никто. Секунда идти не должна, иначе все потеряют кусок серии.
    const here = seats.filter(seat => seat.isHere)
    return { for: 'anyone', who: here.map(({ id, mode }) => ({ id, why: mode === 'ad' ? 'ad' : 'loading' })) }
  }

  private isAnyoneWatching(now: number): boolean {
    const { wait, at } = this.state
    const online = [...this.seats.values()].filter(seat => seat.line)
    // Комната только что поехала, показания об этом ещё в пути.
    const starting = wait === null && now - at < PATIENCE.startMs
    if (starting && online.some(seat => seat.mode === null)) return true
    const standingIsFine = starting || wait?.for === 'everyone'
    return online.some(seat => seat.is('moving', now) || (standingIsFine && seat.is('still', now)))
  }

  /** Кто-то уже едет сам. Комната берёт его секунду, чтобы не останавливать его ради общего старта. */
  private followRunner(now: number): RoomState | null {
    const room = this.state
    const couldPass = (Math.max(0, now - room.at) / 1000) * room.speed
    for (const seat of this.seats.values()) {
      const run = seat.runsAt(room.sel, now)
      if (!run) continue
      const at = Math.min(run.at, now)
      const ahead = run.position + ((now - at) / 1000) * room.speed - room.position
      if (ahead > -1 && ahead < couldPass + 1) return { ...room, wait: null, position: run.position, at }
    }
    return null
  }

  /** Автор выбора ушёл или слишком долго молчит. Остальные больше не ждут, что покажет его сайт. */
  private settleForAuthor(now: number): void {
    const { settled, author } = this.state
    if (settled) return
    const gone = author === null || !this.seats.has(author)
    if (gone || now - this.selectedAt > PATIENCE.settleMs) this.state = { ...this.state, settled: true }
  }

  // Места

  private addSeat(key: string, name: string): Seat | null {
    const lost = [...this.seats.values()].filter(seat => !seat.line).sort((a, b) => a.lostAt - b.lostAt)
    // Живому человеку место нужнее, чем тому, кто пропал раньше всех.
    if (this.seats.size >= LIMITS.people && lost[0]) this.seats.delete(lost[0].id)
    if (this.seats.size >= LIMITS.people) return null
    const seat = new Seat(`p${++this.seatsMade}`, key, name)
    this.seats.set(seat.id, seat)
    return seat
  }

  private replaceLine(seat: Seat, line: Line): void {
    const old = seat.line
    seat.line = line
    old?.send({ t: 'bye', why: 'replaced' })
    old?.close()
  }

  private forgetLost(now: number): void {
    for (const seat of this.seats.values()) {
      if (!seat.line && now - seat.lostAt > KEEP.offlineSeatMs) this.leave(seat)
    }
  }

  private afterSomeoneLeft(before: RoomState): void {
    const anyone = [...this.seats.values()].some(seat => seat.line)
    if (!anyone) this.emptySince ??= this.now()
    this.refreshPeople()
    this.review()
    if (this.state !== before) this.publish()
  }

  private refreshPeople(): void {
    const people = [...this.seats.values()].map(({ id, name, line, snow }) => ({ id, name, online: line !== null, ...(snow && { snow }) }))
    this.state = { ...this.state, people }
  }

  // Рассылка

  private publish(except?: Seat): void {
    this.state = { ...this.state, rev: this.state.rev + 1 }
    for (const seat of this.seats.values()) if (seat !== except) this.tellState(seat)
  }

  private tellState(seat: Seat): void {
    seat.line?.send({ t: 'room', seen: seat.seen, room: this.state })
  }

  private tellModes(now: number): void {
    const list = [...this.seats.values()].map(seat => seat.report())
    const text = JSON.stringify(list)
    const modes = list.map(one => `${one.id} ${one.mode}`).join()
    const pause = modes === this.told.modes ? 2000 : 500
    if (text === this.told.text || now - this.told.at < pause) return
    this.told = { at: now, text, modes }
    const message: ServerMessage = { t: 'people', list }
    for (const seat of this.seats.values()) seat.line?.send(message)
  }
}
