import { Console, Effect, Layer } from 'effect'
import { HttpServer, HttpServerResponse } from 'effect/http'
import { httpServer } from 'thence'

const Web = HttpServer.serve(Effect.succeed(HttpServerResponse.text('hi from thence\n')))

export default Console.log('http://localhost:3000').pipe(
  Effect.andThen(Layer.launch(Web.pipe(Layer.provide(httpServer({ port: 3000 }))))),
)
