# thence

A runtime for [Effect](https://effect.website) programs, built on [Bun](https://bun.sh). A program is a TypeScript file whose default export is a `function*`. In it, `yield*` runs an effect:

```ts
function* sizeOf(path: string) {
  return (yield* FileSystem.stat(path)).size
}

export default function* () {
  yield* Console.log(yield* sizeOf('package.json'))
}
```

Calling a `function*` gives an Effect, so `Effect.retry(sizeOf('package.json'), …)` and `sizeOf('package.json').pipe(…)` work without a wrapper. TypeScript knows its errors and services. An ordinary generator, one that yields plain values to a `for` loop, still works as usual.

```sh
thence size.ts
```

`thence` is one binary with Effect 4.2.1 inside, so a program needs no `node_modules` unless it uses other packages. It provides Effect's own services: `FileSystem`, `Path`, `Stdio`, `Terminal`, `ChildProcessSpawner`, `HttpClient` and those of `effect/crypto`, such as `Digest`. What a program provides itself comes first.

- **Exit codes:** 0 on success, 1 on failure, 130 after Ctrl-C or SIGTERM. Finalizers run first.
- **Arguments:** export `options`, see below, or read them all with `yield* Stdio.args`.
- **Environment:** read it with `Config`. Bun also loads a `.env` file from the current folder.
- **HTTP client:** `yield* HttpClient.get('https://example.com')`.
- **HTTP server:** provide `httpServer({ port })` from `thence`. See [examples/server.ts](examples/server.ts).

## Effect without imports

All of Effect is there without an import: its main modules such as `Effect`, `Stream` and `FileSystem`, those of `effect/cli`, `effect/http` and so on, the functions `pipe`, `flow` and `identity`, and `httpServer` from `thence`. A program is only bundled with what it uses.

- **JavaScript keeps its own names.** Effect's version starts with `Effect`: `EffectArray`, `EffectString`, `EffectNumber`, `EffectBoolean`, `EffectBigInt`, `EffectSymbol`, `EffectRegExp`, `EffectRequest`, `EffectResponse`, `EffectHeaders`, `EffectEvent` and `EffectWorker`.
- **Some names exist twice in Effect.** `Command` and `Prompt` are those of `effect/cli`, `Chat` of `effect/chat` and `Model` of `effect/schema`. The others are `UiCommand`, `AiPrompt`, `AiChat`, `AiModel` and `RpcUtils`.
- **`Record` and `Iterable`** are Effect's modules as values, and TypeScript's own types as types.
- **What a file declares or imports itself comes first,** so `import { Array } from 'effect'` still works.

## Services

The methods of `FileSystem`, `Path`, `Stdio`, `Terminal` and `Digest` are there without asking for the service first: `yield* FileSystem.readFileString(path)`. They still need the service, so a test can provide another one. As they come from a service, those of `Path` are Effects too: `yield* Path.join(a, b)`. An imported `FileSystem` does not have them.

## Options

A program that exports `options` gets their values, and has `--help`, `--version` and clear errors. The parts are those of `effect/cli`. `description` and `version` are optional.

```ts
export const description = 'Greets someone'
export const options = {
  name: Argument.String('name'),
  times: Flag.Int('times').pipe(
    Flag.withDefault(1),
  ),
}

export default function* ({ name, times }: Options<typeof options>) {
  yield* Console.log(`hi ${name} `.repeat(times))
}
```

[examples/dupes.ts](examples/dupes.ts) and [examples/fetch.ts](examples/fetch.ts) are whole tools.

## Commands

```sh
thence size.ts            # run a program
thence check size.ts      # check its types, its services, and that no effect is left without yield*
thence init               # set the folder up for your editor
thence add <package>      # install a package from npm
```

`thence check` reports a line such as `save(user)`, which makes an effect that never runs. Write `void save(user)` if that is intended. It also reports `users.forEach(function* …)`, which ignores the effects. Use a `for` loop with `yield*`, or `Effect.forEach`.

`thence init` writes `.thence`, which has paths of your computer and stays out of git, and a `tsconfig.json` if there is none. Run it again after an update of `thence`.

## Cleanup

`finally` blocks and `using` variables work as they look: they run when an effect succeeds, fails or is interrupted, and `finally` can use `yield*`.

```ts
function* copy() {
  using file = open('a.txt')
  try {
    yield* work(file)
  } finally {
    yield* Console.log('done')
  }
}
```

`catch` only gets what JavaScript throws. For the errors of an effect, use `Effect.catchTag` and the like, which know their types.

## Spans

With `THENCE_SPANS=1`, each named `function*` is a tracing span, as with `Effect.fn('name')`. The program provides the tracer.

## What a program can import

Its own files, `effect`, any public `effect/*` module, `thence`, and installed packages. Packages get the Effect inside `thence`, whatever version they ask for. `import()` takes a fixed path or a template such as `` `./plugins/${name}.ts` ``.

In the program's own files, Node's and Bun's modules cannot be imported, and `process`, `Bun`, `fetch` and similar globals are `undefined`. Packages can use all of them.

This prevents accidents. **It is not a sandbox:** code that wants to reach Node's APIs still can, so do not run programs you don't trust.

## How a program starts

The first time, `thence` rewrites each `function*` of the program, bundles the program with the parts of Effect that it uses, and saves the result in `~/.cache/thence`, or in `$XDG_CACHE_HOME/thence` if that is set. Later starts run the saved bundle. `thence` compares the program's files with it each time, so an edit always counts. Each version of `thence` keeps about 23 MB there, plus what `thence check` needs. A new version removes what others left more than 30 days ago. You can delete the folder at any time.

Limits:

- A method that assigns to `super.x` stays an ordinary generator.
- A package with a native addon has not been tried.

## Work on it

Needs Bun 1.4.4, the version that ends up inside the binary.

```sh
bun install
bun run check      # types
bun run build      # builds dist/thence, and sets examples/ up for an editor
bun run test       # builds dist/thence, then tests it
bun scripts/build.ts linux-x64    # or linux-arm64: builds dist/thence-linux-x64
```

`scripts/build.ts` packs Effect and compiles the binary. In it, `src/main.ts` starts a program, `src/bundle.ts` builds and saves its bundle, and `src/rewrite.ts` turns each `function*` into an Effect, `src/program/calls.ts` runs it, and `src/check.ts` has `check` and `init`. `scripts/globals.ts` decides the names that need no import, and `scripts/services.ts` writes the methods of `FileSystem` and the like. `src/program/` is the part that is bundled with every program.
