import { BunRuntime, BunServices } from '@effect/platform-bun'
import { Console, Effect, FileSystem, Layer, Path, Stream } from 'effect'
import { Argument, Command, Flag } from 'effect/cli'
import { Digest } from 'effect/crypto'

type Found = { path: string; size: bigint }

const skip = (path: string) => (error: { message: string }) => Effect.as(Console.error(`skipped ${path}: ${error.message}`), [])

const filesIn = Effect.fn('filesIn')(function* (folder: string): Effect.fn.Return<Found[], never, FileSystem.FileSystem | Path.Path> {
  const fs = yield* FileSystem.FileSystem
  const { join } = yield* Path.Path
  const entries = yield* fs.readDirectoryEntries(folder).pipe(Effect.catch(skip(folder)))
  const found = yield* Effect.forEach(entries, Effect.fnUntraced(function* ({ name, type }) {
    const path = join(folder, name)
    if (type === 'Directory') return yield* filesIn(path)
    if (type !== 'File') return []
    return yield* fs.stat(path).pipe(Effect.map(({ size }) => [{ path, size }]), Effect.catch(skip(path)))
  }), { concurrency: 8 })
  return found.flat()
})

/** Hashes a file in pieces, so that a big one does not have to fit in memory. */
const hashOf = Effect.fn('hashOf')(function* (path: string) {
  const fs = yield* FileSystem.FileSystem
  const { digestHex } = yield* Digest.Digest
  const pieces = yield* fs.stream(path, { chunkSize: 1024 * 1024 }).pipe(
    Stream.mapEffect((piece) => digestHex(Digest.sha256, piece)),
    Stream.runCollect,
  )
  return yield* digestHex(Digest.sha256, new TextEncoder().encode(pieces.join()))
})

const dupes = Effect.fn('dupes')(function* ({ folder, minSize }: { folder: string; minSize: number }) {
  const files = (yield* filesIn(folder)).filter(({ size }) => size >= minSize)
  const sameSize = [...Map.groupBy(files, ({ size }) => size).values()].filter((group) => group.length > 1).flat()
  const hashed = yield* Effect.forEach(sameSize, Effect.fnUntraced(function* ({ path }) {
    return yield* hashOf(path).pipe(Effect.map((hash) => [{ path, hash }]), Effect.catch(skip(path)))
  }), { concurrency: 8 })
  const groups = [...Map.groupBy(hashed.flat(), ({ hash }) => hash).values()]
    .filter((group) => group.length > 1)
    .map((group) => group.map(({ path }) => path).sort().join('\n'))
  yield* Console.log(groups.length ? groups.sort().join('\n\n') : 'no duplicates')
})

const command = Command.make('dupes', {
  folder: Argument.Directory('folder', { mustExist: true }),
  minSize: Flag.Int('min-size').pipe(Flag.withDescription('Ignore files with fewer bytes'), Flag.withDefault(1)),
}, dupes).pipe(Command.withDescription('Lists files with the same content'))

Command.run(command, { version: '1.0.0' }).pipe(
  Effect.provide(Layer.merge(Digest.layerWebCrypto, BunServices.layer)),
  BunRuntime.runMain,
)
