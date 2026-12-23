// Таблица поломок. Каждое важное свойство по очереди ломаем в копии кода и смотрим, какой тест упадёт.
// Свойство, которое не ловит ни один тест, не проверено.
//   bun run tests/broken/run.ts [часть имени]
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { server } from './server'

export interface Breakage {
  /** Свойство, которого не станет. */
  what: string
  /** Файл в src, что в нём найти и на что заменить. */
  edits: [file: string, from: string, to: string][]
}

const ROOT = join(import.meta.dir, '../..')
const COPIED = ['src', 'tests', 'package.json', 'tsconfig.json']
const TIME_LIMIT_MS = 240_000

const [filter = ''] = process.argv.slice(2)
const missed: string[] = []
for (const breakage of server) {
  if (!breakage.what.includes(filter)) continue
  const fell = check(breakage)
  if (fell.length === 0) missed.push(breakage.what)
  const more = fell.length > 4 ? ' и другие' : ''
  console.log(`| ${breakage.what} | ${fell.length || '**0**'} | ${fell.slice(0, 4).join(', ')}${more} |`)
}
console.log(missed.length ? `\nНе поймано ${missed.length}. ${missed.join('. ')}` : '\nПоймано всё')
process.exit(missed.length ? 1 : 0)

/** Какие тесты упали на сломанной копии. */
function check({ what, edits }: Breakage): string[] {
  const copy = mkdtempSync(join(tmpdir(), 'mirix-broken-'))
  try {
    for (const name of COPIED) cpSync(join(ROOT, name), join(copy, name), { recursive: true })
    for (const [file, from, to] of edits) {
      const path = join(copy, 'src', file)
      const text = readFileSync(path, 'utf8')
      if (text.split(from).length !== 2) throw new Error(`«${what}», в ${file} нужное место не одно, ${from}`)
      writeFileSync(path, text.replace(from, () => to))
    }
    const child = Bun.spawnSync(['bun', 'test', 'tests/server'], { cwd: copy, timeout: TIME_LIMIT_MS })
    if (child.exitedDueToTimeout) return ['прогон завис']
    const output = child.stderr.toString()
    const fallen = [...output.matchAll(/^\(fail\) (.+?)(?: \[[\d.]+ms\])?$/gm)].map(found => found[1]!)
    // Код, который не собрался, ничего не доказывает.
    if (child.exitCode !== 0 && fallen.length === 0) throw new Error(`«${what}», прогон не удался, ${output.slice(0, 500)}`)
    return fallen
  } finally {
    rmSync(copy, { recursive: true, force: true })
  }
}
