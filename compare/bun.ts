import { BunRuntime, BunServices } from '@effect/platform-bun'
import { Console, Effect, FileSystem, Layer, Match, Path, Stream } from 'effect'
import { Argument, Command, Flag } from 'effect/cli'
import { Digest } from 'effect/crypto'

type Found = { path: string; size: bigint }

const skip = (path: string) => (error: { message: string }) =>
  Console.error(`skipped ${path}: ${error.message}`).pipe(
    Effect.as([]),
  )

const filesIn = Effect.fn('filesIn')(function* (folder: string): Effect.fn.Return<Found[], never, FileSystem.FileSystem | Path.Path> {
  const fs = yield* FileSystem.FileSystem
  const { join } = yield* Path.Path
  return yield* fs.readDirectoryEntries(folder).pipe(
    Effect.catch(skip(folder)),
    Effect.flatMap((entries) =>
      Effect.forEach(entries, ({ name, type }) =>
        Match.value(type).pipe(
          Match.when('Directory', () => filesIn(join(folder, name))),
          Match.when('File', () => fileAt(join(folder, name))),
          Match.orElse(() => Effect.succeed([])),
        ), { concurrency: 8 }),
    ),
    Effect.map((found) => found.flat()),
  )
})

const fileAt = Effect.fn('fileAt')(function* (path: string) {
  const fs = yield* FileSystem.FileSystem
  return yield* fs.stat(path).pipe(
    Effect.map(({ size }) => [{ path, size }]),
    Effect.catch(skip(path)),
  )
})

/** Hashes a file in pieces, so that a big one does not have to fit in memory. */
const hashOf = Effect.fn('hashOf')(function* (path: string) {
  const fs = yield* FileSystem.FileSystem
  const { digestHex } = yield* Digest.Digest
  return yield* fs.stream(path, { chunkSize: 1024 * 1024 }).pipe(
    Stream.mapEffect((piece) => digestHex(Digest.sha256, piece)),
    Stream.runCollect,
    Effect.map((pieces) => new TextEncoder().encode(pieces.join())),
    Effect.flatMap((hashes) => digestHex(Digest.sha256, hashes)),
  )
})

function dupes({ folder, minSize }: { folder: string; minSize: number }) {
  return filesIn(folder).pipe(
    Effect.map((files) => files.filter(({ size }) => size >= minSize)),
    Effect.map((files) => Map.groupBy(files, ({ size }) => size)),
    Effect.map((bySize) =>
      [...bySize.values()]
        .filter((group) => group.length > 1)
        .flat(),
    ),
    Effect.flatMap((sameSize) =>
      Effect.forEach(sameSize, ({ path }) =>
        hashOf(path).pipe(
          Effect.map((hash) => [{ path, hash }]),
          Effect.catch(skip(path)),
        ), { concurrency: 8 }),
    ),
    Effect.map((hashed) => Map.groupBy(hashed.flat(), ({ hash }) => hash)),
    Effect.map((byHash) =>
      [...byHash.values()]
        .filter((group) => group.length > 1)
        .map((group) => group.map(({ path }) => path).sort().join('\n'))
        .sort()
        .join('\n\n'),
    ),
    Effect.flatMap((groups) => Console.log(groups || 'no duplicates')),
  )
}

const command = Command.make('dupes', {
  folder: Argument.Directory('folder', { mustExist: true }),
  minSize: Flag.Int('min-size').pipe(
    Flag.withDescription('Ignore files with fewer bytes'),
    Flag.withDefault(1),
  ),
}, dupes).pipe(
  Command.withDescription('Lists files with the same content'),
)

Command.run(command, { version: '1.0.0' }).pipe(
  Effect.provide(Layer.merge(Digest.layerWebCrypto, BunServices.layer)),
  BunRuntime.runMain,
)
