import { Console, FileSystem } from 'effect'

function* sizeOf(path: string) {
  const fs = yield* FileSystem.FileSystem
  return (yield* fs.stat(path)).size
}

export default function* () {
  yield* Console.log(yield* sizeOf('package.json'))
}
