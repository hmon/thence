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

/** The places that make an effect and do nothing with it, with what to say about them. */
const forgotten = (ts: typeof TypeScript, checker: TypeScript.TypeChecker, source: TypeScript.SourceFile): [TypeScript.Expression, string][] => {
  const found: [TypeScript.Expression, string][] = []
  const isEffect = (type: TypeScript.Type): boolean =>
    type.isUnion() ? type.types.some(isEffect) : checker.getPropertyOfType(type, '~effect/Effect') !== undefined
  const visit = (node: TypeScript.Node) => {
    if (ts.isExpressionStatement(node)) {
      const { expression } = node
      const operator = ts.isBinaryExpression(expression) ? expression.operatorToken.kind : ts.SyntaxKind.Unknown
      const isAssignment = operator >= ts.SyntaxKind.FirstAssignment && operator <= ts.SyntaxKind.LastAssignment
      if (!isAssignment && !ts.isYieldExpression(expression) && isEffect(checker.getTypeAtLocation(expression))) found.push([expression, 'this effect never runs. Put yield* before it, or void if that is intended'])
    }
    // Such as `list.forEach(function* …)`: what takes the function ignores what it returns.
    if (ts.isCallExpression(node))
      for (const argument of node.arguments) {
        if (!checker.getContextualType(argument)) continue
        const ignores = (type: TypeScript.Type) => {
          const signatures = type.getCallSignatures()
          return signatures.length > 0 && signatures.every((signature) => (signature.getReturnType().flags & ts.TypeFlags.Void) !== 0)
        }
        const expected = checker.getNonNullableType(checker.getContextualType(argument)!)
        if (!(expected.isUnion() ? expected.types.every(ignores) : ignores(expected))) continue
        if (checker.getTypeAtLocation(argument).getCallSignatures().some((signature) => isEffect(signature.getReturnType()))) {
          const isLoop = ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'forEach'
          found.push([argument, `the effects of this function never run. ${isLoop ? 'Use a for loop with yield*, or Effect.forEach' : 'What it is given to ignores what it returns'}`])
        }
      }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return found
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
import type { Command } from 'effect/cli'
import type { Options, Services } from 'thence'
import type program from './${basename(main)}'
import type * as all from './${basename(main)}'
type Result = typeof program extends (...args: any) => infer R ? R : typeof program
type Given = typeof all extends { options: infer O } ? (O extends Command.Command.Config ? [Options<O>] : 'wrong') : []
export type Is = [Result] extends [Effect.Effect<any, any, any>] ? true : false
export type HasOptions = Given extends 'wrong' ? false : true
export type Fits = typeof program extends (...args: infer P) => any ? (Given extends P ? true : false) : true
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
  for (const source of program.getSourceFiles())
    if (!source.isDeclarationFile && source.fileName !== probe && !source.fileName.includes('/node_modules/'))
      for (const [node, messageText] of forgotten(ts, checker, source))
        problems.push({ category: ts.DiagnosticCategory.Error, code: 0, file: source, start: node.getStart(source), length: node.getEnd() - node.getStart(source), messageText })
  // With errors in the types themselves, what they say about services means nothing.
  if (problems.length === 0) {
    const typeOf = (name: string) =>
      checker.getTypeAtLocation(program.getSourceFile(probe)!.statements.find((s) => ts.isTypeAliasDeclaration(s) && s.name.text === name)!)
    const is = (name: string) => checker.typeToString(typeOf(name)) === 'true'
    const missing = typeOf('Missing')
    if (!exported || is('Is') === false) say('the default export must be a function* or an Effect')
    else if (is('HasOptions') === false) say('the exported options must be an object of Argument and Flag values')
    else if (is('Fits') === false) say('the default export takes something that this program does not give it. A program gets the values of its exported options, and nothing else')
    // A `yield*` of an `any` can need anything, so that says nothing.
    else if (!(missing.flags & (ts.TypeFlags.Never | ts.TypeFlags.Unknown | ts.TypeFlags.Any)))
      say(`this program needs services that nobody provides: ${(missing.isUnion() ? missing.types : [missing]).map((type) => checker.typeToString(type)).join(', ')}`)
  }

  const format = { getCanonicalFileName: (path: string) => path, getCurrentDirectory: () => process.cwd(), getNewLine: () => '\n' }
  if (problems.length > 0) {
    const print = process.stdout.isTTY ? ts.formatDiagnosticsWithColorAndContext : ts.formatDiagnostics
    console.log(print(problems, format).trimEnd().replaceAll(' TS0:', ':'))
  } else console.log(`${relative(process.cwd(), main)} is right`)
  return problems.length === 0
}
