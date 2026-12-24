export const description = 'Says hi over HTTP'
export const options = {
  port: Flag.Int('port').pipe(
    Flag.withDefault(3000),
  ),
}

const Web = HttpServer.serve(Effect.succeed(HttpServerResponse.text('hi from thence\n')))

export default function* ({ port }: Options<typeof options>) {
  yield* Console.log(`http://localhost:${port}`)
  yield* Web.pipe(
    Layer.provide(httpServer({ port })),
    Layer.launch,
  )
}
