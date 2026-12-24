/** `thence`: what a program needs from the runtime and cannot get from Effect alone. */
import type {} from './types.d.ts'

/** Serves HTTP: a Layer of `HttpServer` that opens `port` while the program runs. */
export { layer as httpServer } from '@effect/platform-bun/BunHttpServer'
