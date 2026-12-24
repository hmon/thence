/** What a program can import from `thence`. Keep it the same as src/program/std.ts. */
import type { Duration, Effect, Layer, Sink, Stream } from 'effect'
import type { Command } from 'effect/cli'
import type * as Crypto from 'effect/crypto'
import type { Etag, HttpClient, HttpPlatform, HttpServer, HttpServerError } from 'effect/http'
import type { ChildProcessSpawner } from 'effect/process'
import type { FileSystem, Path, Stdio, Terminal } from 'effect'

/** The services of the host. */
export type HostServices =
  | FileSystem.FileSystem
  | Path.Path
  | Stdio.Stdio
  | Terminal.Terminal
  | ChildProcessSpawner.ChildProcessSpawner

/** The services that `thence` gives to every program. */
export type Services =
  | HostServices
  | HttpClient.HttpClient
  | Crypto.Aead.Aead
  | Crypto.Cipher.Cipher
  | Crypto.Digest.Digest
  | Crypto.Kdf.Kdf
  | Crypto.KeyAgreement.KeyAgreement
  | Crypto.KeyWrap.KeyWrap
  | Crypto.Mac.Mac
  | Crypto.SecureRandom.SecureRandom
  | Crypto.Signature.Signature

/** What a program gets for the `options` that it exports. */
export type Options<O extends Command.Command.Config> = Command.Command.Config.Infer<O>

type With<T, S> = [T] extends [Effect.Effect<infer A, infer E, infer R>]
  ? Effect.Effect<A, E, R | S>
  : [T] extends [Stream.Stream<infer A, infer E, infer R>]
    ? Stream.Stream<A, E, R | S>
    : [T] extends [Sink.Sink<infer A, infer In, infer L, infer E, infer R>]
      ? Sink.Sink<A, In, L, E, R | S>
      : Effect.Effect<T, never, S>
/** The method `M` of the service `S`, called without asking for the service first. */
export type Direct<M, S> = M extends (...args: infer P extends readonly any[]) => infer T ? (...args: P) => With<T, S> : With<M, S>

/** Serves HTTP: a Layer of `HttpServer` that opens `port` while the program runs. */
export declare const httpServer: (options: {
  readonly port?: number | undefined
  readonly hostname?: string | undefined
  readonly idleTimeout?: number | undefined
  readonly maxRequestBodySize?: number | undefined
  readonly disablePreemptiveShutdown?: boolean | undefined
  readonly gracefulShutdownTimeout?: Duration.Input | undefined
}) => Layer.Layer<HttpServer.HttpServer | HttpPlatform.HttpPlatform | Etag.Generator | HostServices, HttpServerError.ServeError>
