// Decides which name each part of Effect has in a program that imports nothing.
import { Glob } from 'bun'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import ts from 'typescript'
import { direct } from './services.ts'

/** A global name, the module it stands for, and the export to take when it is not the whole module. */
export type Globals = Record<string, [module: string, name?: string]>

/** Two parts of Effect with the same name: the one that has it as it is. The other one starts with its folder, as in `UiCommand`. */
const winners: Record<string, string> = { Command: 'cli', Prompt: 'cli', Chat: 'chat', Model: 'schema' }

const capital = (text: string) => text.replace(/(?:^|[-/])(\w)/g, (_, letter: string) => letter.toUpperCase())

export const globalsOf = (dist: string): Globals => {
  const host = new Set(Object.getOwnPropertyNames(globalThis))
  const globals: Globals = {}
  const add = (name: string, module: string, exported?: string) => {
    if (globals[name]) throw new Error(`two modules are called ${name}: ${globals[name][0]} and ${module}. Add it to winners in scripts/globals.ts`)
    globals[name] = exported ? [module, exported] : [module]
  }
  const indexes = [...new Glob('**/index.js').scanSync(dist)].filter((file) => !file.includes('internal/'))
  // Effect's main modules get their names first.
  for (const index of indexes.sort((a, b) => Number(b === 'index.js') - Number(a === 'index.js') || a.localeCompare(b))) {
    const group = index === 'index.js' ? '' : dirname(index)
    for (const [, name, path] of readFileSync(join(dist, index), 'utf8').matchAll(/^export \* as (\w+) from "\.\/(.*)\.js"/gm)) {
      const module = direct.includes(join(group, path!)) ? `thence:${name}` : `effect/${join(group, path!)}`.replace(/\/index$/, '')
      const isTaken = globals[name!] !== undefined || (winners[name!] !== undefined && winners[name!] !== group)
      // JavaScript keeps its own names, so Effect's `Array` is `EffectArray`.
      add(host.has(name!) ? `Effect${name}` : isTaken ? `${capital(group)}${name}` : name!, module)
    }
  }
  for (const name of ['absurd', 'cast', 'flow', 'hole', 'identity', 'pipe']) add(name, 'effect/Function', name)
  add('httpServer', 'thence', 'httpServer')
  return globals
}

const libraryFiles = (typescript: string, pattern: RegExp) =>
  [...new Glob('lib.*.d.ts').scanSync(typescript)]
    .filter((file) => pattern.test(file))
    .sort()
    .map((file) => ts.createSourceFile(file, readFileSync(join(typescript, file), 'utf8'), ts.ScriptTarget.ESNext))
const namesOf = (statement: ts.Statement): string[] =>
  ts.isVariableStatement(statement)
    ? statement.declarationList.declarations.map(({ name }) => (name as ts.Identifier).text)
    : [((statement as ts.DeclarationStatement).name as ts.Identifier | undefined)?.text ?? '']

/** Declares the globals for the type checker. */
export const globalTypes = (globals: Globals, typescript: string): string => {
  const types = new Set(libraryFiles(typescript, /^lib\.(es|decorators)/).flatMap(({ statements }) => statements.flatMap(namesOf)))
  const imports: string[] = []
  const lines = Object.entries(globals).map(([name, [module, exported]]) => {
    if (exported) return `  const ${name}: typeof import('${module}').${exported}`
    // TypeScript has types called `Record` and `Iterable`, which have to stay.
    if (types.has(name)) return `  const ${name}: typeof import('${module}')`
    imports.push(`import * as ${name}$ from '${module.replace(/^thence:(.*)/, './$1.d.ts')}'`)
    return `  export import ${name} = ${name}$`
  })
  lines.push("  type Options<O extends import('effect/cli').Command.Command.Config> = import('thence').Options<O>")
  return `${imports.join('\n')}\ndeclare global {\n${lines.join('\n')}\n}\n`
}

/** TypeScript's types of the web, without the names that belong to Effect here, such as `FileSystem`. */
export const webTypes = (globals: Globals, typescript: string): string =>
  libraryFiles(typescript, /^lib\.dom\./)
    .flatMap((file) => file.statements.filter((statement) => !namesOf(statement).some((name) => globals[name])).map((statement) => statement.getFullText(file)))
    .join('')
    .replace(/^\/\/\/ <reference.*$/gm, '')
