// 판서 엔진 시험 3: 검토에서 찾아 고친 것들이 다시 생기지 않게 지킨다.
// (가짜 부품을 끼운 엔진 engine-kit.js에 입력 콜백을 직접 불러 넣는다)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { makeKit, makePdfFile, deferred, flush } from './engine-kit.js'
import { INK } from '../../src/board/config.js'
import { strokeFromData } from '../../src/board/ink/stroke.js'

const strokesOf = (layer) => layer.entries().map(([id, data]) => strokeFromData(id, data))

test('새 PDF가 열리는 순간 손가락으로 화면을 움직이고 있어도, 진짜 페이지 크기를 알면 화면에 맞춘다', async () => {
  const kit = makeKit({ stage: [1280, 752] })
  const { engine, handlers } = kit
  const gate = deferred()
  const add = engine.addPdfFile(makePdfFile('tall.pdf', [{ width: 600, height: 800 }], { gate }))
  await flush()
  // 여는 동안 손가락으로 화면을 끌고 있다
  handlers.gestureStart()
  let v = handlers.getView()
  handlers.setView({ s: v.s, tx: v.tx + 10, ty: v.ty }, { source: 'gesture' })
  gate.resolve()
  for (let i = 0; i < 5; i += 1) await Promise.resolve()
  // 문서는 열렸고 페이지 크기는 아직 모르는 사이에 손가락이 한 번 더 움직인다 (자동 맞춤이 꺼진다)
  v = handlers.getView()
  handlers.setView({ s: v.s, tx: v.tx + 3, ty: v.ty }, { source: 'gesture' })
  await add
  await flush()
  handlers.gestureEnd()
  const view = handlers.getView()
  const { card } = engine.getState().page.layout
  const top = card.y * view.s + view.ty
  const bottom = (card.y + card.h) * view.s + view.ty
  assert.ok(card.h > card.w, '세로 페이지의 카드')
  assert.ok(top >= 0 && bottom <= 752, `세로 페이지가 화면 안에 다 보인다 (위 ${top.toFixed(1)}, 아래 ${bottom.toFixed(1)})`)
  assert.equal(engine.getDebugStats().autoFit, true)
  engine.destroy()
})

test('다시 여는 데 실패한 PDF는, 그 자료를 한 번 더 고르면 다시 열어 본다', async () => {
  const kit = makeKit()
  const { engine } = kit
  const a = makePdfFile('a.pdf', [{ width: 4, height: 3 }])
  const b = makePdfFile('b.pdf', [{ width: 4, height: 3 }])
  const idA = await engine.addPdfFile(a)
  await flush()
  await engine.addPdfFile(b)
  await flush()
  a.fail = '파일을 읽지 못했어요 (시험)'
  engine.selectMaterial(idA)
  await flush()
  assert.equal(engine.getState().page.status, 'error')
  assert.deepEqual(kit.pdf.opens, ['a.pdf', 'b.pdf', 'a.pdf'])
  delete a.fail
  engine.selectMaterial(idA) // 보고 있는 그 자료를 한 번 더 누른다
  await flush()
  kit.pageImages.ready(0)
  assert.deepEqual(kit.pdf.opens, ['a.pdf', 'b.pdf', 'a.pdf', 'a.pdf'])
  assert.equal(engine.getState().page.status, 'ready')
  // 잘 열려 있는 자료를 또 눌러서는 다시 열지 않는다
  engine.selectMaterial(idA)
  await flush()
  assert.equal(kit.pdf.opens.length, 4)
  engine.destroy()
})

test('PDF 기능(pdf.js)을 내려받지 못하면 브라우저의 영어 오류 대신 우리말로 알린다', async () => {
  const kit = makeKit({
    loadPdfModule: () => Promise.reject(new TypeError('Failed to fetch dynamically imported module: https://example.invalid/assets/pdfDoc-AbCd1234.js')),
  })
  const { engine } = kit
  const result = await engine.addPdfFile(makePdfFile('a.pdf', [{ width: 4, height: 3 }])).then(
    () => 'ok',
    (error) => error.message,
  )
  const { notice, materials } = engine.getState()
  assert.match(result, /PDF 기능을 불러오지 못했어요/)
  assert.equal(notice.kind, 'error')
  assert.match(notice.message, /PDF 기능을 불러오지 못했어요/)
  assert.doesNotMatch(notice.message, /Failed to fetch/)
  assert.equal(materials.length, 1, '자료는 생기지 않는다')
  engine.destroy()
})

test('지우개로 톡 누를 때 펜 끝이 몇 px 미끄러져도 톡 누른 것으로 본다', async () => {
  // 가는 선 바로 아래(화면에서 4px)를 누르고, 선과 나란히 slip px만큼 미끄러진 뒤 뗀다
  const trial = async (slip) => {
    const kit = makeKit({ stage: [1280, 752] })
    const { engine, handlers } = kit
    await flush()
    engine.setTool('pen')
    kit.draw([[600, 500], [700, 500], [800, 500]])
    engine.setTool('eraser')
    const on = kit.css(700, 500)
    const down = { x: on.x, y: on.y + 4, p: 0.5, t: 0 }
    kit.input.busy = true
    handlers.strokeStart({ pointerType: 'pen', pointerId: 1 }, down)
    if (slip > 0) handlers.strokePoints([{ x: down.x + slip, y: down.y, p: 0.5, t: 1 }])
    handlers.strokeEnd(null)
    kit.input.busy = false
    const left = kit.layer().size
    engine.destroy()
    return left
  }
  assert.ok(INK.tapEraserRadiusPx >= 5)
  assert.equal(await trial(0), 0)
  assert.equal(await trial(3), 0, '3px 미끄러져도 지워진다')
  assert.equal(await trial(5), 0, '5px 미끄러져도 지워진다')
  assert.equal(await trial(12), 1, '12px 끌었으면 끌기다: 닿지 않은 선은 남는다')
})

test('형광펜은 펜보다 점을 더 많이 줄인다 (긴 선이 한도에 닿아 나뉘는 일이 드물게)', async () => {
  // 조금씩 흔들리는 긴 가로선 (손떨림 흉내)
  const wobble = Array.from({ length: 600 }, (_, i) => [300 + i * 2, 500 + Math.sin(i * 0.9) * 0.6])
  const count = async (tool) => {
    const kit = makeKit()
    await flush()
    kit.engine.setPenOption(tool, { width: 12 }) // 같은 굵기로 견준다
    kit.draw(wobble)
    const strokes = strokesOf(kit.layer())
    kit.engine.destroy()
    return { pieces: strokes.length, points: strokes.reduce((sum, s) => sum + s.n, 0) }
  }
  const pen = await count('pen')
  const highlighter = await count('highlighter')
  assert.equal(highlighter.pieces, 1)
  assert.ok(highlighter.points * 2 <= pen.points, `형광펜 조절점 ${highlighter.points}개, 펜 ${pen.points}개`)
})
