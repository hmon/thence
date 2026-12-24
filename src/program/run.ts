/** The part of thence that is bundled with each program. */
import { runMain } from '@effect/platform-bun/BunRuntime'
import type * as Command from 'effect/cli/Command'
import * as Effect from 'effect/Effect'
import type { Layer } from 'effect/Layer'

/** What the file of a program exports. */
type Program = { default?: unknown; options?: Command.Command.Config; description?: string; version?: string }

/** `cli` is there when the program exports `options`. */
export const run = (exported: Program, file: string, layers: Layer<any>[], cli?: typeof Command) => {
  const main = exported.default
  const start = (options?: unknown) => (typeof main === 'function' ? main(options) : main)
  const check = (program: unknown): Effect.Effect<unknown> => {
    if (Effect.isEffect(program)) return program as Effect.Effect<unknown>
    console.error(`thence: the default export of ${file} must be a function* or an Effect`)
    process.exit(1)
  }
  let program: Effect.Effect<unknown>
  if (cli && exported.options) {
    const command = cli.make(file.replace(/^.*\/|\.\w+$/g, ''), exported.options, (options) => check(start(options)))
    program = cli.run(exported.description ? cli.withDescription(command, exported.description) : command, { version: exported.version ?? 'unknown' }) as Effect.Effect<unknown>
  } else program = check(start())
  runMain(layers.length > 0 ? Effect.provide(program, layers as [Layer<any>]) : program)
}
