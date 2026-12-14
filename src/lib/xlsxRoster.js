// 엑셀(.xlsx) 파일을 브라우저 안에서 읽고 반 명단을 찾는다 (docs/board-design.md 17.9).
// 파일은 어디에도 올리지 않는다. 부품을 더하지 않으려고 직접 읽는다:
//   zip 목록(파일 맨 끝) → 압축 풀기(DecompressionStream) → workbook.xml → sharedStrings.xml → 시트 XML
// 명단에 필요한 것(글자와 숫자)만 읽는다. 서식·수식·날짜는 다루지 않는다.
// XML은 정규식으로 읽는다: 브라우저에만 있는 DOMParser를 쓰면 시험(node --test)에서 돌릴 수 없다.

const MAX_FILE_BYTES = 10 * 1024 * 1024 // 이보다 큰 파일은 명단이 아니다
const MAX_UNZIPPED_BYTES = 80 * 1024 * 1024 // 풀면 터무니없이 커지는 파일을 막는다
const MAX_ROWS = 5000 // 이 밖의 칸은 읽지 않는다 (멀리 떨어진 칸 하나 때문에 표가 거대해지지 않게)
const MAX_COLS = 300
const MAX_NAME = 40 // 이름 길이 한도 (보안 규칙과 같다)

const SAVE_AS = "엑셀에서 '다른 이름으로 저장 → Excel 통합 문서(.xlsx)'로 저장해 주세요."
const MSG = {
  tooBig: '파일이 너무 커요(10MB까지). 명단만 들어 있는 엑셀 파일을 골라 주세요.',
  old: `옛 엑셀 형식(.xls)이거나 암호가 걸린 파일이에요. ${SAVE_AS} 암호가 있으면 풀고 저장해 주세요.`,
  notXlsx: `엑셀 파일(.xlsx)이 아니에요. ${SAVE_AS}`,
  locked: '암호가 걸린 파일은 읽을 수 없어요. 엑셀에서 암호를 풀고 다시 저장해 주세요.',
  odd: `이 파일은 읽을 수 없는 방식으로 저장되어 있어요. ${SAVE_AS}`,
  broken: '파일이 깨져서 읽을 수 없어요. 엑셀에서 열어 다시 저장한 뒤 올려 주세요.',
  browser: '이 브라우저에서는 엑셀 파일을 읽을 수 없어요. 크롬이나 삼성 인터넷을 최신 버전으로 올려 주세요.',
}

// ── zip ────────────────────────────────────────────────────────────────────

const u16 = (b, o) => b[o] | (b[o + 1] << 8)
const u32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0

function toBytes(data) {
  if (data instanceof Uint8Array) return data
  if (data instanceof ArrayBuffer) return new Uint8Array(data)
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
  throw new Error(MSG.notXlsx)
}

/** zip 안의 파일 이름을 찾기 쉽게 고른다 (대소문자·빗금 모양이 프로그램마다 조금씩 다르다) */
const entryKey = (name) => name.replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase()

/** zip 맨 끝의 목록을 읽는다: 이름 → { method, size, offset } */
function listZip(bytes) {
  // 끝 기록은 맨 끝 22바이트이고, 그 뒤에 덧붙인 말(최대 65535바이트)이 있을 수 있다
  let end = -1
  for (let i = bytes.length - 22, min = Math.max(0, bytes.length - 22 - 0xffff); i >= min; i--) {
    if (u32(bytes, i) === 0x06054b50) {
      end = i
      break
    }
  }
  if (end < 0) {
    // 'PK'로 시작하면 zip이긴 한데 뒤가 잘린 것이다
    throw new Error(bytes[0] === 0x50 && bytes[1] === 0x4b ? MSG.broken : MSG.notXlsx)
  }
  const count = u16(bytes, end + 10)
  const size = u32(bytes, end + 12)
  const start = u32(bytes, end + 16)
  // 아주 큰 zip(zip64)이나 여러 조각으로 나뉜 zip은 다루지 않는다
  if (count === 0xffff || size === 0xffffffff || start === 0xffffffff) throw new Error(MSG.odd)
  if (u16(bytes, end + 4) !== 0 || u16(bytes, end + 6) !== 0) throw new Error(MSG.odd)
  if (start + size > end) throw new Error(MSG.broken)

  const names = new TextDecoder('utf-8')
  const entries = new Map()
  let p = start
  for (let i = 0; i < count; i++) {
    if (p + 46 > end || u32(bytes, p) !== 0x02014b50) throw new Error(MSG.broken)
    if (u16(bytes, p + 8) & 1) throw new Error(MSG.locked)
    const entry = { method: u16(bytes, p + 10), size: u32(bytes, p + 20), offset: u32(bytes, p + 42) }
    if (entry.size === 0xffffffff || u32(bytes, p + 24) === 0xffffffff || entry.offset === 0xffffffff) {
      throw new Error(MSG.odd)
    }
    const nameLength = u16(bytes, p + 28)
    entries.set(entryKey(names.decode(bytes.subarray(p + 46, p + 46 + nameLength))), entry)
    p += 46 + nameLength + u16(bytes, p + 30) + u16(bytes, p + 32)
  }
  return entries
}

/** zip 안의 파일 하나를 푼다 */
async function unpack(bytes, entry, budget) {
  const at = entry.offset
  if (at + 30 > bytes.length || u32(bytes, at) !== 0x04034b50) throw new Error(MSG.broken)
  // 자료가 시작하는 곳은 파일 앞머리에 적힌 길이로 정한다(목록의 것과 다를 수 있다).
  // 크기는 목록의 것을 쓴다: 앞머리에는 0이라 적고 자료 뒤에 따로 적어 두는 파일이 있다.
  const from = at + 30 + u16(bytes, at + 26) + u16(bytes, at + 28)
  if (from + entry.size > bytes.length) throw new Error(MSG.broken)
  const packed = bytes.subarray(from, from + entry.size)
  if (entry.method === 0) return packed
  if (entry.method !== 8) throw new Error(MSG.odd)

  let reader
  try {
    reader = new Blob([packed]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader()
  } catch {
    throw new Error(MSG.browser)
  }
  const chunks = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.length
      if (total > budget.left) break
      chunks.push(value)
    }
  } catch {
    throw new Error(MSG.broken)
  }
  if (total > budget.left) {
    reader.cancel().catch(() => {})
    throw new Error(MSG.tooBig)
  }
  budget.left -= total
  const out = new Uint8Array(total)
  let o = 0
  for (const chunk of chunks) {
    out.set(chunk, o)
    o += chunk.length
  }
  return out
}

// ── XML ────────────────────────────────────────────────────────────────────

function decodeXml(bytes) {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes)
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes)
  return new TextDecoder('utf-8').decode(bytes)
}

// 어떤 프로그램은 태그 이름 앞에 머리말을 붙인다(<x:c>). 있어도 없어도 같은 태그로 본다.
const PREFIX = '(?:[A-Za-z_][\\w.-]*:)?'
const tagCache = new Map()
const attrCache = new Map()

/** XML에서 이름이 name인 태그를 차례로 찾는다 → [속성 글자열, 안쪽 글자열][] (같은 이름이 겹쳐 들어 있지 않은 태그만) */
function elements(xml, name) {
  let tag = tagCache.get(name)
  if (!tag) {
    tag = {
      open: new RegExp(`<${PREFIX}${name}(\\s[^>]*?)?(/)?>`, 'g'),
      close: new RegExp(`</${PREFIX}${name}\\s*>`, 'g'),
    }
    tagCache.set(name, tag)
  }
  const { open, close } = tag
  const out = []
  open.lastIndex = 0
  let m
  while ((m = open.exec(xml))) {
    if (m[2]) {
      out.push([m[1] || '', ''])
      continue
    }
    close.lastIndex = open.lastIndex
    const end = close.exec(xml)
    if (!end) break
    out.push([m[1] || '', xml.slice(open.lastIndex, end.index)])
    open.lastIndex = close.lastIndex
  }
  return out
}

/** 태그의 속성 값. 없으면 null */
function attr(attrs, name) {
  let pattern = attrCache.get(name)
  if (!pattern) {
    pattern = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`)
    attrCache.set(name, pattern)
  }
  const m = pattern.exec(attrs)
  return m ? unescapeXml(m[1] ?? m[2]) : null
}

const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }

/** &amp; &#44032; &#xAC00; 같은 표기를 글자로 */
function unescapeXml(text) {
  if (!text.includes('&')) return text
  return text.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|amp|lt|gt|quot|apos);/g, (all, ref) => {
    if (ref[0] !== '#') return NAMED[ref]
    const code = ref[1] === 'x' ? parseInt(ref.slice(2), 16) : parseInt(ref.slice(1), 10)
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ''
  })
}

/** 칸의 글자. 엑셀은 XML에 못 넣는 글자를 _x000D_ 처럼 적는다. 줄바꿈은 모두 \n으로 맞춘다 */
function cellText(raw) {
  return unescapeXml(raw)
    .replace(/_x([0-9a-fA-F]{4})_/g, (all, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/\r\n?/g, '\n')
}

const PHONETIC = new RegExp(`<${PREFIX}rPh(?:\\s[^>]*?)?(?:/>|>[\\s\\S]*?</${PREFIX}rPh\\s*>)`, 'g')

/** <si>나 <is> 안의 글자: 조각(<r>)마다 든 <t>를 잇는다. 읽는 법(<rPh>, 한자 위의 작은 글자)은 글자가 아니므로 뺀다 */
function richText(inner) {
  const body = inner.includes('rPh') ? inner.replace(PHONETIC, '') : inner
  let text = ''
  for (const [, t] of elements(body, 't')) text += cellText(t)
  return text
}

function columnIndex(letters) {
  let n = 0
  for (const ch of letters.toUpperCase()) n = n * 26 + ch.charCodeAt(0) - 64
  return n - 1
}

function cellValue(type, inner, shared) {
  if (type === 'inlineStr') {
    const found = elements(inner, 'is')[0]
    return found ? richText(found[1]) : ''
  }
  const found = elements(inner, 'v')[0]
  if (!found) return ''
  const raw = found[1]
  if (type === 's') return shared[Number(raw.trim())] ?? ''
  if (type === 'str') return cellText(raw)
  if (type == null || type === 'n') {
    // 숫자는 글자로: 1.0 → '1', 0.10000000000000001 → '0.1'
    const n = Number(raw)
    if (raw.trim() !== '' && Number.isFinite(n)) return String(n)
  }
  return unescapeXml(raw).trim() // 참·거짓, 오류, 날짜는 적힌 그대로
}

/** 시트 XML → 네모난 표 (빈칸은 '') */
function sheetRows(xml, shared) {
  const cells = []
  let height = 0
  let width = 0
  let r = -1
  for (const [rowAttrs, rowInner] of elements(xml, 'row')) {
    const rowNumber = Number(attr(rowAttrs, 'r'))
    r = rowNumber >= 1 ? rowNumber - 1 : r + 1
    if (r >= MAX_ROWS) continue
    let c = -1
    for (const [attrs, inner] of elements(rowInner, 'c')) {
      const ref = /^[A-Za-z]+/.exec(attr(attrs, 'r') || '')
      c = ref ? columnIndex(ref[0]) : c + 1
      if (c >= MAX_COLS) continue
      const text = cellValue(attr(attrs, 't'), inner, shared)
      if (text === '') continue
      cells.push([r, c, text])
      if (r >= height) height = r + 1
      if (c >= width) width = c + 1
    }
  }
  const rows = Array.from({ length: height }, () => new Array(width).fill(''))
  for (const [row, col, text] of cells) rows[row][col] = text
  return rows
}

/** 'xl' + '../a/b.xml' 같은 상대 주소를 zip 안의 이름으로 */
function resolvePath(base, target) {
  if (target.startsWith('/')) return target.slice(1)
  const parts = base.split('/')
  for (const part of target.split('/')) {
    if (part === '..') parts.pop()
    else if (part && part !== '.') parts.push(part)
  }
  return parts.join('/')
}

/**
 * .xlsx 파일을 읽어 시트마다 칸의 글자를 돌려준다. 파일은 기기 밖으로 나가지 않는다.
 * @param {ArrayBuffer | Uint8Array} data 파일 내용 (`await file.arrayBuffer()`)
 * @returns {Promise<{ sheets: { name: string, rows: string[][] }[] }>} 파일에 적힌 순서의 시트들.
 *   rows[줄][칸]은 0부터 세고, 빈칸은 ''. 숫자도 글자로 준다. 줄마다 칸 수가 같다.
 *   읽을 수 없는 파일이면 화면에 그대로 보여 줄 수 있는 말(error.message)과 함께 실패한다.
 */
export async function readXlsx(data) {
  const bytes = toBytes(data)
  if (bytes.length > MAX_FILE_BYTES) throw new Error(MSG.tooBig)
  if (bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0) throw new Error(MSG.old)
  const entries = listZip(bytes)
  const budget = { left: MAX_UNZIPPED_BYTES }
  const readText = async (path) => {
    const entry = entries.get(entryKey(path))
    return entry ? decodeXml(await unpack(bytes, entry, budget)) : null
  }

  // 시트 이름과 순서는 workbook.xml에, 시트 파일의 자리는 workbook.xml.rels에 있다
  const workbook = (await readText('xl/workbook.xml')) || ''
  const rels = new Map()
  for (const [attrs] of elements((await readText('xl/_rels/workbook.xml.rels')) || '', 'Relationship')) {
    rels.set(attr(attrs, 'Id'), {
      type: attr(attrs, 'Type') || '',
      path: resolvePath('xl', attr(attrs, 'Target') || ''),
    })
  }
  const sharedPath = [...rels.values()].find((rel) => rel.type.endsWith('/sharedStrings'))?.path
  const sharedXml = (await readText(sharedPath || 'xl/sharedStrings.xml')) || ''
  const shared = elements(sharedXml, 'si').map(([, inner]) => richText(inner))

  const sheets = []
  const listed = elements(workbook, 'sheet')
  for (const [attrs] of listed) {
    const rel = rels.get(attr(attrs, '(?:[\\w.-]+:)?id'))
    if (!rel || (rel.type && !rel.type.endsWith('/worksheet'))) continue // 차트만 있는 시트 같은 것
    const xml = await readText(rel.path)
    // 숨긴 시트(지난해 명단을 남겨 둔 것 등)는 표시해 둔다. 고르는 쪽이 건너뛴다
    const state = attr(attrs, 'state') || ''
    if (xml != null) sheets.push({ name: attr(attrs, 'name') || '', hidden: state === 'hidden' || state === 'veryHidden', rows: sheetRows(xml, shared) })
  }
  if (sheets.length === 0) {
    // 목록을 따라가지 못하면 늘 쓰이는 자리의 첫 시트를 읽는다
    const xml = await readText('xl/worksheets/sheet1.xml')
    if (xml == null) throw new Error(MSG.notXlsx)
    sheets.push({ name: (listed[0] && attr(listed[0][0], 'name')) || '', hidden: false, rows: sheetRows(xml, shared) })
  }
  return { sheets }
}

// ── 명단 찾기 ──────────────────────────────────────────────────────────────

const CLASS_LABEL = /^(\d{1,2})\s?반$/ // '2반', '2 반'만 반 이름으로 본다
const NUMBER = /^\d{1,2}$/
const NUMBER_HEAD = /^번\s?호$/ // 번호 칸의 머리글

/** 40자까지만 (이모지 같은 두 칸짜리 글자의 가운데를 자르지 않는다) */
function cutName(name) {
  let cut = name.slice(0, MAX_NAME)
  const last = cut.charCodeAt(cut.length - 1)
  if (last >= 0xd800 && last <= 0xdbff) cut = cut.slice(0, -1)
  return cut.trim()
}

/**
 * 표에서 반 명단을 찾는다. 칸의 위치가 아니라 내용으로 찾는다 (17.9):
 * 'N반' 칸이 둘 이상인 첫 줄이 머리줄, 그 칸들이 반, 그 왼쪽에서 1, 2, 3…이 내려가는 칸이 번호.
 * 'N반' 칸이 하나뿐이어도 그 왼쪽에 '번호' 칸이 있으면 머리줄로 본다(담임의 한 반 명단, 명단 양식에 한 반만 적은 것).
 * 첫 반이 '2반'이고 그 바로 왼쪽 머리칸이 비어 있는데 아래에 이름이 있으면 그 칸을 1반으로 본다.
 * @param {string[][]} rows readXlsx가 준 시트의 rows
 * @returns {{ classes: { no: number, label: string, students: { no: number, name: string }[] }[], warnings: string[] } | null}
 *   반 번호 순서의 반들(이름이 하나도 없는 반은 뺀다)과 사람에게 보여 줄 알림. 명단을 찾지 못하면 null
 */
export function findRoster(rows) {
  if (!Array.isArray(rows)) return null
  const at = (r, c) => {
    const value = rows[r]?.[c]
    return value == null ? '' : String(value)
  }

  // 머리줄: 'N반' 칸이 둘 이상인 첫 줄, 또는 '번호' 칸 오른쪽에 'N반' 칸이 하나 있는 첫 줄
  let head = -1
  let labels = []
  for (let r = 0; r < rows.length && head < 0; r++) {
    const found = []
    for (let c = 0; c < (rows[r]?.length ?? 0); c++) {
      const m = CLASS_LABEL.exec(at(r, c).trim())
      if (m && Number(m[1]) >= 1) found.push({ col: c, no: Number(m[1]) })
    }
    const numberHead = found.length === 1 && rows[r].slice(0, found[0].col).some((_, c) => NUMBER_HEAD.test(at(r, c).trim()))
    if (found.length >= 2 || numberHead) {
      head = r
      labels = found
    }
  }
  if (head < 0) return null

  // 번호가 있는 줄들: 머리줄 아래에서 1부터 커지는 정수. 번호가 없는 줄(담임 이름, 인원수, 합계)은 건너뛰고,
  // 번호가 다시 작아지면(아래에 붙은 다른 표) 거기서 끝낸다. 중간에 빠진 번호(전학)는 괜찮다.
  const numberedRows = (c, loose = false) => {
    const list = []
    let last = 0
    for (let r = head + 1; r < rows.length; r++) {
      const text = at(r, c).trim()
      if (!NUMBER.test(text)) continue
      const no = Number(text)
      if (no <= last) break
      list.push({ row: r, no })
      last = no
    }
    // 번호 칸으로 보려면 1, 2로 시작해야 한다(인원수 같은 숫자 칸과 가리려고). loose: 머리칸이 번호 칸과 같은 글자('번호')면 2번이 빠져 있어도 받는다
    if (loose) return list.length > 0 ? list : null
    return list[0]?.no === 1 && (list.length === 1 || list[1].no === 2) ? list : null
  }

  // 번호 칸: 첫 반의 왼쪽에서 가장 가까운, 1, 2, 3…이 내려가는 칸
  const firstCol = labels[0].col
  let numbered = null
  let numberCol = -1
  for (let c = firstCol - 1; c >= 0 && !numbered; c--) {
    numbered = numberedRows(c)
    if (numbered) numberCol = c
  }
  if (!numbered) return null

  const warnings = []
  const empty = [] // 이름이 하나도 없는 반의 이름표
  const columns = []
  const seen = new Set()
  for (const { col, no } of labels) {
    if (seen.has(no)) {
      warnings.push(`${no}반이 두 번 나와요. 앞의 것만 읽었어요.`)
      continue
    }
    seen.add(no)
    columns.push({ col, no })
  }

  // 이름표 없는 1반: 첫 반이 '2반'이고, 그 바로 왼쪽 머리칸이 비어 있고, 그 아래 번호 줄에 이름(글자)이 있을 때만
  const left = firstCol - 1
  if (
    labels[0].no === 2 &&
    !seen.has(1) &&
    left > numberCol &&
    at(head, left).trim() === '' &&
    numbered.some(({ row }) => /\p{L}/u.test(at(row, left)))
  ) {
    columns.push({ col: left, no: 1 })
  }

  // 반마다 번호 칸이 따로 있는 표('번호 | 8반 | 번호 | 9반')도 있다. 반의 바로 왼쪽 칸이 번호 칸이면 그 반은 그 번호를 쓴다
  // (첫 반의 번호로 세면, 중간 번호가 빠진 반의 학생들이 남의 번호를 받는다)
  const numbersFor = (col) => {
    const left = col - 1
    if (left < 0 || left === numberCol) return numbered
    const title = at(head, left).trim()
    return numberedRows(left, title !== '' && title === at(head, numberCol).trim()) ?? numbered
  }

  // 아래쪽에 반 이름 줄이 또 있으면(1~6반 아래에 7~12반을 붙인 표) 위쪽만 읽었다고 알린다
  for (let r = head + 1; r < rows.length; r++) {
    let count = 0
    for (let c = 0; c < (rows[r]?.length ?? 0); c++) if (CLASS_LABEL.test(at(r, c).trim())) count += 1
    if (count >= 2) {
      warnings.push(`${r + 1}번째 줄에 반 이름이 또 나와요. 그 아래의 표는 읽지 않았어요. 반마다 인원이 맞는지 확인해 주세요.`)
      break
    }
  }

  const classes = []
  for (const { col, no } of columns.sort((a, b) => a.no - b.no)) {
    const label = `${no}반`
    const students = []
    for (const { row, no: number } of numbersFor(col)) {
      // 한 칸에 두 줄로 적은 이름('ROMAN NAME' + '(한글 이름)')은 한 줄로 잇는다
      let name = at(row, col).replace(/\s+/g, ' ').trim()
      if (!name) continue
      if (name.length > MAX_NAME) {
        name = cutName(name)
        warnings.push(`${label} ${number}번의 이름이 너무 길어서 ${MAX_NAME}자까지만 읽었어요.`)
      }
      students.push({ no: number, name })
    }
    if (students.length > 0) classes.push({ no, label, students })
    else empty.push(label)
  }
  // 명단 양식의 흐린 예시('예: 8반')를 고치지 않고 그 아래에 이름을 넣은 칸
  for (let c = 0; c < (rows[head]?.length ?? 0); c++) {
    const label = at(head, c).trim()
    if (!/^예\s*[:：]/.test(label)) continue
    if (numbered.some(({ row }) => at(row, c).trim() !== '')) warnings.push(`'${label}' 칸 아래의 이름은 읽지 않았어요. 칸 이름을 '8반'처럼 반 이름으로 고쳐 주세요.`)
  }
  // 빈 반은 한 줄로 알린다 (양식처럼 쓰지 않는 반 칸이 여럿 있어도 알림이 길어지지 않게)
  if (empty.length > 0) warnings.push(`${empty.join(', ')}에는 이름이 없어서 뺐어요.`)
  return classes.length > 0 ? { classes, warnings } : null
}

/**
 * 파일 이름에서 학년을 짐작한다. '2026학년도'의 6은 학년이 아니다.
 * @param {string} fileName 예: '2026학년도 1학년 명렬.xlsx'
 * @returns {number | null} 1~6, 알 수 없으면 null
 */
export function guessGrade(fileName) {
  // 맥에서 온 파일 이름은 한글이 자모로 풀려 있을 수 있어서 먼저 모은다
  const m = /(?<![0-9])([1-6])\s?학년(?!도)/.exec(String(fileName ?? '').normalize('NFC'))
  return m ? Number(m[1]) : null
}
