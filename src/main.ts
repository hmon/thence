import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { saved } from './saved.ts'

declare const BUILD: string

const fail = (message: string, code = 1): never => {
  console.error(`thence: ${message}`)
  process.exit(code)
}

const usage = `usage: thence <file.ts> [arguments]   run a program
       thence check <file.ts>         check its types and services
       thence init [folder]           set a folder up for your editor
       thence add <package>           install a package from npm`
const cache = join(process.env.XDG_CACHE_HOME || join(homedir(), '.cache'), 'thence')
const find = async (file: string | undefined) => {
  if (!file) return fail(usage, 2)
  const path = resolve(file)
  return (await Bun.file(path).exists()) ? path : fail(`cannot find ${path}`)
}

// A program with one of these names still runs as `./check`.
const [command, argument] = process.argv.slice(2)
if (command === 'add') {
  // The binary holds all of Bun, which does this when asked to.
  const { exited } = Bun.spawn([process.execPath, ...process.argv.slice(2)], { env: { ...process.env, BUN_BE_BUN: '1' }, stdio: ['inherit', 'inherit', 'inherit'] })
  process.exit(await exited)
}
if (command === 'check' || command === 'init') {
  const { check, init } = await import('./check.ts')
  const { Problem } = await import('./bundle.ts')
  try {
    if (command === 'init') await init(resolve(argument ?? '.'), cache, BUILD)
    process.exit(command === 'init' || (await check(await find(argument), cache, BUILD)) ? 0 : 1)
  } catch (error) {
    if (error instanceof Problem) fail(error.message)
    throw error
  }
}

const [file] = process.argv.splice(2, 1)
const main = await find(file)
let path = await saved(main, cache, BUILD)
if (!path) {
  const { bundle, Problem } = await import('./bundle.ts')
  try {
    path = await bundle(main, cache, BUILD)
  } catch (error) {
    if (error instanceof Problem) fail(error.message)
    throw error
  }
}

try {
  await import(path)
} catch (error) {
  // The program threw while it loaded.
  console.error(error)
  process.exit(1)
}
