// The duplicate finders in compare/ must do the same.
import { afterAll, expect, test } from 'bun:test'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const repo = join(import.meta.dir, '..')
const root = await realpath(await mkdtemp(join(tmpdir(), 'dupes-')))
afterAll(() => rm(root, { recursive: true }))
const folder = join(root, 'files')
const big = 'x'.repeat(3_000_000)
const files = { a: 'same', 'in/b': 'same', c: 'diff', 'in/big': big, big, 'big-end': `${big.slice(1)}y`, empty: '', 'in/empty': '' }
for (const [name, text] of Object.entries(files)) await Bun.write(join(folder, name), text)

const commands = [
  [process.env.THENCE ?? 'dist/thence', 'compare/thence.ts'],
  [process.execPath, 'compare/bun.ts'],
]
for (const command of commands)
  test(`${command.at(-1)} finds duplicates`, async () => {
    const run = async (...args: string[]) => {
      const child = Bun.spawn([...command, ...args], { cwd: repo, env: { ...process.env, XDG_CACHE_HOME: join(root, 'cache') }, stdout: 'pipe', stderr: 'pipe' })
      return [await child.stdout.text(), await child.exited]
    }
    const paths = (...names: string[]) => names.map((name) => `${join(folder, name)}\n`).join('')
    expect(await run(folder)).toEqual([`${paths('a', 'in/b')}\n${paths('big', 'in/big')}`, 0])
    expect(await run(folder, '--min-size', '5')).toEqual([paths('big', 'in/big'), 0])
    expect(await run(folder, '--min-size', '4000000')).toEqual(['no duplicates\n', 0])
    expect((await run(join(folder, 'missing')))[1]).toBe(1)
  }, 30_000)
