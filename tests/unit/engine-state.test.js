// 판서 엔진 시험 2: 도구, 페이지, 회전, 보기, 자료, 상태 묶음 (docs/board-design.md 3장, 8.5).
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { makeKit, makePdfFile, makeStorage, deferred, flush } from './engine-kit.js'
import { STORAGE_PREFIX, DEFAULT_PENS, DEFAULT_FAVORITES, INK, COLORS, ZOOM } from '../../src/board/config.js'
import { getPenThinning, setPenThinning } from '../../src/board/ink/stroke.js'
import { layoutPage, BOARD_RECT } from '../../src/board/view/layout.js'
import { fitRect, fitPadding, clampView, zoomStep, recenter, scalePercent } from '../../src/board/view/viewport.js'

let checks = 0
const ok = (cond, msg) => {
  assert.ok(cond, msg)
  checks++
}
const eq = (a, b, msg) => {
  assert.deepStrictEqual(a, b, msg)
  checks++
}
after(() => {
  setPenThinning(INK.penThinning)
  console.log(`engine-state: 확인 ${checks}건`)
})

const WIDE = { width: 1920, height: 1080 }
const SQUARE = { width: 1000, height: 1000 }
const TALL = { width: 600, height: 900 }
const viewOf = (kit) => ({ ...kit.handlers.getView() })
const fitFor = (kit, layout, position = 'right') => {
  const rect = layout ? layout.card : BOARD_RECT
  return clampView(fitRect(kit.renderer.stage, rect, fitPadding(position)), kit.renderer.stage)
}

async function ready(options) {
  const kit = makeKit(options)
  await flush()
  return kit
}
async function withPdf(pages = [WIDE, SQUARE, TALL], options) {
  const kit = await ready(options)
  const id = await kit.engine.addPdfFile(makePdfFile('수업 자료.pdf', pages))
  await flush()
  return { kit, id }
}
function fakeCanvas(width, height) {
  const ops = []
  const ctx = {
    set fillStyle(value) {
      ops.push(['fill', value])
    },
    fillRect: (...a) => ops.push(['rect', ...a]),
    drawImage: (...a) => ops.push(['image', ...a]),
  }
  return { width, height, ops, getContext: () => ctx }
}

test('8. 도구와 펜 설정: 바로가기 규칙, 저장했다 읽기, 망가진 저장 값', async () => {
  const kit = await ready()
  const e = kit.engine
  const s0 = e.getState()
  eq([s0.tool, s0.penKind, s0.pens, s0.favorites], ['pen', 'pen', DEFAULT_PENS, DEFAULT_FAVORITES])
  eq(s0.settings, { shortcutBar: true, shortcutBarFolded: false, toolbarPosition: 'right', pressure: false, fingerDraws: 'auto' })

  // 막대에서 고름(promote 없음): 값만 바뀌고 바로가기 순서는 그대로
  e.setTool('eraser')
  e.setPenOption('pen', { width: 6 })
  let s = e.getState()
  eq([s.tool, s.penKind, s.pens.pen.width], ['pen', 'pen', 6])
  ok(s.favorites === s0.favorites && s.pens.highlighter === s0.pens.highlighter)

  // 설정 창에서 고름(promote): 없던 값은 맨 앞에 넣고 마지막을 뺀다. 있던 값은 자리만 옮긴다
  e.setPenOption('highlighter', { color: '#0a99ff' }, { promote: true })
  s = e.getState()
  eq([s.tool, s.penKind, s.pens.highlighter.color], ['highlighter', 'highlighter', '#0A99FF'])
  eq(s.favorites.highlighter.colors, ['#0A99FF', '#2E3542', '#FF508B'])
  ok(s.favorites.pen === s0.favorites.pen)
  e.setPenOption('pen', { width: 10, dash: 2 }, { promote: true })
  eq(e.getState().favorites.pen.widths, [10, 1.5, 3])
  eq(e.getState().favorites.pen.dashes, [2, 0])
  e.setPenOption('pen', { dash: 0, width: 2.5 }, { promote: true })
  eq(e.getState().favorites.pen.dashes, [0, 2])
  eq(e.getState().favorites.pen.widths, [2.5, 10, 1.5], '목록에 없는 굵기도 된다')

  // 쓸 수 없는 값은 무시하지만 도구는 그 펜으로 바뀐다
  e.setTool('move')
  const pens = e.getState().pens
  e.setPenOption('pen', { width: -1, color: 'red', dash: 3 }, { promote: true })
  e.setPenOption('pen', { width: 200 })
  ok(e.getState().pens === pens)
  eq(e.getState().tool, 'pen')
  e.setTool('laser')
  e.setPenOption('crayon', { width: 4 })
  eq(e.getState().tool, 'pen')

  // 저장했다 읽기: 도구는 sessionStorage, 설정은 localStorage. 키는 정해진 머리말로 시작한다
  e.setTool('move')
  e.setSetting('toolbarPosition', 'left')
  e.setSetting('shortcutBarFolded', true)
  e.setSetting('toolbarPosition', 'top')
  e.setSetting('nope', true)
  ok([...kit.sessionStorage.map.keys(), ...kit.localStorage.map.keys()].every((k) => k.startsWith(STORAGE_PREFIX)))
  eq([kit.sessionStorage.map.size, kit.localStorage.map.size], [1, 1])
  const again = makeKit({ sessionStorage: kit.sessionStorage, localStorage: kit.localStorage })
  const a = again.engine.getState()
  s = e.getState()
  eq([a.tool, a.penKind, a.pens, a.favorites, a.settings], [s.tool, s.penKind, s.pens, s.favorites, s.settings])
  eq([a.tool, a.penKind, a.settings.toolbarPosition, a.settings.shortcutBarFolded], ['move', 'pen', 'left', true])
  eq(again.last('setPage').toolbarPosition, 'left')

  // 망가진 값: 통째로 또는 칸마다 처음 값으로
  const key = [...kit.sessionStorage.map.keys()][0]
  const settingsKey = [...kit.localStorage.map.keys()][0]
  const bad = makeKit({ sessionStorage: makeStorage({ [key]: '{망가진 글자' }), localStorage: makeStorage({ [settingsKey]: '[1,2]' }) })
  eq([bad.engine.getState().pens, bad.engine.getState().tool, bad.engine.getState().settings], [DEFAULT_PENS, 'pen', s0.settings])
  const mixed = makeKit({
    sessionStorage: makeStorage({
      [key]: JSON.stringify({
        tool: 'laser',
        penKind: 7,
        pens: { pen: { width: '6', color: 5, dash: 9 }, highlighter: { width: 13, color: '#abcdef', dash: 1 } },
        favorites: { pen: { widths: [1, 2], colors: 'no', dashes: [0, 0] }, highlighter: null },
      }),
    }),
    localStorage: makeStorage({ [settingsKey]: JSON.stringify({ toolbarPosition: 'top', pressure: 'yes', shortcutBar: false }) }),
  })
  const m = mixed.engine.getState()
  eq([m.tool, m.penKind, m.pens.pen, m.favorites], ['pen', 'pen', DEFAULT_PENS.pen, DEFAULT_FAVORITES])
  eq(m.pens.highlighter, { width: 13, color: '#ABCDEF', dash: 1 }, '올바른 칸은 살린다 (직접 고른 색, 목록에 없는 굵기)')
  eq(m.settings, { ...s0.settings, shortcutBar: false })
  const boom = () => {
    throw new Error('막힘')
  }
  const broken = makeKit({ sessionStorage: { getItem: boom, setItem: boom }, localStorage: { getItem: boom, setItem: boom } })
  broken.engine.setTool('eraser')
  broken.engine.setSetting('shortcutBar', false)
  eq([broken.engine.getState().tool, broken.engine.getState().settings.shortcutBar], ['eraser', false], '저장이 막혀도 돌아간다')

  // 필압 반영 (기본은 끔): 화면용 값만 바꾸고, 윤곽 캐시를 버리고, 다시 그리게 한다
  const fresh = await ready()
  eq([getPenThinning(), fresh.cleared.count], [0, 1])
  const from = fresh.calls.length
  fresh.engine.setSetting('pressure', true)
  eq([getPenThinning(), fresh.cleared.count, fresh.names(from)], [INK.penThinning, 2, ['resetInk']])
  eq(makeKit({ localStorage: fresh.localStorage }).engine.getState().settings.pressure, true)
  eq(getPenThinning(), INK.penThinning, '시작할 때도 적용한다')
  fresh.engine.setSetting('pressure', false)
  eq(getPenThinning(), 0)
})

test('8-2. 손가락으로 쓰기: 자동은 화면의 짧은 변으로, 켜기·끄기는 입력 장치에 바로, 기기마다 저장', async () => {
  const phone = { width: 390, height: 844 }
  const tablet = { width: 1280, height: 800 }
  const p = await ready({ screen: phone })
  eq([p.engine.getState().settings.fingerDraws, p.input.options.fingerDraws], ['auto', 'untilPen'], '휴대폰: 펜을 볼 때까지 손가락으로')
  eq((await ready({ screen: { width: 1200, height: 599 } })).input.options.fingerDraws, 'untilPen', '짧은 변이 600 미만')
  eq((await ready({ screen: { width: 1200, height: 600 } })).input.options.fingerDraws, 'off')
  eq((await ready({ screen: tablet })).input.options.fingerDraws, 'off', '태블릿·PC는 지금처럼 펜·마우스만')
  eq((await ready()).input.options.fingerDraws, 'off', '화면 크기를 모르면 펜이 있는 기기로 본다')

  const t = await ready({ screen: tablet })
  t.engine.setSetting('fingerDraws', 'on')
  eq([t.engine.getState().settings.fingerDraws, t.input.options.fingerDraws], ['on', 'always'])
  t.engine.setSetting('fingerDraws', 'always') // 설정 값이 아니다
  eq(t.engine.getState().settings.fingerDraws, 'on')
  eq(makeKit({ localStorage: t.localStorage, screen: tablet }).input.options.fingerDraws, 'always', '기기마다 기억한다')
  p.engine.setSetting('fingerDraws', 'off')
  eq(p.input.options.fingerDraws, 'off')
  p.engine.setSetting('fingerDraws', 'auto')
  eq(p.input.options.fingerDraws, 'untilPen')
  const odd = makeKit({ localStorage: makeStorage({ [`${STORAGE_PREFIX}settings`]: JSON.stringify({ fingerDraws: 'yes' }) }), screen: phone })
  eq(odd.engine.getState().settings.fingerDraws, 'auto', '망가진 값은 자동으로')

  // 손가락이 쓰기 접촉으로 오면(켜져 있을 때만 온다) 텍스트 도구는 펜으로 톡 누를 때와 같다. 두 번째 손가락이면 아무것도 만들지 않는다
  t.engine.setTool('text')
  eq(t.down(800, 400, { pointerType: 'touch' }), true)
  t.cancel('second-finger', { ms: 30, px: 0 })
  eq([t.engine.getState().editing, t.layer().size], [null, 0])
  eq(t.tap(800, 400, { pointerType: 'touch' }), true)
  eq(t.engine.getState().editing, { id: null, kind: 'text' })
})

test('10. 페이지: 쪽마다 다른 배치, 이웃 페이지, 쪽마다 따로인 필기와 기록', async () => {
  const { kit, id } = await withPdf()
  const e = kit.engine
  let s = e.getState()
  eq([id, s.materialId, s.pageIndex, s.pageCount], ['m2', 'm2', 0, 3])
  eq(s.page.layout, layoutPage(16 / 9))
  eq([s.page.rotation, s.page.status], [0, 'loading'], '페이지 그림이 아직 없다')
  eq(kit.last('setPage'), {
    kind: 'pdf',
    pageIndex: 0,
    userRotation: 0,
    layout: layoutPage(16 / 9),
    neighbors: [{ pageIndex: 1, userRotation: 0, aspect: 1 }],
    toolbarPosition: 'right',
  })
  ok(kit.pageImages.doc === kit.pdf.docs[0], '페이지 그림 창고가 그 문서를 받았다')
  const page = s.page
  kit.pageImages.ready(1)
  ok(e.getState().page === page, '다른 페이지의 소식에는 page가 그대로다')
  kit.pageImages.ready(0)
  eq(e.getState().page.status, 'ready')
  ok(kit.names().includes('invalidate'))

  kit.draw([[500, 300], [600, 300]])
  eq([kit.layer('m2', 'p001').size, e.getState().canUndo], [1, true])

  e.goToPage(1)
  s = e.getState()
  eq([s.pageIndex, s.canUndo, s.page.status], [1, false, 'ready'], '이웃일 때 미리 그려 둔 그림이 있다')
  eq(s.page.layout, layoutPage(1))
  eq(kit.renderer.args.getStrokes().length, 0)
  await flush()
  eq(kit.last('setPage').neighbors, [
    { pageIndex: 2, userRotation: 0, aspect: 600 / 900 },
    { pageIndex: 0, userRotation: 0, aspect: 16 / 9 },
  ])
  kit.draw([[500, 500], [600, 500]])
  kit.draw([[500, 600], [600, 600]])
  e.undo()
  eq([kit.layer('m2', 'p002').size, kit.layer('m2', 'p001').size], [1, 1])
  eq([e.getState().canUndo, e.getState().canRedo], [true, true])

  e.nextPage()
  e.nextPage()
  e.goToPage(99)
  eq([e.getState().pageIndex, e.getState().page.status], [2, 'loading'], '마지막 쪽에서 멈춘다')
  eq(e.getState().page.layout, layoutPage(600 / 900))
  e.goToPage(Number.NaN)
  e.goToPage(-5)
  await flush()
  s = e.getState()
  eq([s.pageIndex, s.canUndo, s.canRedo], [0, true, false], '쪽마다 기록이 따로다')
  eq(kit.renderer.args.getStrokes().length, 1, '다녀와도 필기가 그대로다')
  const before = e.getState()
  e.prevPage()
  e.goToPage(0)
  ok(e.getState() === before, '같은 쪽이면 아무 일도 없다')
  e.undo()
  eq(kit.layer('m2', 'p001').size, 0)
  e.goToPage(1)
  await flush()
  e.redo()
  eq(kit.layer('m2', 'p002').size, 2, '다른 쪽에 다녀와도 다시하기가 남아 있다')
})

test('10-2. 크기를 아직 모르는 페이지: 가까운 페이지의 크기로 어림하고, 알게 되면 다시 맞춘다', async () => {
  const { kit } = await withPdf([WIDE, WIDE, WIDE, TALL])
  const e = kit.engine
  e.goToPage(3)
  eq([e.getState().page.layout, e.getState().page.status], [layoutPage(16 / 9), 'loading'])
  kit.pageImages.ready(3)
  eq(e.getState().page.status, 'loading', '그림이 있어도 크기를 알 때까지는 불러오는 중')
  eq(kit.draw([[900, 500], [950, 500]]), false, '어림한 배치 위에는 쓰지 못한다')
  await flush()
  eq([e.getState().page.layout, e.getState().page.status], [layoutPage(600 / 900), 'ready'])
  eq(viewOf(kit), fitFor(kit, layoutPage(600 / 900)), '자동 맞춤이면 새 배치에 다시 맞춘다')
  eq(kit.last('setPage').neighbors, [{ pageIndex: 2, userRotation: 0, aspect: 16 / 9 }])
  eq(kit.draw([[900, 500], [950, 500]]), true)
  eq(kit.layer('m2', 'p004').size, 1)

  // 페이지 그림을 그리지 못했을 때
  kit.pageImages.statuses.set(3, 'error')
  kit.pageImages.errors.set(3, new Error('이 페이지를 그리지 못했어요.'))
  kit.pageImages.onUpdate({ kind: 'status', pageIndex: 3 })
  eq([e.getState().page.status, e.getState().page.message], ['error', '이 페이지를 그리지 못했어요.'])
})

test('11. 회전: 공유 값, 배치, 기록 한 칸, 자동 맞춤', async () => {
  const { kit } = await withPdf()
  const e = kit.engine
  const props = kit.store.props({ material: 'm2', page: 'p001' })
  e.zoomIn()
  eq(e.getDebugStats().autoFit, false)
  e.rotatePage(1)
  let s = e.getState()
  eq([props.get('rot'), s.page.rotation, s.canUndo], [90, 90, true])
  eq(s.page.layout, layoutPage(9 / 16))
  eq([kit.last('setPage').userRotation, e.getDebugStats().autoFit], [90, true])
  eq(viewOf(kit), fitFor(kit, layoutPage(9 / 16)))
  e.zoomOut()
  e.undo()
  s = e.getState()
  eq([props.get('rot'), s.page.rotation, s.canUndo, s.canRedo, e.getDebugStats().autoFit], [0, 0, false, true, true])
  eq(s.page.layout, layoutPage(16 / 9))
  e.redo()
  eq([props.get('rot'), e.getState().page.rotation], [90, 90])
  e.rotatePage(-1)
  e.rotatePage(-1)
  eq([props.get('rot'), e.getState().page.rotation], [270, 270])
  e.rotatePage(0)
  eq(props.get('rot'), 270)

  // 다른 쪽은 그대로이고, 이웃의 회전은 setPage에 실린다
  e.goToPage(1)
  await flush()
  eq(e.getState().page.rotation, 0)
  eq(kit.last('setPage').neighbors[1], { pageIndex: 0, userRotation: 270, aspect: 9 / 16 })
  // 다른 곳에서 바꾼 회전(3번)을 따라간다
  kit.store.props({ material: 'm2', page: 'p002' }).set('rot', 180)
  eq([e.getState().page.rotation, kit.last('setPage').userRotation], [180, 180])

  // 화이트보드는 돌리지 않는다
  e.selectMaterial('m1')
  const before = e.getState()
  e.rotatePage(1)
  ok(e.getState() === before)
  eq(kit.store.props({ material: 'm1', page: 'p001' }).get('rot'), undefined)
})

test('12. 보기: 처음 맞춤, 확대, 페이지 넘김, 화면 크기, 픽셀 맞춤, 되돌림', async () => {
  // 캔버스 크기를 모르는 동안에는 보기를 계산하지 않는다
  const early = makeKit({ stage: null })
  await flush()
  ok(!early.names().includes('setView'))
  eq(early.draw([[500, 300], [600, 300]]), false)
  early.engine.zoomIn()
  early.renderer.resize(1620, 790)
  eq(viewOf(early), fitFor(early, null))
  eq(early.last('setView'), fitFor(early, null))
  eq(early.engine.getState().zoom, { percent: scalePercent(fitFor(early, null)), seq: 0 }, '처음 맞춤에는 배율 표시를 띄우지 않는다')
  eq(early.handlers.getScaleLimits(), { min: 790 / 2160, max: ZOOM.max })

  const { kit } = await withPdf()
  const e = kit.engine
  const stage = kit.renderer.stage
  const fit0 = fitFor(kit, layoutPage(16 / 9))
  eq(viewOf(kit), fit0)
  eq(fit0.s, 734 / 666.75) // (790 - 위 56) / 666.75

  // 확대 버튼: 자동 맞춤이 꺼지고, 배율 표시 번호가 오른다
  let zoom = e.getState().zoom
  e.zoomIn()
  const zoomed = zoomStep(fit0, 1, stage)
  eq([viewOf(kit), e.getDebugStats().autoFit], [zoomed, false])
  eq(e.getState().zoom, { percent: scalePercent(zoomed), seq: zoom.seq + 1 })

  // 꺼져 있으면 페이지를 넘겨도 보기가 그대로, 켜져 있으면 새 페이지에 맞춘다
  e.goToPage(1)
  await flush()
  eq(viewOf(kit), zoomed)
  e.fit()
  eq([viewOf(kit), e.getDebugStats().autoFit], [fitFor(kit, layoutPage(1)), true])
  e.goToPage(2)
  await flush()
  eq(viewOf(kit), fitFor(kit, layoutPage(600 / 900)))

  // 화면 크기: 자동 맞춤이면 다시 맞추고, 아니면 보던 가운데를 유지한다
  kit.renderer.resize(1200, 700)
  eq(viewOf(kit), fitFor(kit, layoutPage(600 / 900)))
  e.zoomIn()
  const beforeResize = viewOf(kit)
  kit.renderer.resize(0, 0)
  eq(viewOf(kit), beforeResize, '크기가 0이면 계산하지 않는다')
  kit.renderer.resize(1300, 800)
  eq(viewOf(kit), recenter(beforeResize, { w: 1200, h: 700 }, { w: 1300, h: 800 }))
  // 툴바 위치: 자동 맞춤일 때만 다시 맞춘다
  e.setSetting('toolbarPosition', 'bottom')
  eq(viewOf(kit), recenter(beforeResize, { w: 1200, h: 700 }, { w: 1300, h: 800 }))
  e.fit()
  eq(viewOf(kit), fitFor(kit, layoutPage(600 / 900), 'bottom'))
  e.setSetting('toolbarPosition', 'left')
  eq(viewOf(kit), fitFor(kit, layoutPage(600 / 900), 'left'))
  eq(kit.last('setPage').toolbarPosition, 'left')

  // 그리는 쪽이 픽셀에 맞춘 보기: 조용히 받아들인다
  const state = e.getState()
  const from = kit.calls.length
  const snapped = { ...viewOf(kit), tx: viewOf(kit).tx + 0.25 }
  kit.renderer.snapFn(snapped)
  eq(viewOf(kit), snapped)
  ok(e.getState() === state && kit.calls.length === from && e.getDebugStats().autoFit, '배율 표시도, 다시 그리기도, 자동 맞춤 변화도 없다')

  // 손가락 이동은 자동 맞춤을 끄고, 손바닥으로 보고 되돌리면 자동 맞춤도 돌아온다
  kit.handlers.gestureStart()
  eq(kit.last('setHold'), { pen: false, gesture: true })
  kit.handlers.setView({ ...snapped, tx: snapped.tx + 40 }, { source: 'gesture' })
  eq([viewOf(kit).tx, e.getDebugStats().autoFit], [snapped.tx + 40, false])
  eq(e.getState().zoom, state.zoom, '배율이 그대로면 zoom도 그대로')
  kit.handlers.setView(snapped, { source: 'revert' })
  kit.handlers.gestureEnd()
  eq([viewOf(kit), e.getDebugStats().autoFit], [snapped, true])
  eq(kit.last('setHold'), { pen: false, gesture: false })
  // 휠: 한계 안으로 넣어 받아들인다
  kit.handlers.setView({ s: 100, tx: 0, ty: 0 }, { source: 'wheel' })
  eq([viewOf(kit), e.getDebugStats().autoFit], [clampView({ s: 100, tx: 0, ty: 0 }, kit.renderer.stage), false])
  eq(viewOf(kit).s, ZOOM.max)

  // 보기는 자료마다 기억한다. 처음 여는 자료는 화면에 맞춘다
  const mine = viewOf(kit)
  eq(e.addWhiteboard(), 'm3')
  eq([viewOf(kit), e.getDebugStats().autoFit], [fitFor(kit, null, 'left'), true])
  e.selectMaterial('m2')
  await flush()
  eq([viewOf(kit), e.getDebugStats().autoFit, e.getState().pageIndex], [mine, false, 2])
})

test('13. 자료: PDF 더하기, 실패, 못 여는 브라우저, 문서는 한 번에 하나', async () => {
  const kit = await ready()
  const e = kit.engine
  eq(e.getState().materials, [{ id: 'm1', kind: 'whiteboard', title: '화이트보드', pageCount: 1, status: 'ready', thumbSeq: 0 }])
  eq(kit.pdf.loads, 0, 'pdf.js는 PDF를 열 때만 불러온다')
  const fileA = makePdfFile('가.PDF', [WIDE, WIDE])
  const fileB = makePdfFile('나.pdf', [SQUARE])
  const adding = e.addPdfFile(fileA)
  let s = e.getState()
  eq(s.materials[1], { id: 'm2', kind: 'pdf', title: '가', pageCount: 0, status: 'loading', thumbSeq: 0 })
  eq(s.materialId, 'm1', '다 열릴 때까지는 보던 자료 그대로')
  e.selectMaterial('m2')
  eq(e.getState().materialId, 'm1', '여는 중인 자료는 고를 수 없다')
  const whiteboard = s.materials[0]
  eq(await adding, 'm2')
  await flush()
  s = e.getState()
  eq([s.materialId, s.pageCount, kit.pdf.loads], ['m2', 2, 1])
  eq(s.materials[1], { id: 'm2', kind: 'pdf', title: '가', pageCount: 2, status: 'ready', thumbSeq: 1 })
  ok(s.materials[0] === whiteboard, '바뀌지 않은 자료는 같은 객체')
  eq(kit.pageImages.onceRequests, [{ pageIndex: 0, widthPx: 320 }])

  // 작은 그림: 종이색을 깔고 비율을 지켜 가운데에
  const canvas = fakeCanvas(100, 100)
  eq(e.drawThumbnail('m2', canvas), true)
  eq(canvas.ops[0], ['fill', COLORS.paper])
  eq(canvas.ops[1], ['rect', 0, 0, 100, 100])
  eq(canvas.ops[2].slice(2), [0, (100 - 56.25) / 2, 100, 56.25])
  const board = fakeCanvas(120, 68)
  eq(e.drawThumbnail('m1', board), true)
  ok(board.ops.some((op) => op[0] === 'fill' && op[1] === COLORS.board) && board.ops.some((op) => op[1] === COLORS.dot))
  eq(e.drawThumbnail('m9', fakeCanvas(10, 10)), false)

  // 열지 못한 파일: 자료를 만들지 않고, 알리고, 거절한다. 그 때문에 닫힌 문서(보던 PDF)는 다시 연다
  await assert.rejects(e.addPdfFile(makePdfFile('깨짐.pdf', [], { fail: 'PDF 파일이 아니거나 손상되었어요.' })), /손상/)
  checks++
  await flush()
  s = e.getState()
  eq([s.materials.length, s.materialId, s.notice.kind, s.notice.message], [2, 'm2', 'error', 'PDF 파일이 아니거나 손상되었어요.'])
  eq(kit.pdf.opens, ['가.PDF', '깨짐.pdf', '가.PDF'])
  eq([kit.pdf.docs[0].destroyed, kit.pdf.docs[1].destroyed, kit.pageImages.doc === kit.pdf.docs[1]], [true, false, true])

  // 다른 PDF를 열면 열려 있던 문서를 먼저 닫는다
  eq(await e.addPdfFile(fileB), 'm4')
  await flush()
  eq([kit.pdf.docs[1].destroyed, kit.pdf.docs[2].destroyed, kit.pageImages.doc === kit.pdf.docs[2]], [true, false, true])
  ok(kit.pageImages.documents.at(-2) === null, '새 문서를 넣기 전에 창고를 비운다')
  eq(e.getState().materials.map((m) => m.title), ['화이트보드', '가', '나'])

  // 화이트보드에 다녀와도 문서는 열어 둔다
  const opens = kit.pdf.opens.length
  e.selectMaterial('m1')
  eq([e.getState().page.layout, e.getState().page.status], [null, 'ready'])
  e.selectMaterial('m4')
  await flush()
  eq([kit.pdf.opens.length, kit.pdf.docs[2].destroyed, kit.pageImages.doc === kit.pdf.docs[2]], [opens, false, true])

  // 다른 PDF 자료를 고르면: 보관해 둔 파일에서 다시 연다. 여는 동안은 '불러오는 중'
  fileA.gate = deferred()
  fileA.ignoreAbort = true
  e.selectMaterial('m2')
  s = e.getState()
  eq([s.materialId, s.materials[1].status, s.page.status, kit.pageImages.doc], ['m2', 'loading', 'loading', null])
  await flush()
  eq(kit.pdf.docs[2].destroyed, true, '나.pdf의 문서를 닫았다')
  // 다 열리기 전에 다른 PDF로 가면: 앞의 열기를 취소하고, 뒤늦게 열린 문서는 쓰지 않고 닫는다
  const signalA = kit.pdf.signals.at(-1)
  e.selectMaterial('m4')
  eq(signalA.aborted, true)
  await flush()
  fileA.gate.resolve()
  await flush()
  const lateA = kit.pdf.docs.findLast((d) => d.name === '가.PDF')
  const openB = kit.pdf.docs.findLast((d) => d.name === '나.pdf')
  eq([lateA.destroyed, openB.destroyed, kit.pageImages.doc === openB], [true, false, true])
  s = e.getState()
  eq([s.materialId, s.materials[1].status, s.materials[2].status, s.notice.id], ['m4', 'ready', 'ready', 1], '취소는 알리지 않는다')
  eq(kit.pdf.docs.filter((d) => !d.destroyed).length, 1, '열려 있는 문서는 하나뿐')

  // PDF를 열 수 없는 브라우저: 화이트보드는 그대로 쓴다
  const old = await ready({ pdfSupported: false })
  eq(old.engine.getState().pdfSupported, false)
  await assert.rejects(old.engine.addPdfFile(fileB), /PDF를 열 수 없어요/)
  checks++
  const n = old.engine.getState()
  eq([n.materials.length, old.pdf.loads, n.notice.kind], [1, 0, 'error'])
  eq(n.notice.message, '이 브라우저에서는 PDF를 열 수 없어요. 크롬을 최신 버전으로 업데이트해 주세요.')
  eq(old.draw([[500, 300], [600, 300]]), true)
})

test('15. 상태 묶음: 같은 객체 유지, 프레임당 한 번 알림, destroy', async () => {
  const { kit } = await withPdf()
  const e = kit.engine
  kit.frame()
  let count = 0
  const off = e.subscribe(() => count++)
  const s0 = e.getState()
  e.setTool('eraser')
  const s1 = e.getState()
  ok(s1 !== s0 && s1.tool === 'eraser', '명령 직후 바로 새 값')
  for (const key of ['materials', 'page', 'pens', 'favorites', 'zoom', 'settings', 'notice']) ok(s1[key] === s0[key], key)
  e.setTool('eraser')
  e.dismissNotice(42)
  e.setSetting('toolbarPosition', 'right')
  ok(e.getState() === s1, '달라진 것이 없으면 같은 묶음')
  e.setPenOption('pen', { width: 4 })
  e.zoomIn()
  e.nextPage()
  const s2 = e.getState()
  ok(s2.materials === s0.materials && s2.settings === s0.settings && s2.favorites === s0.favorites)
  ok(s2.pens !== s0.pens && s2.zoom !== s0.zoom && s2.page !== s0.page)
  eq([count, kit.frames.length], [0, 1], '알림은 다음 프레임에 한 번')
  kit.frame()
  eq(count, 1)
  kit.frame()
  eq(count, 1)
  e.setTemporaryPan(true)
  eq([kit.handlers.getDragMode('pen'), e.getState() === s2], ['pan', true])
  e.setTemporaryPan(false)
  e.setTool('pen')
  eq(kit.handlers.getDragMode('pen'), 'draw')
  e.setTool('move')
  // 화면 이동 도구: 펜·마우스는 엔진이 받아 물건 고르기·옮기기·빈 곳 끌기를 가른다. 손가락은 이동 (15.5)
  eq(['pen', 'mouse', 'touch'].map((type) => kit.handlers.getDragMode(type)), ['draw', 'draw', 'pan'])
  off()
  kit.frame()
  eq(count, 1, '해제한 뒤에는 부르지 않는다')
  const { isScrollable, ...inputOptions } = kit.input.options
  eq(inputOptions, { proximityTarget: globalThis, uiRoot: { tag: 'root' }, wheelTarget: { tag: 'stage' }, fingerDraws: 'off' })
  // 스크롤되는 창 위의 휠은 그 창에 맡긴다. 브라우저가 아닌 곳(이 시험)에서는 늘 "아니오"
  eq(typeof isScrollable, 'function')
  eq(isScrollable({ nodeType: 1, scrollHeight: 500, clientHeight: 100, parentElement: null }), false)
  eq(kit.renderer.args.overlayEl.style, { transformOrigin: '0 0', pointerEvents: 'none', width: '1920px', height: '1080px' })
  await flush()
  const stats = e.getDebugStats()
  eq(stats.material, { id: 'm2', kind: 'pdf', pageIndex: 1, pageCount: 3 })
  eq([stats.scene.ready, stats.pdf.open, stats.stage, stats.history], [true, true, { w: 1620, h: 790, dpr: 1 }, { undo: false, redo: false }])

  // destroy: 알림도 명령도 멈추고, 부품과 열린 문서를 정리한다. 두 번 불러도 된다
  e.subscribe(() => count++)
  e.setTool('pen')
  const last = e.getState()
  const from = kit.calls.length
  e.destroy()
  e.destroy()
  kit.frame()
  eq([count, kit.frames.length], [1, 0])
  eq([kit.renderer.destroyed, kit.input.destroyed, kit.pageImages.destroyed], [1, 1, 1])
  await flush()
  eq(kit.pdf.docs[0].destroyed, true)
  e.setTool('eraser')
  e.zoomIn()
  e.goToPage(0)
  e.undo()
  e.setSetting('shortcutBar', false)
  eq(e.addWhiteboard(), null)
  eq(kit.handlers.strokeStart({ pointerType: 'pen' }, kit.css(500, 300)), false)
  kit.handlers.gestureStart()
  kit.handlers.setView({ s: 1, tx: 0, ty: 0 }, { source: 'gesture' })
  ok(e.getState() === last && kit.calls.length === from, 'destroy 뒤에는 아무 일도 없다')
  await assert.rejects(e.addPdfFile(makePdfFile('뒤.pdf', [WIDE])), { name: 'AbortError' })
  checks++

  // 여는 도중에 닫으면: 열기를 취소하고 AbortError로 거절한다
  const kit2 = await ready()
  const gated = makePdfFile('느림.pdf', [WIDE], { gate: deferred() })
  const pending = kit2.engine.addPdfFile(gated)
  await flush()
  kit2.engine.destroy()
  eq(kit2.pdf.signals[0].aborted, true)
  gated.gate.resolve()
  await assert.rejects(pending, { name: 'AbortError' })
  checks++
  eq(kit2.pdf.docs.every((d) => d.destroyed), true)
})
