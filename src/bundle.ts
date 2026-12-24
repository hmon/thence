import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readdir, rename, rm, stat } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { isBuiltin } from 'node:module'
import { correct } from './columns.ts'
import library from './library.gen.bin' with { type: 'file' }
import { type Rewritten, rewrite } from './rewrite.ts'
import { type Entry, find, hash } from './saved.ts'

type Library = { files: Record<string, string>; modules: Record<string, string>; layers: Record<string, string[]>; effect: string; globals: Record<string, [module: string, name?: string]> }

/** A problem in the program, to print without a stack. */
export class Problem extends Error {}

/** Writes a folder that other starts of thence never see half done. */
export const unpackFiles = async (folder: string, read: () => Promise<Record<string, string>>) => {
  const partial = `${folder}-${randomUUID()}`
  try {
    await Promise.all(Object.entries(await read()).map(([path, text]) => Bun.write(join(partial, path), text)))
  } catch (error) {
    throw new Problem(`cannot save files in ${dirname(folder)}: ${(error as Error).message}. Set XDG_CACHE_HOME to a folder that thence can write to`)
  }
  // Another thence can have been faster. Both wrote the same.
  await rename(partial, folder).catch(() => rm(partial, { recursive: true }))
}
/** Unpacks Effect and thence's own modules, once for each build of thence. */
const unpack = (folder: string) =>
  unpackFiles(folder, async () => {
    const { files, ...rest }: Library = JSON.parse(new TextDecoder().decode(await Bun.zstdDecompress(await Bun.file(library).bytes())))
    return { ...files, 'library.json': JSON.stringify(rest) }
  })

const month = 30 * 24 * 3_600_000
/** Removes what other versions of thence left more than a month ago. */
const removeOld = async (cache: string, build: string) => {
  for (const name of await readdir(cache)) {
    const path = join(cache, name)
    if (!name.startsWith(build) && Date.now() - (await stat(path)).mtimeMs > month) await rm(path, { recursive: true, force: true })
  }
}
/** Removes the saved bundles of programs that no longer exist. */
const removeGone = async (cache: string, build: string) => {
  for (const name of await readdir(cache)) {
    if (!name.startsWith(`${build}-`)) continue
    const entry: Entry | undefined = await Bun.file(join(cache, name, 'entry.json')).json().catch(() => undefined)
    if (entry && !existsSync(entry.main)) await rm(join(cache, name), { recursive: true, force: true })
  }
}

/** Builds one file out of the program and what it uses, and saves it for the next start. */
export const bundle = async (main: string, cache: string, build: string): Promise<string> => {
  const root = join(cache, build)
  await mkdir(cache, { recursive: true, mode: 0o700 }).catch(({ message }) => {
    throw new Problem(`cannot save programs in ${cache}: ${message}. Set XDG_CACHE_HOME to a folder that thence can write to`)
  })
  if (!existsSync(root)) {
    await removeOld(cache, build)
    await unpack(root)
  }
  const { modules, layers, effect, globals }: Omit<Library, 'files'> = await Bun.file(join(root, 'library.json')).json()
  const libraryPath = (specifier: string) => (Object.hasOwn(modules, specifier) ? join(root, modules[specifier]!) : undefined)

  const originals = new Map<string, { text: string; column: Rewritten['column'] }>()
  const patterns: Entry['patterns'] = {}
  let usesPackages = false
  const files: Record<string, string> = {}
  const used = new Set<string>()
  const sources: Entry['sources'] = {}
  let needsModule = false
  let hasOptions = false
  const found = new Set([main])
  for (const file of found) {
    const bytes = await Bun.file(file).bytes()
    sources[file] = hash(bytes)
    const loader = /\.([mc]?[jt]s|[jt]sx)$/.exec(file)?.[1]?.replace(/^[mc]/, '') as Bun.JavaScriptLoader | undefined
    if (!loader) continue
    // Bun cannot scan a file that starts with `#!`.
    const text = new TextDecoder().decode(bytes).replace(/^#!/, '//')
    let rewritten: Rewritten
    try {
      rewritten = rewrite(file, text, { isMain: file === main, libraryPath, find, globals })
    } catch (error) {
      throw error instanceof SyntaxError ? new Problem(error.message) : error
    }
    files[file] = rewritten.code
    originals.set(file, { text, column: rewritten.column })
    for (const [pattern, matches] of Object.entries(rewritten.patterns)) {
      patterns[pattern] = matches
      for (const path of matches) found.add(path)
    }
    needsModule ||= rewritten.needsModule
    if (file === main && rewritten.exports.includes('options')) hasOptions = true
    for (const module of rewritten.globals) used.add(module)
    // Unlike the syntax tree, this leaves out imports that only types use.
    for (const { path } of new Bun.Transpiler({ loader }).scanImports(text)) {
      if (/^\.{0,2}\//.test(path)) {
        try {
          found.add(Bun.resolveSync(path, dirname(file)))
        } catch {
          throw new Problem(`cannot find ${path}, imported by ${file}`)
        }
      } else if (path === 'effect') {
        for (const name of rewritten.names?.map((name) => `effect/${name}`) ?? Object.values(layers).flat()) used.add(name)
      } else if (libraryPath(path) && !path.startsWith('thence:')) used.add(path)
      else if (isBuiltin(path) || path === 'bun' || path.startsWith('bun:'))
        throw new Problem(`cannot import ${path} in ${file}: a program reaches the host through Effect's services`)
      else if (/^effect(\/|$)/.test(path)) throw new Problem(`cannot import ${path} in ${file}: Effect ${effect} has no such public module`)
      else {
        try {
          Bun.resolveSync(path, dirname(file))
        } catch {
          throw new Problem(`cannot find the package ${path}, imported by ${file}. Install it with: thence add ${/^(@[^/]+\/)?[^/]+/.exec(path)![0]}`)
        }
        usesPackages = true
      }
    }
  }

  if (hasOptions) used.add('effect/cli/Command')
  const provided = Object.keys(layers).filter((layer) => layers[layer]!.some((name) => used.has(name)))
  const start = join(root, `start-${hash(main)}.ts`)
  files[start] = `import * as program from ${JSON.stringify(main)}
import { run } from ${JSON.stringify(libraryPath('thence:run'))}
${provided.map((layer, i) => `import { layer as layer${i} } from ${JSON.stringify(libraryPath(layer))}`).join('\n')}
${hasOptions ? `import * as cli from ${JSON.stringify(libraryPath('effect/cli/Command'))}` : ''}
run(program, ${JSON.stringify(main)}, [${provided.map((_, i) => `layer${i}`)}]${hasOptions ? ', cli' : ''})`

  const folder = join(cache, `${build}-${hash(main)}`)
  const name = hash(JSON.stringify(sources))
  /** Makes errors show the program's files as they were written, under their own paths. */
  const readable = (map: { sources: string[]; sourcesContent: (string | null)[]; mappings: string }) => {
    map.sources = map.sources.map((source) => resolve(source))
    map.sourcesContent = map.sources.map((source) => originals.get(source)?.text ?? null)
    map.mappings = correct(map.mappings, map.sources.map((source) => originals.get(source)?.column))
    return JSON.stringify(map)
  }
  /** Packages get the same Effect as the program, whatever version they would find themselves. */
  const sameEffect: Bun.BunPlugin = {
    name: 'same-effect',
    setup: (build) =>
      void build.onResolve({ filter: /^effect(\/|$)/ }, ({ path, importer }) => {
        const found = libraryPath(path)
        if (!found) throw new Error(`${importer} needs ${path}, which Effect ${effect} does not have`)
        return { path: found }
      }),
  }
  const compile = (format: 'esm' | 'cjs') =>
    Bun.build({
      entrypoints: [start],
      files,
      target: 'bun',
      // With names kept, so that errors stay readable.
      minify: { whitespace: true, syntax: true },
      sourcemap: 'linked',
      naming: { entry: `${name}.[ext]`, asset: `${name}-[name]-[hash].[ext]` },
      plugins: usesPackages ? [sameEffect] : [],
      ...(format === 'esm' ? { format } : { format, bytecode: true }),
    })
  let result: Bun.BuildOutput
  try {
    result = await compile(needsModule ? 'esm' : 'cjs').catch((error) => {
      // A package can have a top-level await too.
      if (usesPackages && !needsModule) return compile('esm')
      throw error
    })
    if (usesPackages && !needsModule && (await result.outputs[0]!.text()).includes('import.meta')) result = await compile('esm')
  } catch (error) {
    throw error instanceof AggregateError ? new Problem(error.errors.map(({ message, position }) => `${message}${position ? ` (${position.file}:${position.line})` : ''}`).join('\n')) : error
  }
  if (usesPackages) {
    const map = await result.outputs.find(({ kind }) => kind === 'sourcemap')!.json()
    for (const source of map.sources.map((source: string) => resolve(source))) {
      if (originals.has(source) || source === start || source.startsWith(root)) continue
      // A package only changes with its version, unless it is a linked folder.
      const inPackage = /^.*\/node_modules\/(@[^/]+\/)?[^/]+/.exec(source)
      const file = inPackage ? join(inPackage[0], 'package.json') : source
      sources[file] ??= hash(await Bun.file(file).bytes())
    }
  }
  await Promise.all(
    result.outputs.map(async (output) =>
      Bun.write(join(folder, basename(output.path)), output.kind === 'sourcemap' ? readable(await output.json()) : output),
    ),
  )
  const entry = join(folder, `${randomUUID()}.json`)
  await Bun.write(entry, JSON.stringify({ main, bundle: join(folder, `${name}.js`), sources, patterns } satisfies Entry))
  await rename(entry, join(folder, 'entry.json'))

  await removeGone(cache, build)
  // Bundles of earlier edits. A program that is just starting can still need the last ones.
  for (const old of await readdir(folder)) {
    const path = join(folder, old)
    if (old !== 'entry.json' && !old.startsWith(name) && Date.now() - (await stat(path)).mtimeMs > 3_600_000) await rm(path, { force: true })
  }
  return join(folder, `${name}.js`)
}
