import type { Effect, Inspectable, Pipeable, Unify } from 'effect'

type ErrorOf<T> = T extends Effect.Effect<any, infer E, any> ? E : never
type NeedOf<T> = T extends Effect.Effect<any, any, infer R> ? R : never

declare global {
  /** In a program, calling a `function*` gives an Effect. Its errors and services come from what it yields. */
  interface Generator<T, TReturn, TNext> extends Pipeable.Pipeable, Inspectable.Inspectable {
    readonly [Effect.TypeId]: Effect.Variance<TReturn, ErrorOf<T>, NeedOf<T>>
    [Symbol.iterator](): Generator<T, TReturn, TNext> & Effect.EffectIterator<Effect.Effect<TReturn, ErrorOf<T>, NeedOf<T>>>
    [Unify.typeSymbol]?: unknown
    [Unify.unifySymbol]?: Effect.EffectUnify<this>
    [Unify.ignoreSymbol]?: {}
  }
}
