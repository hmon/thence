// Builds dist/thence: one binary holding Bun, every public Effect module and Effect's services for Bun.
import { Glob } from 'bun'
import { readFileSync, rmSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { globalsOf, globalTypes, webTypes } from './globals.ts'
import { direct, directModule } from './services.ts'

const root = dirname(import.meta.dir)
const dist = dirname(Bun.resolveSync('effect', root))
const files = [...new Glob('**/*.js').scanSync(dist)].sort()

/** Every module that `file` loads, itself included. */
const reaches = (() => {
  const js = new Bun.Transpiler({ loader: 'js' })
  const known = new Map<string, readonly string[]>()
  const importsOf = (file: string) => {
    let found = known.get(file)
    if (!found) {
      found = js
        .scanImports(readFileSync(join(dist, file), 'utf8'))
        .filter(({ path }) => path.startsWith('.'))
        .map(({ path }) => join(dirname(file), path))
      known.set(file, found)
    }
    return found
  }
  return (file: string) => {
    const seen = new Set([file])
    for (const next of seen) for (const path of importsOf(next)) seen.add(path)
    return seen
  }
})()

// The two Vite helpers need Vite, and internals are not importable from Effect either.
const isPublic = (file: string) =>
  !/(^|\/)internal\//.test(file) && !['index.js', 'ui/html/HtmlServerVite.js', 'ui/html/MarkdownVite.js'].includes(file)
const specifierOf = (file: string) => 'effect/' + file.replace(/(\/index)?\.js$/, '')
const modules = files.filter(isPublic)

const needs = (services: string[]) => modules.filter((file) => !reaches(file).isDisjointFrom(new Set(services))).map(specifierOf)
const crypto = ['Aead', 'Cipher', 'Digest', 'Kdf', 'KeyAgreement', 'KeyWrap', 'Mac', 'SecureRandom', 'Signature']
const directNames = (which: (module: string) => boolean) => direct.filter(which).map((module) => `thence:${basename(module)}`)
/** What a program gets without asking: the module that exports it as `layer`, and the modules that can need it. */
const layers = {
  'thence:services': needs(['FileSystem.js', 'Path.js', 'Stdio.js', 'Terminal.js', 'process/ChildProcessSpawner.js']).concat('thence', directNames((module) => !module.startsWith('crypto/'))),
  'thence:http': needs(['http/HttpClient.js']),
  'thence:crypto': needs(crypto.map((name) => `crypto/${name}.js`)).concat(directNames((module) => module.startsWith('crypto/'))),
}

// What a program is bundled with. thence unpacks this into its cache folder.
const packages = ['effect', '@effect/platform-bun', '@effect/platform-node-shared', 'ws']
const library: Record<string, string> = {}
for (const name of packages)
  for (const pattern of ['package.json', '*.{js,mjs}', 'dist/**/*.js', 'lib/*.js'])
    for (const path of new Glob(pattern).scanSync(join(root, 'node_modules', name)))
      library[`node_modules/${name}/${path}`] = await Bun.file(join(root, 'node_modules', name, path)).text()
for (const path of ['run.ts', 'calls.ts', 'hidden.ts', 'std.ts']) library[`thence/${path}`] = await Bun.file(join(root, 'src/program', path)).text()

// Precompiled bundles are CommonJS, which has no import.meta. In Bun, this one repeats process.env, which Effect reads too.
const config = 'node_modules/effect/dist/ConfigProvider.js'
if (!library[config]?.includes('...import.meta?.env')) throw new Error(`${config} has changed: check its use of import.meta`)
library[config] = library[config].replace('...import.meta?.env', '')

const globals = globalsOf(dist)
const moduleOf = directModule(dist)
const directModules = Object.fromEntries(direct.map((module) => [basename(module), moduleOf(module)]))
for (const [name, { code }] of Object.entries(directModules)) library[`thence/${name}.js`] = code
for (const [module] of Object.values(globals))
  if (!module.startsWith('thence') && !modules.some((file) => specifierOf(file) === module)) throw new Error(`${module} is not public`)

const packed = await Bun.zstdCompress(
  JSON.stringify({
    files: library,
    modules: {
      effect: 'node_modules/effect/dist/index.js',
      ...Object.fromEntries(modules.map((file) => [specifierOf(file), `node_modules/effect/dist/${file}`])),
      thence: 'thence/std.ts',
      'thence:run': 'thence/run.ts',
      'thence:calls': 'thence/calls.ts',
      'thence:hidden': 'thence/hidden.ts',
      ...Object.fromEntries(Object.keys(directModules).map((name) => [`thence:${name}`, `thence/${name}.js`])),
      'thence:services': 'node_modules/@effect/platform-bun/dist/BunServices.js',
      'thence:http': 'node_modules/effect/dist/http/FetchHttpClient.js',
      'thence:crypto': 'node_modules/@effect/platform-bun/dist/BunCrypto.js',
    },
    effect: (await Bun.file(join(root, 'node_modules/effect/package.json')).json()).version,
    globals,
    layers,
  }),
  { level: 19 },
)
await Bun.write(join(root, 'src/library.gen.bin'), packed)

// What `thence check` and an editor need.
const types: Record<string, string> = {}
const add = async (from: string, pattern: string, to: string) => {
  for (const path of new Glob(pattern).scanSync(join(root, from))) types[`${to}/${path}`] = await Bun.file(join(root, from, path)).text()
}
await add('node_modules/effect/dist', '**/*.d.ts', 'effect')
await add('node_modules/typescript/lib', '{typescript.js,lib.d.ts,lib.*.d.ts}', 'typescript')
await add('src/types', '*.d.ts', 'thence')
await add('src/program', 'types.d.ts', 'thence')
const typescript = join(root, 'node_modules/typescript/lib')
types['thence/effect.d.ts'] = globalTypes(globals, typescript)
for (const [name, direct] of Object.entries(directModules)) types[`thence/${name}.d.ts`] = direct.types
types['thence/web.d.ts'] = webTypes(globals, typescript)
const packedTypes = await Bun.zstdCompress(JSON.stringify(types), { level: 19 })
await Bun.write(join(root, 'src/types.gen.bin'), packedTypes)


// `bun scripts/build.ts linux-x64` builds for another system. Its parser comes from npm, checked against bun.lock.
const target = process.argv[2]
let modulesFolder = root
if (target) {
  const [os, cpu] = target.split('-')
  modulesFolder = join(root, 'dist', `parser-${target}`)
  for (const name of ['package.json', 'bun.lock']) await Bun.write(join(modulesFolder, name), Bun.file(join(root, name)))
  await Bun.$`bun install --frozen-lockfile --ignore-scripts --os=${os} --cpu=${cpu}`.cwd(modulesFolder).quiet()
}
const [native] = new Glob(`node_modules/@oxc-parser/binding-*${target?.startsWith('linux') ? '-gnu' : ''}/*.node`).scanSync(modulesFolder)
if (!native) throw new Error(`no parser for ${target ?? 'this system'}`)
await Bun.write(join(root, 'src/native.gen.ts'), `// Written by scripts/build.ts.\nexport default require(${JSON.stringify(join(modulesFolder, native))})\n`)

const own = await Promise.all([...new Glob('src/*.ts').scanSync(root)].sort().map((path) => Bun.file(join(root, path)).text()))
const build = Bun.hash(Bun.hash(packed).toString() + Bun.hash(packedTypes) + Bun.version + own.join()).toString(36)

const result = await Bun.build({
  entrypoints: [join(root, 'src/main.ts')],
  target: 'bun',
  format: 'esm',
  minify: true,
  bytecode: true,
  splitting: true,
  define: { BUILD: JSON.stringify(build) },
  // A bunfig.toml next to a program could run code before it.
  compile: {
    outfile: join(root, 'dist', target ? `thence-${target}` : 'thence'),
    autoloadBunfig: false,
    ...(target ? { target: `bun-${target}` as Bun.Build.CompileTarget } : {}),
  },
})
// Bun 1.4.4 leaves a copy of itself behind after each compile.
for (const file of new Glob('.*.bun-build').scanSync({ cwd: process.cwd(), dot: true })) rmSync(file)
if (target) rmSync(modulesFolder, { recursive: true })
console.log(`dist/thence${target ? `-${target}` : ''}: ${modules.length} Effect modules, ${layers['thence:services'].length} of them need services`)
if (!result.success) process.exit(1)
