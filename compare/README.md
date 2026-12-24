# The same program twice

A small tool that lists files with the same content, written for `thence` (`thence.ts`) and for plain Bun with Effect (`bun.ts`). `test/compare.test.ts` checks that both do the same.

```sh
./dist/thence compare/thence.ts <folder> --min-size 100
bun compare/bun.ts <folder> --min-size 100
```

| | `thence` | Bun |
|---|---|---|
| Lines | 50 | 54 |
| `Effect.fn` wrappers | 0 | 5 |
| Start (`--help`) | 29 ms | 179 ms |
| Start, bundled with bytecode | done by itself | 37 ms |
| Finds a missing service in the type check | yes, with `thence check` | yes |
| Shows the callers of an error | yes | yes |
| Types in the editor in any folder | yes, after `thence init` | yes |

Medians of 21 to 25 runs on one Mac. A linked source map adds about 19 ms to the start of a bundle.
