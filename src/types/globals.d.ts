interface ImportMeta {
  readonly url: string
  readonly path: string
  readonly filename: string
  readonly dir: string
  readonly dirname: string
  readonly file: string
  /** Whether this file is the program, and not imported by it. */
  readonly main: boolean
  resolve(specifier: string): string
}
