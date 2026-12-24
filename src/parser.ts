import native from './native.gen.ts'

/** A node of the syntax tree, in the ESTree form. */
export type Node = { type: string; start: number; end: number; [key: string]: any }
type Parsed = { program: Node; comments: Node[]; errors: { message: string; codeframe: string | null }[] }

// oxc-parser looks for its binary at run time, which cannot work inside thence. So this calls the binary itself.
export const parse = (file: string, text: string): Parsed => {
  const { program, comments, errors } = native.parseSync(file, text, {})
  return { program: JSON.parse(program).node, comments, errors }
}
