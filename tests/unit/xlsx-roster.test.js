// 엑셀 명단 읽기 시험 (docs/board-design.md 17.9).
// 시험용 파일은 여기서 코드로 만든다. 이름은 모두 가짜다(학생0805 같은 것).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readXlsx, findRoster, guessGrade } from '../../src/lib/xlsxRoster.js'
import { makeXlsx, makeZip } from '../shared/makeXlsx.js'

const eq = assert.deepStrictEqual
const MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
const rowsOf = async (file) => (await readXlsx(file)).sheets[0].rows
/** 오류의 말이 사람이 읽을 한국어이고 pattern에 맞는지 */
const fails = (file, pattern) =>
  assert.rejects(readXlsx(file), (error) => {
    assert.ok(error instanceof Error)
    assert.match(error.message, pattern)
    assert.match(error.message, /[가-힣]/)
    assert.doesNotMatch(error.message, /zip|XML|undefined|Error/i)
    return true
  })

// ── 파일 읽기 ──────────────────────────────────────────────────────────────

test('담는 방식이 달라도 같은 표를 읽는다 (그대로 담기, 압축, 크기를 뒤에 적기, 칸 안 글자)', async () => {
  const table = [
    ['가', 1, '', '다 라'],
    ['', '둘째\n줄'],
    [],
    ['끝', 2.5, -3],
  ]
  const expected = [
    ['가', '1', '', '다 라'],
    ['', '둘째\n줄', '', ''],
    ['', '', '', ''],
    ['끝', '2.5', '-3', ''],
  ]
  const variants = [
    { deflate: false },
    { deflate: true },
    { deflate: true, descriptor: true },
    { deflate: false, descriptor: true, localExtra: true },
    { deflate: true, inline: true },
    { deflate: false, inline: true, localExtra: true },
  ]
  for (const options of variants) {
    const file = makeXlsx(table, options)
    const book = await readXlsx(file)
    eq(book, { sheets: [{ name: 'Sheet1', hidden: false, rows: expected }] }, JSON.stringify(options))
  }
  // ArrayBuffer로 줘도, 큰 버퍼의 한가운데를 가리키는 Uint8Array로 줘도 된다
  const file = makeXlsx(table, { sheetName: '1학년 & 명렬' })
  const padded = new Uint8Array(file.length + 200)
  padded.set(file, 100)
  eq((await readXlsx(padded.buffer.slice(100, 100 + file.length))).sheets[0].name, '1학년 & 명렬')
  eq(await rowsOf(padded.subarray(100, 100 + file.length)), expected)
})

test('글자 조각을 잇고, 읽는 법(rPh)은 빼고, XML 표기를 글자로 바꾼다', async () => {
  const shared =
    `<sst xmlns="${MAIN}" count="4" uniqueCount="4">` +
    '<si><r><rPr><b/><sz val="11"/></rPr><t>가나</t></r><r><t xml:space="preserve"> 다라</t></r></si>' +
    '<si><t>山田</t><rPh sb="0" eb="2"><t>ヤマダ</t></rPh><phoneticPr fontId="1"/></si>' +
    '<si/>' +
    '<si><t>A &amp; B &lt;C&gt; &quot;D&quot; &apos;E&apos; &#44032;&#xB098; 줄1_x000D_\n줄2 _x005F_x0041_</t></si>' +
    '</sst>'
  const sheet =
    `<worksheet xmlns="${MAIN}" xmlns:x="${MAIN}"><sheetViews><sheetView workbookViewId="0"/></sheetViews>` +
    '<cols><col min="1" max="1" width="9"/></cols><sheetData>' +
    '<row r="1" spans="1:6"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c>' +
    '<c r="C1" t="s"><v>2</v></c><c r="D1" s="3" t="s"><v>3</v></c></row>' +
    '<row r="3"><c r="B3" t="str"><f>A1&amp;"x"</f><v>가 &amp; 나</v></c><c r="C3"><v>12.0</v></c><c r="E3" s="2"/>' +
    '<c r="F3" t="inlineStr"><is><r><t>인</t></r><r><t>라인</t></r><rPh sb="0" eb="1"><t>읽기</t></rPh></is></c></row>' +
    '<x:row r="4"><x:c r="A4"><x:v>7</x:v></x:c><x:c t="s"><x:v>0</x:v></x:c></x:row>' +
    '</sheetData></worksheet>'
  const file = makeXlsx([], { override: { 'xl/sharedStrings.xml': shared, 'xl/worksheets/sheet1.xml': sheet } })
  eq(await rowsOf(file), [
    ['가나 다라', '山田', '', 'A & B <C> "D" \'E\' 가나 줄1\n줄2 _x0041_', '', ''],
    ['', '', '', '', '', ''],
    ['', '가 & 나', '12', '', '', '인라인'],
    ['7', '가나 다라', '', '', '', ''],
  ])
})

test('시트 목록을 따라가고, 목록이 없으면 sheet1.xml을 읽는다', async () => {
  const sheetXml = (text) =>
    `<worksheet xmlns="${MAIN}"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>${text}</t></is></c></row></sheetData></worksheet>`
  const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
  // 시트 둘: 목록의 순서(둘째 → 첫째)대로, 자리는 rels가 가리키는 대로
  const two = makeXlsx([], {
    inline: true,
    override: {
      'xl/workbook.xml':
        `<workbook xmlns="${MAIN}" xmlns:r="${rel}"><sheets><sheet name="뒤" sheetId="2" r:id="rId7"/>` +
        '<sheet name="앞" sheetId="1" r:id="rId1"/></sheets></workbook>',
      'xl/_rels/workbook.xml.rels':
        `<Relationships><Relationship Id="rId1" Type="${rel}/worksheet" Target="worksheets/sheet1.xml"/>` +
        `<Relationship Id="rId7" Type="${rel}/worksheet" Target="/xl/worksheets/other.xml"/></Relationships>`,
      'xl/worksheets/sheet1.xml': sheetXml('첫째'),
      'xl/worksheets/other.xml': sheetXml('둘째'),
    },
  })
  eq((await readXlsx(two)).sheets, [
    { name: '뒤', hidden: false, rows: [['둘째']] },
    { name: '앞', hidden: false, rows: [['첫째']] },
  ])
  // rels가 없어도 늘 쓰이는 자리의 첫 시트를 읽는다
  const bare = makeXlsx([['가', '나']], { override: { 'xl/_rels/workbook.xml.rels': null } })
  eq(await rowsOf(bare), [['가', '나']], '글자 모음(sharedStrings)도 기본 자리에서 찾는다')
})

/** zip 목록의 모든 항목에서 at번째 바이트를 고친 사본 */
function patchDirectory(file, at, change) {
  const copy = file.slice()
  const view = new DataView(copy.buffer)
  let p = view.getUint32(copy.length - 22 + 16, true)
  for (let i = view.getUint16(copy.length - 22 + 10, true); i > 0; i--) {
    copy[p + at] = change(copy[p + at])
    p += 46 + view.getUint16(p + 28, true) + view.getUint16(p + 30, true) + view.getUint16(p + 32, true)
  }
  return copy
}

test('읽을 수 없는 파일은 쉬운 한국어로 까닭을 알린다', async () => {
  const good = makeXlsx([['가']])
  const saveAs = /Excel 통합 문서\(\.xlsx\)'로 저장해 주세요/
  // 옛 엑셀(.xls)
  const xls = new Uint8Array(4096)
  xls.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])
  await fails(xls, saveAs)
  await fails(xls, /\.xls/)
  // zip이 아닌 것
  await fails(new TextEncoder().encode('번호,이름\n1,가나다\n'.repeat(50)), saveAs)
  await fails(new Uint8Array(0), saveAs)
  await fails(new ArrayBuffer(10), saveAs)
  await fails('글자열', saveAs)
  // zip이지만 엑셀이 아닌 것
  await fails(makeZip([{ name: 'hello.txt', data: '안녕' }]), saveAs)
  // 뒤가 잘린 파일
  await fails(good.subarray(0, good.length >> 1), /깨져서/)
  // 10MB 초과
  await fails(new Uint8Array(10 * 1024 * 1024 + 1), /너무 커요/)
  // 아주 큰 zip 형식(zip64): 끝 기록의 개수 칸이 모두 1
  const zip64 = good.slice()
  zip64.set([0xff, 0xff, 0xff, 0xff], zip64.length - 22 + 8)
  await fails(zip64, saveAs)
  // 암호가 걸린 파일: 항목의 깃발 첫 비트
  await fails(patchDirectory(good, 8, (flags) => flags | 1), /암호/)
  // 모르는 압축 방식
  await fails(patchDirectory(good, 10, () => 12), saveAs)
})

// ── 명단 찾기 ──────────────────────────────────────────────────────────────

const SIZES = [26, 25, 24, 26, 23, 25, 26, 24, 25, 26, 22, 25] // 1~12반 인원 (가짜)
const fakeName = (cls, no) => `학생${String(cls).padStart(2, '0')}${String(no).padStart(2, '0')}`

/** 실제 명단 파일과 같은 모양 (PROGRESS.md. 이름은 가짜): B열 번호, C~N열이 1~12반, 1반 칸에는 이름표가 없다 */
function realLayout() {
  const rows = []
  const total = SIZES.reduce((a, b) => a + b, 0)
  rows.push(['', total, '', ...SIZES.slice(1).map((_, i) => `${i + 2}반`)])
  rows.push(['', '번호', ...SIZES.map((size, i) => `담임${i + 1} (${size}명)`)])
  for (let no = 1; no <= 26; no++) {
    rows.push(['', no, ...SIZES.map((size, i) => (no <= size ? fakeName(i + 1, no) : ''))])
  }
  rows.push(['', '계', ...SIZES])
  rows.push(['', '', '※ 전입·전출은 따로 적는다'])
  rows[2 + 4][2 + 7] = 'FAKE ROMAN NAME\n(가나다)' // 8반 5번: 한 칸에 두 줄
  rows[2 + 9][2 + 0] = '' // 1반 10번: 빈칸(전출)
  return rows
}

test('실제 파일의 모양: 이름표 없는 1반, 번호 칸, 반마다 다른 인원, 두 줄 이름', async () => {
  for (const options of [{ deflate: true }, { deflate: false, inline: true }]) {
    const { sheets } = await readXlsx(makeXlsx(realLayout(), options))
    eq(sheets.length, 1)
    eq(sheets[0].rows[0].slice(0, 5), ['', '297', '', '2반', '3반'])
    const roster = findRoster(sheets[0].rows)
    eq(roster.warnings, [])
    eq(
      roster.classes.map((c) => [c.no, c.label, c.students.length]),
      SIZES.map((size, i) => [i + 1, `${i + 1}반`, i === 0 ? size - 1 : size]),
    )
    for (const { no, students } of roster.classes) {
      for (const student of students) {
        if (no === 8 && student.no === 5) eq(student.name, 'FAKE ROMAN NAME (가나다)')
        else eq(student.name, fakeName(no, student.no))
      }
    }
    eq(roster.classes[0].students.map((s) => s.no).slice(7, 11), [8, 9, 11, 12], '빈칸은 건너뛰고 번호는 그대로')
    eq(roster.classes[11].students.at(-1), { no: 25, name: '학생1225' })
  }
})

test('반마다 이름표가 있는 파일, 그리고 1반으로 보지 않는 경우들', () => {
  // 모든 반에 이름표: 번호 칸은 A
  const all = findRoster([
    ['번호', '1반', '2 반', '3반', '비고'],
    [1, '가', '나', '다', '메모'],
    ['2', '라', '', '마', ''],
    ['3', '', '', ' 바  사 ', ''],
  ])
  eq(all, {
    classes: [
      { no: 1, label: '1반', students: [{ no: 1, name: '가' }, { no: 2, name: '라' }] },
      { no: 2, label: '2반', students: [{ no: 1, name: '나' }] },
      { no: 3, label: '3반', students: [{ no: 1, name: '다' }, { no: 2, name: '마' }, { no: 3, name: '바 사' }] },
    ],
    warnings: [],
  })
  const classNos = (rows) => findRoster(rows)?.classes.map((c) => c.no)
  // 2반의 바로 왼쪽이 번호 칸이면 1반은 없다
  eq(classNos([['', '2반', '3반'], ['1', '가', '나'], ['2', '다', '라']]), [2, 3])
  // 첫 반이 3반이면 왼쪽의 이름 칸을 1반으로 보지 않는다
  eq(classNos([['', '', '3반', '4반'], ['1', '누구', '가', '나'], ['2', '누구', '다', '라']]), [3, 4])
  // 왼쪽 머리칸에 글이 있으면 1반이 아니다
  eq(classNos([['', '비고', '2반', '3반'], ['1', '누구', '가', '나'], ['2', '누구', '다', '라']]), [2, 3])
  // 왼쪽 칸에 이름(글자)이 없고 숫자만 있으면 1반이 아니다
  eq(classNos([['', '', '2반', '3반'], ['1', '', '가', '나'], ['2', '100', '다', '라']]), [2, 3])
  // 조건이 다 맞으면 1반이다. 번호 칸은 더 왼쪽의 가장 가까운 칸
  eq(classNos([['1', '', '', '2반', '3반'], ['7', '1', '하나', '가', '나'], ['7', '2', '', '다', '라']]), [1, 2, 3])
})

test('번호가 없는 줄은 읽지 않고, 번호가 끝나면 멈추고, 긴 이름은 자르고 알린다', () => {
  const long = '가'.repeat(39) + '😀나다'
  const roster = findRoster([
    ['이 줄에는 반이 하나뿐', '1반'],
    ['번호', '1반', '2반', '2반', '4반'],
    ['담임', '김가짜', '이가짜', '', ''],
    ['', '25', '24', '', ''],
    [1, long, '나', '겹침', ''],
    [2, '다', '', '', ''],
    [4, '라\n\t(마)', '바', '', ''], // 3번이 빠져 있어도 번호는 적힌 대로
    ['계', '3', '2', '', ''],
    [1, '아래 표', '아래 표', '', ''], // 번호가 다시 1 → 다른 표
    [2, '아래 표', '아래 표', '', ''],
  ])
  eq(roster.classes, [
    { no: 1, label: '1반', students: [{ no: 1, name: '가'.repeat(39) }, { no: 2, name: '다' }, { no: 4, name: '라 (마)' }] },
    { no: 2, label: '2반', students: [{ no: 1, name: '나' }, { no: 4, name: '바' }] },
  ])
  eq(roster.warnings.length, 3)
  assert.match(roster.warnings[0], /2반이 두 번/)
  assert.match(roster.warnings[1], /1반 1번.*40자/)
  assert.match(roster.warnings[2], /4반에는 이름이 없어서/)
  eq(findRoster([['번호', '1반', '2반'], [1, '나'.repeat(40), '다'.repeat(41)]]).classes[1].students[0].name.length, 40)
})

test('명단이 없는 표는 null', () => {
  eq(findRoster([]), null)
  eq(findRoster(null), null)
  eq(findRoster([['이름', '점수'], ['가', '90'], ['나', '80']]), null)
  eq(findRoster([['이름', '1반'], ['1', '가']]), null, "'N반'이 하나뿐이고 왼쪽에 '번호' 칸이 없다")
  eq(findRoster([['번호', '1반'], ['1', '가']]).classes, [{ no: 1, label: '1반', students: [{ no: 1, name: '가' }] }], "'N반'이 하나여도 왼쪽에 '번호' 칸이 있으면 읽는다")
  eq(findRoster([['번호', '1반(문과)', '2학년 3반', '반', '100반', '0반 ']]), null, "'N반' 모양이 아닌 것")
  eq(findRoster([['1반', '2반'], ['가', '나']]), null, '번호 칸이 없다')
  eq(findRoster([['번호', '1반', '2반'], ['3', '가', '나'], ['4', '다', '라']]), null, '번호가 1부터가 아니다')
  eq(findRoster([['번호', '1반', '2반'], ['1', '', ''], ['2', '', '']]), null, '이름이 하나도 없다')
})

test('guessGrade: 파일 이름의 "N학년"', () => {
  eq(guessGrade('2026학년도 1학년 명렬.xlsx'), 1)
  eq(guessGrade('2026학년도 명렬표.xlsx'), null)
  eq(guessGrade('3학년_명단(최종).xlsx'), 3)
  eq(guessGrade('명렬표 2 학년.xlsx'), 2)
  eq(guessGrade('2027학년도 명렬 (2학년)'.normalize('NFD')), 2)
  eq(guessGrade('12학년.xlsx'), null)
  eq(guessGrade('roster.xlsx'), null)
  eq(guessGrade(''), null)
  eq(guessGrade(undefined), null)
})

// ── 독립 검토(2026-12)에서 찾은 것들 ─────────────────────────────

test('반마다 번호 칸이 따로 있으면 그 반의 번호를 쓴다 (빠진 번호가 있는 반의 학생이 남의 번호를 받지 않는다)', () => {
  const rows = [
    ['번호', '8반', '번호', '9반'],
    ['1', '팔1', '1', '구1'],
    ['2', '팔2', '3', '구3'],
    ['3', '팔3', '4', '구4'],
    ['4', '팔4', '5', '구5'],
    ['', '', '6', '구6'],
  ]
  const found = findRoster(rows)
  eq(found.classes.map((c) => [c.no, c.students.map((s) => `${s.no}:${s.name}`).join(' ')]), [
    [8, '1:팔1 2:팔2 3:팔3 4:팔4'],
    [9, '1:구1 3:구3 4:구4 5:구5 6:구6'],
  ])
  eq(found.warnings, [])
})

test('아래쪽에 반 이름 줄이 또 있으면 위쪽만 읽었다고 알린다', () => {
  const rows = [
    ['번호', '1반', '2반'],
    ['1', '가', '나'],
    ['2', '다', '라'],
    ['', '', ''],
    ['번호', '3반', '4반'],
    ['1', '마', '바'],
  ]
  const found = findRoster(rows)
  eq(found.classes.map((c) => c.no), [1, 2])
  eq(found.warnings.length, 1)
  assert.match(found.warnings[0], /5번째 줄에 반 이름이 또 나와요/)
})

test('숨긴 시트는 hidden으로 표시한다 (올리기 화면이 건너뛴다)', async () => {
  const MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
  const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
  const sheet = (text) => `<worksheet xmlns="${MAIN}"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>${text}</t></is></c></row></sheetData></worksheet>`
  const book = makeXlsx([], {
    inline: true,
    override: {
      'xl/workbook.xml':
        `<workbook xmlns="${MAIN}" xmlns:r="${rel}"><sheets><sheet name="작년" sheetId="1" state="hidden" r:id="rId1"/>` +
        '<sheet name="올해" sheetId="2" r:id="rId2"/><sheet name="비밀" sheetId="3" state="veryHidden" r:id="rId3"/></sheets></workbook>',
      'xl/_rels/workbook.xml.rels':
        `<Relationships><Relationship Id="rId1" Type="${rel}/worksheet" Target="worksheets/sheet1.xml"/>` +
        `<Relationship Id="rId2" Type="${rel}/worksheet" Target="worksheets/sheet2.xml"/>` +
        `<Relationship Id="rId3" Type="${rel}/worksheet" Target="worksheets/sheet3.xml"/></Relationships>`,
      'xl/worksheets/sheet1.xml': sheet('가'),
      'xl/worksheets/sheet2.xml': sheet('나'),
      'xl/worksheets/sheet3.xml': sheet('다'),
    },
  })
  eq((await readXlsx(book)).sheets.map((s) => [s.name, s.hidden]), [['작년', true], ['올해', false], ['비밀', true]])
})
