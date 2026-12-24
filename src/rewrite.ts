import { dirname, join, relative } from 'node:path'
import { type Node, parse } from './parser.ts'

export type Rewritten = {
  code: string
  /** The names that `import { … } from 'effect'` takes, or null when it can take any. */
  names: string[] | null
  /** The names that it exports. */
  exports: string[]
  /** The modules that it uses without an import. */
  globals: string[]
  /** Has a top-level `await`, or an `import.meta` that stays. Bun cannot precompile a bundle with those. */
  needsModule: boolean
  /** Files that an `import()` with a template can load, by the pattern to find them again. */
  patterns: Record<string, string[]>
  /** The column in the original text of a place in the code. The line is the same. Both count from 0. */
  column: (line: number, column: number) => number
}

export type Options = {
  isMain: boolean
  libraryPath: (specifier: string) => string | undefined
  /** The files that match an absolute pattern. */
  find: (pattern: string) => string[]
  /** The names that stand for a module of Effect, or for one export of it. */
  globals: Record<string, [module: string, name?: string]>
}

const hidden = ['process', 'Bun', 'Buffer', 'fetch', 'WebSocket', 'EventSource', 'Worker', 'global', 'require', 'module']
/** Functions of Effect that run a `function*` themselves. */
const runners = new Set(['gen', 'fn', 'fnUntraced', 'fnUntracedEager'])

const nodes = (value: unknown): Node[] =>
  Array.isArray(value) ? value.flatMap(nodes) : value && typeof (value as Node).type === 'string' ? [value as Node] : []
const children = (node: Node) => Object.values(node).flatMap(nodes)
const contains = (node: Node, type: string): boolean => node.type === type || children(node).some((child) => contains(child, type))

/** Whether it has a `super.x = …`, `super.x++` or the like. */
const setsSuper = (node: Node): boolean =>
  (node.type === 'AssignmentExpression' && node.left.object?.type === 'Super') ||
  (node.type === 'UpdateExpression' && node.argument.object?.type === 'Super') ||
  children(node).some(setsSuper)

/** The names that a binding such as `a`, `{ a, b: [c] }` or `a = 1` declares. */
const declared = (node: Node | null): string[] => {
  if (!node) return []
  if (node.type === 'Identifier') return [node.name]
  if (node.type === 'Property') return declared(node.value)
  if (node.type === 'AssignmentPattern') return declared(node.left)
  return nodes([node.properties, node.elements, node.argument].filter(Boolean)).flatMap(declared)
}

/** The names that a file declares for all of itself. */
const topLevel = (statements: Node[]): string[] =>
  statements.flatMap((statement) => {
    const node: Node = statement.declaration ?? statement
    if (node.type === 'ImportDeclaration') return node.specifiers.map(({ local }: Node) => local.name)
    if (node.type === 'VariableDeclaration') return node.declarations.flatMap(({ id }: Node) => declared(id))
    if (node.id) return declared(node.id)
    return vars(node)
  })
/** The `var` declarations in a statement, which belong to the function or file around it. */
const vars = (node: Node): string[] => {
  if (/Function|^Class/.test(node.type)) return []
  if (node.type === 'VariableDeclaration' && node.kind === 'var') return node.declarations.flatMap(({ id }: Node) => declared(id))
  return children(node).flatMap(vars)
}

/**
 * Turns each `function*` of a program's file into one whose calls are Effects, hides the host's globals, and points
 * imports of Effect at the copy inside thence. Every line keeps its number.
 */
export const rewrite = (file: string, text: string, { isMain, libraryPath, find, globals }: Options): Rewritten => {
  const { program, comments, errors } = parse(file, text)
  if (errors.length > 0) throw new SyntaxError(`${errors[0]!.message}\n${errors[0]!.codeframe ?? file}`)

  const lines = [...text.matchAll(/\n/g)].map(({ index }) => index)
  const at = (node: Node) => {
    const line = lines.filter((end) => end < node.start).length
    return `${file}:${line + 1}:${node.start - (lines[line - 1] ?? -1)}`
  }
  // Same length as the text, so that a search for a `*` or a `(` cannot end up in a comment.
  let blank = text
  for (const { start, end } of comments) blank = blank.slice(0, start) + text.slice(start, end).replace(/[^\n]/g, ' ') + blank.slice(end)

  const edits: { start: number; end: number; text: string }[] = []
  const replace = (start: number, end: number, text: string) => void edits.push({ start, end, text })
  const insert = (at: number, text: string) => replace(at, at, text)

  const own = new Set(topLevel(program.body))
  const mentioned = new Set<string>()
  const mention = (node: Node, parent?: Node) => {
    const isName = parent && !parent.computed && ((parent.type === 'MemberExpression' && parent.property === node) || (parent.type === 'Property' && parent.key === node && !parent.shorthand))
    if ((node.type === 'Identifier' || node.type === 'JSXIdentifier') && !isName) mentioned.add(node.name)
    for (const child of children(node)) mention(child, node)
  }
  mention(program)
  const free = [...mentioned].filter((name) => Object.hasOwn(globals, name) && !own.has(name))
  const fromEffect = new Set<string>(
    nodes(program.body)
      .filter((node) => node.type === 'ImportDeclaration' && /^effect(\/|$)/.test(node.source.value))
      .flatMap((node) => node.specifiers.map(({ local }: Node) => local.name)),
  )
  /** What a file calls the module `effect/Effect`, or what it takes from it. */
  const effectNames = new Set<string>(
    nodes(program.body)
      .filter((node) => node.type === 'ImportDeclaration' && /^effect(\/Effect)?$/.test(node.source.value))
      .flatMap((node) =>
        node.specifiers
          .filter(({ imported }: Node) => node.source.value !== 'effect' || imported?.name === 'Effect')
          .map(({ local }: Node) => local.name),
      ),
  )
  for (const name of free) fromEffect.add(name)
  if (free.includes('Effect')) effectNames.add('Effect')
  let names: string[] | null = []
  let needsModule = false
  const patterns: Rewritten['patterns'] = {}
  let usesCalls = false

  const point = (source: Node) => {
    const path = libraryPath(source.value)
    if (path) replace(source.start, source.end, JSON.stringify(path))
  }
  /** Whether that is `Effect.gen` or the like, and not for example `Option.gen`. */
  const isEffect = (call: Node): boolean => {
    let callee = call.callee
    while (callee.type === 'CallExpression') callee = callee.callee
    if (callee.type !== 'MemberExpression') return effectNames.has(callee.name)
    const { object } = callee
    return object.type === 'Identifier' ? effectNames.has(object.name) : object.property?.name === 'Effect'
  }
  const cleansUp = (node: Node): boolean =>
    (node.type === 'TryStatement' && node.finalizer) || (node.type === 'VariableDeclaration' && node.kind === 'using') || children(node).some(cleansUp)
  const runByEffect = (call: Node | undefined): boolean => {
    let named = false
    let callee = call?.type === 'CallExpression' ? call.callee : undefined
    while (callee && callee.type !== 'Identifier') {
      named ||= callee.type === 'MemberExpression' && runners.has(callee.property.name)
      callee = callee.type === 'MemberExpression' ? callee.object : callee.callee
    }
    return callee !== undefined && fromEffect.has(callee.name) && (named || runners.has(callee.name))
  }

  const parameters = '(...$a)'
  const enter = (body: Node, call = '$thence.started()') => {
    usesCalls = true
    insert(body.start + 1, ` var $own = ${call}, $call;`)
  }

  /** `body` is the rewritten `function*` around the node, if there is one. */
  const visit = (node: Node, parents: Node[], body: { name: string } | undefined, inFunction: boolean, inSuper: boolean) => {
    const parent = parents.at(-1)
    switch (node.type) {
      case 'ImportDeclaration':
      case 'ExportNamedDeclaration':
      case 'ExportAllDeclaration': {
        if (!node.source) break
        point(node.source)
        const specifiers: Node[] = node.specifiers ?? []
        if (node.source.value !== 'effect') return
        const named = specifiers.map((s) => (s.type === 'ImportSpecifier' ? s.imported : s.type === 'ExportSpecifier' ? s.local : undefined)?.name)
        if (node.type === 'ExportAllDeclaration' || named.includes(undefined)) names = null
        else names?.push(...named)
        return
      }
      case 'ImportExpression':
        if (node.source.type === 'TemplateLiteral' && /^\.\.?\//.test(node.source.quasis[0].value.cooked)) {
          const parts: string[] = node.source.quasis.map((part: Node) => part.value.cooked)
          const folder = dirname(file)
          const pattern = join(folder, parts.map((part) => part.replace(/[*?[\]{}!\\]/g, '\\$&')).join('*'))
          const found = (patterns[pattern] = find(pattern).filter((path) => path !== file))
          const up = parts[0]!.startsWith('../')
          const files = found.map((path) => {
            const from = relative(folder, path)
            return `${JSON.stringify(up ? from : `./${from}`)}: () => import(${JSON.stringify(path)})`
          })
          usesCalls = true
          replace(node.start, node.source.start, `$thence.pick({ ${files.join(', ')} }, `)
          replace(node.source.end, node.end, ')')
          break
        }
        if (node.source.type !== 'Literal')
          throw new SyntaxError(`import() needs a fixed path, or a template that starts with a folder such as \`./plugins/\${name}.ts\`, at ${at(node)}`)
        point(node.source)
        if (node.source.value === 'effect') names = null
        break
      case 'AwaitExpression':
        needsModule ||= !inFunction
        break
      case 'ForOfStatement':
        needsModule ||= node.await && !inFunction
        break
      case 'MemberExpression': {
        const { object, property } = node
        const name: unknown = node.computed ? property.value : property.name
        const isTarget =
          (parent?.type === 'AssignmentExpression' && parent.left === node) ||
          (parent?.type === 'UnaryExpression' && parent.operator === 'delete')
        if (object.type === 'Identifier' && object.name === 'globalThis' && hidden.includes(name as string) && !isTarget)
          return replace(node.start, node.end, '(void 0)')
        if (object.type !== 'MetaProperty') break
        const slash = file.lastIndexOf('/')
        const meta: Record<string, unknown> = {
          url: Bun.pathToFileURL(file).href,
          path: file,
          filename: file,
          dir: file.slice(0, slash) || '/',
          dirname: file.slice(0, slash) || '/',
          file: file.slice(slash + 1),
          main: isMain,
        }
        if (Object.hasOwn(meta, name as string)) return replace(node.start, node.end, JSON.stringify(meta[name as string]))
        if (name === 'require' || name === 'env') return replace(node.start, node.end, '(void 0)')
        break
      }
      case 'MetaProperty':
        needsModule ||= node.meta.name === 'import'
        break
      case 'YieldExpression':
        if (node.delegate && body) {
          // `$own` notes this line for errors. A fiber runs a call itself. Anything else is delegated to, as written.
          const from = JSON.stringify(`${body.name} (${at(node)})`)
          const statement = parents.findLast(({ type }) => type !== 'SequenceExpression')
          // `void`, because a line that starts with a `(` could belong to the line before it.
          const start = statement?.type === 'ExpressionStatement' ? 'void ' : ''
          const newlines = text.slice(node.start, node.argument.start).replace(/[^\n]/g, '')
          replace(node.start, node.argument.start, `${start}(($call = ${newlines}`)
          insert(
            node.argument.end,
            `, $own && ($own.waits = ${from}, $call instanceof $thence.Call)) ? yield $call : yield* $call)`,
          )
        }
        break
    }

    if (node.type === 'Super' && inSuper && parent?.type === 'MemberExpression') {
      const key = parent.computed ? text.slice(parent.property.start, parent.property.end) : JSON.stringify(parent.property.name)
      const call = parents.at(-2)
      const isCall = call?.type === 'CallExpression' && call.callee === parent
      replace(parent.start, parent.end, `$super(${key})${isCall ? '.call' : ''}`)
      if (isCall) insert(blank.indexOf('(', call.typeArguments?.end ?? parent.end) + 1, 'this, ')
    }

    const isFunction = /^(FunctionDeclaration|FunctionExpression|ArrowFunctionExpression)$/.test(node.type)
    let inner = isFunction ? undefined : body
    // An arrow function has the `super` of the method around it.
    let innerSuper = inSuper && !/^(FunctionDeclaration|FunctionExpression|PropertyDefinition|StaticBlock)$/.test(node.type)
    // Class fields and static blocks do not run in the function around the class.
    if (node.type === 'PropertyDefinition' || node.type === 'StaticBlock') inner = undefined
    if (isFunction && node.generator && !node.async && node.body) {
      const isMethod = (parent?.type === 'MethodDefinition' || (parent?.type === 'Property' && parent.method)) && parent.value === node
      if (node.type === 'FunctionDeclaration') {
        // `function f(…) { return make((f.$ ??= { *f(…) {…} }.f), …) }`: hoisted, and errors still say `f`.
        const outer = node.id?.name ?? 'main$'
        const name = node.id?.name ?? 'main'
        const star = blank.indexOf('*', node.start)
        replace(star, node.id?.end ?? star + 1, ` ${outer}${parameters} { return $thence.make(${outer}.$ ??= $thence.body({ *${name}`)
        enter(node.body)
        insert(node.end, ` }.${name}), this, $a) }`)
        inner = { name }
      } else if (isMethod) {
        const hasSuper = contains(node, 'Super')
        // shortcut: a method that sets `super.x = …` stays an ordinary generator, until someone needs one.
        if (!hasSuper || !setsSuper(node)) {
          const name = parent.key.type === 'Identifier' && !parent.computed ? parent.key.name : 'method'
          const star = blank.lastIndexOf('*', parent.key.start)
          replace(star, star + 1, '')
          innerSuper = hasSuper
          insert(node.start, `${parameters} { ${hasSuper ? 'const $super = ($k) => super[$k]; ' : ''}return $thence.make($thence.body({ *${name}`)
          enter(node.body)
          insert(node.end, ` }.${name}), this, $a) }`)
          inner = { name }
        }
      } else if (runByEffect(parent)) {
        const isCall = isEffect(parent!) && cleansUp(node.body)
        if (isCall) insert(node.start, '$thence.inner(')
        enter(node.body, isCall ? undefined : '$thence.byEffect')
        if (isCall) insert(node.end, ')')
        inner = { name: '<anonymous>' }
      } else {
        insert(node.start, '$thence.wrap(')
        enter(node.body)
        insert(node.end, ')')
        inner = { name: '<anonymous>' }
      }
    }
    parents.push(node)
    for (const child of children(node)) visit(child, parents, inner, inFunction || isFunction, innerSuper)
    parents.pop()
  }
  visit(program, [], undefined, false, false)

  const missing = hidden.filter((name) => !own.has(name) && text.includes(name))
  let header = missing.length > 0 ? `import { ${missing.join(', ')} } from ${JSON.stringify(libraryPath('thence:hidden'))};` : ''
  if (usesCalls) header += `import * as $thence from ${JSON.stringify(libraryPath('thence:calls'))};`

  for (const name of free) {
    const [module, exported] = globals[name]!
    header += `import ${exported ? `{ ${exported} }` : `* as ${name}`} from ${JSON.stringify(libraryPath(module))};`
  }

  let code = header
  let position = 0
  /** Where each edit, and the text after it, starts in the code and in the original. */
  const pieces = [{ at: 0, original: 0, isEdit: true }, { at: header.length, original: 0, isEdit: false }]
  // Stable, so edits at the same place stay in the order in which they were made.
  for (const edit of edits.sort((a, b) => a.start - b.start)) {
    code += text.slice(position, edit.start)
    pieces.push({ at: code.length, original: edit.start, isEdit: true })
    code += edit.text
    position = Math.max(position, edit.end)
    pieces.push({ at: code.length, original: position, isEdit: false })
  }
  code += text.slice(position)
  const starts = [0, ...[...code.matchAll(/\n/g)].map(({ index }) => index + 1)]
  const column = (line: number, column: number) => {
    const at = (starts[line] ?? code.length) + column
    let low = 0
    for (let high = pieces.length; high - low > 1; ) {
      const middle = (low + high) >> 1
      if (pieces[middle]!.at <= at) low = middle
      else high = middle
    }
    const { isEdit, original, at: start } = pieces[low]!
    return Math.max(0, (isEdit ? original : original + at - start) - (line === 0 ? 0 : lines[line - 1]! + 1))
  }
  const exports = nodes(program.body)
    .filter(({ type }) => type === 'ExportNamedDeclaration')
    .flatMap((node) => [...topLevel(node.declaration ? [node] : []), ...node.specifiers.map(({ exported }: Node) => exported.name)])
  return { code, exports, names, globals: free.map((name) => globals[name]![0]), needsModule, patterns, column }
}
