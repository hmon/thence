/** Makes a call of a `function*` an Effect. src/rewrite.ts writes the calls to this. */
import * as Cause from 'effect/Cause'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'

type Body = (this: any, ...args: any[]) => Generator<any, any, any>

// How Effect builds its own values. These names are internal to it, so an Effect upgrade can change them.
const key = '~effect/Effect/'
const evaluate = `${key}evaluate`
const succeeded = `${key}successCont`
const failed = `${key}failureCont`
const ensured = `${key}ensureCont`
const base = Object.getPrototypeOf(Effect.suspend(() => Effect.void))

/** What calling a program's `function*` returns: still a generator, but also an Effect that can run many times. */
interface Call extends Generator<any, any, any> {
  [key: `~effect/${string}`]: any
  body: Body
  self: unknown
  args: any[]
  /** Set once a fiber runs this. The call is then its own frame on the fiber's stack. */
  hasStarted: boolean | undefined
  hasSpan: boolean | undefined
  /** Why the call failed. Set while it cleans up. */
  cause: Cause.Cause<unknown> | undefined
  /** The `yield*` that this call is at. Such as `main (/app/main.ts:9:3)`. */
  waits: string | undefined
}
export const Call = function () {} as unknown as { new (): Call; prototype: any }
Call.prototype = Object.create(Object.getPrototypeOf(function* () {}).prototype)
for (const name of Reflect.ownKeys(base))
  if (name !== Symbol.iterator) Object.defineProperty(Call.prototype, name, Object.getOwnPropertyDescriptor(base, name)!)

export const body = (body: Body) => {
  body.prototype = Call.prototype
  return body
}
/** The call that a fiber is about to start. */
let starting: Call | undefined
export const make = (body: Body, self: unknown, args: any[]) => {
  // Still set when a fiber ran a call that ordinary code had used up before.
  starting = undefined
  const call = body.apply(self, args) as Call
  call.body = body
  call.self = self
  call.args = args
  return call
}
export const wrap = (generator: Body) => {
  body(generator)
  return function (this: unknown, ...args: any[]) {
    return make(generator, this, args)
  }
}

/** The first thing a body does: get its own call if a fiber runs it. Then the fiber runs its calls too, at any depth. */
export const started = () => {
  const call = starting
  starting = undefined
  return call
}
/** Makes the `function*` that `Effect.gen` or `Effect.fn` gets a call, which cleans up when it fails. */
export const inner = (generator: Body) => {
  body(generator)
  return function* (this: unknown, ...args: any[]): Generator<any, any, any> {
    return yield make(generator, this, args)
  }
}
/** Finds what a not fixed `import()` asks for. */
export const pick = async (files: Record<string, () => Promise<unknown>>, path: string) => {
  if (!Object.hasOwn(files, path)) throw new Error(`cannot find ${path}. This import() can load: ${Object.keys(files).join(', ') || 'nothing'}`)
  return files[path]!()
}
/** Stands in for the call in a `function*` that Effect runs itself, such as that of `Effect.gen`. */
export const byEffect = { waits: undefined }

/** Set `THENCE_SPANS=1` to make each named `function*` a tracing span, as `Effect.fn('name')` does. */
const spans = process.env.THENCE_SPANS === '1'

/** Effect ends a printed stack at the first function whose name has `~effect/`, so these need theirs. */
const steps = {
  [evaluate](this: Call, fiber: any) {
    const call = this.hasStarted ? make(this.body, this.self, this.args) : this
    if (spans && !call.hasSpan && call.body.name) {
      call.hasSpan = true
      return (Effect.withSpan(call as any, call.body.name, { captureStackTrace: false } as any) as any)[evaluate](fiber)
    }
    call.hasStarted = true
    starting = call
    return advance(call, call.next(), fiber)
  },
  [succeeded](this: Call, value: unknown, fiber: unknown) {
    return this.cause ? cleanUp(this, () => this.next(value), fiber) : advance(this, this.next(value), fiber)
  },
  /** Effect passes over a failed frame when the fiber is interrupted, unless the frame turns interruption off first. */
  [ensured](fiber: any) {
    if (fiber._interruptedCause && fiber.interruptible) {
      fiber.interruptible = false
      fiber._stack.push(interruptible)
    }
  },
  /** Goes on until the call yields something that takes time. */
  '~effect/advance'(call: Call, state: IteratorResult<any>, fiber: any): unknown {
    while (!state.done) {
      const effect = state.value
      if (!Exit.isExit(effect)) {
        fiber._stack.push(call)
        return effect
      }
      if (effect._tag === 'Failure') return call[failed](effect.cause, fiber, effect)
      state = call.next(effect.value)
    }
    return fiber.succeedWith(state.value)
  },
}
Object.assign(Call.prototype, steps)
const advance = steps['~effect/advance']

/** Lets a fiber be interrupted again once a call has cleaned up. */
const interruptible = Object.create(base, {
  [ensured]: {
    value: (fiber: any) => {
      fiber.interruptible = true
      if (fiber._interruptedCause) return () => Effect.failCause(fiber._interruptedCause)
    },
  },
})
/** Runs what is left of a failed call: its `finally` blocks and the end of its `using` variables. */
const cleanUp = (call: Call, step: () => IteratorResult<any>, fiber: any, exit?: unknown): unknown => {
  let state: IteratorResult<any>
  try {
    state = step()
  } catch (error) {
    call.cause = Cause.combine(call.cause!, Cause.die(error))
    return Effect.failCause(call.cause)
  }
  if (state.done) return exit ?? Effect.failCause(call.cause!)
  if (fiber.interruptible) {
    fiber.interruptible = false
    fiber._stack.push(interruptible)
  }
  fiber._stack.push(call)
  return state.value
}

/** The calls that an error passed through on a fiber. The engine's own stack ends at the innermost one. */
const passed = new WeakMap<object, string[]>()
Call.prototype[failed] = function (this: Call, cause: Cause.Cause<unknown>, fiber: any, exit: unknown) {
  const isLast = !fiber._stack.findLast((frame: unknown) => frame instanceof Call)
  for (const reason of cause.reasons) {
    const error = reason._tag === 'Fail' ? reason.error : reason._tag === 'Die' ? reason.defect : undefined
    if (!(error instanceof Error)) continue
    const calls = passed.get(error) ?? []
    passed.set(error, calls)
    if (this.waits && calls.length < 20) calls.push(this.waits)
    if (isLast) addCalls(error, calls)
  }
  if (this.cause) exit = undefined
  this.cause = this.cause ? Cause.combine(this.cause, cause) : cause
  return cleanUp(this, () => this.return(undefined), fiber, exit)
}
const addCalls = (error: Error, calls: string[]) => {
  passed.delete(error)
  const { stack } = error
  if (!stack || Object.isFrozen(error)) return
  const lines = stack.split('\n')
  // The place where the error was made is already there.
  const added = calls.filter((where) => !stack.includes(where.slice(where.indexOf('(') + 1, where.lastIndexOf(':') + 1)))
  // Effect prints a stack up to the first line of its own.
  const end = lines.findIndex((line) => /Generator\.next|~effect\//.test(line))
  error.stack = lines.toSpliced(end < 0 ? lines.length : end, 0, ...added.map((where) => `    at ${where}`)).join('\n')
}
