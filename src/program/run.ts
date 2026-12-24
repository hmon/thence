/** The part of thence that is bundled with each program. */
import { runMain } from '@effect/platform-bun/BunRuntime'
import * as Effect from 'effect/Effect'
import type { Layer } from 'effect/Layer'

export const run = (exported: unknown, file: string, services?: Layer<any>) => {
  const program = typeof exported === 'function' ? exported() : exported
  if (!Effect.isEffect(program)) {
    console.error(`thence: the default export of ${file} must be a function* or an Effect`)
    process.exit(1)
  }
  runMain((services ? Effect.provide(program as Effect.Effect<unknown>, services) : program) as Effect.Effect<unknown>)
}
