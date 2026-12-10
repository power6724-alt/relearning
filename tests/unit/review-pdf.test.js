// 필기를 얹은 PDF (20.5): buildReviewPdf가 쪽 수·크기를 지키고, 필기가 있는 쪽에만 그림을 얹고, 회전한 쪽에 똑바로 얹고, 그만둘 수 있다.
import test from 'node:test'
import assert from 'node:assert/strict'
import zlib from 'node:zlib'
import { PDFDocument, PDFName, PDFString, degrees } from 'pdf-lib'
import { buildReviewPdf, imagePlacement, MSG_ENCRYPTED, safeFileName, visibleBox, WHITEBOARD_PAGE } from '../../src/lib/reviewPdf.js'

const eq = assert.deepStrictEqual

// 1 × 1 투명한 PNG (시험에서 만든다)
function tinyPng() {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data])
    const len = Buffer.alloc(4)
    len.writeUInt32BE(data.length)
    const crc = Buffer.alloc(4)
    crc.writeUInt32BE(zlib.crc32(body))
    return Buffer.concat([len, body, crc])
  }
  const ihdr = Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0]) // 1×1, RGBA
  const raw = Buffer.from([0, 255, 0, 0, 128])
  return new Uint8Array(Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]))
}
const PNG = tinyPng()
const picture = { png: PNG, width: 1, height: 1 }

const SIZES = [[600, 800], [800, 600], [500, 500]]
async function threePages({ rotateSecond = 0 } = {}) {
  const doc = await PDFDocument.create()
  for (const size of SIZES) doc.addPage(size)
  if (rotateSecond) doc.getPage(1).setRotation(degrees(rotateSecond))
  return doc.save()
}
const images = (page) => {
  const xobjects = page.node.Resources()?.lookup(PDFName.of('XObject'))
  return xobjects ? xobjects.keys().length : 0
}

test('1. 원래 PDF의 쪽 수·크기를 지키고, 필기가 있는 쪽(1·3쪽)에만 그림을 얹는다. 진행률을 알린다', async () => {
  const asked = []
  const progress = []
  const bytes = await buildReviewPdf({
    kind: 'pdf',
    pdfBytes: await threePages(),
    renderPage: async (index, size) => {
      asked.push([index, size.width, size.height])
      return index === 1 ? null : picture
    },
    onProgress: (done, total) => progress.push(`${done}/${total}`),
  })
  eq(Buffer.from(bytes.slice(0, 5)).toString(), '%PDF-')
  const out = await PDFDocument.load(bytes)
  eq(out.getPages().map((p) => [p.getWidth(), p.getHeight()]), SIZES)
  eq(out.getPages().map(images), [1, 0, 1])
  eq(asked, [[0, 600, 800], [1, 800, 600], [2, 500, 500]])
  eq(progress, ['1/3', '2/3', '3/3'])
})

test('2. 화이트보드: N쪽의 흰 쪽(판과 같은 16:9)을 만든다', async () => {
  const bytes = await buildReviewPdf({ kind: 'whiteboard', pages: 2, renderPage: async (index) => (index === 0 ? picture : null) })
  const out = await PDFDocument.load(bytes)
  eq(out.getPages().map((p) => [p.getWidth(), p.getHeight()]), [[WHITEBOARD_PAGE.width, WHITEBOARD_PAGE.height], [WHITEBOARD_PAGE.width, WHITEBOARD_PAGE.height]])
  eq(WHITEBOARD_PAGE.width / WHITEBOARD_PAGE.height, 1920 / 1080)
  eq(out.getPages().map(images), [1, 0])
})

test('3. 쪽 회전: 쪽 자체 회전(/Rotate)과 선생님이 돌린 값을 더해 /Rotate로 쓰고, 그 방향의 쪽 크기로 그림을 묻는다', async () => {
  const asked = []
  const bytes = await buildReviewPdf({
    kind: 'pdf',
    pdfBytes: await threePages({ rotateSecond: 90 }),
    rotationOf: (index) => [90, 90, 0][index],
    renderPage: async (index, size) => {
      asked.push([size.width, size.height])
      return picture
    },
  })
  const out = await PDFDocument.load(bytes)
  eq(out.getPages().map((p) => p.getRotation().angle), [90, 180, 0])
  eq(asked, [[800, 600], [800, 600], [500, 500]])
})

test('4. 그림의 자리: 어느 회전이든 그림의 왼쪽 위가 화면에 보이는 쪽의 왼쪽 위에 오고, 쪽을 꼭 덮는다', () => {
  const box = { x: 10, y: 20, width: 600, height: 800 }
  // pdf-lib drawImage의 변환: 옮기기(x, y) · 반시계 회전 · 늘이기(w, h)
  const map = (at, [u, v]) => {
    const r = (at.rotate * Math.PI) / 180
    const px = u * at.width
    const py = v * at.height
    return [Math.round(at.x + px * Math.cos(r) - py * Math.sin(r)), Math.round(at.y + px * Math.sin(r) + py * Math.cos(r))]
  }
  const L = 10
  const R = 610
  const B = 20
  const T = 820
  // 화면에 보이는 쪽의 왼쪽 위·오른쪽 위·왼쪽 아래가 돌리기 전 좌표의 어디인가 (시계 방향 회전)
  const expected = {
    0: [[L, T], [R, T], [L, B]],
    90: [[L, B], [L, T], [R, B]],
    180: [[R, B], [L, B], [R, T]],
    270: [[R, T], [R, B], [L, T]],
  }
  for (const turn of [0, 90, 180, 270]) {
    const at = imagePlacement(box, turn)
    eq([map(at, [0, 1]), map(at, [1, 1]), map(at, [0, 0])], expected[turn], `회전 ${turn}`)
  }
})

test('5. 그만두면 AbortError로 멈추고, 그 뒤의 쪽은 그리지 않는다', async () => {
  const controller = new AbortController()
  const asked = []
  await assert.rejects(
    buildReviewPdf({
      kind: 'pdf',
      pdfBytes: await threePages(),
      signal: controller.signal,
      renderPage: async (index) => {
        asked.push(index)
        if (index === 0) controller.abort()
        return picture
      },
    }),
    { name: 'AbortError' },
  )
  eq(asked, [0])
  const done = new AbortController()
  done.abort()
  await assert.rejects(buildReviewPdf({ kind: 'whiteboard', pages: 1, signal: done.signal, renderPage: async () => null }), { name: 'AbortError' })
})

test('6. 파일 이름: 쓸 수 없는 글자를 빼고 .pdf를 붙인다', () => {
  eq(safeFileName('한국사2 14 미군정 - 1번 가나다'), '한국사2 14 미군정 - 1번 가나다.pdf')
  eq(safeFileName('a/b:c*?"<>|d'), 'a b c d.pdf')
  eq(safeFileName('  '), '필기.pdf')
})

test('7. 암호가 걸린 PDF: "이 PDF는 잠겨 있어서…"(code encrypted)로 거절하고 쪽을 그리지 않는다', async () => {
  const doc = await PDFDocument.create()
  doc.addPage([600, 800])
  // 표준 보안 처리기 사전만 붙인 PDF (pdf-lib은 이것만 보고 잠긴 PDF로 안다)
  doc.context.trailerInfo.Encrypt = doc.context.obj({ Filter: 'Standard', V: 1, R: 2, O: PDFString.of('o'.repeat(32)), U: PDFString.of('u'.repeat(32)), P: -4 })
  const locked = await doc.save({ useObjectStreams: false })
  let asked = 0
  await assert.rejects(
    buildReviewPdf({ kind: 'pdf', pdfBytes: locked, renderPage: async () => (asked++, picture) }),
    (error) => error.message === MSG_ENCRYPTED && error.code === 'encrypted',
  )
  eq(asked, 0)
})

test('8. 쪽의 보이는 상자: CropBox ∩ MediaBox, 뒤집힌 모서리도 고른다. 그 크기로 그림을 묻는다', async () => {
  eq(visibleBox({ x: 0, y: 0, width: 600, height: 800 }, { x: 500, y: 700, width: -400, height: -600 }), { x: 100, y: 100, width: 400, height: 600 })
  eq(visibleBox({ x: 600, y: 800, width: -600, height: -800 }, null), { x: 0, y: 0, width: 600, height: 800 })
  eq(visibleBox({ x: 0, y: 0, width: 600, height: 800 }, { x: 550, y: 0, width: 500, height: 900 }), { x: 550, y: 0, width: 50, height: 800 })
  eq(visibleBox({ x: 0, y: 0, width: 600, height: 800 }, { x: 700, y: 900, width: 10, height: 10 }), { x: 0, y: 0, width: 600, height: 800 }) // 겹치지 않으면 MediaBox
  const doc = await PDFDocument.create()
  const page = doc.addPage([600, 800])
  page.node.set(PDFName.of('CropBox'), doc.context.obj([500, 700, 100, 100]))
  const asked = []
  const bytes = await buildReviewPdf({ kind: 'pdf', pdfBytes: await doc.save(), renderPage: async (index, size) => (asked.push([size.width, size.height]), picture) })
  eq(asked, [[400, 600]])
  eq(images((await PDFDocument.load(bytes)).getPage(0)), 1)
})

test('9. 그림은 쪽마다 바로 묻는다(날 픽셀을 save까지 들고 있지 않는다): 여러 쪽이어도 결과는 같다', async () => {
  const doc = await PDFDocument.create()
  for (let i = 0; i < 12; i++) doc.addPage([600, 800])
  const bytes = await buildReviewPdf({ kind: 'pdf', pdfBytes: await doc.save(), renderPage: async () => picture })
  const out = await PDFDocument.load(bytes)
  eq(out.getPages().map(images), Array(12).fill(1))
})

test('10. exportReviewPdf: 학생을 고르면 그 학생 층 다음에 받은 첨삭을 칠하고, 둘 다 빈 쪽만 건너뛴다 (21.4)', async (t) => {
  const { exportReviewPdf } = await import('../../src/lib/reviewPdf.js')
  const { createMemoryStore } = await import('../../src/board/store/memoryStore.js')
  const { encodeStroke } = await import('../../src/board/ink/codec.js')
  globalThis.Path2D ??= class {
    moveTo() {}
    lineTo() {}
    arc() {}
    closePath() {}
  }
  // 가짜 브라우저: 캔버스는 칠한 색을 적어 두고, 내려받기 링크는 누르기만 한다
  const canvases = []
  globalThis.document = {
    createElement(tag) {
      if (tag !== 'canvas') return { style: {}, click() {}, remove() {} }
      const fills = []
      const ctx = { save() {}, restore() {}, setTransform() {}, fill: () => fills.push(ctx.fillStyle) }
      const canvas = { width: 0, height: 0, fills, getContext: () => ctx, toBlob: (cb) => cb(new Blob([PNG])) }
      canvases.push(canvas)
      return canvas
    },
    body: { appendChild() {} },
  }
  t.mock.method(URL, 'createObjectURL', () => 'blob:test')
  t.mock.timers.enable({ apis: ['setTimeout'] }) // 내려받은 주소를 60초 뒤에 버리는 타이머가 시험을 붙잡지 않게
  const line = (color) => encodeStroke({ kind: 'p', color, width: 96, dash: 0, pressure: false }, [3200, 3200, 0, 6400, 3200, 0], 2)
  const store = createMemoryStore()
  const put = (kind, owner, page, id, color) =>
    store.apply([{ layer: store.layer({ material: 'm1', page, kind, owner }), add: { [id]: line(color) } }])
  put('s', 'u10801', 'p001', 's1', 0xff0000) // 1쪽: 학생 선 + 첨삭
  put('f', 'u10801', 'p001', 'f1', 0x0000ff)
  put('f', 'u10801', 'p002', 'f2', 0x0000ff) // 2쪽: 첨삭만
  put('s', 'u10802', 'p003', 's3', 0x00ff00) // 3쪽: 다른 학생의 선뿐 (이 학생에게는 빈 쪽)
  const material = { id: 'm1', kind: 'whiteboard', pageCount: 3 }
  const engine = { getMaterialFile: () => null }
  const { bytes } = await exportReviewPdf({ engine, store, material, show: { kind: 's', owner: 'u10801' }, fileName: '가나다' })
  eq((await PDFDocument.load(bytes)).getPages().map(images), [1, 1, 0])
  eq(canvases.map((c) => c.fills), [['#ff0000', '#0000ff'], ['#0000ff']], '빈 쪽은 캔버스도 만들지 않는다')

  // 선생님을 고르면 교사 층만 (첨삭은 읽지도 않는다)
  canvases.length = 0
  put('t', undefined, 'p002', 't2', 0x000000)
  const teacher = await exportReviewPdf({ engine, store, material, show: { kind: 't' }, fileName: '선생님' })
  eq((await PDFDocument.load(teacher.bytes)).getPages().map(images), [0, 1, 0])
  eq(canvases.map((c) => c.fills), [['#000000']])
  delete globalThis.document
})
