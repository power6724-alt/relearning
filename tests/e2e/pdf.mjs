// PDF 모듈(pdfSupport.js, pdfDoc.js, pageImages.js)을 실제 크롬과 실제 pdf.js로 시험한다.
//
//   node tests/e2e/pdf.mjs
//   BOARD_TEST_PDF="C:\어딘가\수업자료.pdf" node tests/e2e/pdf.mjs     ← 실제 자료로 시간도 잰다
//
// 개발 서버(기본 http://localhost:5180)가 켜져 있어야 한다. 시험 화면은 tests/harness/pdf.html.
// 시험용 PDF는 여기서 만들어 쓴다. BOARD_TEST_PDF의 파일은 브라우저의 "파일 고르기"로 읽기만 하고,
// 저장소로 복사하지 않는다.
import { existsSync } from 'node:fs'
import { BASE_URL, createChecker, launch, makeTestPdf, sleep, watchConsole } from './lib.mjs'

const HARNESS = `${BASE_URL}/tests/harness/pdf.html`
const REAL_PDF = process.env.BOARD_TEST_PDF || ''
const SIZE_EPSILON = 1e-6

// 시험용 PDF의 페이지들. 페이지마다 바탕색 + 왼쪽 위 빨간 네모(60pt) + 가운데 가로로 긴 파란 띠.
const PAGES = [
  { width: 960, height: 540, color: [1, 1, 0.8] }, // 0: 가로로 긴 페이지
  { width: 540, height: 960, color: [0.8, 1, 1] }, // 1: 세로로 긴 페이지
  { width: 960, height: 540, color: [1, 0.8, 1], rotate: 90 }, // 2: 페이지 자체가 90도 돌아가 있다(/Rotate 90)
  { width: 800, height: 600, color: [0.8, 0.8, 1] }, // 3
  { width: 800, height: 600, color: [0.8, 1, 0.8] }, // 4
  { width: 800, height: 600, color: [1, 0.8, 0.8] }, // 5
]
const TEST_PDF = makeTestPdf(PAGES)
const RED = [255, 0, 0]
const BLUE = [0, 0, 255]
const background = (page) => page.color.map((v) => Math.round(v * 255))
const near = (color, rgb, tolerance = 3) => rgb.every((v, i) => Math.abs(color[i] - v) <= tolerance)
const round = (n) => Math.round(n)

/** 그 페이지를 widthPx·userRotation으로 그리면 나와야 하는 것 (pdfDoc.js와 따로 계산한다) */
function expectedRender(page, widthPx, userRotation) {
  const total = ((((page.rotate || 0) + userRotation) % 360) + 360) % 360
  const turned = total % 180 !== 0
  const unitW = turned ? page.height : page.width
  const unitH = turned ? page.width : page.height
  return {
    width: Math.ceil(widthPx - SIZE_EPSILON),
    height: Math.ceil(unitH * (widthPx / unitW) - SIZE_EPSILON),
    marker: { 0: 'tl', 90: 'tr', 180: 'br', 270: 'bl' }[total], // 90 = 시계 방향: 왼쪽 위가 오른쪽 위로 간다
    bandIsHorizontal: !turned,
  }
}

const { check, report } = createChecker()
const numbers = [] // 끝에 따로 찍을 숫자들 (시간 등)
const note = (text) => numbers.push(text)

/**
 * 시험용 창(컨텍스트)을 만든다. 개발 서버의 "파일이 바뀌면 새로고침" 신호(웹소켓)는 받지 않게 막는다.
 * 막지 않으면 누군가 저장소의 파일을 저장하는 순간 시험 화면이 새로고침되어 시험이 중간에 깨진다.
 */
async function newContext(browser, options = {}) {
  const context = await browser.newContext(options)
  await context.routeWebSocket(/.*/, () => {})
  return context
}

async function openHarness(context, label, { query = '', init = null } = {}) {
  const page = await context.newPage()
  if (init) await page.addInitScript(init)
  const messages = watchConsole(page, label)
  await page.goto(`${HARNESS}${query}`)
  await page.waitForFunction(() => window.T?.ready === true)
  await page.evaluate(() => {
    window.__driven = true // 시험 화면의 "손으로 해 보기"가 끼어들지 않게
  })
  return { page, messages }
}

/** 워커 수가 count가 될 때까지 기다린다 (문서를 닫으면 워커는 조금 뒤에 끝난다) */
async function waitForWorkers(page, count, timeoutMs = 5000) {
  const start = Date.now()
  while (page.workers().length !== count && Date.now() - start < timeoutMs) await sleep(25)
  return page.workers().length
}

// ── 5. 이 브라우저에서 PDF를 열 수 있는가 ──────────────────────────────────
async function runSupport(browser) {
  const context = await newContext(browser)
  try {
    const requests = []
    context.on('request', (request) => requests.push(request.url()))
    const normal = await openHarness(context, 'support', { query: '?mode=support' })
    const state = await normal.page.evaluate(() => ({
      supported: window.T.isPdfSupported(),
      hasPdfDoc: typeof window.T.openPdfDocument,
    }))
    check('isPdfSupported(): 보통 크롬에서는 true', state.supported === true)
    check(
      'pdfSupport.js만으로는 pdf.js를 내려받지 않는다',
      state.hasPdfDoc === 'undefined' && !requests.some((url) => /pdfjs|pdf\.worker|pdfDoc/.test(url)),
      `요청 ${requests.length}건`,
    )
    check('support 화면: 콘솔 오류 없음', normal.messages.length === 0, normal.messages.join(' | '))

    const cases = [
      ['Promise.withResolvers가 없으면 false', () => delete Promise.withResolvers],
      ['ArrayBuffer.prototype.transferToFixedLength가 없으면 false', () => delete ArrayBuffer.prototype.transferToFixedLength],
      ['Worker가 없으면 false', () => delete globalThis.Worker],
    ]
    for (const [name, init] of cases) {
      const old = await openHarness(context, 'old', { query: '?mode=support', init })
      const supported = await old.page.evaluate(() => window.T.isPdfSupported())
      check(`isPdfSupported(): ${name}`, supported === false, `받은 값 ${supported}`)
      await old.page.close()
    }
  } finally {
    await context.close()
  }
}

// ── 1~4, 6, 7. 열기, 그리기, 취소·멈춤, 문서 여닫기, pageImages ────────────
async function runMain(browser) {
  const context = await newContext(browser, { viewport: { width: 1280, height: 800 } })
  try {
    const { page, messages } = await openHarness(context, 'pdf')
    const loadErrors = await page.evaluate(() => window.T.errors)
    check('시험 화면이 모듈을 모두 불러온다', loadErrors.length === 0, loadErrors.join(' / '))
    if (loadErrors.length) return

    await checkOpen(page)
    await checkFullRenders(page)
    await checkRegions(page)
    await checkArgumentErrors(page)
    await checkPauseAndCancel(page)
    await checkLifecycle(page)
    await checkAbort(page)
    check('여기까지: 열려 있는 문서는 하나, 워커도 하나', (await waitForWorkers(page, 1)) === 1, `워커 ${page.workers().length}개`)
    await checkPageImages(page)

    await page.evaluate(() => window.T.keep.doc.destroy())
    const workers = await waitForWorkers(page, 0)
    check('모두 닫은 뒤 남은 워커 0개', workers === 0, `워커 ${workers}개`)
    check('콘솔 오류·경고 없음', messages.length === 0, messages.slice(0, 5).join(' | '))
  } finally {
    await context.close()
  }
}

async function checkOpen(page) {
  const opened = await page.evaluate(async (bytes) => {
    const { T } = window
    const progress = []
    const start = performance.now()
    const doc = await T.openPdfDocument(T.blob(bytes), { onProgress: (p) => progress.push({ ...p }) })
    const openMs = performance.now() - start
    T.keep.doc = doc
    // 3·4·5쪽은 일부러 불러오지 않는다 (뒤에서 "아직 불러오지 않은 페이지"를 시험한다)
    const sizes = [await doc.pageSize(0), await doc.pageSize(1), await doc.pageSize(2)]
    return {
      openMs,
      progress,
      pageCount: doc.pageCount,
      fingerprint: doc.fingerprint,
      sizes,
      sameObject: (await doc.pageSize(0)) === sizes[0],
      samePromise: doc.pageSize(1) === doc.pageSize(1),
      tooBig: await T.outcome(doc.pageSize(99)),
      negative: await T.outcome(doc.pageSize(-1)),
      frozen: Object.isFrozen(doc),
    }
  }, [...TEST_PDF])

  check('열기: pageCount', opened.pageCount === PAGES.length, `${opened.pageCount}쪽`)
  check('열기: fingerprint는 글자열', /^[0-9a-f]{32}$/.test(opened.fingerprint), opened.fingerprint)
  check('pageSize: 가로로 긴 페이지 960×540', opened.sizes[0].width === 960 && opened.sizes[0].height === 540, JSON.stringify(opened.sizes[0]))
  check('pageSize: 세로로 긴 페이지 540×960', opened.sizes[1].width === 540 && opened.sizes[1].height === 960, JSON.stringify(opened.sizes[1]))
  check('pageSize: /Rotate 90 페이지는 돌린 크기 540×960', opened.sizes[2].width === 540 && opened.sizes[2].height === 960, JSON.stringify(opened.sizes[2]))
  check('pageSize: 결과를 기억해 둔다', opened.sameObject && opened.samePromise)
  check('pageSize: 없는 페이지는 RangeError로 거절', opened.tooBig.name === 'RangeError' && opened.negative.name === 'RangeError')
  const lastProgress = opened.progress.at(-1)
  check(
    'onProgress: { loaded, total }을 받는다',
    opened.progress.length >= 1 && lastProgress.loaded === TEST_PDF.length && lastProgress.total === TEST_PDF.length,
    `${opened.progress.length}번, 마지막 ${JSON.stringify(lastProgress)}`,
  )
  note(`작은 PDF(${TEST_PDF.length}바이트) 열기 ${round(opened.openMs)}ms (워커를 띄우는 시간이 대부분)`)
}

async function checkFullRenders(page) {
  const cases = []
  for (const index of [0, 1, 2]) for (const userRotation of [0, 90, 180, 270]) cases.push({ index, widthPx: 801.3, userRotation })
  cases.push({ index: 0, widthPx: 960, userRotation: 0 }) // 딱 떨어지는 크기: 1픽셀 더 커지면 안 된다
  cases.push({ index: 0, widthPx: 1000, userRotation: 0 }) // 세로 562.5 → 563
  cases.push({ index: 0, widthPx: 4096, userRotation: 0 }) // 한 변의 상한
  cases.push({ index: 1, widthPx: 2304, userRotation: 0 }) // 세로가 딱 4096
  cases.push({ index: 0, widthPx: 801.3, userRotation: -90 }) // = 270
  cases.push({ index: 0, widthPx: 801.3, userRotation: 450 }) // = 90

  const results = await page.evaluate(async (list) => {
    const { T } = window
    const doc = T.keep.doc
    const out = []
    for (const { index, widthPx, userRotation } of list) {
      const start = performance.now()
      const canvas = await doc.render(index, { widthPx, userRotation }).promise
      const ms = performance.now() - start
      const attrs = canvas.getContext('2d').getContextAttributes()
      out.push({
        ms,
        width: canvas.width,
        height: canvas.height,
        isDetachedCanvas: canvas instanceof HTMLCanvasElement && !canvas.isConnected,
        corners: T.corners(canvas, 12),
        across: T.px(canvas, canvas.width * 0.3, canvas.height / 2), // 가운데 높이에서 왼쪽으로 치우친 점
        down: T.px(canvas, canvas.width / 2, canvas.height * 0.3), // 가운데 세로줄에서 위로 치우친 점
        willReadFrequently: attrs.willReadFrequently,
        alpha: attrs.alpha,
      })
      canvas.width = canvas.height = 0
    }
    return out
  }, cases)

  const sizeFails = []
  const markerFails = []
  const bandFails = []
  const gpuFails = []
  const canvasFails = []
  const sizes = []
  results.forEach((got, i) => {
    const { index, widthPx, userRotation } = cases[i]
    const want = expectedRender(PAGES[index], widthPx, userRotation)
    const label = `${index}쪽 ${widthPx}px ${userRotation}°`
    const bg = background(PAGES[index])
    sizes.push(`${label} → ${got.width}×${got.height}`)
    if (got.width !== want.width || got.height !== want.height) sizeFails.push(`${label}: ${got.width}×${got.height} (기대 ${want.width}×${want.height})`)
    for (const corner of ['tl', 'tr', 'br', 'bl']) {
      const wantColor = corner === want.marker ? RED : bg
      if (!near(got.corners[corner], wantColor)) markerFails.push(`${label} ${corner}: ${got.corners[corner]}`)
    }
    const acrossWant = want.bandIsHorizontal ? BLUE : bg
    const downWant = want.bandIsHorizontal ? bg : BLUE
    if (!near(got.corners.center, BLUE) || !near(got.across, acrossWant) || !near(got.down, downWant)) {
      bandFails.push(`${label}: 가운데 ${got.corners.center} 옆 ${got.across} 위 ${got.down}`)
    }
    if (got.willReadFrequently !== false || got.alpha !== false) gpuFails.push(`${label}: ${got.willReadFrequently}/${got.alpha}`)
    if (!got.isDetachedCanvas) canvasFails.push(label)
  })
  check(`전체 그리기 ${cases.length}가지: 캔버스 크기 = 올림(정확한 크기)`, sizeFails.length === 0, sizeFails.join(' | ') || sizes.slice(0, 2).join(', '))
  check('전체 그리기: 빨간 표식 — 0° 왼쪽 위, 90° 오른쪽 위(시계 방향), 180° 오른쪽 아래, 270° 왼쪽 아래', markerFails.length === 0, markerFails.join(' | '))
  check('전체 그리기: 파란 띠의 방향과 바탕색', bandFails.length === 0, bandFails.join(' | '))
  check('그린 캔버스는 GPU용 (willReadFrequently: false, alpha: false)', gpuFails.length === 0, gpuFails.join(' | '))
  check('그린 캔버스는 화면에 붙지 않은 새 캔버스', canvasFails.length === 0, canvasFails.join(' | '))
  const times = results.map((r) => r.ms).sort((a, b) => a - b)
  note(`작은 페이지 전체 그리기 ${results.length}번: 중앙값 ${round(times[times.length >> 1])}ms, 가장 긴 것 ${round(times.at(-1))}ms`)
}

async function checkRegions(page) {
  const result = await page.evaluate(async () => {
    const { T } = window
    const doc = T.keep.doc
    const cases = [
      { index: 0, widthPx: 1601.7, userRotation: 0 },
      { index: 0, widthPx: 1601.7, userRotation: 90 },
      { index: 0, widthPx: 1601.7, userRotation: 180 },
      { index: 0, widthPx: 1601.7, userRotation: 270 },
      { index: 2, widthPx: 1333.3, userRotation: 0 }, // 페이지 자체 회전
      { index: 2, widthPx: 1333.3, userRotation: 90 },
      { index: 1, widthPx: 2000.5, userRotation: 0 },
      { index: 1, widthPx: 2000.5, userRotation: 270 },
    ]
    const compared = []
    for (const item of cases) {
      const full = await doc.render(item.index, { widthPx: item.widthPx, userRotation: item.userRotation }).promise
      const W = full.width
      const H = full.height
      const regions = {
        center: { x: (W >> 1) - 343, y: (H >> 1) - 247, w: 700, h: 500 },
        tl: { x: 0, y: 0, w: 320, h: 210 },
        tr: { x: W - 320, y: 0, w: 320, h: 210 },
        bl: { x: 0, y: H - 210, w: 320, h: 210 },
        br: { x: W - 320, y: H - 210, w: 320, h: 210 }, // 페이지의 마지막(덜 찬) 픽셀 줄까지
      }
      if (item === cases[0]) regions.whole = { x: 0, y: 0, w: W, h: H }
      for (const [where, region] of Object.entries(regions)) {
        const part = await doc.render(item.index, { widthPx: item.widthPx, userRotation: item.userRotation, region }).promise
        const b = T.pixels(part)
        let red = 0 // 빨간 표식의 픽셀 수
        let blue = 0 // 파란 띠의 픽셀 수
        for (let i = 0; i < b.length; i += 4) {
          if (b[i] > 250 && b[i + 1] < 5 && b[i + 2] < 5) red += 1
          else if (b[i] < 5 && b[i + 1] < 5 && b[i + 2] > 250) blue += 1
        }
        compared.push({
          ...item,
          where,
          size: [part.width, part.height],
          want: [region.w, region.h],
          diff: T.maxDiff(T.pixels(full, region.x, region.y, region.w, region.h), b),
          red,
          blue,
          willReadFrequently: part.getContext('2d').getContextAttributes().willReadFrequently,
        })
        part.width = part.height = 0
      }
      full.width = full.height = 0
    }
    // 전체를 한 장에 그릴 수 없는 배율(가로 6000px): 겹치는 두 영역은 겹친 곳이 같아야 한다
    const widthPx = 6000.25
    const a = await doc.render(0, { widthPx, region: { x: 0, y: 0, w: 1000, h: 800 } }).promise
    const b = await doc.render(0, { widthPx, region: { x: 500, y: 300, w: 1000, h: 800 } }).promise
    const zoom = {
      overlap: T.maxDiff(T.pixels(a, 500, 300, 500, 500), T.pixels(b, 0, 0, 500, 500)),
      insideMarker: T.px(a, 100, 100), // 표식은 60pt × 6.25 = 375px
      outsideMarker: T.px(a, 400, 100),
    }
    a.width = a.height = 0
    b.width = b.height = 0
    return { compared, zoom }
  })

  const worst = result.compared.reduce((max, item) => Math.max(max, item.diff.max), 0)
  const differing = result.compared.reduce((sum, item) => sum + Math.max(0, item.diff.different), 0)
  const bad = result.compared.filter((item) => item.diff.max > 2 || !item.diff.sameLength)
  check(
    `영역 그리기 ${result.compared.length}가지 = 전체 그림에서 잘라낸 것 (채널 차이 2 이하)`,
    bad.length === 0,
    bad.length ? bad.map((item) => `${item.index}쪽 ${item.userRotation}° ${item.where}: ${item.diff.max}`).join(' | ') : `가장 큰 차이 ${worst}, 다른 픽셀 ${differing}개`,
  )
  const wrongSize = result.compared.filter((item) => item.size[0] !== item.want[0] || item.size[1] !== item.want[1])
  check('영역 그리기: 캔버스 크기 = region의 w × h', wrongSize.length === 0, wrongSize.map((item) => item.size.join('×')).join(' | '))
  // 빈 그림끼리 견준 것이 아닌지: 가운데 영역에는 파란 띠가, 귀퉁이 넷 가운데 표식이 있어야 할 한 곳에만 빨간 네모가 있다
  const centers = result.compared.filter((item) => item.where === 'center')
  const corners = result.compared.filter((item) => ['tl', 'tr', 'bl', 'br'].includes(item.where))
  const misplaced = corners.filter((item) => {
    const wanted = expectedRender(PAGES[item.index], item.widthPx, item.userRotation).marker === item.where
    return wanted ? item.red < 1000 : item.red > 0
  })
  check(
    '영역 그리기: 견준 그림에 내용이 들어 있다 (가운데는 파란 띠, 표식은 제 귀퉁이에만)',
    centers.length === 8 && centers.every((item) => item.blue > 1000) && corners.length === 32 && misplaced.length === 0,
    misplaced.length
      ? misplaced.map((item) => `${item.index}쪽 ${item.userRotation}° ${item.where}: 빨강 ${item.red}`).join(' | ')
      : `가운데의 파란 픽셀 ${Math.min(...centers.map((item) => item.blue))}개 이상, 표식 귀퉁이의 빨간 픽셀 ${Math.min(...corners.filter((item) => item.red > 0).map((item) => item.red))}개 이상`,
  )
  check('영역 그리기: GPU용 캔버스', result.compared.every((item) => item.willReadFrequently === false))
  check(
    '가로 6000px(전체는 못 그리는 배율)의 두 영역이 겹친 곳에서 같다',
    result.zoom.overlap.max <= 2 && near(result.zoom.insideMarker, RED) && near(result.zoom.outsideMarker, background(PAGES[0])),
    `차이 ${result.zoom.overlap.max}, 표식 안 ${result.zoom.insideMarker.slice(0, 3)} 밖 ${result.zoom.outsideMarker.slice(0, 3)}`,
  )
}

async function checkArgumentErrors(page) {
  const got = await page.evaluate(async () => {
    const { T } = window
    const doc = T.keep.doc
    const attempt = (index, options) => {
      try {
        doc.render(index, options).cancel()
        return 'ok'
      } catch (error) {
        return error.name
      }
    }
    const at800 = (region) => attempt(0, { widthPx: 800, region }) // 0쪽을 800×450으로
    const late = { widthPx: 800, region: { x: 0, y: 595, w: 10, h: 10 } } // 5쪽(800×600)의 아래로 5px 나간다
    return {
      // 바로 던지는 것
      tooWide: attempt(0, { widthPx: 4096.5 }),
      tooTall: attempt(1, { widthPx: 2305 }),
      zeroWidth: attempt(0, { widthPx: 0 }),
      tinyWidth: attempt(0, { widthPx: 1e-7 }),
      nanWidth: attempt(0, { widthPx: NaN }),
      noWidth: attempt(0, {}),
      noOptions: attempt(0),
      rotation45: attempt(0, { widthPx: 800, userRotation: 45 }),
      rotationFraction: attempt(0, { widthPx: 800, userRotation: 90.5 }),
      badPage: attempt(99, { widthPx: 800 }),
      fractionalPage: attempt(0.5, { widthPx: 800 }),
      regionFraction: at800({ x: 0.5, y: 0, w: 10, h: 10 }),
      regionNegative: at800({ x: -1, y: 0, w: 10, h: 10 }),
      regionEmpty: at800({ x: 0, y: 0, w: 0, h: 10 }),
      regionPastRight: at800({ x: 791, y: 0, w: 10, h: 10 }),
      regionPastBottom: at800({ x: 0, y: 441, w: 10, h: 10 }),
      regionTooBig: attempt(0, { widthPx: 6000, region: { x: 0, y: 0, w: 4097, h: 100 } }),
      // 되는 것
      regionAtEdge: at800({ x: 790, y: 440, w: 10, h: 10 }),
      regionMaxSide: attempt(0, { widthPx: 6000, region: { x: 0, y: 0, w: 4096, h: 100 } }),
      maxWidth: attempt(0, { widthPx: 4096 }),
      // 아직 불러오지 않은 페이지: 세로는 불러온 뒤에야 알 수 있어서, 던지지 않고 약속이 거절된다
      lateFirst: await T.outcome(doc.render(5, late).promise),
      lateAgain: attempt(5, late), // 이제 불러온 페이지라 바로 던진다
    }
  })
  const mustThrow = [
    'tooWide', 'tooTall', 'zeroWidth', 'tinyWidth', 'nanWidth', 'noWidth', 'noOptions', 'rotation45', 'rotationFraction',
    'badPage', 'fractionalPage', 'regionFraction', 'regionNegative', 'regionEmpty', 'regionPastRight', 'regionPastBottom', 'regionTooBig',
  ]
  const notThrown = mustThrow.filter((key) => got[key] !== 'RangeError')
  check(`render: 맞지 않는 인자 ${mustThrow.length}가지는 바로 RangeError`, notThrown.length === 0, notThrown.map((key) => `${key}=${got[key]}`).join(' | '))
  const mustWork = ['regionAtEdge', 'regionMaxSide', 'maxWidth']
  check('render: 경계에 딱 맞는 값은 받는다', mustWork.every((key) => got[key] === 'ok'), mustWork.map((key) => `${key}=${got[key]}`).join(' | '))
  check(
    'render: 아직 불러오지 않은 페이지의 세로 범위는 약속이 RangeError로 거절(불러온 뒤에는 바로 던짐)',
    got.lateFirst.name === 'RangeError' && got.lateAgain === 'RangeError',
    `${got.lateFirst.name} / ${got.lateAgain}`,
  )
}

async function checkPauseAndCancel(page) {
  const got = await page.evaluate(async () => {
    const { T } = window
    const widthPx = 1600
    const out = {}
    // 그리는 데 여러 조각(조각 하나 약 15ms)이 걸리는 무거운 페이지를 만든다. 빠른 컴퓨터에서도 8조각은 넘게.
    let rects = 60000
    let doc = null
    let ref = null
    for (;;) {
      const bytes = T.buildPdf([{ width: 960, height: 540, stream: T.heavyStream(rects, 960, 540) }])
      doc = await T.openPdfDocument(new Blob([bytes], { type: 'application/pdf' }))
      // 시작하기 전에 취소 (이 문서의 페이지는 아직 불러오지도 않았다). cancel을 두 번 불러도 된다
      if (!out.cancelBeforeStart) {
        const c0 = T.chunks
        const handle = doc.render(0, { widthPx })
        handle.cancel()
        handle.cancel()
        out.cancelBeforeStart = await T.outcome(handle.promise)
        await T.sleep(100)
        out.cancelBeforeStart.chunks = T.chunks - c0
      }
      const runs = []
      for (let i = 0; i < 3; i += 1) {
        const c0 = T.chunks
        const run = await T.withFrameGaps(() => doc.render(0, { widthPx }).promise)
        runs.push({ ms: run.ms, chunks: T.chunks - c0, maxGap: run.maxGap, hash: T.hash(T.pixels(run.value)) })
        if (i === 2) ref = T.pixels(run.value)
        run.value.width = run.value.height = 0
      }
      out.runs = runs
      out.rects = rects
      out.bytes = bytes.length
      if (Math.min(runs[1].chunks, runs[2].chunks) >= 8 || rects >= 480000) break
      await doc.destroy()
      rects *= 2
    }
    T.keep.heavy = doc
    const same = (canvas) => {
      const diff = T.maxDiff(ref, T.pixels(canvas))
      canvas.width = canvas.height = 0
      return diff
    }

    // 그리는 도중에 멈추고 0.3초 기다렸다가 잇는다
    {
      const c0 = T.chunks
      const handle = doc.render(0, { widthPx })
      const reached = await T.waitFor(() => T.chunks - c0 >= 3, 5000)
      handle.setPaused(true)
      for (let i = 0; i < 3; i += 1) await T.frame() // 이미 예약된 조각 하나가 끝날 시간
      const atPause = T.chunks - c0
      const state = await T.settledWithin(handle.promise, 300)
      const afterWait = T.chunks - c0
      handle.setPaused(false)
      const canvas = await handle.promise
      out.pauseMid = { reached, atPause, afterWait, state, total: T.chunks - c0, diff: same(canvas) }
    }
    // 시작하기 전에 걸어 둔 멈춤도 듣는다
    {
      const c0 = T.chunks
      const handle = doc.render(0, { widthPx })
      handle.setPaused(true)
      const state = await T.settledWithin(handle.promise, 300)
      const whilePaused = T.chunks - c0
      handle.setPaused(false)
      const canvas = await handle.promise
      out.pauseFirst = { state, whilePaused, total: T.chunks - c0, diff: same(canvas) }
    }
    // 프레임마다 멈췄다 풀었다를 되풀이해도 같은 그림
    {
      const handle = doc.render(0, { widthPx })
      let done = false
      handle.promise.then(
        () => (done = true),
        () => (done = true),
      )
      let toggles = 0
      while (!done && toggles < 600) {
        handle.setPaused(toggles % 2 === 0)
        toggles += 1
        await T.frame()
      }
      handle.setPaused(false)
      out.toggle = { toggles, diff: same(await handle.promise) }
    }
    // 멈춘 채로 취소
    {
      const handle = doc.render(0, { widthPx })
      handle.setPaused(true)
      await T.sleep(60)
      handle.cancel()
      out.cancelPaused = await T.outcome(handle.promise)
    }
    // 그리는 도중에 취소
    {
      const c0 = T.chunks
      const handle = doc.render(0, { widthPx })
      const reached = await T.waitFor(() => T.chunks - c0 >= 3, 5000)
      handle.cancel()
      const outcome = await T.outcome(handle.promise)
      const atCancel = T.chunks - c0
      await T.sleep(150)
      out.cancelMid = { reached, outcome, atCancel, later: T.chunks - c0 }
    }
    // 취소한 다음의 그리기는 멀쩡하다
    out.afterCancel = same(await doc.render(0, { widthPx }).promise)
    // 다 끝난 뒤의 cancel·setPaused는 아무 일도 하지 않는다 (캔버스는 받은 쪽의 것)
    {
      const handle = doc.render(0, { widthPx })
      const canvas = await handle.promise
      handle.cancel()
      handle.setPaused(true)
      handle.setPaused(false)
      await T.sleep(30)
      out.afterDone = { width: canvas.width, height: canvas.height, diff: same(canvas) }
    }
    // 두 그리기를 함께: 하나는 멈춰 두고 다른 하나를 끝까지 (pageImages의 "끼어들기"가 기대는 동작)
    {
      const c0 = T.chunks
      const slow = doc.render(0, { widthPx })
      await T.waitFor(() => T.chunks - c0 >= 2, 5000)
      slow.setPaused(true)
      for (let i = 0; i < 3; i += 1) await T.frame()
      const fast = await doc.render(0, { widthPx: 800, region: { x: 100, y: 50, w: 400, h: 300 } }).promise
      const slowState = await T.settledWithin(slow.promise, 0)
      fast.width = fast.height = 0
      slow.setPaused(false)
      out.together = { slowState, diff: same(await slow.promise) }
    }
    // pageImages: 무거운 "한 번 그리기" 도중에 더 급한 base가 오면 멈췄다가 잇는다
    {
      const images = T.createPageImages()
      images.setDocument(doc)
      const c0 = T.chunks
      const once = images.renderOnce({ pageIndex: 0, widthPx })
      await T.waitFor(() => T.chunks - c0 >= 2, 5000)
      images.setTargets({ current: { pageIndex: 0, userRotation: 0, widthPx: 400 } })
      const jobs = images.stats().jobs.map((job) => `${job.kind}:${job.started ? (job.paused ? 'paused' : 'running') : 'queued'}`)
      await T.waitFor(() => images.status(0) === 'ready', 10000)
      const onceWhenBaseReady = await T.settledWithin(once, 0)
      const canvas = await once
      out.preempt = { jobs, onceWhenBaseReady, counts: images.stats().counts, diff: same(canvas) }
      images.destroy()
    }
    // pageImages: 쉬기(setHold) 동안에는 한 조각도 그리지 않고, 풀면 0.3초 뒤에 잇는다
    {
      const images = T.createPageImages()
      images.setDocument(doc)
      const c0 = T.chunks
      const once = images.renderOnce({ pageIndex: 0, widthPx })
      await T.waitFor(() => T.chunks - c0 >= 2, 5000)
      images.setHold(true)
      for (let i = 0; i < 3; i += 1) await T.frame()
      const held = T.chunks - c0
      await T.sleep(250)
      const stillHeld = T.chunks - c0
      const released = performance.now()
      images.setHold(false)
      await T.waitFor(() => T.chunks - c0 > stillHeld, 5000)
      const resumedAfter = performance.now() - released
      out.hold = { held, stillHeld, resumedAfter, quietMs: T.config.RENDER.penQuietMs, diff: same(await once) }
      images.destroy()
    }
    // cleanupAll: 그리는 것이 있으면 끝난 뒤에 한다. 그 뒤의 그리기는 처음부터 다시 해석해서 같은 그림
    {
      const c0 = T.chunks
      const handle = doc.render(0, { widthPx })
      let renderDone = false
      handle.promise.then(() => (renderDone = true))
      await T.waitFor(() => T.chunks - c0 >= 2, 5000) // 그리는 중
      const cleaned = doc.cleanupAll()
      const sameCall = doc.cleanupAll() === cleaned
      let waiting = doc.render(0, { widthPx: 700 }) // cleanupAll이 도는 동안 들어온 그리기는 기다렸다가 한다
      await cleaned
      const renderFinishedFirst = renderDone
      const first = await handle.promise
      const second = await waiting.promise
      waiting = null
      second.width = second.height = 0
      out.cleanupAll = { sameCall, renderFinishedFirst, diff: same(first), afterDiff: same(await doc.render(0, { widthPx }).promise) }
      // 처음 그리기(해석 중)를 취소한 직후: pdf.js는 0.1초쯤 뒤에야 그 페이지의 뒷정리를 끝낸다.
      // cleanupAll은 그때까지 기다렸다가 비워야 한다(기다리지 않으면 pdf.js가 "그리는 중"이라며 거절한다).
      await doc.cleanupAll()
      const cancelled = doc.render(0, { widthPx })
      await T.sleep(5)
      cancelled.cancel()
      const start = performance.now()
      await doc.cleanupAll()
      out.cleanupAll.afterCancelMs = performance.now() - start
      out.cleanupAll.lastDiff = same(await doc.render(0, { widthPx }).promise)
      // cleanup(쪽): 그리는 중에 불러도 그리기는 끝까지 가고, 없는 페이지는 조용히 넘어간다
      const drawing = doc.render(0, { widthPx })
      await T.sleep(30)
      doc.cleanup(0)
      doc.cleanup(99)
      out.cleanupAll.duringDiff = same(await drawing.promise)
    }
    // 그리는 도중에 문서를 닫는다
    {
      const c0 = T.chunks
      const drawing = doc.render(0, { widthPx })
      const paused = doc.render(0, { widthPx: 700 })
      paused.setPaused(true)
      await T.waitFor(() => T.chunks - c0 >= 3, 5000)
      const closing = doc.destroy()
      const sameCall = doc.destroy() === closing
      out.destroyMid = { drawing: await T.outcome(drawing.promise), paused: await T.outcome(paused.promise), sameCall }
      await closing
      out.afterDestroy = {
        render: await T.outcome(doc.render(0, { widthPx }).promise),
        badRender: await T.outcome(doc.render(-3, { widthPx: NaN }).promise), // 닫힌 뒤에는 인자가 틀려도 던지지 않는다
        size: await T.outcome(doc.pageSize(0)),
        cleanupAll: await T.outcome(doc.cleanupAll()),
      }
      doc.cleanup(0)
    }
    return out
  })

  const cancelled = (outcome) => outcome.ok === false && outcome.cancelled === true && outcome.name === 'RenderingCancelledException'
  const [cold, warm1, warm2] = got.runs
  note(
    `무거운 페이지(네모 ${got.rects}개, ${round(got.bytes / 1024)}kB) 가로 1600px: 처음 ${round(cold.ms)}ms·${cold.chunks}조각, ` +
      `그다음 ${round(warm1.ms)}ms·${warm1.chunks}조각 / ${round(warm2.ms)}ms·${warm2.chunks}조각, 가장 긴 프레임 간격 ${round(Math.max(cold.maxGap, warm1.maxGap, warm2.maxGap))}ms`,
  )
  check('같은 페이지를 세 번 그리면 같은 그림', cold.hash === warm1.hash && warm1.hash === warm2.hash, `${cold.hash} ${warm1.hash} ${warm2.hash}`)
  check('무거운 페이지는 여러 조각에 걸쳐 그려진다 (멈춤·취소 시험의 전제)', Math.min(warm1.chunks, warm2.chunks) >= 8, `${warm1.chunks}, ${warm2.chunks}조각`)
  check('cancel(): 시작하기 전(페이지를 불러오는 중)이어도 취소 오류로 거절', cancelled(got.cancelBeforeStart) && got.cancelBeforeStart.chunks === 0, JSON.stringify(got.cancelBeforeStart))
  check(
    'setPaused(true): 그리는 도중에 멈추면 0.3초 동안 한 조각도 그리지 않는다',
    got.pauseMid.reached && got.pauseMid.state === 'pending' && got.pauseMid.afterWait === got.pauseMid.atPause && got.pauseMid.total > got.pauseMid.atPause,
    `멈출 때 ${got.pauseMid.atPause}조각 → 0.3초 뒤 ${got.pauseMid.afterWait}조각(${got.pauseMid.state}) → 끝 ${got.pauseMid.total}조각`,
  )
  check('setPaused(false): 이어 그린 그림이 멈추지 않고 그린 것과 픽셀까지 같다', got.pauseMid.diff.max === 0, `가장 큰 차이 ${got.pauseMid.diff.max}`)
  check(
    'setPaused(true): 시작하기 전에 걸어도 멈춘다 (0.3초 동안 0조각), 풀면 같은 그림',
    got.pauseFirst.state === 'pending' && got.pauseFirst.whilePaused === 0 && got.pauseFirst.diff.max === 0,
    `멈춘 동안 ${got.pauseFirst.whilePaused}조각, 끝 ${got.pauseFirst.total}조각, 차이 ${got.pauseFirst.diff.max}`,
  )
  check('멈췄다 풀었다를 프레임마다 되풀이해도 같은 그림', got.toggle.diff.max === 0, `${got.toggle.toggles}번 바꿈, 차이 ${got.toggle.diff.max}`)
  check('cancel(): 멈춰 있는 그리기도 취소된다', cancelled(got.cancelPaused), JSON.stringify(got.cancelPaused))
  check(
    'cancel(): 그리는 도중에 취소하면 취소 오류로 거절되고 더 그리지 않는다',
    got.cancelMid.reached && cancelled(got.cancelMid.outcome) && got.cancelMid.later === got.cancelMid.atCancel,
    `취소할 때 ${got.cancelMid.atCancel}조각, 0.15초 뒤 ${got.cancelMid.later}조각`,
  )
  check('취소한 다음 그리기는 멀쩡하다', got.afterCancel.max === 0, `차이 ${got.afterCancel.max}`)
  check('끝난 뒤의 cancel·setPaused는 받은 캔버스를 건드리지 않는다', got.afterDone.width === 1600 && got.afterDone.height === 900 && got.afterDone.diff.max === 0, `${got.afterDone.width}×${got.afterDone.height}`)
  check('두 그리기를 함께: 하나를 멈춰 두고 다른 하나를 끝낼 수 있다', got.together.slowState === 'pending' && got.together.diff.max === 0, `멈춘 쪽 ${got.together.slowState}, 차이 ${got.together.diff.max}`)
  check(
    'pageImages + 실제 pdf.js: 더 급한 일이 오면 돌던 일을 멈췄다가 잇는다',
    got.preempt.jobs.join(',') === 'once:paused,base:running' && got.preempt.onceWhenBaseReady === 'pending' && got.preempt.diff.max === 0 && got.preempt.counts.cancelled === 0,
    `${got.preempt.jobs.join(', ')} → base가 준비됐을 때 한 번 그리기는 ${got.preempt.onceWhenBaseReady}, 차이 ${got.preempt.diff.max}`,
  )
  check(
    'pageImages + 실제 pdf.js: 쉬는 동안 0조각, 풀고 penQuietMs 뒤에 이어서 같은 그림',
    got.hold.stillHeld === got.hold.held && got.hold.resumedAfter >= got.hold.quietMs - 20 && got.hold.diff.max === 0,
    `쉬는 동안 ${got.hold.stillHeld - got.hold.held}조각, 풀고 ${round(got.hold.resumedAfter)}ms 뒤 다시 그림 (penQuietMs ${got.hold.quietMs})`,
  )
  check(
    'cleanupAll(): 그리던 것이 끝난 뒤에 하고, 그 뒤에도 같은 그림이 나온다',
    got.cleanupAll.sameCall && got.cleanupAll.renderFinishedFirst && got.cleanupAll.diff.max === 0 && got.cleanupAll.afterDiff.max === 0,
    `그리기가 먼저 끝남 ${got.cleanupAll.renderFinishedFirst}, 차이 ${got.cleanupAll.diff.max}/${got.cleanupAll.afterDiff.max}`,
  )
  check(
    'cleanupAll(): 처음 그리기를 취소한 직후에 불러도 pdf.js의 뒷정리를 기다렸다가 비우고, 다음 그림이 같다',
    got.cleanupAll.afterCancelMs >= 50 && got.cleanupAll.lastDiff.max === 0,
    `${round(got.cleanupAll.afterCancelMs)}ms 기다림, 차이 ${got.cleanupAll.lastDiff.max}`,
  )
  check('cleanup(쪽): 그리는 중에 불러도 그리기는 끝까지 간다', got.cleanupAll.duringDiff.max === 0, `차이 ${got.cleanupAll.duringDiff.max}`)
  check(
    'destroy(): 그리는 중·멈춘 그리기 모두 취소 오류로 끝나고, 두 번 불러도 같은 약속',
    cancelled(got.destroyMid.drawing) && cancelled(got.destroyMid.paused) && got.destroyMid.sameCall,
    `${got.destroyMid.drawing.name} / ${got.destroyMid.paused.name}`,
  )
  check(
    'destroy() 뒤: render는 취소 오류로 거절(던지지 않음), pageSize는 알기 쉬운 오류, cleanupAll은 그냥 끝',
    cancelled(got.afterDestroy.render) && cancelled(got.afterDestroy.badRender) && got.afterDestroy.size.name === 'Error' && /닫혔/.test(got.afterDestroy.size.message) && got.afterDestroy.cleanupAll.ok,
    `${got.afterDestroy.size.message}`,
  )
}

async function checkLifecycle(page) {
  await page.setInputFiles('#file', { name: 'same.pdf', mimeType: 'application/pdf', buffer: TEST_PDF })
  const got = await page.evaluate(async () => {
    const { T } = window
    const file = T.file()
    const out = { isFile: file instanceof File }
    const first = await T.openPdfDocument(file)
    const second = await T.openPdfDocument(file) // 같은 File을 한 번 더 (pdf.js는 받은 버퍼를 가져가 버린다)
    out.sameFile = {
      counts: [first.pageCount, second.pageCount],
      sameFingerprint: first.fingerprint === second.fingerprint && first.fingerprint === T.keep.doc.fingerprint,
      different: first !== second,
    }
    const both = await Promise.all([T.outcome(T.openPdfDocument(file)), T.outcome(T.openPdfDocument(file))]) // 동시에 두 번
    out.together = both.map((result) => result.ok)
    await Promise.all(both.map((result) => result.value?.destroy()))
    // 두 문서가 함께 열려 있고, 하나를 닫아도 다른 하나는 멀쩡하다
    await first.destroy()
    const canvas = await second.render(0, { widthPx: 300 }).promise
    out.secondAfterFirstClosed = T.px(canvas, 5, 5)
    canvas.width = canvas.height = 0
    // 앞 문서를 닫는 것을 기다리지 않고 바로 다음 문서를 연다 (React StrictMode에서 생기는 순서)
    second.destroy()
    const third = await T.outcome(T.openPdfDocument(file))
    out.openWhileClosing = third.ok
    if (third.ok) {
      const again = await third.value.render(1, { widthPx: 200 }).promise
      out.thirdRenders = [again.width, again.height]
      again.width = again.height = 0
      await third.value.destroy()
    }
    return out
  })
  check('파일 고르기로 받은 File', got.isFile)
  check('같은 File을 두 번 열 수 있다 (버퍼가 떼어졌다는 오류 없음)', got.sameFile.counts.join() === `${PAGES.length},${PAGES.length}` && got.sameFile.sameFingerprint && got.sameFile.different, JSON.stringify(got.sameFile))
  check('같은 File을 동시에 두 번 열어도 된다', got.together.join() === 'true,true', got.together.join())
  check('문서 하나를 닫아도 다른 문서는 그린다', near(got.secondAfterFirstClosed, RED), `${got.secondAfterFirstClosed}`)
  check('앞 문서를 닫는 도중에 다음 문서를 열 수 있다', got.openWhileClosing === true && got.thirdRenders?.join() === '200,356', JSON.stringify(got.thirdRenders))
}

async function checkAbort(page) {
  const got = await page.evaluate(async (bytes) => {
    const { T } = window
    const blob = T.blob(bytes)
    const out = {}
    {
      const controller = new AbortController()
      controller.abort()
      const before = T.workersCreated
      out.already = await T.outcome(T.openPdfDocument(blob, { signal: controller.signal }))
      out.already.workers = T.workersCreated - before
    }
    {
      const controller = new AbortController()
      const before = T.workersCreated
      const opening = T.openPdfDocument(blob, { signal: controller.signal })
      controller.abort() // 파일을 읽는 중
      out.reading = await T.outcome(opening)
      await T.sleep(100)
      out.reading.workers = T.workersCreated - before
    }
    {
      const controller = new AbortController()
      const before = T.workersCreated
      const progress = []
      const opening = T.openPdfDocument(blob, { signal: controller.signal, onProgress: (p) => progress.push(p) })
      const started = await T.waitFor(() => T.workersCreated > before, 5000) // pdf.js가 워커를 만들었다 = 여는 중
      const stateBefore = await T.settledWithin(opening, 0)
      const progressBefore = progress.length
      const start = performance.now()
      controller.abort(new Error('내가 준 이유')) // 이유를 줘도 AbortError로 알린다
      out.loading = await T.outcome(opening)
      out.loading.ms = performance.now() - start
      out.loading.started = started
      out.loading.stateBefore = stateBefore
      await T.sleep(400)
      out.loading.progressAfterAbort = progress.length - progressBefore
    }
    {
      // 열기 5번을 저마다 다른 때에 중단한다 (어느 때에 끊겨도 워커가 남지 않아야 한다)
      const results = []
      for (const delay of [0, 20, 60, 120, 200]) {
        const controller = new AbortController()
        const opening = T.openPdfDocument(blob, { signal: controller.signal })
        await T.sleep(delay)
        controller.abort()
        const result = await T.outcome(opening)
        results.push(result.ok ? 'opened' : result.name)
        if (result.ok) await result.value.destroy()
      }
      out.staggered = results
    }
    {
      const controller = new AbortController()
      const doc = await T.openPdfDocument(blob, { signal: controller.signal })
      controller.abort() // 문서를 받은 뒤의 중단은 아무 일도 하지 않는다
      await T.sleep(50)
      const canvas = await doc.render(0, { widthPx: 200 }).promise
      out.afterReturn = [canvas.width, canvas.height]
      canvas.width = canvas.height = 0
      await doc.destroy()
    }
    return out
  }, [...TEST_PDF])

  const aborted = (outcome) => outcome.ok === false && outcome.name === 'AbortError' && outcome.isDomException === true
  check('열기 중단: 이미 중단된 signal이면 AbortError (워커를 만들지 않는다)', aborted(got.already) && got.already.workers === 0, JSON.stringify(got.already))
  check('열기 중단: 파일을 읽는 중이면 AbortError (워커를 만들지 않는다)', aborted(got.reading) && got.reading.workers === 0, JSON.stringify(got.reading))
  check(
    '열기 중단: pdf.js가 여는 중이면 AbortError (중단 이유를 따로 줘도)',
    aborted(got.loading) && got.loading.started && got.loading.stateBefore === 'pending' && got.loading.progressAfterAbort === 0,
    `${got.loading.name}, ${round(got.loading.ms)}ms 만에 거절, 중단 뒤 onProgress ${got.loading.progressAfterAbort}번`,
  )
  check('열기 중단: 어느 때에 끊어도 AbortError이거나 정상으로 열린다', got.staggered.every((r) => r === 'AbortError' || r === 'opened'), got.staggered.join(', '))
  check('열기 중단: 문서를 받은 뒤의 중단은 아무 일도 하지 않는다', got.afterReturn.join() === '200,113', got.afterReturn.join('×'))
}

async function checkPageImages(page) {
  const got = await page.evaluate(async () => {
    const { T } = window
    const doc = T.keep.doc
    const updates = []
    let images = null
    images = T.createPageImages({
      onUpdate: (u) => updates.push(u.kind === 'status' ? `status:${u.pageIndex}=${images.status(u.pageIndex)}` : `${u.kind}:${u.pageIndex}`),
    })
    const out = {}
    const widths = [1500.4, 620.7, 620.7, 1111.1, 1111.1, 1111.1] // 페이지마다 "화면에 맞춤" 크기가 다르다
    const target = (pageIndex, userRotation = 0) => ({ pageIndex, userRotation, widthPx: widths[pageIndex] })
    const describe = (base) =>
      base && {
        canvas: [base.canvas.width, base.canvas.height],
        widthPx: base.widthPx,
        heightPx: base.heightPx,
        userRotation: base.userRotation,
        exact: base.exact,
        corners: T.corners(base.canvas, 12),
      }

    // ① 첫 페이지와 다음 페이지
    images.setDocument(doc)
    images.setTargets({ current: target(0), neighbors: [target(1)] })
    out.atStart = [images.status(0), images.status(1), images.status(2), images.getBase(0, 0)]
    await T.waitFor(() => images.status(0) === 'ready' && images.status(1) === 'ready')
    const base0 = images.getBase(0, 0)
    const base1 = images.getBase(1, 0)
    out.first = { updates: updates.splice(0), base0: describe(base0), base1: describe(base1), wrongRotation: images.getBase(0, 90) }

    // ② 다음 쪽으로: 미리 그려 둔 그림을 바로 쓴다
    images.setTargets({ current: target(1), neighbors: [target(2), target(0)] })
    out.turn1 = {
      statusNow: images.status(1),
      sameCanvas: images.getBase(1, 0).canvas === base1.canvas,
      kept0: images.getBase(0, 0)?.canvas === base0.canvas,
    }
    await T.waitFor(() => images.status(2) === 'ready')
    out.turn1.updates = updates.splice(0)
    out.turn1.base2 = describe(images.getBase(2, 0))

    // ③ 한 쪽 더: 0쪽은 목표에서 빠져 비워진다
    images.setTargets({ current: target(2), neighbors: [target(3), target(1)] })
    out.turn2 = { released0: [base0.canvas.width, base0.canvas.height], base0: images.getBase(0, 0), status0: images.status(0) }
    await T.waitFor(() => images.status(3) === 'ready')
    out.turn2.updates = updates.splice(0)

    // ④ detail: 현재 페이지(2쪽)를 3배로 확대한 화면의 한 부분
    const zoomWidth = widths[2] * 3
    const region = { x: 400, y: 300, w: 900, h: 700 }
    const request = { pageIndex: 2, userRotation: 0, widthPx: zoomWidth, region }
    images.requestDetail(request)
    images.requestDetail({ ...request, region: { ...region } }) // 같은 요청
    await T.waitFor(() => images.getDetail() !== null)
    const detail = images.getDetail()
    const startedAfterDetail = images.stats().counts.started
    const full = await doc.render(2, { widthPx: zoomWidth }).promise
    out.detail = {
      size: [detail.canvas.width, detail.canvas.height],
      meta: [detail.pageIndex, detail.userRotation, detail.widthPx === zoomWidth, detail.region],
      diff: T.maxDiff(T.pixels(full, region.x, region.y, region.w, region.h), T.pixels(detail.canvas)),
      updates: updates.splice(0),
      started: startedAfterDetail,
    }
    full.width = full.height = 0

    // ⑤ 회전: 틀린 방향의 그림은 바로 버리고(다음 그림을 기다리지 않는다) 새로 그린다
    const base2 = images.getBase(2, 0)
    images.setTargets({ current: { pageIndex: 2, userRotation: 90, widthPx: 1100.2 }, neighbors: [target(3), target(1)] })
    out.rotate = {
      oldReleased: [base2.canvas.width, base2.canvas.height],
      oldGone: images.getBase(2, 0),
      newNotYet: images.getBase(2, 90),
      status: images.status(2),
      detailGone: images.getDetail(),
      detailReleased: [detail.canvas.width, detail.canvas.height],
    }
    await T.waitFor(() => images.status(2) === 'ready')
    out.rotate.base = describe(images.getBase(2, 90))
    out.rotate.updates = updates.splice(0)

    // ⑥ 쉬는 중(펜이 닿아 있음)에 그림이 없는 페이지로 가면 그 페이지는 바로 그리고, 이웃은 쉬기가 풀린 뒤에 그린다
    images.setHold(true)
    images.setTargets({ current: target(4), neighbors: [target(5), target(3)] })
    const currentReady = await T.waitFor(() => images.status(4) === 'ready', 5000)
    await T.sleep(150)
    out.hold = { currentReady, neighborWhileHeld: images.status(5), base5: images.getBase(5, 0) }
    const released = performance.now()
    images.setHold(false)
    await T.waitFor(() => images.status(5) === 'ready', 5000)
    out.hold.neighborAfterMs = performance.now() - released
    out.hold.quietMs = T.config.RENDER.penQuietMs
    updates.splice(0)

    // ⑦ 한 번 그리기(썸네일): 받은 쪽의 캔버스
    const thumb = await images.renderOnce({ pageIndex: 0, widthPx: 320 })
    out.thumb = { size: [thumb.width, thumb.height], marker: T.px(thumb, 6, 6), bases: images.stats().bases.length }

    // ⑧ 크기가 바뀌면: 새 그림이 올 때까지 옛 그림을 exact: false로 내준다
    const before = images.getBase(4, 0)
    images.setTargets({ current: { pageIndex: 4, userRotation: 0, widthPx: 1400.6 }, neighbors: [target(5), target(3)] })
    const stale = images.getBase(4, 0)
    out.resize = { staleSame: stale.canvas === before.canvas, staleExact: stale.exact, staleWidth: stale.widthPx, status: images.status(4) }
    await T.waitFor(() => images.getBase(4, 0).exact === true)
    out.resize.fresh = describe(images.getBase(4, 0))
    out.resize.oldReleased = [before.canvas.width, before.canvas.height]
    out.resize.updates = updates.splice(0)

    // ⑨ dropAll (GPU가 죽었다 살아났을 때): 모두 버리고 다시 그린다
    const old4 = images.getBase(4, 0).canvas
    const dropping = images.dropAll()
    out.drop = { released: [old4.width, old4.height], goneNow: images.getBase(4, 0), statusNow: images.status(4) }
    await dropping
    await T.waitFor(() => [4, 5, 3].every((p) => images.status(p) === 'ready'))
    out.drop.fresh = images.getBase(4, 0).canvas !== old4
    out.drop.base = describe(images.getBase(4, 0))
    out.drop.updates = updates.splice(0)
    out.stats = images.stats()

    // ⑩ 끝내기
    const last = images.getBase(4, 0).canvas
    images.destroy()
    images.setTargets({ current: target(0) })
    await T.sleep(100)
    out.destroyed = {
      released: [last.width, last.height],
      thumbKept: [thumb.width, thumb.height],
      base: images.getBase(4, 0),
      status: images.status(4),
      updates: updates.splice(0),
      once: await T.outcome(images.renderOnce({ pageIndex: 0, widthPx: 320 })),
    }
    thumb.width = thumb.height = 0
    return out
  })

  const bg = (index) => background(PAGES[index])
  const sameList = (a, b) => JSON.stringify(a) === JSON.stringify(b)
  check("pageImages: 목표를 주면 바로 'rendering', 그림은 아직 null", sameList(got.atStart, ['rendering', 'rendering', 'idle', null]), JSON.stringify(got.atStart))
  check(
    'pageImages: 알림 순서 — status(rendering) → base → status(ready), 현재 페이지가 먼저',
    sameList(got.first.updates, ['status:0=rendering', 'status:1=rendering', 'base:0', 'status:0=ready', 'base:1', 'status:1=ready']),
    got.first.updates.join(', '),
  )
  const b0 = got.first.base0
  const b1 = got.first.base1
  check(
    'pageImages.getBase: 캔버스는 올림, widthPx·heightPx는 정확한 크기(소수)',
    sameList(b0.canvas, [1501, 844]) && b0.widthPx === 1500.4 && Math.abs(b0.heightPx - (1500.4 * 540) / 960) < 1e-9 && b0.exact === true &&
      sameList(b1.canvas, [621, 1104]) && Math.abs(b1.heightPx - (620.7 * 960) / 540) < 1e-9,
    `0쪽 ${b0.canvas.join('×')} (${b0.widthPx} × ${b0.heightPx}), 1쪽 ${b1.canvas.join('×')} (${b1.widthPx} × ${b1.heightPx})`,
  )
  check('pageImages.getBase: 그림이 맞다 (표식 왼쪽 위), 다른 회전을 물으면 null', near(b0.corners.tl, RED) && near(b0.corners.br, bg(0)) && near(b1.corners.tl, RED) && got.first.wrongRotation === null)
  check(
    '페이지 넘김: 미리 그려 둔 그림을 바로 내준다 (같은 캔버스, 바로 ready)',
    got.turn1.statusNow === 'ready' && got.turn1.sameCanvas && got.turn1.kept0 && sameList(got.turn1.updates, ['status:2=rendering', 'base:2', 'status:2=ready']),
    `${got.turn1.statusNow}, 알림 ${got.turn1.updates.join(', ')}`,
  )
  check('페이지 넘김: /Rotate 90 페이지 (표식 오른쪽 위)', sameList(got.turn1.base2.canvas, [621, 1104]) && near(got.turn1.base2.corners.tr, RED) && near(got.turn1.base2.corners.tl, bg(2)), JSON.stringify(got.turn1.base2.canvas))
  check(
    '페이지 넘김: 목표에서 빠진 페이지의 캔버스는 바로 0×0',
    sameList(got.turn2.released0, [0, 0]) && got.turn2.base0 === null && got.turn2.status0 === 'idle' &&
      sameList(got.turn2.updates, ['status:0=idle', 'status:3=rendering', 'base:3', 'status:3=ready']),
    `${got.turn2.released0.join('×')}, 알림 ${got.turn2.updates.join(', ')}`,
  )
  check(
    'detail: 같은 요청은 한 번만 그리고, 그림은 전체에서 잘라낸 것과 같다',
    sameList(got.detail.size, [900, 700]) && sameList(got.detail.meta, [2, 0, true, { x: 400, y: 300, w: 900, h: 700 }]) && got.detail.diff.max <= 2 &&
      sameList(got.detail.updates, ['detail:2']) && got.detail.started === 5,
    `크기 ${got.detail.size.join('×')}, 차이 ${got.detail.diff.max}, 지금까지 시작한 그리기 ${got.detail.started}번(base 4 + detail 1)`,
  )
  check(
    '회전: 틀린 방향의 그림과 detail은 바로 버린다',
    sameList(got.rotate.oldReleased, [0, 0]) && got.rotate.oldGone === null && got.rotate.newNotYet === null && got.rotate.status === 'rendering' &&
      got.rotate.detailGone === null && sameList(got.rotate.detailReleased, [0, 0]),
    JSON.stringify({ old: got.rotate.oldReleased, status: got.rotate.status }),
  )
  check(
    '회전: 새 방향으로 그린다 (/Rotate 90 + 90 = 180: 표식 오른쪽 아래)',
    sameList(got.rotate.base.canvas, [1101, 619]) && got.rotate.base.userRotation === 90 && near(got.rotate.base.corners.br, RED) && near(got.rotate.base.corners.tr, bg(2)) &&
      sameList(got.rotate.updates, ['status:2=rendering', 'base:2', 'status:2=ready']),
    `${got.rotate.base.canvas.join('×')}, 알림 ${got.rotate.updates.join(', ')}`,
  )
  check(
    '쉬는 중: 그림 없는 현재 페이지는 바로 그리고, 이웃은 쉬기가 풀리고 penQuietMs 뒤에 그린다',
    got.hold.currentReady && got.hold.neighborWhileHeld === 'rendering' && got.hold.base5 === null && got.hold.neighborAfterMs >= got.hold.quietMs - 20,
    `쉬는 동안 이웃 ${got.hold.neighborWhileHeld}, 풀고 ${round(got.hold.neighborAfterMs)}ms 뒤 준비됨`,
  )
  check('한 번 그리기: 가로 320px 캔버스를 돌려준다', sameList(got.thumb.size, [320, 180]) && near(got.thumb.marker, RED) && got.thumb.bases === 3, `${got.thumb.size.join('×')}`)
  check(
    '크기 바뀜: 새 그림이 올 때까지 옛 그림을 exact: false로 내주고, 오면 옛 캔버스를 비운다',
    got.resize.staleSame && got.resize.staleExact === false && got.resize.staleWidth === 1111.1 && got.resize.status === 'ready' &&
      sameList(got.resize.fresh.canvas, [1401, 1051]) && got.resize.fresh.exact === true && sameList(got.resize.oldReleased, [0, 0]) && sameList(got.resize.updates, ['base:4']),
    `새 그림 ${got.resize.fresh.canvas.join('×')}, 옛 캔버스 ${got.resize.oldReleased.join('×')}, 알림 ${got.resize.updates.join(', ')}`,
  )
  check(
    'dropAll: 가진 그림을 모두 비우고 처음부터 다시 그린다',
    sameList(got.drop.released, [0, 0]) && got.drop.goneNow === null && got.drop.statusNow === 'rendering' && got.drop.fresh &&
      sameList(got.drop.base.canvas, [1401, 1051]) && near(got.drop.base.corners.tl, RED) && near(got.drop.base.corners.br, bg(4)),
    `알림 ${got.drop.updates.join(', ')}`,
  )
  check(
    'dropAll 알림: 현재 페이지부터 다시 준비된다',
    sameList(got.drop.updates.filter((u) => u.startsWith('base')), ['base:4', 'base:5', 'base:3']) && got.drop.updates.filter((u) => u.endsWith('=rendering')).length === 3,
    got.drop.updates.join(', '),
  )
  check('pageImages: 실패·취소 없이 끝났다', got.stats.counts.failed === 0 && got.stats.jobs.length === 0, JSON.stringify(got.stats.counts))
  check(
    'pageImages.destroy(): 가진 캔버스를 비우고, 그 뒤로는 알림도 그림도 없다 (한 번 그리기로 준 캔버스는 그대로)',
    sameList(got.destroyed.released, [0, 0]) && sameList(got.destroyed.thumbKept, [320, 180]) && got.destroyed.base === null && got.destroyed.status === 'idle' &&
      got.destroyed.updates.length === 0 && got.destroyed.once.cancelled === true,
    JSON.stringify(got.destroyed.updates),
  )
}

// ── 열지 못하는 파일 ───────────────────────────────────────────────────────
async function runOpenErrors(browser) {
  const context = await newContext(browser)
  try {
    const { page, messages } = await openHarness(context, 'errors')
    const got = await page.evaluate(async () => {
      const { T } = window
      const tiny = [{ width: 200, height: 100, stream: '1 0 0 rg 0 0 200 100 re f' }]
      const valid = T.buildPdf(tiny)
      const open = (blob) => T.outcome(T.openPdfDocument(blob))
      const out = {
        text: await open(new Blob(['이것은 PDF가 아니라 그냥 글입니다. '.repeat(40)], { type: 'text/plain' })),
        empty: await open(new Blob([])),
        cut: await open(new Blob([valid.slice(0, 20)])),
        locked: await open(new Blob([T.buildPdf(tiny, { locked: true })])),
        unreadable: await open({ arrayBuffer: () => Promise.reject(new DOMException('파일이 바뀌었습니다', 'NotReadableError')) }),
        notBlob: await open('문자열'),
        nothing: await T.outcome(T.openPdfDocument()),
      }
      // 견줌: 같은 방법으로 만든 멀쩡한 PDF는 열린다
      const ok = await open(new Blob([valid]))
      out.validOpens = ok.ok && ok.value.pageCount === 1
      if (ok.ok) await ok.value.destroy()
      return out
    })
    const friendly = (outcome, message, code) => outcome.ok === false && outcome.name === 'Error' && outcome.message === message && outcome.code === code
    check('견줌: 같은 방법으로 만든 멀쩡한 PDF는 열린다', got.validOpens === true)
    check('PDF가 아닌 파일 → "PDF 파일이 아니거나 파일이 손상됐어요."', friendly(got.text, 'PDF 파일이 아니거나 파일이 손상됐어요.', 'invalid') && got.text.causeName === 'InvalidPDFException', JSON.stringify(got.text))
    check('빈 파일 → 같은 안내', friendly(got.empty, 'PDF 파일이 아니거나 파일이 손상됐어요.', 'invalid'), JSON.stringify(got.empty))
    check('앞부분만 남은 PDF → 같은 안내', friendly(got.cut, 'PDF 파일이 아니거나 파일이 손상됐어요.', 'invalid'), JSON.stringify(got.cut))
    check('암호가 걸린 PDF → "암호가 걸린 PDF는 열 수 없어요."', friendly(got.locked, '암호가 걸린 PDF는 열 수 없어요.', 'password') && got.locked.causeName === 'PasswordException', JSON.stringify(got.locked))
    check('읽을 수 없는 파일 → "파일을 읽지 못했어요. 파일을 다시 골라 주세요."', friendly(got.unreadable, '파일을 읽지 못했어요. 파일을 다시 골라 주세요.', 'read') && got.unreadable.causeName === 'NotReadableError', JSON.stringify(got.unreadable))
    check('File·Blob이 아닌 것을 넘기면 TypeError', got.notBlob.name === 'TypeError' && got.nothing.name === 'TypeError', `${got.notBlob.name} / ${got.nothing.name}`)
    const workers = await waitForWorkers(page, 0)
    check('열지 못한 파일들: 남은 워커 0개', workers === 0, `워커 ${workers}개`)
    const pageErrors = messages.filter((m) => m.includes('PAGEERROR'))
    check('열지 못한 파일들: 처리 안 된 오류 없음', pageErrors.length === 0, pageErrors.join(' | '))
    if (messages.length) note(`열지 못하는 파일을 열 때 pdf.js가 콘솔에 남긴 말 ${messages.length}줄 (예: ${messages[0].slice(0, 120)})`)
  } finally {
    await context.close()
  }
}

// ── 8. 실제 수업 자료 (BOARD_TEST_PDF) ─────────────────────────────────────
async function runRealDeck(browser) {
  if (!existsSync(REAL_PDF)) {
    check('BOARD_TEST_PDF 파일이 있다', false, REAL_PDF)
    return
  }
  const context = await newContext(browser, { viewport: { width: 1280, height: 800 } })
  try {
    const { page, messages } = await openHarness(context, 'deck')
    await page.setInputFiles('#file', REAL_PDF)
    const got = await page.evaluate(async () => {
      const { T } = window
      const file = T.file()
      const out = { bytes: file.size }
      const ms = (n) => Math.round(n)
      const timed = async (fn) => {
        const run = await T.withFrameGaps(fn)
        const size = [run.value.width, run.value.height]
        run.value.width = run.value.height = 0
        return { ms: ms(run.ms), maxGap: ms(run.maxGap), size }
      }
      let start = performance.now()
      const doc = await T.openPdfDocument(file)
      out.openMs = ms(performance.now() - start)
      out.pageCount = doc.pageCount
      out.sizes = []
      for (let i = 0; i < doc.pageCount; i += 1) {
        const size = await doc.pageSize(i)
        out.sizes.push(`${size.width}×${size.height}`)
      }
      const pages = Math.min(3, doc.pageCount)
      const widthPx = 2000
      out.pages = []
      for (let i = 0; i < pages; i += 1) {
        const size = await doc.pageSize(i)
        const cold = await timed(() => doc.render(i, { widthPx }).promise)
        const warm = []
        for (let k = 0; k < 3; k += 1) warm.push(await timed(() => doc.render(i, { widthPx }).promise))
        // 3배 확대(페이지 전체로는 가로 6000px)에서 화면 크기 2000×1200만큼의 한가운데
        const zoomWidth = widthPx * 3
        const zoomHeight = Math.ceil((size.height * zoomWidth) / size.width)
        const h = Math.min(1200, zoomHeight)
        const region = { x: (zoomWidth - 2000) / 2, y: Math.floor((zoomHeight - h) / 2), w: 2000, h }
        const zoomWarm = []
        for (let k = 0; k < 3; k += 1) zoomWarm.push(await timed(() => doc.render(i, { widthPx: zoomWidth, region }).promise))
        doc.cleanup(i) // 해석해 둔 그림을 내린다 = 미리 그려 두기만 한 이웃 페이지의 상태
        const zoomCold = await timed(() => doc.render(i, { widthPx: zoomWidth, region }).promise)
        doc.cleanup(i)
        out.pages.push({ cold, warm, zoomWarm, zoomCold })
      }

      // 처음 그리는 도중에 0.4초 멈춤: 그동안 pdf.js가 한 조각도 그리지 않는가
      if (doc.pageCount > 3) {
        const c0 = T.chunks
        const handle = doc.render(3, { widthPx })
        await T.sleep(60)
        handle.setPaused(true)
        for (let i = 0; i < 3; i += 1) await T.frame()
        const atPause = T.chunks - c0
        const gaps = await T.withFrameGaps(async () => {
          await T.sleep(400)
          return { width: 0, height: 0 }
        })
        const afterWait = T.chunks - c0
        handle.setPaused(false)
        const canvas = await handle.promise
        const reference = await doc.render(3, { widthPx }).promise
        out.pause = { atPause, afterWait, total: T.chunks - c0, maxGapWhilePaused: ms(gaps.maxGap), diff: T.maxDiff(T.pixels(reference), T.pixels(canvas)).max }
        canvas.width = canvas.height = 0
        reference.width = reference.height = 0
        doc.cleanup(3)
      }

      // pageImages로 실제 순서대로: 1쪽을 열고, 2쪽을 미리 그리고, 넘기고, 확대한다
      await doc.cleanupAll()
      const images = T.createPageImages()
      images.setDocument(doc)
      const target = (pageIndex) => ({ pageIndex, userRotation: 0, widthPx })
      start = performance.now()
      images.setTargets({ current: target(0), neighbors: doc.pageCount > 1 ? [target(1)] : [] })
      await T.waitFor(() => images.status(0) === 'ready', 60000)
      const firstMs = ms(performance.now() - start)
      await T.waitFor(() => doc.pageCount < 2 || images.status(1) === 'ready', 60000)
      const neighborMs = ms(performance.now() - start)
      out.flow = { firstMs, neighborMs }
      if (doc.pageCount > 2) {
        start = performance.now()
        images.setTargets({ current: target(1), neighbors: [target(2), target(0)] })
        out.flow.turnStatus = images.status(1)
        out.flow.turnMs = ms(performance.now() - start)
        await T.waitFor(() => images.status(2) === 'ready', 60000)
        const size = await doc.pageSize(1)
        const zoomWidth = widthPx * 3
        const zoomHeight = Math.ceil((size.height * zoomWidth) / size.width)
        const h = Math.min(1200, zoomHeight)
        const detailMs = async (x) => {
          const t0 = performance.now()
          images.requestDetail({ pageIndex: 1, userRotation: 0, widthPx: zoomWidth, region: { x, y: Math.floor((zoomHeight - h) / 2), w: 2000, h } })
          await T.waitFor(() => images.getDetail()?.region.x === x, 60000)
          return ms(performance.now() - t0)
        }
        out.flow.firstDetailMs = await detailMs(2000) // 미리 그려 둔 페이지의 첫 확대: 해석부터 다시
        out.flow.nextDetailMs = await detailMs(1000) // 그다음 확대
        out.flow.counts = images.stats().counts
      }
      images.destroy()
      await doc.destroy()
      return out
    })

    check('실제 자료: 열렸다', got.pageCount >= 1, `${got.pageCount}쪽`)
    const sameSize = new Set(got.sizes).size === 1
    note(`실제 자료: ${(got.bytes / 1e6).toFixed(2)}MB, ${got.pageCount}쪽, 쪽 크기 ${sameSize ? `모두 ${got.sizes[0]}pt` : got.sizes.join(', ')}, 열기 ${got.openMs}ms`)
    got.pages.forEach((p, i) => {
      const list = (items) => items.map((item) => item.ms).join('/')
      const gap = (items) => Math.max(...items.map((item) => item.maxGap))
      note(
        `  ${i + 1}쪽 가로 2000px(${p.cold.size.join('×')}): 처음 ${p.cold.ms}ms(프레임 간격 최대 ${p.cold.maxGap}ms), 다시 ${list(p.warm)}ms(최대 ${gap(p.warm)}ms) · ` +
          `3배 확대 영역 ${p.zoomWarm[0].size.join('×')}: ${list(p.zoomWarm)}ms(최대 ${gap(p.zoomWarm)}ms), 내린 뒤 ${p.zoomCold.ms}ms`,
      )
    })
    check(
      '실제 자료: 캔버스 크기',
      got.pages.every((p) => p.cold.size[0] === 2000 && p.zoomWarm[0].size[0] === 2000),
      got.pages.map((p) => p.cold.size.join('×')).join(', '),
    )
    if (got.pause) {
      check(
        '실제 자료: 처음 그리는 도중 0.4초 멈춤 — 그동안 0조각, 이어 그린 그림은 같다',
        got.pause.afterWait === got.pause.atPause && got.pause.diff === 0,
        `멈출 때 ${got.pause.atPause}조각 → ${got.pause.afterWait}조각 → 끝 ${got.pause.total}조각, 멈춘 동안 프레임 간격 최대 ${got.pause.maxGapWhilePaused}ms, 차이 ${got.pause.diff}`,
      )
    }
    if (got.flow) {
      note(
        `  pageImages: 1쪽 준비 ${got.flow.firstMs}ms, 2쪽까지 ${got.flow.neighborMs}ms` +
          (got.flow.turnStatus ? `, 2쪽으로 넘김 ${got.flow.turnMs}ms(${got.flow.turnStatus}), 넘긴 페이지의 첫 확대 ${got.flow.firstDetailMs}ms, 다음 확대 ${got.flow.nextDetailMs}ms` : ''),
      )
      if (got.flow.turnStatus) check('실제 자료: 미리 그려 둔 다음 쪽은 넘기는 즉시 ready', got.flow.turnStatus === 'ready' && got.flow.turnMs < 50, `${got.flow.turnMs}ms`)
    }
    const workers = await waitForWorkers(page, 0)
    check('실제 자료: 닫은 뒤 남은 워커 0개', workers === 0, `워커 ${workers}개`)
    check('실제 자료: 콘솔 오류·경고 없음', messages.length === 0, messages.slice(0, 3).join(' | '))
  } finally {
    await context.close()
  }
}

// ── 실행 ───────────────────────────────────────────────────────────────────
let browser = null
try {
  browser = await launch()
  note(`크롬 ${browser.version()}, 개발 서버 ${BASE_URL}`)
  await runSupport(browser)
  await runMain(browser)
  await runOpenErrors(browser)
  if (REAL_PDF) await runRealDeck(browser)
  else note('BOARD_TEST_PDF가 없어 실제 자료 시험은 건너뜀')
} catch (error) {
  check('시험이 끝까지 돈다', false, error?.stack || String(error))
} finally {
  await browser?.close()
}
report('PDF 모듈 (pdfSupport · pdfDoc · pageImages) — 실제 크롬')
console.log('\n잰 숫자')
for (const line of numbers) console.log(`  ${line}`)
