import { existsSync } from 'node:fs'
import { basename, dirname, join, relative } from 'node:path'
import type TypeScript from 'typescript'
import { Problem, unpackFiles } from './bundle.ts'
import types from './types.gen.bin' with { type: 'file' }

const unpackTypes = async (cache: string, build: string) => {
  const folder = join(cache, `${build}-types`)
  if (!existsSync(folder)) await unpackFiles(folder, async () => JSON.parse(new TextDecoder().decode(await Bun.zstdDecompress(await Bun.file(types).bytes()))))
  return folder
}

/** What the type checker and an editor need to know about programs. */
const config = (types: string) => ({
  compilerOptions: {
    target: 'esnext',
    module: 'esnext',
    moduleResolution: 'bundler',
    lib: ['esnext'],
    types: [],
    strict: true,
    noEmit: true,
    skipLibCheck: true,
    moduleDetection: 'force',
    resolveJsonModule: true,
    allowImportingTsExtensions: true,
    paths: {
      effect: [join(types, 'effect/index.d.ts')],
      'effect/*': [join(types, 'effect/*.d.ts'), join(types, 'effect/*/index.d.ts')],
      thence: [join(types, 'thence/thence.d.ts')],
    },
  },
  files: ['types', 'globals', 'effect', 'web'].map((name) => join(types, `thence/${name}.d.ts`)),
})

/** Sets a folder up for an editor. */
export const init = async (folder: string, cache: string, build: string) => {
  const own = join(folder, '.thence')
  await Bun.write(join(own, 'tsconfig.json'), JSON.stringify(config(await unpackTypes(cache, build)), null, 2))
  // It has paths of this computer.
  await Bun.write(join(own, '.gitignore'), '*\n')
  const file = join(folder, 'tsconfig.json')
  if (!existsSync(file)) {
    await Bun.write(file, `${JSON.stringify({ extends: './.thence/tsconfig.json', include: ['**/*.ts', '**/*.tsx'] }, null, 2)}\n`)
    console.log('Wrote tsconfig.json. Your editor now knows Effect and thence.')
  } else if ((await Bun.file(file).text()).includes('.thence/tsconfig.json')) console.log('Updated .thence for this version of thence.')
  else console.log(`tsconfig.json was already there, so it was not changed. Add this to it: "extends": "./.thence/tsconfig.json"`)
}

/** Checks the types of a program, and that it gets every service it needs. Resolves with whether it is right. */
export const check = async (main: string, cache: string, build: string): Promise<boolean> => {
  const folder = await unpackTypes(cache, build)
  const ts: typeof TypeScript = (await import(join(folder, 'typescript/typescript.js'))).default
  const base = config(folder)
  const own = ts.findConfigFile(dirname(main), ts.sys.fileExists)
  const read = own ? ts.readConfigFile(own, ts.sys.readFile) : undefined
  const { paths, ...defaults } = base.compilerOptions
  const chosen = read?.config?.compilerOptions ?? {}
  const { options, errors } = ts.convertCompilerOptionsFromJson(
    { ...defaults, ...chosen, lib: defaults.lib, noEmit: true, paths: { ...chosen.paths, ...paths } },
    own ? dirname(own) : dirname(main),
  )

  // A second file looks at the default export, because nothing else says what it has to be.
  const probe = join(dirname(main), `.${basename(main)}.thence.ts`)
  const text = `import type { Effect } from 'effect'
import type { Services } from 'thence'
import type program from './${basename(main)}'
type Result = typeof program extends (...args: any) => infer R ? R : typeof program
export type Is = [Result] extends [Effect.Effect<any, any, any>] ? true : false
export type Missing = Result extends Effect.Effect<any, any, infer R> ? Exclude<R, Services> : never`
  const host = ts.createCompilerHost(options)
  const { getSourceFile, fileExists, readFile } = host
  host.fileExists = (file) => file === probe || fileExists(file)
  host.readFile = (file) => (file === probe ? text : readFile(file))
  host.getSourceFile = (file, ...rest) =>
    file === probe ? ts.createSourceFile(file, text, rest[0]) : getSourceFile(file, ...rest)

  const program = ts.createProgram([...base.files, main, probe], options, host)
  const problems = [...(read?.error ? [read.error] : []), ...errors, ...ts.getPreEmitDiagnostics(program)].filter(({ file }) => file?.fileName !== probe)
  const checker = program.getTypeChecker()
  const file = program.getSourceFile(main)!
  const exported = checker.getSymbolAtLocation(file)?.exports?.get(ts.InternalSymbolName.Default)
  const say = (message: string) => {
    const at = exported?.declarations?.[0]
    problems.push({ category: ts.DiagnosticCategory.Error, code: 0, file, start: at?.getStart() ?? 0, length: at ? 'export default'.length : 0, messageText: message })
  }
  // With errors in the types themselves, what they say about services means nothing.
  if (problems.length === 0) {
    const typeOf = (name: string) =>
      checker.getTypeAtLocation(program.getSourceFile(probe)!.statements.find((s) => ts.isTypeAliasDeclaration(s) && s.name.text === name)!)
    const missing = typeOf('Missing')
    if (!exported || checker.typeToString(typeOf('Is')) !== 'true') say('the default export must be a function* or an Effect')
    else if (!(missing.flags & ts.TypeFlags.Never))
      say(`this program needs services that nobody provides: ${(missing.isUnion() ? missing.types : [missing]).map((type) => checker.typeToString(type)).join(', ')}`)
  }

  const format = { getCanonicalFileName: (path: string) => path, getCurrentDirectory: () => process.cwd(), getNewLine: () => '\n' }
  if (problems.length > 0) {
    const print = process.stdout.isTTY ? ts.formatDiagnosticsWithColorAndContext : ts.formatDiagnostics
    console.log(print(problems, format).trimEnd().replaceAll(' TS0:', ':'))
  } else console.log(`${relative(process.cwd(), main)} is right`)
  return problems.length === 0
}
