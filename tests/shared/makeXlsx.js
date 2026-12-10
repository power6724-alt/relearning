// 시험용 엑셀(.xlsx) 파일 만들기 (docs/board-design.md 17.9).
// 진짜 엑셀 파일과 같은 구조의 zip을 손으로 쓴다. 시험에서만 쓰고, 이름은 가짜만 넣는다.
import { deflateRawSync, crc32 } from 'node:zlib'

const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
const MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const PKG_REL = 'http://schemas.openxmlformats.org/package/2006/relationships'
const TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml'

const esc = (text) => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const escAttr = (text) => esc(text).replace(/"/g, '&quot;')

/** 0 → 'A', 26 → 'AA' */
export function columnName(index) {
  let name = ''
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) name = String.fromCharCode(65 + ((n - 1) % 26)) + name
  return name
}

/**
 * zip 파일을 만든다.
 * @param {{ name: string, data: string | Uint8Array }[]} files
 * @param {{ deflate?: boolean, descriptor?: boolean, localExtra?: boolean }} [options]
 *   deflate: 압축한다(거짓이면 그대로 담는다) / descriptor: 크기를 앞머리에 0으로 적고 자료 뒤에 따로 적는다 /
 *   localExtra: 파일 앞머리에만 덧붙임 칸을 넣는다(목록과 길이가 달라진다)
 * @returns {Uint8Array}
 */
export function makeZip(files, { deflate = true, descriptor = false, localExtra = false } = {}) {
  const parts = []
  const central = []
  let offset = 0
  const push = (buffer) => {
    parts.push(buffer)
    offset += buffer.length
  }
  for (const file of files) {
    const name = Buffer.from(file.name, 'utf8')
    const raw = Buffer.from(file.data)
    const packed = deflate ? deflateRawSync(raw) : raw
    const crc = crc32(raw)
    const flags = 0x0800 | (descriptor ? 0x0008 : 0)
    const extra = localExtra ? Buffer.from([0xfe, 0xca, 0x04, 0x00, 1, 2, 3, 4]) : Buffer.alloc(0)
    const at = offset

    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(flags, 6)
    local.writeUInt16LE(deflate ? 8 : 0, 8)
    local.writeUInt16LE(0x21, 12) // 1980-01-01
    local.writeUInt32LE(descriptor ? 0 : crc, 14)
    local.writeUInt32LE(descriptor ? 0 : packed.length, 18)
    local.writeUInt32LE(descriptor ? 0 : raw.length, 22)
    local.writeUInt16LE(name.length, 26)
    local.writeUInt16LE(extra.length, 28)
    push(local)
    push(name)
    push(extra)
    push(packed)
    if (descriptor) {
      const tail = Buffer.alloc(16)
      tail.writeUInt32LE(0x08074b50, 0)
      tail.writeUInt32LE(crc, 4)
      tail.writeUInt32LE(packed.length, 8)
      tail.writeUInt32LE(raw.length, 12)
      push(tail)
    }

    const entry = Buffer.alloc(46)
    entry.writeUInt32LE(0x02014b50, 0)
    entry.writeUInt16LE(20, 4)
    entry.writeUInt16LE(20, 6)
    entry.writeUInt16LE(flags, 8)
    entry.writeUInt16LE(deflate ? 8 : 0, 10)
    entry.writeUInt16LE(0x21, 14)
    entry.writeUInt32LE(crc, 16)
    entry.writeUInt32LE(packed.length, 20)
    entry.writeUInt32LE(raw.length, 24)
    entry.writeUInt16LE(name.length, 28)
    entry.writeUInt32LE(at, 42)
    central.push(entry, name)
  }
  const directory = Buffer.concat(central)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(files.length, 8)
  end.writeUInt16LE(files.length, 10)
  end.writeUInt32LE(directory.length, 12)
  end.writeUInt32LE(offset, 16)
  return new Uint8Array(Buffer.concat([...parts, directory, end]))
}

/**
 * 표 하나가 든 .xlsx 파일을 만든다. 숫자(number)는 숫자 칸으로, 글자는 글자 칸으로 쓴다. ''·null은 빈칸.
 * @param {(string | number | null)[][]} rows
 * @param {{ deflate?: boolean, descriptor?: boolean, localExtra?: boolean, inline?: boolean, sheetName?: string,
 *   override?: Record<string, string | null> }} [options]
 *   inline: 글자를 sharedStrings.xml에 모으지 않고 칸 안에 쓴다 (그 파일은 만들지 않는다) /
 *   override: zip 안의 파일을 바꿔치기(null이면 뺀다)하거나 더한다. 손으로 쓴 XML을 시험할 때
 * @returns {Uint8Array}
 */
export function makeXlsx(rows, { inline = false, sheetName = 'Sheet1', override = {}, ...zipOptions } = {}) {
  const strings = []
  const indexOf = new Map()
  let sheet = ''
  rows.forEach((row, r) => {
    let cells = ''
    row.forEach((value, c) => {
      if (value == null || value === '') return
      const ref = `${columnName(c)}${r + 1}`
      if (typeof value === 'number') {
        cells += `<c r="${ref}"><v>${value}</v></c>`
      } else if (inline) {
        cells += `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${esc(value)}</t></is></c>`
      } else {
        if (!indexOf.has(value)) {
          indexOf.set(value, strings.length)
          strings.push(value)
        }
        cells += `<c r="${ref}" t="s"><v>${indexOf.get(value)}</v></c>`
      }
    })
    if (cells) sheet += `<row r="${r + 1}">${cells}</row>`
  })

  const parts = new Map([
    [
      '[Content_Types].xml',
      `${HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        `<Override PartName="/xl/workbook.xml" ContentType="${TYPE}.sheet.main+xml"/>` +
        `<Override PartName="/xl/worksheets/sheet1.xml" ContentType="${TYPE}.worksheet+xml"/>` +
        (inline ? '' : `<Override PartName="/xl/sharedStrings.xml" ContentType="${TYPE}.sharedStrings+xml"/>`) +
        '</Types>',
    ],
    [
      '_rels/.rels',
      `${HEAD}<Relationships xmlns="${PKG_REL}">` +
        `<Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    ],
    [
      'xl/workbook.xml',
      `${HEAD}<workbook xmlns="${MAIN}" xmlns:r="${REL}"><sheets>` +
        `<sheet name="${escAttr(sheetName)}" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    ],
    [
      'xl/_rels/workbook.xml.rels',
      `${HEAD}<Relationships xmlns="${PKG_REL}">` +
        `<Relationship Id="rId1" Type="${REL}/worksheet" Target="worksheets/sheet1.xml"/>` +
        (inline ? '' : `<Relationship Id="rId2" Type="${REL}/sharedStrings" Target="sharedStrings.xml"/>`) +
        '</Relationships>',
    ],
  ])
  if (!inline) {
    parts.set(
      'xl/sharedStrings.xml',
      `${HEAD}<sst xmlns="${MAIN}" count="${strings.length}" uniqueCount="${strings.length}">` +
        strings.map((text) => `<si><t xml:space="preserve">${esc(text)}</t></si>`).join('') +
        '</sst>',
    )
  }
  parts.set('xl/worksheets/sheet1.xml', `${HEAD}<worksheet xmlns="${MAIN}"><sheetData>${sheet}</sheetData></worksheet>`)
  for (const [name, data] of Object.entries(override)) {
    if (data == null) parts.delete(name)
    else parts.set(name, data)
  }
  return makeZip(
    [...parts].map(([name, data]) => ({ name, data })),
    zipOptions,
  )
}
