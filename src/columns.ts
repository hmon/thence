const digits = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
const values = new Uint8Array(128)
for (let i = 0; i < 64; i++) values[digits.charCodeAt(i)] = i

/** Corrects the column of each place in the `mappings` of a source map. `columns` has a function for each source to correct. */
export const correct = (mappings: string, columns: (((line: number, column: number) => number) | undefined)[]): string => {
  // Each number is the difference to the one before it. Only those of the original column change.
  let source = 0, line = 0, column = 0, written = 0
  let result = ''
  let copied = 0
  let field = 0
  for (let i = 0; i < mappings.length; ) {
    const char = mappings.charCodeAt(i)
    if (char === 44 /* , */ || char === 59 /* ; */) {
      field = 0
      i++
      continue
    }
    const start = i
    let bits = 0, shift = 0, digit: number
    do {
      digit = values[mappings.charCodeAt(i++)]!
      bits |= (digit & 31) << shift
      shift += 5
    } while (digit & 32)
    const difference = bits & 1 ? -(bits >>> 1) : bits >>> 1
    if (field === 1) source += difference
    else if (field === 2) line += difference
    else if (field === 3) {
      column += difference
      const right = columns[source]?.(line, column) ?? column
      if (right - written !== difference) {
        result += mappings.slice(copied, start) + encode(right - written)
        copied = i
      }
      written = right
    }
    field++
  }
  return result + mappings.slice(copied)
}

const encode = (value: number) => {
  let bits = value < 0 ? (-value << 1) | 1 : value << 1
  let text = ''
  do {
    const digit = bits & 31
    bits >>>= 5
    text += digits[bits ? digit | 32 : digit]
  } while (bits)
  return text
}
