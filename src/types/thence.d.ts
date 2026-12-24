/** What a program can import from `thence`. Keep it the same as src/program/std.ts. */
import type { Duration, Layer } from 'effect'
import type { Etag, HttpPlatform, HttpServer, HttpServerError } from 'effect/http'
import type { ChildProcessSpawner } from 'effect/process'
import type { FileSystem, Path, Stdio, Terminal } from 'effect'

/** The services that `thence` gives to every program. */
export type Services =
  | FileSystem.FileSystem
  | Path.Path
  | Stdio.Stdio
  | Terminal.Terminal
  | ChildProcessSpawner.ChildProcessSpawner

/** Serves HTTP: a Layer of `HttpServer` that opens `port` while the program runs. */
export declare const httpServer: (options: {
  readonly port?: number | undefined
  readonly hostname?: string | undefined
  readonly idleTimeout?: number | undefined
  readonly maxRequestBodySize?: number | undefined
  readonly disablePreemptiveShutdown?: boolean | undefined
  readonly gracefulShutdownTimeout?: Duration.Input | undefined
}) => Layer.Layer<HttpServer.HttpServer | HttpPlatform.HttpPlatform | Etag.Generator | Services, HttpServerError.ServeError>
