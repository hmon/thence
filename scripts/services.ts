// Writes modules such as `FileSystem` with the methods of their service added: `yield* FileSystem.readFileString(path)`.
import { join } from 'node:path'
import ts from 'typescript'

/** The services that every program gets, and whose methods it can call without asking for the service first. */
export const direct = ['FileSystem', 'Path', 'Stdio', 'Terminal']

/** The code and the types of one module. */
export const directModule = (dist: string) => {
  const files = direct.map((name) => join(dist, `${name}.d.ts`))
  const program = ts.createProgram(files, { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, strict: true, skipLibCheck: true, types: [] })
  const checker = program.getTypeChecker()
  return (name: string): { code: string; types: string } => {
    const symbols = checker.getExportsOfModule(checker.getSymbolAtLocation(program.getSourceFile(join(dist, `${name}.d.ts`))!)!)
    const service = checker.getDeclaredTypeOfSymbol(symbols.find((symbol) => symbol.name === name)!)
    const methods = service.getProperties().filter((method) => /^\w+$/.test(method.name))
    const code = [
      `export * from 'effect/${name}'`,
      `import { ${name} } from 'effect/${name}'`,
      `import * as Effect from 'effect/Effect'`,
      `import * as Sink from 'effect/Sink'`,
      `import * as Stream from 'effect/Stream'`,
    ]
    const types = [`export * from 'effect/${name}'`, `import type { ${name} } from 'effect/${name}'`, `import type { Direct } from './thence.d.ts'`]
    for (const method of methods) {
      if (symbols.some((symbol) => symbol.name === method.name)) throw new Error(`effect/${name} now has its own ${method.name}`)
      const type = checker.getTypeOfSymbol(method)
      const [signature, ...others] = type.getCallSignatures()
      if (others.length > 0 || signature?.typeParameters) throw new Error(`${name}.${method.name} now has overloads or type parameters, which Direct in src/types/thence.d.ts would lose`)
      const kind = (signature?.getReturnType() ?? type).symbol?.name
      const get = `(s) => s.${method.name}${signature ? '(...args)' : ''}`
      const value =
        kind === 'Effect' ? `Effect.flatMap(${name}, ${get})` : kind === 'Stream' || kind === 'Sink' ? `${kind}.unwrap(Effect.map(${name}, ${get}))` : `Effect.map(${name}, ${get})`
      code.push(`export const ${method.name} = ${signature ? '(...args) => ' : '/* @__PURE__ */ '}${value}`)
      const about = ts.displayPartsToString(method.getDocumentationComment(checker)).replaceAll('*/', '*\\/')
      types.push(`${about ? `/** ${about} */\n` : ''}export declare const ${method.name}: Direct<${name}['${method.name}'], ${name}>`)
    }
    return { code: `${code.join('\n')}\n`, types: `${types.join('\n')}\n` }
  }
}
