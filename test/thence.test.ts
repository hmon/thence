// Runs programs with the built binary, in folders where nothing is installed.
import { afterAll, beforeAll, expect, setDefaultTimeout, test as serial } from 'bun:test'
import { mkdtemp, readdir, readFile, realpath, rm, utimes } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Many programs start at the same time here, next to the type checker.
setDefaultTimeout(60_000)
const test = serial.concurrent
/** `THENCE=/path` tests another build. */
const binary = process.env.THENCE ?? join(import.meta.dir, '../dist/thence')
const root = await realpath(await mkdtemp(join(tmpdir(), 'thence-')))
// Unpacks Effect once, before the tests that run at the same time.
beforeAll(() => run('export default function* () {}'))
afterAll(() => rm(root, { recursive: true }))

type Options = { args?: string[]; env?: Record<string, string>; files?: Record<string, string>; folder?: string }

const start = async (program: string, { args = [], env = {}, files = {}, folder }: Options = {}) => {
  const cwd = folder ?? (await mkdtemp(join(root, 'program-')))
  for (const [name, text] of Object.entries({ 'main.ts': program, ...files })) await Bun.write(join(cwd, name), text)
  const child = Bun.spawn([binary, 'main.ts', ...args], {
    cwd,
    env: { PATH: process.env.PATH, XDG_CACHE_HOME: join(root, 'cache'), ...env },
    stdout: 'pipe',
    stderr: 'pipe',
  })
  return { cwd, child }
}

const run = async (program: string, options?: Options) => {
  const { cwd, child } = await start(program, options)
  return { cwd, ...(await finish(child)) }
}

const finish = async (child: Awaited<ReturnType<typeof start>>['child']) => {
  const [out, err, code] = await Promise.all([child.stdout.text(), child.stderr.text(), child.exited])
  return { out, err, code }
}

/** Resolves with everything printed so far once `text` has been printed. */
const printed = async (reader: { read(): Promise<{ done: boolean; value?: Uint8Array }> }, text: string) => {
  let all = ''
  while (!all.includes(text)) {
    const { done, value } = await reader.read()
    if (done) throw new Error(`stopped before printing ${text}: ${all}`)
    all += new TextDecoder().decode(value)
  }
  return all
}

test('runs a program with services, streams, schemas and its own files', async () => {
  const result = await run(
    `import { Console, Context, Effect as E, Layer, Schema, Stream, pipe } from 'effect'
     import * as Effect from 'effect/Effect'
     import type { Name } from './name.ts'
     import { name } from './name.ts'
     import data from './data.json'
     class Greeter extends Context.Service<Greeter, { hi: (name: Name) => E.Effect<string> }>()('Greeter') {}
     const Live = Layer.succeed(Greeter, { hi: (name) => Effect.succeed('hi ' + name) })
     const User = Schema.Struct({ name: Schema.String, age: Schema.Number })
     export default pipe(E.gen(function* () {
       const greeter = yield* Greeter
       const sum = yield* Stream.runFold(Stream.range(1, 10), () => 0, (a, b) => a + b)
       const user = yield* Schema.decodeUnknownEffect(User)({ name, age: sum })
       yield* Console.log(yield* greeter.hi(user.name), user.age, data.ok, E === Effect || E.succeed === Effect.succeed)
     }), E.provide(Live))`,
    { files: { 'name.ts': `export type Name = string\nexport const name: Name = 'you'`, 'data.json': '{"ok":"json"}' } },
  )
  expect(result).toMatchObject({ out: 'hi you 55 json true\n', err: '', code: 0 })
})

test('runs a plain function*, with plain function* helpers', async () => {
  const program = `import { Console, Data, Effect, FileSystem, Stdio } from 'effect'
     class TooBig extends Data.TaggedError('TooBig')<{ size: number }> {}
     function* sizeOf(path: string) {
       const fs = yield* FileSystem.FileSystem
       const size = Number((yield* fs.stat(path)).size)
       if (size > 5) yield* new TooBig({ size })
       return size
     }
     export default function* () {
       const [path] = yield* (yield* Stdio.Stdio).args
       yield* Console.log(yield* sizeOf(path!))
     }`
  const files = { small: '12345', big: '123456' }
  expect(await run(program, { files, args: ['small'] })).toMatchObject({ out: '5\n', err: '', code: 0 })
  const failed = await run(program, { files, args: ['big'] })
  expect(failed.code).toBe(1)
  expect(failed.out + failed.err).toContain('TooBig')
})

test('makes every call of a function* an effect', async () => {
  const result = await run(await Bun.file(join(import.meta.dir, 'calls.ts')).text())
  expect(result).toMatchObject({ err: '', code: 0 })
  const lines = result.out.trim().split('\n')
  expect(lines.filter((line) => !line.startsWith('ok '))).toEqual([])
  expect(lines.length).toBe(32)
})

test('saves a program, and notices every edit', async () => {
  const cache = join(root, 'cache-edits')
  const program = (text: string) => `import { Console } from 'effect'
import { name } from './name.ts'
import data from './data.json'
export default function* () { yield* Console.log('${text}', name, data.n) }`
  const files = { 'name.ts': `export const name = 'one'`, 'data.json': '{"n":1}' }
  const first = await run(program('a'), { files, env: { XDG_CACHE_HOME: cache } })
  expect(first).toMatchObject({ out: 'a one 1\n', err: '', code: 0 })
  const bundles = async () => (await readdir(join(cache, 'thence'), { recursive: true })).filter((path) => /^\w+-\w+\/\w+\.js$/.test(path))
  const again = async (text: string, changes: Partial<typeof files>) => {
    const { out } = await run(program(text), { files: { ...files, ...changes }, env: { XDG_CACHE_HOME: cache }, folder: first.cwd })
    return [out, (await bundles()).length]
  }
  expect(await again('a', {})).toEqual(['a one 1\n', 1])
  expect(await again('b', {})).toEqual(['b one 1\n', 2])
  expect(await again('b', { 'name.ts': `export const name = 'two'` })).toEqual(['b two 1\n', 3])
  expect(await again('b', { 'data.json': '{"n":2}' })).toEqual(['b one 2\n', 4])
  expect(await again('a', {})).toEqual(['a one 1\n', 4])
})

test('can start many times at once with an empty cache', async () => {
  const env = { XDG_CACHE_HOME: join(root, 'cache-race') }
  const { cwd, child } = await start(`import { Console } from 'effect'\nexport default Console.log('hi')`, { env })
  const others = [1, 2, 3].map(() => Bun.spawn([binary, 'main.ts'], { cwd, env, stdout: 'pipe', stderr: 'pipe' }))
  for (const result of await Promise.all([child, ...others].map(finish))) expect(result).toEqual({ out: 'hi\n', err: '', code: 0 })
  expect((await readdir(join(env.XDG_CACHE_HOME, 'thence'))).length).toBe(2)
})

test('says so when it cannot write to its cache', async () => {
  const result = await run('export default function* () {}', { env: { XDG_CACHE_HOME: '/dev/null' } })
  expect(result).toMatchObject({ out: '', code: 1 })
  expect(result.err).toContain('Set XDG_CACHE_HOME')
})

test('keeps lines, names and paths in errors', async () => {
  const program = `import { Data, Effect } from 'effect'
class Bad extends Data.TaggedError('Bad')<{}> {}
function* fine() {
  yield* Effect.void
}
function* inner(n: number) {
  yield* Effect.void
  if (n > 1) throw new Error('broke')
  yield* new Bad()
}
function* outer(n: number) {
  yield* fine()
  yield* inner(n)
}
export default function* () {
  yield* // a comment that ends the line
    fine()
  yield* Effect.catchTag(outer(1), 'Bad', () => Effect.void)

  yield* outer(2)
}`
  const { cwd, code, out, err } = await run(program)
  expect(code).toBe(1)
  const calls = [...(out + err).matchAll(/at (\w+) \((.*?):(\d+):(\d+)/g)].map(([, name, path, ...at]) => [name, path, at.join(':')])
  const main = `${cwd}/main.ts`
  expect(calls).toEqual([['inner', main, '8:24'], ['outer', main, '13:3'], ['main', main, '20:3']])
  // The line of a finished call must not show up in a later error.
  const later = await run(`import { Effect } from 'effect'
function* fine() {}
export default function* () {
  yield* fine()
  yield* Effect.fail(new Error('later'))
}`)
  expect([...(later.out + later.err).matchAll(/main\.ts:(\d+)/g)].map(([, line]) => line)).toEqual(['5'])
})

test('corrects the column of an error after rewritten code on the same line', async () => {
  const { cwd, out, err } = await run(`import { Effect } from 'effect'
export default function* () { yield* Effect.void; /* é */ const missing: any = undefined; yield* Effect.void; missing.oops() }`)
  const column = `export default function* () { yield* Effect.void; /* é */ const missing: any = undefined; yield* Effect.void; missing.oops() }`.indexOf('oops')
  const found = Number((out + err).match(new RegExp(`${cwd}/main.ts:2:(\\d+)`))?.[1])
  // The engine points at the name or just before or after it.
  expect(Math.abs(found - column)).toBeLessThan(10)
})

test('loads files by a template', async () => {
  const program = `import { Console, Effect, Stdio } from 'effect'
export default function* () {
  const [name] = yield* (yield* Stdio.Stdio).args
  const plugin = yield* Effect.promise(() => import(\`./plugins/\${name}.ts\`))
  yield* Console.log(yield* plugin.run())
}`
  const plugin = (text: string) => `import { Effect } from 'effect'\nexport function* run() { return yield* Effect.succeed('${text}') }`
  const first = await run(program, { files: { 'plugins/a.ts': plugin('A') }, args: ['a'] })
  expect(first).toMatchObject({ out: 'A\n', code: 0 })
  expect(await run(program, { files: { 'plugins/b.ts': plugin('B') }, args: ['b'], folder: first.cwd })).toMatchObject({ out: 'B\n', code: 0 })
  const missing = await run(program, { args: ['c'], folder: first.cwd })
  expect(missing.code).toBe(1)
  expect(missing.out + missing.err).toContain('can load: ./plugins/a.ts, ./plugins/b.ts')
  const free = await run(`const name = './a.ts'\nexport default () => import(name)`)
  expect(free).toMatchObject({ out: '', code: 1 })
  expect(free.err).toContain('fixed path, or a template')
})

test('uses installed packages, with the same Effect, and notices a new version', async () => {
  const manifest = (name: string, version: string) => JSON.stringify({ name, version, main: 'index.js' })
  const packageOf = (version: string) => ({
    'node_modules/old/package.json': manifest('old', version),
    'node_modules/old/index.js': `const os = require('node:os'); exports.version = '${version}'; exports.host = typeof os.cpus + typeof process.pid`,
    'node_modules/@x/fx/package.json': JSON.stringify({ name: '@x/fx', version, type: 'module', main: 'index.js' }),
    'node_modules/@x/fx/index.js': `import { Effect, Option } from 'effect'; export const same = Effect.succeed; export const where = import.meta.url; export const one = Effect.succeed(Option.some(1))`,
  })
  const program = `import { Console, Effect } from 'effect'
import { host, version } from 'old'
import { one, same, where } from '@x/fx'
export default function* () { yield* Console.log(version, host, same === Effect.succeed, (yield* one)._tag, typeof where, typeof process) }`
  const first = await run(program, { files: packageOf('1.0.0') })
  expect(first).toMatchObject({ out: '1.0.0 functionnumber true Some string undefined\n', err: '', code: 0 })
  expect((await run(program, { files: packageOf('2.0.0'), folder: first.cwd })).out).toStartWith('2.0.0')
  const missing = await run(`import x from '@y/none/deep'\nexport default x`)
  expect(missing.err).toContain('thence add @y/none')
})

test('runs JavaScript files', async () => {
  const result = await run(`import main from './main.js'\nexport default main`, {
    files: { 'main.js': `import { Console } from 'effect'\nfunction* two() { return 2 }\nexport default function* () { yield* Console.log(yield* two()) }` },
  })
  expect(result).toMatchObject({ out: '2\n', err: '', code: 0 })
})

test('makes spans when asked to', async () => {
  const program = `import { Console, Effect, Tracer } from 'effect'
const names: string[] = []
const tracer = Tracer.make({ span: (options) => { names.push(options.name); return new Tracer.NativeSpan(options) } })
function* inner() { yield* Effect.void }
function* outer() { yield* inner(); yield* inner() }
export default Effect.withTracer(outer(), tracer).pipe(Effect.flatMap(() => Console.log(names.join())))`
  expect((await run(program, { env: { THENCE_SPANS: '1' } })).out).toBe('outer,inner,inner\n')
  expect((await run(program)).out).toBe('\n')
})

test('knows where its files are, and can await while it loads', async () => {
  const result = await run(`#!/usr/bin/env thence
import { Console } from 'effect'
const later = await Promise.resolve('later')
export default Console.log(import.meta.dir, import.meta.path, import.meta.url, import.meta.main, typeof import.meta.resolve, later)`)
  const path = `${result.cwd}/main.ts`
  expect(result).toMatchObject({ out: `${result.cwd} ${path} file://${path} true function later\n`, err: '', code: 0 })
})

test('can load every module, by name and all at once', async () => {
  const packed = await Bun.zstdDecompress(await Bun.file(join(import.meta.dir, '../src/library.gen.bin')).bytes())
  const names = Object.keys(JSON.parse(packed.toString()).modules).filter((name) => !name.startsWith('thence:'))
  expect(names.length).toBeGreaterThan(580)
  const result = await run(
    `import * as All from 'effect'
     ${names.map((name, i) => `import * as m${i} from '${name}'`).join('\n')}
     export default All.Console.log([${names.map((_, i) => `m${i}`)}].filter((m) => Object.keys(m).length >= 0).length, typeof All.Schema)`,
  )
  expect(result).toMatchObject({ out: `${names.length} object\n`, err: '', code: 0 })
  // All of Effect takes a while to bundle when the other tests run too.
})

test('passes arguments and the environment', async () => {
  const result = await run(
    `import { Config, Console, Effect, Stdio } from 'effect'
     export default Effect.gen(function* () {
       const stdio = yield* Stdio.Stdio
       yield* Console.log(JSON.stringify(yield* stdio.args), yield* Config.String('NAME'), yield* Config.String('DOTENV'))
     })`,
    { files: { '.env': 'DOTENV=file' }, args: ['--version', '-e', '1', '--define', 'x=y', '--', 'main.ts'], env: { NAME: 'env' } },
  )
  expect(result).toMatchObject({ out: '["--version","-e","1","--define","x=y","--","main.ts"] env file\n', err: '', code: 0 })
})

test('reads and writes files', async () => {
  const { cwd, ...result } = await run(
    `import { Console, Effect, FileSystem, Path } from 'effect'
     export default Effect.gen(function* () {
       const fs = yield* FileSystem.FileSystem
       const path = yield* Path.Path
       yield* fs.writeFileString(path.join('.', 'out.txt'), 'written')
       yield* Console.log(yield* fs.readFileString('out.txt'))
     })`,
  )
  expect(result).toEqual({ out: 'written\n', err: '', code: 0 })
  expect(await readFile(join(cwd, 'out.txt'), 'utf8')).toBe('written')
})

test('runs other programs', async () => {
  const result = await run(
    `import { Console, Effect } from 'effect'
     import { ChildProcess, ChildProcessSpawner } from 'effect/process'
     export default Effect.gen(function* () {
       const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
       yield* Console.log(yield* spawner.string(ChildProcess.make('echo', ['from echo'])))
     })`,
  )
  expect(result).toMatchObject({ out: 'from echo\n\n', err: '', code: 0 })
})

test('a failure exits 1 and names the line', async () => {
  const result = await run(`import { Effect } from 'effect'\n\nexport default Effect.fail(new Error('no luck'))`)
  expect(result.code).toBe(1)
  expect(result.out + result.err).toContain('no luck')
  expect(result.out + result.err).toContain(`${result.cwd}/main.ts:3`)
})

for (const signal of ['SIGINT', 'SIGTERM'] as const)
  test(`waits until ${signal}, then runs finalizers`, async () => {
    const { child } = await start(
      `import { Console, Effect } from 'effect'
       export default Console.log('waiting').pipe(
         Effect.flatMap(() => Effect.never),
         Effect.ensuring(Effect.flatMap(Effect.sleep('50 millis'), () => Console.log('finalized'))),
       )`,
    )
    const reader = child.stdout.getReader()
    await printed(reader, 'waiting')
    await Bun.sleep(200)
    expect(child.exitCode).toBeNull()
    child.kill(signal)
    await printed(reader, 'finalized')
    expect(await child.exited).toBe(130)
  })

test('serves HTTP, and finishes open requests on SIGTERM', async () => {
  const { child } = await start(
    `import { Console, Effect, Layer } from 'effect'
     import { FetchHttpClient, HttpClient, HttpServer, HttpServerRequest, HttpServerResponse } from 'effect/http'
     import { httpServer } from 'thence'
     const app = Effect.gen(function* () {
       const request = yield* HttpServerRequest.HttpServerRequest
       if (request.url === '/slow') {
         yield* Console.log('slow started')
         yield* Effect.sleep('300 millis')
       }
       return HttpServerResponse.text('answer to ' + request.url)
     })
     const main = Effect.gen(function* () {
       const { address } = yield* HttpServer.HttpServer
       const url = 'http://127.0.0.1:' + (address as { port: number }).port
       const response = yield* HttpClient.get(url + '/self')
       yield* Console.log(yield* response.text, '<' + url + '>')
       yield* Effect.never
     })
     export default Effect.provide(main, Layer.mergeAll(
       HttpServer.serve(app).pipe(Layer.provideMerge(httpServer({ port: 0, hostname: '127.0.0.1' }))),
       FetchHttpClient.layer,
     ))`,
  )
  const reader = child.stdout.getReader()
  const out = await printed(reader, '>')
  expect(out).toContain('answer to /self')
  const url = /<(.*)>/.exec(out)![1]!
  const slow = fetch(`${url}/slow`).then((response) => response.text())
  await printed(reader, 'slow started')
  child.kill('SIGTERM')
  expect(await slow).toBe('answer to /slow')
  expect(await child.exited).toBe(130)
})

test.each([
  [`import fs from 'node:fs'; export default fs`, 'cannot import node:fs'],
  [`import { serve } from 'bun'; export default serve`, 'cannot import bun'],
  [`import _ from 'lodash'; export default _`, 'cannot find the package lodash'],
  [`export default await import('node:fs')`, 'cannot import node:fs'],
  [`export default require('node:fs')`, 'cannot import node:fs'],
  [`import { x } from './other.ts'; export default x`, 'cannot import node:os'],
  [`import x from 'constructor'; export default x`, 'cannot find the package constructor'],
  [`import { x } from './missing.ts'; export default x`, 'cannot find ./missing.ts'],
  [`import { x } from 'effect/internal/core'; export default x`, 'cannot import effect/internal/core'],
  [`export default await import('node' + ':fs')`, 'import() needs a fixed path'],
  [`export default 42`, 'must be a function* or an Effect'],
  [`export default async function* () {}`, 'must be a function* or an Effect'],
  [`export default (`, 'main.ts:1'],
  [`throw new Error('while loading')`, 'while loading'],
])('%s stops with a message', async (program, message) => {
  const result = await run(program, { files: { 'other.ts': `import os from 'node:os'; export const x = os` } })
  expect(result).toMatchObject({ out: '', code: 1 })
  expect(result.err).toContain(message)
})

test('hides the globals of the host', async () => {
  const names = ['process', 'Bun', 'Buffer', 'fetch', 'WebSocket', 'EventSource', 'Worker', 'global', 'require', 'module']
  const result = await run(
    `import { Console } from 'effect'
     export default Console.log([typeof import.meta.require, ${names.flatMap((name) => [`typeof ${name}`, `typeof globalThis.${name}`])}].join())`,
  )
  expect(result).toMatchObject({ out: 'undefined' + ',undefined'.repeat(2 * names.length) + '\n', err: '', code: 0 })
})

test('runs no code from a bunfig.toml next to the program', async () => {
  const result = await run(`import { Console } from 'effect'\nexport default Console.log('main')`, {
    files: { 'bunfig.toml': 'preload = ["./preload.ts"]', 'preload.ts': `console.log('preloaded')` },
  })
  expect(result).toMatchObject({ out: 'main\n', err: '', code: 0 })
})

test('explains itself without a file, and when the file is missing', async () => {
  const thence = (...args: string[]) => Bun.spawnSync([binary, ...args])
  expect(thence()).toMatchObject({ exitCode: 2 })
  expect(thence().stderr.toString()).toContain('usage: thence <file.ts>')
  expect(thence('nowhere.ts')).toMatchObject({ exitCode: 1 })
  expect(thence('nowhere.ts').stderr.toString()).toContain('cannot find')
})

/** Runs one of thence's own commands in a new folder with `files`. */
const command = async (args: string[], files: Record<string, string>, env: Record<string, string> = {}) => {
  const cwd = await mkdtemp(join(root, 'command-'))
  for (const [name, text] of Object.entries(files)) await Bun.write(join(cwd, name), text)
  const child = Bun.spawn([binary, ...args], { cwd, env: { PATH: process.env.PATH, XDG_CACHE_HOME: join(root, 'cache'), ...env }, stdout: 'pipe', stderr: 'pipe' })
  return { cwd, ...(await finish(child)) }
}

test('checks types, services and the default export', async () => {
  const store = (end: string) => `import { Console, Effect, FileSystem } from 'effect'
import { KeyValueStore } from 'effect/persistence'
function* main() {
  yield* FileSystem.FileSystem
  yield* Console.log(yield* (yield* KeyValueStore.KeyValueStore).size, import.meta.dir)
}
export default ${end}`
  const options = (text: string, args: string) => `export const options = ${text}\nexport default function* (${args}) {}`
  const cases: [string, number, string][] = [
    [store('Effect.provide(main(), KeyValueStore.layerMemory)'), 0, 'main.ts is right'],
    [store('main'), 1, 'main.ts(7,1): error: this program needs services that nobody provides: KeyValueStore'],
    [options(`{ n: Flag.Int('n') }`, '{ n }: Options<typeof options>'), 0, 'is right'],
    [options(`{ n: Flag.Int('n') }`, '{ n }: { n: string }'), 1, 'main.ts(2,1): error: the default export takes something that this program does not give it'],
    [options('{ n: 5 }', ''), 1, 'the exported options must be an object of Argument and Flag values'],
    ['export default function* (name: string) { yield* Console.log(name) }', 1, 'takes something that this program does not give it'],
    ['export default 5', 1, 'the default export must be a function* or an Effect'],
    ['export const a = 1', 1, 'the default export must be a function* or an Effect'],
    [`import { Effect } from 'effect'\nexport default function* () { const n: string = yield* Effect.succeed(1) }`, 1, "main.ts(2,37): error TS2322: Type 'number' is not assignable to type 'string'."],
    [await Bun.file(join(import.meta.dir, '../examples/server.ts')).text(), 0, 'is right'],
  ]
  for (const [program, code, text] of cases) {
    const result = await command(['check', 'main.ts'], { 'main.ts': program })
    expect(result.out + result.err).toContain(text)
    expect(result.code).toBe(code)
  }
})

test('sets a folder up for an editor, and leaves an existing tsconfig.json alone', async () => {
  const { cwd, code } = await command(['init'], { 'main.ts': `import { Effect } from 'effect'\nimport { httpServer } from 'thence'\nexport default Effect.succeed(httpServer)` })
  expect(code).toBe(0)
  const tsc = Bun.spawn([process.execPath, join(import.meta.dir, '../node_modules/typescript/bin/tsc'), '-p', cwd], { stdout: 'pipe' })
  expect([await tsc.stdout.text(), await tsc.exited]).toEqual(['', 0])
  const own = await command(['init'], { 'tsconfig.json': '{}' })
  expect(own.out).toContain('"extends"')
  expect(await readFile(join(own.cwd, 'tsconfig.json'), 'utf8')).toBe('{}')
})

test('adds a package', async () => {
  const { cwd, code } = await command(['add', './local'], { 'local/package.json': '{"name":"local","version":"1.0.0"}', 'package.json': '{}' }, { HOME: root })
  expect(code).toBe(0)
  expect(await readFile(join(cwd, 'package.json'), 'utf8')).toContain('"local"')
})

test('removes what old versions and deleted programs left', async () => {
  const cache = join(root, 'cache-old')
  const env = { XDG_CACHE_HOME: cache }
  await Bun.write(join(cache, 'thence/old/a'), '')
  await Bun.write(join(cache, 'thence/recent/a'), '')
  await utimes(join(cache, 'thence/old'), 1, 1)
  const gone = await run('export default function* () {}', { env })
  expect(await readdir(join(cache, 'thence'))).not.toContain('old')
  expect(await readdir(join(cache, 'thence'))).toContain('recent')
  await rm(join(gone.cwd, 'main.ts'))
  await run('export default function* () {}', { env })
  // The recent version, this version, and the one program that is still there.
  expect((await readdir(join(cache, 'thence'))).length).toBe(3)
})

const packedLibrary = async () => JSON.parse((await Bun.zstdDecompress(await Bun.file(join(import.meta.dir, '../src/library.gen.bin')).bytes())).toString())

test('has all of Effect without an import, when run and when checked', async () => {
  const names = Object.keys((await packedLibrary()).globals)
  expect(names.length).toBeGreaterThan(450)
  const program = `const all: object[] = [${names.join(', ')}]
export default Console.log(all.filter((part) => part !== undefined).length)`
  const { cwd, out, err, code } = await run(program)
  expect({ out, err, code }).toEqual({ out: `${names.length}\n`, err: '', code: 0 })
  const checked = Bun.spawn([binary, 'check', join(cwd, 'main.ts')], { env: { PATH: process.env.PATH, XDG_CACHE_HOME: join(root, 'cache') }, stdout: 'pipe' })
  expect(await checked.stdout.text()).toContain('is right')
})

test('keeps the names of JavaScript, of TypeScript and of the program', async () => {
  const program = `import { twice } from './twice.ts'
import { Array as Arr } from 'effect'
type Query = { a: Record<string, number> }
const Host = 'mine'
class Route { name = 'route' }
var { Scene, ...rest } = { Scene: 1, b: 2 }
const query: Query = { a: Record.map({ x: 1 }, (n) => n + 1) }
const web: number = new Response('hi').status
const list: Array<number> = Array.from([1, 2])
const inner = (Option: string) => Option + { Stream: 'key' }.Stream
export default function* () {
  const sum: number = yield* Stream.runFold(Stream.make(...list), () => 0, (a, b) => a + b)
  const failed: Exit.Exit<never, string> = yield* Effect.exit(Effect.fail('no'))
  yield* Console.log(Host, new Route().name, Scene, rest.b, query.a.x, web, sum, inner('arg'), failed._tag, yield* twice(4), Arr.last(list)._tag, EffectArray.head(list)._tag, pipe(1, Number.isInteger))
}`
  const files = { 'main.ts': program, 'twice.ts': 'export function* twice(n: number) { return (yield* Effect.succeed(n)) * 2 }' }
  const { out, err, code } = await run(program, { files })
  expect({ out, err, code }).toEqual({ out: 'mine route 1 2 2 200 3 argkey Failure 8 Some Some true\n', err: '', code: 0 })
  const checked = await command(['check', 'main.ts'], files)
  expect(checked.out).toBe('main.ts is right\n')
  const wrong = await command(['check', 'main.ts'], { 'main.ts': 'export default Efect.void' })
  expect(wrong.out).toContain("Cannot find name 'Efect'")
})

test('checks the examples', async () => {
  for (const file of ['examples/hello.ts', 'examples/size.ts', 'examples/server.ts', 'examples/dupes.ts', 'examples/fetch.ts', 'test/calls.ts'])
    expect((await command(['check', 'main.ts'], { 'main.ts': await Bun.file(join(import.meta.dir, '..', file)).text() })).out).toBe('main.ts is right\n')
})

test('calls the methods of a service without asking for it first, and lets a program replace the service', async () => {
  const program = `function* sizes() {
  yield* FileSystem.writeFileString('a.txt', 'hello')
  const chunks: Uint8Array[] = yield* Stream.runCollect(FileSystem.stream('a.txt'))
  yield* Stream.run(Stream.make('out\\n'), Stdio.stdout())
  return [yield* FileSystem.readFileString('a.txt'), chunks.length, yield* Path.join('a', 'b'), yield* Path.sep, (yield* Stdio.args).length] as const
}
function* read(): Effect.fn.Return<string, PlatformError.PlatformError, FileSystem.FileSystem> { return yield* FileSystem.readFileString('b.txt') }
export default function* () {
  yield* Console.log(...(yield* sizes()))
  yield* Console.log(yield* read().pipe(Effect.provide(FileSystem.layerNoop({ readFileString: () => Effect.succeed('replaced') }))))
}`
  const { cwd, out, err, code } = await run(program, { args: ['x'] })
  expect({ out, err, code }).toEqual({ out: 'out\nhello 1 a/b / 1\nreplaced\n', err: '', code: 0 })
  expect((await command(['check', 'main.ts'], { 'main.ts': program })).out).toBe('main.ts is right\n')
  expect(await readFile(join(cwd, 'a.txt'), 'utf8')).toBe('hello')
})

test('provides hashing and an HTTP client, unless the program does', async () => {
  const server = Bun.serve({ port: 0, fetch: () => new Response('from the server') })
  try {
    const program = `const fake = Layer.succeed(Digest.Digest, { digest: () => Effect.die('no'), digestHex: () => Effect.succeed('fake') })
function* hash() { return (yield* Digest.digestHex(Digest.sha256, new TextEncoder().encode('abc'))).slice(0, 8) }
export default function* () {
  const response = yield* HttpClient.get('${server.url}')
  const { digestHex } = yield* Digest.Digest
  const asked: string = yield* digestHex(Digest.md5, new Uint8Array())
  yield* Console.log(yield* response.text, yield* hash(), yield* Effect.provide(hash(), fake), asked.slice(0, 8))
}`
    expect(await run(program)).toMatchObject({ out: 'from the server ba7816bf fake d41d8cd9\n', err: '', code: 0 })
    expect((await command(['check', 'main.ts'], { 'main.ts': program })).out).toBe('main.ts is right\n')
  } finally {
    server.stop(true)
  }
})

test('reads the options that a program exports', async () => {
  const program = `export const description = 'Greets'
export const version = '1.2.3'
export const options = { name: Argument.String('name'), times: Flag.Int('times').pipe(Flag.withDefault(1)) }
export default function* ({ name, times }: Options<typeof options>) { yield* Console.log(('hi ' + name + ' ').repeat(times).trim()) }`
  const first = await run(program, { args: ['you', '--times', '2'] })
  expect(first).toMatchObject({ out: 'hi you hi you\n', err: '', code: 0 })
  const again = (...args: string[]) => run(program, { args, folder: first.cwd })
  const help = await again('--help')
  expect(help.code).toBe(0)
  for (const text of ['Greets', 'main [flags] <name>', '--times']) expect(help.out).toContain(text)
  expect((await again('--version')).out).toContain('1.2.3')
  const wrong = await again('you', '--times', 'x')
  expect(wrong.code).toBe(1)
  expect(wrong.out + wrong.err).toContain('--times')
  const outside = await run(`const options = { name: Argument.String('name') }\nexport { options }\nexport default ({ name }: any) => Console.log(name)`, { args: ['me'] })
  expect(outside).toMatchObject({ out: 'me\n', code: 0 })
})

test('finds effects that never run', async () => {
  const program = `import { save } from './save.ts'
let last: Effect.Effect<void> = Effect.void
export default function* () {
  save(1)
  yield* save(2)
  void save(3)
  last = save(4)
  if (Math.random() > 2) Effect.log('no')
  ;[1].forEach((n) => { save(n) })
  Math.random() > 2 && save(5)
  new Map([[1, save(6)]]).get(1)
  new Set([1]).add(2)
  yield* last
}`
  const { out, code } = await command(['check', 'main.ts'], { 'main.ts': program, 'save.ts': `export function* save(n: number) { yield* Effect.void; Console.log(n) }` })
  expect(code).toBe(1)
  expect([...out.matchAll(/(\w+\.ts)\((\d+),\d+\): error: this effect never runs/g)].map(([, file, line]) => `${file}:${line}`).sort()).toEqual(['main.ts:10', 'main.ts:11', 'main.ts:4', 'main.ts:8', 'main.ts:9', 'save.ts:1'])
})

test('finds functions whose effects never run', async () => {
  const program = `function* save(n: number) { yield* Console.log(n) }
export default function* () {
  [1].forEach(function* (n) { yield* save(n) })
  new Set([1]).forEach(save)
  queueMicrotask(() => save(1))
  ;[1].forEach((n) => void save(n))
  ;[1].forEach((n) => [n].push(n))
  yield* Effect.forEach([1], save)
  yield* Effect.all([1].map(save))
  yield* Effect.sync(() => save(1))
}`
  const { out } = await command(['check', 'main.ts'], { 'main.ts': program })
  expect([...out.matchAll(/main\.ts\((\d+),\d+\): error: the effects of this function never run/g)].map(([, line]) => line)).toEqual(['3', '4', '5'])
  expect(out).toContain('Use a for loop with yield*, or Effect.forEach')
  expect(out.trim().split('\n').length).toBe(3)
})

test('runs the server and fetch examples', async () => {
  const example = (name: string) => Bun.file(join(import.meta.dir, `../examples/${name}.ts`)).text()
  const free = Bun.serve({ port: 0, fetch: () => new Response() })
  const port = String(free.port)
  await free.stop(true)
  const server = await start(await example('server'), { args: ['--port', port] })
  await printed(server.child.stdout.getReader(), port)
  try {
    const fetching = await run(await example('fetch'), { args: [`http://localhost:${port}`, 'page.txt'] })
    expect(fetching).toMatchObject({ out: 'saved 15 characters in page.txt\n', err: '', code: 0 })
    expect(await readFile(join(fetching.cwd, 'page.txt'), 'utf8')).toBe('hi from thence\n')
    expect((await readdir(fetching.cwd)).sort()).toEqual(['main.ts', 'page.txt'])
  } finally {
    server.child.kill()
    await server.child.exited
  }
})
