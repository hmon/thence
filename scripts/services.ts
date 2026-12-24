// Writes modules such as `FileSystem` with the methods of their service added: `yield* FileSystem.readFileString(path)`.
import { basename, join } from 'node:path'
import ts from 'typescript'

/** The modules of the services that every program gets, and whose methods it can call without asking for the service first. */
export const direct = ['FileSystem', 'Path', 'Stdio', 'Terminal', 'crypto/Digest']

/** The code and the types of one module. */
export const directModule = (dist: string) => {
  const files = direct.map((module) => join(dist, `${module}.d.ts`))
  const program = ts.createProgram(files, { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, strict: true, skipLibCheck: true, types: [] })
  const checker = program.getTypeChecker()
  return (module: string): { code: string; types: string } => {
    const name = basename(module)
    const symbols = checker.getExportsOfModule(checker.getSymbolAtLocation(program.getSourceFile(join(dist, `${module}.d.ts`))!)!)
    const declared = checker.getDeclaredTypeOfSymbol(symbols.find((symbol) => symbol.name === name)!)
    // A service that is a class has its methods in `Service`.
    const inClass = declared.getProperty('Service')
    const service = inClass ? checker.getTypeOfSymbol(inClass) : declared
    const methods = service.getProperties().filter((method) => /^\w+$/.test(method.name))
    const code = [
      `export * from 'effect/${module}'`,
      `import { ${name} } from 'effect/${module}'`,
      `import * as Effect from 'effect/Effect'`,
      `import * as Sink from 'effect/Sink'`,
      `import * as Stream from 'effect/Stream'`,
    ]
    const types = [`export * from 'effect/${module}'`, `import type { ${name} } from 'effect/${module}'`, `import type { Direct } from './thence.d.ts'`]
    for (const method of methods) {
      if (symbols.some((symbol) => symbol.name === method.name)) throw new Error(`effect/${module} now has its own ${method.name}`)
      const type = checker.getTypeOfSymbol(method)
      const [signature, ...others] = type.getCallSignatures()
      if (others.length > 0 || signature?.typeParameters) throw new Error(`${name}.${method.name} now has overloads or type parameters, which Direct in src/types/thence.d.ts would lose`)
      const kind = (signature?.getReturnType() ?? type).symbol?.name
      const get = `(s) => s.${method.name}${signature ? '(...args)' : ''}`
      const value =
        kind === 'Effect' ? `Effect.flatMap(${name}, ${get})` : kind === 'Stream' || kind === 'Sink' ? `${kind}.unwrap(Effect.map(${name}, ${get}))` : `Effect.map(${name}, ${get})`
      code.push(`export const ${method.name} = ${signature ? '(...args) => ' : '/* @__PURE__ */ '}${value}`)
      const about = ts.displayPartsToString(method.getDocumentationComment(checker)).replaceAll('*/', '*\\/')
      types.push(`${about ? `/** ${about} */\n` : ''}export declare const ${method.name}: Direct<${name}${inClass ? "['Service']" : ''}['${method.name}'], ${name}>`)
    }
    return { code: `${code.join('\n')}\n`, types: `${types.join('\n')}\n` }
  }
}
