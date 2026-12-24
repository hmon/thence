// A program that checks what a call of a `function*` can do. It runs in thence, from test/thence.test.ts.
import { Console, Data, Effect, Exit, Fiber, Option, Schedule } from 'effect'

const check = (name: string, actual: unknown, expected: unknown) =>
  Console.log(JSON.stringify(actual) === JSON.stringify(expected) ? 'ok ' : 'WRONG', name, actual)

class Bad extends Data.TaggedError('Bad')<{ n: number }> {}

let runs = 0
function* flaky(limit = 3) {
  runs++
  if (runs < limit) yield* new Bad({ n: runs })
  return runs
}
function* add(a: number, b: number) {
  return (yield* Effect.succeed(a)) + (yield* Effect.sync(() => b))
}
const expression = function* (x: number) {
  return yield* add(x, 1)
}
class Box {
  v = 7;
  *get(k: number) {
    return this.v + (yield* add(k, 0))
  }
  static *of() {
    return yield* add(20, 2)
  }
  *[Symbol.iterator]() {
    yield* [this.v, this.v]
  }
}
class Big extends Box {
  override *get(k: number): Generator<Effect.Effect<number>, number> {
    return (yield* super.get(k)) * 10
  }
}
const literal = {
  __proto__: { *base(n: number) { return n + 1 } },
  *base(n: number): Generator<any, number> {
    const get = () => super.base
    return (yield* super.base(n)) + (typeof get() === 'function' ? 10 : 0)
  },
}
const cleaned: string[] = []
const note = (text: string) => Effect.sync(() => void cleaned.push(text))
const file = (name: string) => ({ [Symbol.dispose]: () => void cleaned.push(`closed ${name}`) })
function* cleans(work: Effect.Effect<unknown, unknown>) {
  using _file = file('a')
  try {
    try {
      yield* work
    } finally {
      yield* Effect.sleep('1 millis')
      yield* note('inner')
    }
  } catch {
    cleaned.push('never')
  } finally {
    yield* note('outer')
  }
  return 'done'
}
const cleansFn = Effect.fn('cleansFn')(function* (this: void, n: number) {
  try {
    yield* new Bad({ n })
  } finally {
    yield* note('fn')
  }
})
const object = {
  *twice(n: number) {
    yield* Effect.void
    return n * 2
  },
}
function* numbers(n: number): Generator<number, void> {
  if (n > 0) {
    yield n
    yield* numbers(n - 1)
  }
}
function* sum(/* a * in a comment */ n: number) {
  let total = 0
  for (const x of numbers(n)) total += x
  return total + (yield* add([...numbers(3)].length, 0))
}
function* deep(n: number): Generator<Effect.Effect<number>, number> {
  return n === 0 ? yield* add(1, 0) : yield* deep(n - 1)
}
const twice = (f: () => Iterable<number>) => [...f(), ...f()]
const named = Effect.fn('named')(function* (n: number) {
  return yield* add(n, 1)
})

export default function* () {
  yield* check('retry', yield* Effect.retry(flaky(), Schedule.recurs(5)), 3)
  yield* check('pipe', yield* add(1, 2).pipe(Effect.map((n) => n + 1)), 4)
  yield* check('all', yield* Effect.all([add(1, 2), add(3, 4)], { concurrency: 2 }), [3, 7])
  yield* check('expression', yield* expression(4), 5)
  yield* check('method', yield* new Box().get(1), 8)
  yield* check('method with super', yield* new Big().get(1), 80)
  yield* check('method with super, passed on', yield* Effect.retry(new Big().get(2), Schedule.recurs(1)), 90)
  yield* check('object method with super', yield* literal.base(1), 12)
  yield* check('static method', yield* Box.of(), 22)
  yield* check('object method', yield* object.twice(4), 8)
  yield* check('iterable class', [...new Box()], [7, 7])
  const call = add(1, 1)
  yield* check('one call, run twice', [yield* call, yield* call], [2, 2])
  yield* check('one call, run twice at once', yield* Effect.all([call, call], { concurrency: 2 }), [2, 2])
  yield* check('ordinary generator', [...numbers(4)], [4, 3, 2, 1])
  const used: any = numbers(1)
  yield* check('ordinary generator, used up before', [...used, yield* used, ...numbers(2)], [1, null, 2, 1])
  yield* check('ordinary generator in an effect', yield* sum(4), 13)
  yield* check(
    'ordinary generator as an argument',
    twice(function* () {
      yield* numbers(2)
    }),
    [2, 1, 2, 1],
  )
  runs = 0
  yield* check('typed error', yield* Effect.catchTag(flaky(9), 'Bad', ({ n }) => Effect.succeed(-n)), -1)
  const exit = yield* Effect.exit(flaky(9))
  yield* check('failure', Exit.isFailure(exit), true)
  yield* check('Effect.fn', yield* named(1), 2)
  yield* check('Effect.gen', yield* Effect.gen(() => add(2, 2)), 4)
  yield* check('Option.gen', Option.getOrNull(Option.gen(function* () { return yield* Option.some(1) })), 1)
  yield* check('fork', yield* Fiber.join(yield* Effect.forkChild(add(5, 5))), 10)
  const seen: string[] = []
  function* waits() {
    yield* Effect.never
  }
  const fiber = yield* Effect.forkChild(Effect.ensuring(waits(), Effect.sync(() => seen.push('closed'))))
  yield* Effect.sleep('5 millis')
  yield* Fiber.interrupt(fiber)
  yield* check('interrupt', seen, ['closed'])
  const takeCleaned = () => cleaned.splice(0).join()
  yield* check('cleanup after success', [yield* cleans(Effect.void), takeCleaned()], ['done', 'inner,outer,closed a'])
  yield* check('cleanup after failure', [(yield* Effect.flip(cleans(new Bad({ n: 4 })))) instanceof Bad, takeCleaned()], [true, 'inner,outer,closed a'])
  yield* check('cleanup after a late failure', [Exit.isFailure(yield* Effect.exit(cleans(Effect.delay(Effect.die('x'), 1)))), takeCleaned()], [true, 'inner,outer,closed a'])
  const stopped = yield* Effect.forkChild(cleans(Effect.never))
  yield* Effect.sleep('5 millis')
  yield* Fiber.interrupt(stopped)
  yield* check('cleanup after an interrupt', [Exit.hasInterrupts(yield* Fiber.await(stopped)), takeCleaned()], [true, 'inner,outer,closed a'])
  yield* check('cleanup in Effect.fn', [(yield* Effect.flip(cleansFn(3))).n, takeCleaned()], [3, 'fn'])
  yield* check('cleanup in Effect.gen', [Exit.isFailure(yield* Effect.exit(Effect.gen(function* () { using _f = file('b'); yield* Effect.fail(1) }))), takeCleaned()], [true, 'closed b'])
  function* failsTwice() {
    try { yield* Effect.fail('first') } finally { yield* Effect.fail('second') }
  }
  const both = yield* Effect.exit(failsTwice())
  yield* check('a failure while cleaning up', Exit.isFailure(both) && both.cause.reasons.map((r) => r._tag === 'Fail' && r.error), ['first', 'second'])
  yield* check('10,000 calls deep', yield* deep(10_000), 1)
}
