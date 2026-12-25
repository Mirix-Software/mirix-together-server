// Место участника в комнате. Помнит, что с его плеером и ждёт ли его комната.
import type { Mode, PersonState, ServerMessage, StatusMessage, WaitReason } from '../shared/protocol'
import { PATIENCE } from './rules'

/** Дорога до участника. */
export interface Line {
  send(message: ServerMessage): void
  close(): void
}

const READY: Mode[] = ['moving', 'still']
const ABSENT: Mode[] = ['away', 'stuck']

export class Seat {
  line: Line | null = null
  /** Последнее учтённое действие. */
  seen = 0
  /** Когда он последний раз что-то сделал. Показания, снятые раньше, уже неправда. */
  actedAt = 0
  /** Когда пропала связь. */
  lostAt = 0
  rtt: number | null = null
  /** Покажет снежок, если в него попадут. */
  snow = false
  /** Когда сам последний раз бросил снежок. */
  threwAt = -Infinity

  private status: StatusMessage | null = null
  private heardAt = 0
  /** До какого времени комната ждёт его загрузку. */
  private awaitedUntil: number | null = null
  /** Ждёт только потому, что он перемотал сам. */
  private awaitsSeek = false
  /** Человек решил этого участника не ждать. */
  private excused = false
  private adSince: number | null = null
  /** Уже был готов в нынешнем выборе. */
  private synced = false

  constructor(
    readonly id: string,
    readonly key: string,
    public name: string,
  ) {}

  lose(now: number): void {
    this.line = null
    this.lostAt = now
    this.status = null
    this.awaitedUntil = null
  }

  // Что с его плеером

  /** Запоминает показания. true, если он стал готов и его как раз ждали. */
  hear(status: StatusMessage, sel: number, now: number): boolean {
    const wasAd = this.status?.mode === 'ad'
    this.status = status
    this.heardAt = now
    if (ABSENT.includes(status.mode)) this.awaitedUntil = null
    else if (status.sel !== sel) return false
    else if (READY.includes(status.mode)) return this.becomeReady()
    else if (status.mode === 'ad') this.adSince ??= now
    // Между роликами и перед серией снова грузится, это часть того же ожидания.
    else if (wasAd && this.isAwaited()) this.awaitedUntil = now + PATIENCE.loadingMs
    return false
  }

  /** null, если показаний ещё нет. */
  get mode(): Mode | null {
    return this.status?.mode ?? null
  }

  get isHere(): boolean {
    return this.status !== null && !ABSENT.includes(this.status.mode)
  }

  isReady(sel: number): boolean {
    return this.status !== null && this.status.sel === sel && READY.includes(this.status.mode)
  }

  /** Свежие показания говорят, что плеер в этом состоянии. */
  is(mode: Mode, now: number): boolean {
    return this.status?.mode === mode && now - this.heardAt < PATIENCE.silenceMs
  }

  /** Едет сам по нынешнему выбору. Где он был и когда. null - не едет. */
  runsAt(sel: number, now: number): { position: number; at: number } | null {
    const { status } = this
    if (status?.sel !== sel || status.position === null || !this.is('moving', now)) return null
    return { position: status.position, at: status.at }
  }

  report(): PersonState {
    const { id, line, rtt, status } = this
    return { id, mode: this.mode, position: status?.position ?? null, at: status?.at ?? 0, ping: line ? rtt : null }
  }

  // Ожидание

  /** Почему комната ждёт его прямо сейчас. null - не ждёт. */
  holds(sel: number, now: number): WaitReason | null {
    if (!this.line || this.excused) return null
    const fresh = this.status?.sel === sel && now - this.heardAt < PATIENCE.silenceMs
    const mode = fresh ? this.status!.mode : null
    if (mode === 'ad' && this.isAwaited() && now - (this.adSince ?? now) < PATIENCE.adMs) return 'ad'
    if (this.awaitedUntil === null || now >= this.awaitedUntil) return null
    return mode === 'blocked' ? 'blocked' : 'loading'
  }

  /** Выбрали другое, готовность считаем заново. Кто выбрал, тот точно здесь, даже если плеер ещё молчит. */
  startOver(now: number, isAuthor: boolean): void {
    this.synced = false
    this.excused = false
    this.adSince = null
    const isHere = this.line && (isAuthor || (this.status && this.status.mode !== 'away'))
    this.awaitedUntil = isHere ? now + PATIENCE.loadingMs : null
  }

  awaitStart(now: number): void {
    if (this.line && this.isHere && !this.synced) this.awaitedUntil = now + PATIENCE.loadingMs
  }

  /** Сам попросил подождать, у него грузится новое место. */
  awaitLoading(now: number): void {
    this.awaitsSeek = this.awaitedUntil === null
    this.awaitedUntil = now + PATIENCE.loadingMs
    if (this.status) this.status = { ...this.status, mode: 'loading' }
  }

  /** После него перемотал кто-то ещё, его место больше никому не нужно. */
  forgetSeek(): void {
    if (this.awaitsSeek) this.awaitedUntil = null
    this.awaitsSeek = false
  }

  /** Другие уже готовы, дольше этого его не ждём. Реклама идёт своим сроком. */
  hurry(until: number): void {
    if (this.awaitedUntil !== null && this.status?.mode !== 'ad') this.awaitedUntil = Math.min(this.awaitedUntil, until)
  }

  /** Не ждать, пока сам не догонит. */
  excuse(): void {
    this.excused = true
    this.awaitedUntil = null
  }

  private isAwaited(): boolean {
    return this.synced || this.awaitedUntil !== null
  }

  private becomeReady(): boolean {
    const awaited = this.awaitedUntil !== null
    this.synced = true
    this.excused = false
    this.adSince = null
    this.awaitedUntil = null
    return awaited
  }
}
