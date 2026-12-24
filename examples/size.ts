function sizeOf(path: string) {
  return FileSystem.stat(path).pipe(
    Effect.map(({ size }) => size),
  )
}

export default function* () {
  yield* sizeOf('package.json').pipe(
    Effect.flatMap((size) => Console.log(size)),
  )
}
