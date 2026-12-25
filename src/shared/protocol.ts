// Всё, что ходит между расширением и сервером. JSON-текст, одно сообщение в одном кадре WebSocket.
// Адрес wss://<сервер>/ws/v3. Время везде в миллисекундах по часам сервера, секунды серии дробные.

export const PROTOCOL = 1

/** Пункт меню или его аналог. Люди сравниваются по key, показывается label. */
export interface Item {
  /** Одинаков у всех на этом сайте и не меняется от загрузки к загрузке. */
  key: string
  label: string
}

export interface Film {
  /** Один на все серии и зеркала сайта, например `animego:1234`. */
  id: string
  title: string
  /** Адрес, по которому друг попадёт на тот же фильм. Только https, без личных параметров. */
  url: string
}

/** Три части общего выбора. Каждая меняется отдельно от остальных. */
export type Part = 'episode' | 'dub' | 'player'

/** Что выбрано. null значит, что сайт про эту часть ничего не знает, её не синхронизируем. */
export type Selection = Record<Part, Item | null>

// Состояние комнаты

export interface RoomState {
  /** Растёт с каждым изменением. Состояние с тем же или меньшим номером клиент пропускает. */
  rev: number
  people: Person[]
  /** null, пока в комнате ещё ничего не открыли. */
  film: Film | null

  /** Общий выбор. Если у кого-то части нет или она не работает, замена остаётся его личным делом. */
  picked: Selection
  /** Номер выбора. Растёт, когда меняется любая его часть. */
  sel: number
  /** С какого номера выбора идёт нынешняя серия. Перемотка для прошлой серии сюда не попадёт. */
  episodeSel: number
  /** Кто выбирал последним. Его сайт решает, чем заменить то, чего не оказалось. */
  author: string | null
  /** Сайт автора показал итог. До этого общими могут стать и другие части, если чего-то не оказалось. */
  settled: boolean
  /** Серию включил сам плеер в конце прошлой, а не человек. */
  auto: boolean

  /** Чего хотят люди. Ожидание рекламы или загрузки этого поля не меняет. */
  playing: boolean
  /** Кого и почему ждёт комната. Пока не null, секунда стоит. */
  wait: Wait | null
  /** Секунда серии в момент `at`. */
  position: number
  at: number
  speed: number
  /** Длина серии, если её уже кто-то сообщил. */
  duration: number | null

  /** Когда люди последний раз меняли каждое поле. Более раннее нажатие, дошедшее позже, его не перебьёт. */
  last: Record<Register, number>
}

export type Register = Part | 'film' | 'play' | 'seek' | 'speed'

export interface Person {
  id: string
  name: string
  online: boolean
  /** Снежок в него долетит и будет виден. Нет поля - бросать незачем. */
  snow?: boolean
}

export interface Wait {
  /** everyone - старт, когда готовы все из who. anyone - стоят все, старт по первому готовому. */
  for: 'everyone' | 'anyone'
  who: { id: string; why: WaitReason }[]
}

export type WaitReason = 'loading' | 'ad' | 'blocked'

/** Что сейчас с плеером участника. */
export type Mode =
  | 'moving' // кадры идут
  | 'still' // стоит, данные есть, может пойти сразу
  | 'idle' // заставка, видео ещё не запускали
  | 'loading' // грузится, перематывается или переключает серию
  | 'ad' // идёт реклама
  | 'blocked' // браузер не разрешил звук без нажатия
  | 'away' // на другой странице
  | 'stuck' // повторить общий выбор не вышло, ждём человека

// Клиент -> сервер

export type ClientMessage = Hello | Act | StatusMessage | Ping | Rename | Snow | Throw | Kick | Leave

/** Первое сообщение в каждом соединении. Ответ `welcome` или `bye`. */
export interface Hello {
  t: 'hello'
  v: typeof PROTOCOL
  name: string
  /** Секрет, который клиент придумал при входе. По нему сервер узнаёт хозяина места, даже если ответ потерялся. */
  key: string
  /** Часы клиента в момент отправки, вернутся в `welcome`. */
  c: number
  room:
    | { do: 'create' }
    | { do: 'join'; code: string }
    /** Вернуться на своё место после обрыва. backup нужен, если сервер перезапустили и комнаты уже нет. */
    | { do: 'return'; code: string; backup: Backup | null }
}

/** Комната глазами клиента. Секунда пересчитана на момент отправки, чужие часы сюда не попадают. */
export interface Backup {
  film: Film
  picked: Selection
  playing: boolean
  position: number
  speed: number
}

/** Нажатие человека или факт от сайта. Повторяется после обрыва, пока сервер не подтвердит номер в `seen`. */
export interface Act {
  t: 'act'
  /** Номер у этого участника, только растёт. Повтор с тем же номером ничего не меняет. */
  n: number
  /** Когда нажали. Сервер не верит будущему и тому, что старше минуты. */
  at: number
  deed: Deed
}

export type Deed =
  /** go - плеер нажавшего готов. Он едет сразу, никого не дожидаясь, остальные догонят. */
  | { do: 'play'; go: boolean }
  /** position - где встал плеер нажавшего. Комната встаёт там же, чтобы его не двигать. */
  | { do: 'pause'; position: number | null }
  /** loading - у самого нажавшего новое место ещё грузится, комната подождёт его. */
  | { do: 'seek'; to: number; sel: number; loading: boolean }
  | { do: 'speed'; value: number }
  | { do: 'pick'; part: Part; item: Item }
  /** Комната переходит на страницу участника. */
  | { do: 'watch'; film: Film; picked: Selection; playing: boolean; position: number; duration: number | null }
  /** Серия кончилась, и плеер сам включил следующую. Действует, только если серию за это время никто не сменил. */
  | { do: 'next'; sel: number; episode: Item }
  /** Сайт автора выбора закончил переключение и показал вот это. null значит «общее оставить как есть». */
  | { do: 'settle'; sel: number; shown: Selection }

/** При каждой смене mode и раз в две секунды, пока видео идёт. */
export interface StatusMessage {
  t: 'status'
  /** К какому выбору относится. */
  sel: number
  mode: Mode
  position: number | null
  /** Когда снято. Снятое раньше последнего нажатия этого человека сервер пропускает. */
  at: number
  duration: number | null
}

/** Раз в секунду, на паузе раз в три, и сразу после каждого нажатия. Заодно держит service worker живым. */
export interface Ping {
  t: 'ping'
  c: number
  /** Свой недавний круг до сервера, мс. Его показывают остальным. */
  rtt: number | null
}

/** Новое имя того, кто это прислал. Чужое имя назвать нечем. */
export interface Rename {
  t: 'name'
  name: string
}

/** Покажу ли я снежок. Пока участник этого не сказал, в него не бросают. Говорить, только если в `welcome` есть snow. */
export interface Snow {
  t: 'snow'
  on: boolean
}

/** Бросить снежок в участника. Комнату и видео бросок не трогает. */
export interface Throw {
  t: 'snowball'
  to: string
}

export interface Kick {
  t: 'kick'
  id: string
}

export interface Leave {
  t: 'leave'
}

// Сервер -> клиент

export type ServerMessage = Welcome | RoomMessage | PeopleMessage | Pong | Hit | Bye

export interface Welcome {
  t: 'welcome'
  code: string
  me: string
  c: number
  s: number
  seen: number
  /** Сервер знает про снежки. Старый об этом молчит, и такие сообщения для него мусор. */
  snow?: boolean
  room: RoomState
}

/** Полное состояние после каждого изменения. Разниц нет, поэтому потерять кусок нельзя. */
export interface RoomMessage {
  t: 'room'
  /** Последнее учтённое нажатие получателя. Всё до него включительно больше не повторять. */
  seen: number
  room: RoomState
}

/** Состояние плееров, не чаще двух раз в секунду и не реже раза в две, пока что-то меняется. Нужно только панели. */
export interface PeopleMessage {
  t: 'people'
  list: PersonState[]
}

export interface PersonState {
  id: string
  /** null, если участник без связи или ещё ничего не сообщил. */
  mode: Mode | null
  position: number | null
  /** Когда снята position. */
  at: number
  /** Круг участника до сервера, мс. */
  ping: number | null
}

export interface Pong {
  t: 'pong'
  c: number
  s: number
}

/** В получателя попал снежок. */
export interface Hit {
  t: 'snowball'
  from: string
}

/** Сервер закрывает соединение и объясняет почему. Возвращаться самому после `bye` нельзя. */
export interface Bye {
  t: 'bye'
  why: ByeReason
}

export type ByeReason =
  | 'no-room' // комнаты с таким кодом нет
  | 'full' // уже десять человек
  | 'kicked'
  | 'replaced' // то же место заняло новое соединение
  | 'busy' // сервер не принимает новые комнаты или с этого адреса слишком много попыток
  | 'version' // протокол расширения устарел
  | 'rude' // слишком много сообщений или мусор вместо них

/** Пределы, которые проверяют обе стороны. */
export const LIMITS = {
  people: 10,
  codeLength: 6,
  /** Без похожих знаков 0, O, 1 и I. */
  codeAlphabet: '23456789ABCDEFGHJKLMNPQRSTUVWXYZ',
  name: 40,
  /** Длина секрета места, от и до. */
  seatKeyMin: 20,
  seatKeyMax: 80,
  key: 200,
  label: 200,
  url: 1000,
  messageBytes: 8192,
  messagesPerSecond: 20,
  messagesBurst: 60,
  positionSeconds: 86_400,
  speedMin: 0.25,
  speedMax: 4,
  /** Нажатие старше этого после возвращения связи уже не применяется. */
  actAgeMs: 60_000,
  /** Чаще один человек снежки не бросает. */
  snowballGapMs: 1500,
} as const

/** Управляющие знаки и смена направления письма, ими подделывают чужие имена. */
const INVISIBLE = /[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu

/** Имя, каким его увидят все. Пустая строка значит, что имени нет. */
export function cleanName(name: string): string {
  return name.replace(INVISIBLE, '').trim()
}
