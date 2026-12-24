type Found = { path: string; size: bigint }

export const description = 'Lists files with the same content'
export const options = {
  folder: Argument.Directory('folder', { mustExist: true }),
  minSize: Flag.Int('min-size').pipe(
    Flag.withDescription('Ignore files with fewer bytes'),
    Flag.withDefault(1),
  ),
}

const skip = (path: string) => (error: { message: string }) =>
  Console.error(`skipped ${path}: ${error.message}`).pipe(
    Effect.as([]),
  )

function filesIn(folder: string): Effect.Effect<Found[], never, FileSystem.FileSystem | Path.Path> {
  return FileSystem.readDirectoryEntries(folder).pipe(
    Effect.catch(skip(folder)),
    Effect.flatMap((entries) =>
      Effect.forEach(entries, ({ name, type }) =>
        Path.join(folder, name).pipe(
          Effect.flatMap((path) =>
            Match.value(type).pipe(
              Match.when('Directory', () => filesIn(path)),
              Match.when('File', () => fileAt(path)),
              Match.orElse(() => Effect.succeed([])),
            ),
          ),
        ), { concurrency: 8 }),
    ),
    Effect.map((found) => found.flat()),
  )
}

function fileAt(path: string) {
  return FileSystem.stat(path).pipe(
    Effect.map(({ size }) => [{ path, size }]),
    Effect.catch(skip(path)),
  )
}

/** Hashes a file in pieces, so that a big one does not have to fit in memory. */
function hashOf(path: string) {
  return FileSystem.stream(path, { chunkSize: 1024 * 1024 }).pipe(
    Stream.mapEffect((piece) => Digest.digestHex(Digest.sha256, piece)),
    Stream.runCollect,
    Effect.map((pieces) => new TextEncoder().encode(pieces.join())),
    Effect.flatMap((hashes) => Digest.digestHex(Digest.sha256, hashes)),
  )
}

export default function* ({ folder, minSize }: Options<typeof options>) {
  yield* filesIn(folder).pipe(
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
