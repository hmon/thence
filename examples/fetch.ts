// Downloads a page. Tries again when that fails, and cleans up when it is stopped.
export const description = 'Saves a web page to a file'
export const options = {
  url: Argument.String('url'),
  file: Argument.String('file'),
}

class BadStatus extends Data.TaggedError('BadStatus')<{ status: number }> {}

function download(url: string) {
  return HttpClient.get(url).pipe(
    Effect.filterOrFail(
      ({ status }) => status === 200,
      ({ status }) => new BadStatus({ status }),
    ),
    Effect.flatMap((response) => response.text),
  )
}

export default function* ({ url, file }: Options<typeof options>) {
  const partial = `${file}.partial`
  yield* download(url).pipe(
    Effect.timeout('10 seconds'),
    Effect.retry({ times: 2 }),
    Effect.tap((page) => FileSystem.writeFileString(partial, page)),
    Effect.tap(() => FileSystem.rename(partial, file)),
    Effect.flatMap((page) => Console.log(`saved ${page.length} characters in ${file}`)),
    Effect.ensuring(
      FileSystem.remove(partial, { force: true }).pipe(
        Effect.ignore,
      ),
    ),
  )
}
