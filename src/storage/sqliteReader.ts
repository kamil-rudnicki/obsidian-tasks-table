// Reads the tables of a SQLite database file without a SQLite library. It
// knows only what reading a table needs: the file header, table b-tree pages,
// overflow pages and records (https://www.sqlite.org/fileformat2.html).
// It is here to move the data out of the files of Tasks Table 0.5.0 and older,
// so it reads rowid tables only, and a column that is an alias of the row id
// (`integer primary key`) reads as null. Those tables have no such column.

export type SqliteValue = null | number | bigint | string | Uint8Array

export type SqliteTable = {
  columns: string[]
  // One value per column. A row saved before a column was added has null.
  rows: SqliteValue[][]
}

export class SqliteReadError extends Error {
  constructor(problem: string) {
    super(`Tasks table: the SQLite file cannot be read: ${problem}.`)
  }
}

const fail = (problem: string): never => {
  throw new SqliteReadError(problem)
}

const fileHeader = 'SQLite format 3\0'
const leafTablePage = 13
const interiorTablePage = 5

const byteAt = (data: Uint8Array, offset: number): number => {
  if (offset < 0 || offset >= data.length) {
    fail('a value goes past the end of its page')
  }
  return data[offset]
}

const readUint16 = (data: Uint8Array, offset: number): number => byteAt(data, offset) * 0x100 + byteAt(data, offset + 1)

const readUint32 = (data: Uint8Array, offset: number): number => readUint16(data, offset) * 0x10000 + readUint16(data, offset + 2)

const readBytes = (data: Uint8Array, offset: number, length: number): Uint8Array => {
  if (offset < 0 || length < 0 || offset + length > data.length) {
    fail('a value goes past the end of its page')
  }
  return data.subarray(offset, offset + length)
}

// A variable-length integer of 1 to 9 bytes. Values above 2^53 lose precision;
// only row ids can be that large, and they are not used.
const readVarint = (data: Uint8Array, offset: number): { value: number; next: number } => {
  let value = 0
  for (let index = 0; index < 8; index += 1) {
    const byte = byteAt(data, offset + index)
    value = value * 0x80 + (byte & 0x7f)
    if (byte < 0x80) {
      return { value, next: offset + index + 1 }
    }
  }
  return { value: value * 0x100 + byteAt(data, offset + 8), next: offset + 9 }
}

const readSignedInteger = (data: Uint8Array, offset: number, length: number): number | bigint => {
  const bytes = readBytes(data, offset, length)
  let value = 0n
  for (const byte of bytes) {
    value = (value << 8n) | BigInt(byte)
  }
  const bits = BigInt(length * 8)
  if (value >= 1n << (bits - 1n)) {
    value -= 1n << bits
  }
  return value >= BigInt(Number.MIN_SAFE_INTEGER) && value <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(value) : value
}

const integerSizes: Record<number, number> = { 1: 1, 2: 2, 3: 3, 4: 4, 5: 6, 6: 8 }

// The names of the columns in a `create table` statement.
export const parseColumnNames = (sql: string): string[] => {
  const withoutComments = sql.replace(/--[^\n]*|\/\*[\s\S]*?\*\//gu, ' ')
  const start = withoutComments.indexOf('(')
  const end = withoutComments.lastIndexOf(')')
  if (start < 0 || end < start) {
    fail('a table has no columns')
  }

  const definitions: string[] = []
  let depth = 0
  let quote: string | null = null
  let current = ''
  for (const character of withoutComments.slice(start + 1, end)) {
    if (quote) {
      quote = character === quote ? null : quote
    } else if (`"'\`[`.includes(character)) {
      quote = character === '[' ? ']' : character
    } else if (character === '(') {
      depth += 1
    } else if (character === ')') {
      depth -= 1
    } else if (character === ',' && depth === 0) {
      definitions.push(current)
      current = ''
      continue
    }
    current += character
  }
  definitions.push(current)

  return definitions.flatMap((definition) => {
    const match = /^\s*(?:"((?:[^"]|"")*)"|`((?:[^`]|``)*)`|\[([^\]]*)\]|([^\s(]+))/u.exec(definition)
    if (!match) {
      return []
    }
    const [, doubleQuoted, backQuoted, bracketed, bare] = match
    if (bare && /^(?:constraint|primary|unique|check|foreign)$/iu.test(bare)) {
      return []
    }
    return [doubleQuoted?.replace(/""/gu, '"') ?? backQuoted?.replace(/``/gu, '`') ?? bracketed ?? bare]
  })
}

export const readSqliteFile = (bytes: Uint8Array) => {
  if (bytes.length < 100 || new TextDecoder().decode(bytes.subarray(0, 16)) !== fileHeader) {
    fail('it is not a SQLite database')
  }

  const storedPageSize = readUint16(bytes, 16)
  const pageSize = storedPageSize === 1 ? 0x10000 : storedPageSize
  if (pageSize < 512 || (pageSize & (pageSize - 1)) !== 0) {
    fail('the page size is not valid')
  }
  const usableSize = pageSize - byteAt(bytes, 20)
  if (usableSize < 480) {
    fail('the page size is not valid')
  }
  const pageCount = Math.floor(bytes.length / pageSize)
  // 1 is UTF-8, 2 is UTF-16le and 3 is UTF-16be. A file with no tables yet can have 0.
  const encoding = readUint32(bytes, 56)
  if (encoding > 3) {
    fail('the text encoding is not known')
  }
  const decoder = new TextDecoder(encoding === 2 ? 'utf-16le' : encoding === 3 ? 'utf-16be' : 'utf-8')

  const readPage = (number: number): Uint8Array => {
    if (!Number.isInteger(number) || number < 1 || number > pageCount) {
      fail(`page ${number} is not in the file`)
    }
    return bytes.subarray((number - 1) * pageSize, number * pageSize)
  }

  // A cell of a table leaf page: the payload size, the row id, then the
  // payload. A payload that does not fit continues on a chain of overflow pages.
  const readLeafCell = (page: Uint8Array, offset: number): Uint8Array => {
    const payloadSize = readVarint(page, offset)
    const start = readVarint(page, payloadSize.next).next
    const size = payloadSize.value
    const maxLocal = usableSize - 35
    if (size <= maxLocal) {
      return readBytes(page, start, size)
    }
    if (size > pageCount * usableSize) {
      fail('a row is larger than the file')
    }

    const minLocal = Math.floor(((usableSize - 12) * 32) / 255) - 23
    const spill = minLocal + ((size - minLocal) % (usableSize - 4))
    const localSize = spill <= maxLocal ? spill : minLocal
    const payload = new Uint8Array(size)
    payload.set(readBytes(page, start, localSize))

    let filled = localSize
    let next = readUint32(page, start + localSize)
    const visited = new Set<number>()
    while (filled < size) {
      if (visited.has(next)) {
        fail('an overflow page chain loops')
      }
      visited.add(next)
      const overflow = readPage(next)
      const length = Math.min(usableSize - 4, size - filled)
      payload.set(readBytes(overflow, 4, length), filled)
      filled += length
      next = readUint32(overflow, 0)
    }
    return payload
  }

  // The payloads of every row of the table b-tree at `rootPage`, in row id order.
  const readTablePayloads = (rootPage: number): Uint8Array[] => {
    const payloads: Uint8Array[] = []
    const visited = new Set<number>()

    const visit = (number: number): void => {
      if (visited.has(number)) {
        fail('a table page is used twice')
      }
      visited.add(number)
      const page = readPage(number)
      // Page 1 starts with the 100-byte file header.
      const header = number === 1 ? 100 : 0
      const type = byteAt(page, header)
      const cellCount = readUint16(page, header + 3)

      if (type === leafTablePage) {
        for (let cell = 0; cell < cellCount; cell += 1) {
          payloads.push(readLeafCell(page, readUint16(page, header + 8 + cell * 2)))
        }
      } else if (type === interiorTablePage) {
        // Each cell points to the child page with the smaller row ids; the
        // header points to the last child.
        for (let cell = 0; cell < cellCount; cell += 1) {
          visit(readUint32(page, readUint16(page, header + 12 + cell * 2)))
        }
        visit(readUint32(page, header + 8))
      } else {
        fail(`page ${number} is not a table page`)
      }
    }

    visit(rootPage)
    return payloads
  }

  const readValue = (payload: Uint8Array, offset: number, type: number): { value: SqliteValue; size: number } => {
    if (type === 0) {
      return { value: null, size: 0 }
    }
    if (type in integerSizes) {
      const size = integerSizes[type]
      return { value: readSignedInteger(payload, offset, size), size }
    }
    if (type === 7) {
      const bytes = readBytes(payload, offset, 8)
      return { value: new DataView(bytes.buffer, bytes.byteOffset, 8).getFloat64(0), size: 8 }
    }
    if (type === 8 || type === 9) {
      return { value: type - 8, size: 0 }
    }
    if (type >= 12) {
      const size = Math.floor((type - 12) / 2)
      const bytes = readBytes(payload, offset, size)
      return { value: type % 2 === 0 ? bytes.slice() : decoder.decode(bytes), size }
    }
    return fail(`a value has the unknown type ${type}`)
  }

  // A record: a header with the size and type of each value, then the values.
  const readRecord = (payload: Uint8Array): SqliteValue[] => {
    const headerSize = readVarint(payload, 0)
    if (headerSize.value > payload.length || headerSize.value < headerSize.next) {
      fail('a row header is not valid')
    }

    const types: number[] = []
    for (let offset = headerSize.next; offset < headerSize.value; ) {
      const type = readVarint(payload, offset)
      types.push(type.value)
      offset = type.next
    }

    let offset = headerSize.value
    return types.map((type) => {
      const { value, size } = readValue(payload, offset, type)
      offset += size
      return value
    })
  }

  // The schema table on page 1 has the columns type, name, tbl_name, rootpage and sql.
  const schema = readTablePayloads(1).map(readRecord)

  // The table's rows, or null when the file has no table with this name.
  const readTable = (name: string): SqliteTable | null => {
    const entry = schema.find(
      ([type, tableName]) => type === 'table' && typeof tableName === 'string' && tableName.toLowerCase() === name.toLowerCase(),
    )
    if (!entry) {
      return null
    }

    const [, , , rootPage, sql] = entry
    if (typeof rootPage !== 'number' || typeof sql !== 'string') {
      return fail(`the table ${name} has no pages`)
    }
    const columns = parseColumnNames(sql)
    const rows = readTablePayloads(rootPage).map((payload) => {
      const values = readRecord(payload)
      return columns.map((_column, index) => values[index] ?? null)
    })
    return { columns, rows }
  }

  return { readTable }
}
