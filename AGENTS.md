# Code style

For Effect code: `examples/`, `compare/` and the programs in the README. `src/` and `scripts/` are mostly plain TypeScript, where only the parts that use Effect follow this. The programs in `test/` may break these rules when they test the other form, such as a `function*`.

- **Chain with `.pipe(…)`, from start to end.** Put each step on its own line, even when there is only one. Do the same with long array chains.
- **One thing per step.** Group in one `Effect.map`, filter in the next.
- **`Effect.map` when the callback returns a value, `Effect.flatMap` when it returns an effect.** An effect returned from `map` never runs, and `thence check` does not notice.
- **Never `Effect.andThen`.** Its name does not say what it does with the value. Use `Effect.tap` to run an effect and keep the value.
- **A function that is one chain is a normal function** that returns the effect, not a `function*` with `return yield*`. Use `function*` for several steps that a chain cannot hold, and for the default export of a program.
- **`Match` instead of a ternary or `if`s** to choose between cases of a value. A ternary is fine for a plain yes or no.
- **Call services directly** where thence allows it: `Digest.digestHex(…)`, not `yield* Digest.Digest` first.
- **Loop with `Effect.forEach(list, …)`.**
- **Do not add methods to effects or arrays.** `effect.map(…)` and `yield* list.forEach(…)` were tried and removed.

```ts
function fileAt(path: string) {
  return FileSystem.stat(path).pipe(
    Effect.map(({ size }) => [{ path, size }]),
    Effect.catch(skip(path)),
  )
}

Match.value(type).pipe(
  Match.when('Directory', () => filesIn(path)),
  Match.when('File', () => fileAt(path)),
  Match.orElse(() => Effect.succeed([])),
)
```
