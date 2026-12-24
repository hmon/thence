import { join } from 'node:path'

/** What `entry.json` in a program's cache folder says. */
export type Entry = {
  main: string
  bundle: string
  /** The hash of each file that went into the bundle. */
  sources: Record<string, string>
  /** The files that each pattern of an `import()` found. */
  patterns: Record<string, string[]>
}

export const hash = (data: string | Uint8Array) => Bun.hash(data).toString(36)
export const find = (pattern: string) => [...new Bun.Glob(pattern).scanSync('/')].sort()

/** The bundle that an earlier start left for this program, unless one of its files has changed since. */
export const saved = async (main: string, cache: string, build: string): Promise<string | undefined> => {
  try {
    const { bundle, sources, patterns }: Entry = await Bun.file(join(cache, `${build}-${hash(main)}`, 'entry.json')).json()
    // shortcut: a new file that `./name` would now find first goes unnoticed, until one of the program's files changes.
    for (const file in sources) if (hash(await Bun.file(file).bytes()) !== sources[file]) return undefined
    for (const pattern in patterns) if (find(pattern).filter((path) => path !== main).join() !== patterns[pattern]!.filter((path) => path !== main).join()) return undefined
    return bundle
  } catch {
    return undefined
  }
}
