function* sizeOf(path: string) {
  return (yield* FileSystem.stat(path)).size
}

export default function* () {
  yield* Console.log(yield* sizeOf('package.json'))
}
