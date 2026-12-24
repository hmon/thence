type Found = { path: string; size: bigint }

export const description = 'Lists files with the same content'
export const options = {
  folder: Argument.Directory('folder', { mustExist: true }),
  minSize: Flag.Int('min-size').pipe(Flag.withDescription('Ignore files with fewer bytes'), Flag.withDefault(1)),
}

const skip = (path: string) => (error: { message: string }) => Effect.as(Console.error(`skipped ${path}: ${error.message}`), [])

function* filesIn(folder: string): Effect.fn.Return<Found[], never, FileSystem.FileSystem | Path.Path> {
  const entries = yield* FileSystem.readDirectoryEntries(folder).pipe(Effect.catch(skip(folder)))
  const found = yield* Effect.forEach(entries, function* ({ name, type }) {
    const path = yield* Path.join(folder, name)
    if (type === 'Directory') return yield* filesIn(path)
    if (type !== 'File') return []
    return yield* FileSystem.stat(path).pipe(Effect.map(({ size }) => [{ path, size }]), Effect.catch(skip(path)))
  }, { concurrency: 8 })
  return found.flat()
}

/** Hashes a file in pieces, so that a big one does not have to fit in memory. */
function* hashOf(path: string) {
  const { digestHex } = yield* Digest.Digest
  const pieces = yield* FileSystem.stream(path, { chunkSize: 1024 * 1024 }).pipe(
    Stream.mapEffect((piece) => digestHex(Digest.sha256, piece)),
    Stream.runCollect,
  )
  return yield* digestHex(Digest.sha256, new TextEncoder().encode(pieces.join()))
}

export default function* ({ folder, minSize }: Options<typeof options>) {
  const files = (yield* filesIn(folder)).filter(({ size }) => size >= minSize)
  const sameSize = [...Map.groupBy(files, ({ size }) => size).values()].filter((group) => group.length > 1).flat()
  const hashed = yield* Effect.forEach(sameSize, function* ({ path }) {
    return yield* hashOf(path).pipe(Effect.map((hash) => [{ path, hash }]), Effect.catch(skip(path)))
  }, { concurrency: 8 })
  const groups = [...Map.groupBy(hashed.flat(), ({ hash }) => hash).values()]
    .filter((group) => group.length > 1)
    .map((group) => group.map(({ path }) => path).sort().join('\n'))
  yield* Console.log(groups.length ? groups.sort().join('\n\n') : 'no duplicates')
}
