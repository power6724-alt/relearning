// 그리기 모듈(src/board/render/)을 실제 크롬에서 시험한다. 시험 화면은 tests/harness/render.html.
//
//   node tests/e2e/render.mjs            (개발 서버 http://localhost:5180 이 켜져 있어야 한다)
//
// 픽셀을 견주는 시험이라 크롬을 진짜 배율(--force-device-scale-factor=1.5, 2)로 띄운다. 기기 흉내(deviceScaleFactor)는 쓰지 않는다.
// "기준 그림"은 시험 화면이 캐시 없이 같은 장면을 바로 그린 것이고, 화면 캡처 두 장(렌더러 / 기준 그림)을 견준다.
import { BASE_URL, createChecker, decodePng, forceDark, launch, makeTestPdf, sleep, watchConsole } from './lib.mjs'

const HARNESS = `${BASE_URL}/tests/harness/render.html`
const { check, report } = createChecker()
const notes = []
const note = (text) => notes.push(text)

// 0: 연노랑 16:9, 1: 연하늘 16:9, 2: 연분홍 4:3, 3: 흰색 16:9 (다크 모드에서 종이색 확인용)
const PAGES = [
  { width: 960, height: 540, color: [1, 1, 0.8] },
  { width: 960, height: 540, color: [0.8, 1, 1] },
  { width: 800, height: 600, color: [1, 0.8, 1] },
  { width: 960, height: 540, color: [1, 1, 1] },
]
const PDF_BASE64 = makeTestPdf(PAGES).toString('base64')
const hex = (rgb) => `#${rgb.map((n) => n.toString(16).padStart(2, '0')).join('')}`
const near = (a, b, tol) => a.every((v, i) => Math.abs(v - b[i]) <= tol)
const rgbOf = (css) => [1, 3, 5].map((i) => parseInt(css.slice(i, i + 2), 16))
const blend = (bg, fg, alpha) => bg.map((v, i) => Math.round(v + (fg[i] - v) * alpha))

async function shot(page) {
  return decodePng(await page.screenshot({ type: 'png' }))
}
const pixel = (image, x, y) => {
  const o = (Math.round(y) * image.width + Math.round(x)) * 4
  return [image.data[o], image.data[o + 1], image.data[o + 2]]
}
/** 두 캡처의 rect(기기 px) 안을 견준다 */
function diff(a, b, rect) {
  const x0 = Math.max(0, Math.floor(rect.x))
  const y0 = Math.max(0, Math.floor(rect.y))
  const x1 = Math.min(a.width, b.width, Math.ceil(rect.x + rect.w))
  const y1 = Math.min(a.height, b.height, Math.ceil(rect.y + rect.h))
  let sum = 0
  let max = 0
  let over16 = 0
  let over48 = 0
  let worst = null
  for (let y = y0; y < y1; y += 1) {
    let o = (y * a.width + x0) * 4
    let p = (y * b.width + x0) * 4
    for (let x = x0; x < x1; x += 1, o += 4, p += 4) {
      const d0 = Math.abs(a.data[o] - b.data[p])
      const d1 = Math.abs(a.data[o + 1] - b.data[p + 1])
      const d2 = Math.abs(a.data[o + 2] - b.data[p + 2])
      const d = Math.max(d0, d1, d2)
      sum += d0 + d1 + d2
      if (d > max) {
        max = d
        worst = `(${x}, ${y}) ${hex([a.data[o], a.data[o + 1], a.data[o + 2]])} / ${hex([b.data[p], b.data[p + 1], b.data[p + 2]])}`
      }
      if (d > 16) over16 += 1
      if (d > 48) over48 += 1
    }
  }
  const pixels = Math.max(1, (x1 - x0) * (y1 - y0))
  return { mean: sum / (pixels * 3), max, over16, over48, pixels, worst }
}
const describe = (d) =>
  `평균 ${d.mean.toFixed(3)}, 최대 ${d.max}${d.max > 16 ? ` @ ${d.worst}` : ''}, 16 넘는 픽셀 ${d.over16}, 48 넘는 픽셀 ${d.over48} / ${d.pixels}`

async function open(browser, label, { query = '', dark = false } = {}) {
  const context = await browser.newContext({ viewport: null, colorScheme: 'light', locale: 'ko-KR' })
  await context.routeWebSocket(/.*/, () => {}) // 개발 서버의 자동 새로고침이 시험 중에 끼어들지 않게
  const page = await context.newPage()
  const messages = watchConsole(page, label)
  if (dark) await forceDark(context, page)
  await page.goto(`${HARNESS}${query}`)
  await page.waitForFunction(() => window.__t?.ready === true && window.__t.r.stage.w > 0)
  return { context, page, messages }
}
const stats = (page) => page.evaluate(() => window.__t.stats())
const settle = (page) => page.evaluate(() => window.__t.whenSettled())
/** main 캔버스가 화면에서 차지하는 사각형 (기기 px) */
async function stageRect(page) {
  const s = await stats(page)
  const [w, h] = s.surfaces.main.split('×').map(Number)
  return { x: 0, y: 0, w, h }
}

/**
 * 렌더러의 화면과 기준 그림을 화면 캡처로 견준다.
 * 필기는 "캐시에 그렸다 붙인 것"과 "바로 그린 것"이라, GPU가 선 가장자리의 흐린 픽셀을 조금 다르게 칠할 때가 있다
 * (떨어져 있는 픽셀 몇 개, 차이 30~90). 그래서 기준은: 평균 차이 1 미만 + 48 넘게 다른 픽셀이 10만 개에 1개 이하.
 * maxAllowed를 주면(페이지 그림처럼 똑같아야 하는 것) 가장 큰 차이도 그 이하여야 한다.
 */
async function compare(page, name, { rect = null, maxAllowed = 255, meanAllowed = 1 } = {}) {
  await page.evaluate(() => window.__t.drawReference())
  const actual = await shot(page)
  await page.evaluate(() => window.__t.showReference(true))
  const expected = await shot(page)
  await page.evaluate(() => window.__t.showReference(false))
  const d = diff(actual, expected, rect ?? (await stageRect(page)))
  check(name, d.mean < meanAllowed && d.max <= maxAllowed && d.over48 <= Math.ceil(d.pixels * 1e-5), describe(d))
  return { d, actual }
}

/**
 * 지금 화면 = 같은 선 목록을 처음부터 깨끗하게 다시 그린 화면.
 * 대부분 픽셀 하나까지 같다(최대 차이 0). 다만 GPU가 작은 도형의 가장자리를 "먼저 그렸던 모양"으로 다시 쓸 때가 있어
 * 떨어진 픽셀 몇 개가 다를 수 있다. 그래서 기준은 평균 0.1 미만 + 48 넘게 다른 픽셀이 10만 개에 1개 이하.
 */
async function compareWithCleanRebuild(page, name, before) {
  await page.evaluate(() => window.__t.resetInk())
  await settle(page)
  const d = diff(before, await shot(page), await stageRect(page))
  check(name, d.mean < 0.1 && d.over48 <= Math.ceil(d.pixels * 1e-5), describe(d))
  return d
}

/** 페이지 그림이 화면에서 보이는 부분 (기기 px, 가장자리 2px 안쪽) */
async function pageRect(page) {
  return page.evaluate(() => {
    const t = window.__t
    const s = t.r.stats()
    const { image } = t.setPageLayout
    const S = s.view.s * s.dpr
    const [W, H] = s.surfaces.main.split('×').map(Number)
    const x0 = Math.max(0, s.view.tx * s.dpr + image.x * S) + 2
    const y0 = Math.max(0, s.view.ty * s.dpr + image.y * S) + 2
    const x1 = Math.min(W, s.view.tx * s.dpr + (image.x + image.w) * S) - 2
    const y1 = Math.min(H, s.view.ty * s.dpr + (image.y + image.h) * S) - 2
    return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }
  })
}
const setPage = (page, options) =>
  page.evaluate((o) => {
    window.__t.setPageLayout = window.__t.setPage(o)
  }, options)

const quantile = (list, q) => {
  if (!list.length) return 0
  const sorted = [...list].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]
}

// ── 1 ~ 3, 7, 11: 화이트보드 ───────────────────────────────────────────────
async function whiteboardTests(browser, dsf) {
  const tag = `배율 ${dsf}`
  const { context, page, messages } = await open(browser, `whiteboard@${dsf}`)
  try {
    const first = await stats(page)
    check(`${tag}: 캔버스가 화면의 기기 픽셀과 같다`, first.dpr === dsf && first.surfaces.main === `${1280 * dsf}×${800 * dsf}`, `dpr ${first.dpr}, main ${first.surfaces.main}`)

    // resetInk()를 부르기 전에 선이 더해져도 보인다
    await page.evaluate(() => window.__t.addSpec({ kind: 'p', color: '#0A99FF', width: 12, points: [[900, 540], [1020, 540]] }))
    await settle(page)
    const early = pixel(await shot(page), (960 * first.view.s + first.view.tx) * dsf, (540 * first.view.s + first.view.ty) * dsf)
    check(`${tag}: resetInk 없이 더한 선도 보인다`, hex(early) === '#0a99ff', hex(early))

    // 1. 선 300개: 멈춘 화면 = 기준 그림 (맞춤, 3배, 15배, 이동 뒤)
    await page.evaluate(() => {
      window.__t.seed(300, 11)
      window.__t.fit()
    })
    check(`${tag} 1: 선 300개 뒤 선명해진다`, await settle(page))
    await compare(page, `${tag} 1: 화면에 맞춤 = 기준 그림`)
    await page.evaluate(() => window.__t.zoomTo(3))
    await settle(page)
    const at3 = await stats(page)
    await compare(page, `${tag} 1: 3배 = 기준 그림`)
    check(`${tag} 1: 3배에서 inkDetail이 있고 1:1로 붙였다`, at3.surfaces.inkDetail !== null && at3.exactBlits > first.exactBlits && !at3.needsSettle, `inkDetail ${at3.surfaces.inkDetail}, 정확히 붙인 횟수 ${at3.exactBlits}`)
    const overlay = await page.evaluate(() => window.__t.overlay())
    // 브라우저는 style 글자열을 돌려줄 때 숫자를 여섯 자리로 줄인다 (적용되는 값은 그대로다)
    const numbers = (overlay.transform.match(/-?[\d.]+/g) ?? []).map(Number)
    check(`${tag} 1: overlay에 보기를 넣었다`, /^translate\(.+px, .+px\) scale\(.+\)$/.test(overlay.transform) && Math.abs(numbers[0] - at3.view.tx) < 0.01 && Math.abs(numbers[1] - at3.view.ty) < 0.01 && numbers[2] === at3.view.s && Math.abs(Number(overlay.inv) - 1 / at3.view.s) < 1e-12, `${overlay.transform} / --inv ${overlay.inv}`)
    await page.evaluate(() => {
      window.__t.zoomTo(15)
      window.__t.centerOn(700, 420)
    })
    await settle(page)
    await compare(page, `${tag} 1: 15배 = 기준 그림`)
    await page.evaluate(() => window.__t.pan(-137.3, 61.7))
    await settle(page)
    await compare(page, `${tag} 1: 15배에서 이동한 뒤 = 기준 그림`)
    const snapCount = await page.evaluate(() => window.__t.snapped.length)
    const afterPan = await stats(page)
    check(`${tag} 1: 보기를 기기 픽셀에 맞추고, 엔진이 그 보기를 돌려줘도 다시 시작하지 않는다`, snapCount > 0 && afterPan.snaps === snapCount && !afterPan.needsSettle, `맞춘 횟수 ${snapCount}`)

    // 2. 형광펜끼리, 형광펜과 펜이 겹칠 때
    await page.evaluate(() => {
      const t = window.__t
      t.seed(0)
      t.addSpec({ kind: 'h', color: '#FF971E', width: 20, points: [[100, 530], [1800, 530]] })
      t.addSpec({ kind: 'h', color: '#0A99FF', width: 20, points: [[960, 200], [960, 900]] })
      t.addSpec({ kind: 'h', color: '#FCD718', width: 16, points: [[700, 200], [700, 900]] })
      t.addSpec({ kind: 'p', color: '#2E3542', width: 6, points: [[300, 400], [1500, 700]] })
      t.addSpec({ kind: 'p', color: '#FF508B', width: 8, points: [[200, 700], [1700, 350]] })
      t.fit()
    })
    await settle(page)
    await compare(page, `${tag} 2: 형광펜 겹침, 맞춤 = 기준 그림`)
    await page.evaluate(() => {
      window.__t.zoomTo(2.5)
      window.__t.centerOn(960, 530)
    })
    await settle(page)
    await compare(page, `${tag} 2: 형광펜 겹침, 2.5배 = 기준 그림`)
    // 제스처 중: 화면을 옮겨 왼쪽은 inkBase만, 오른쪽은 inkDetail이 덮게 한다
    const before = await stats(page)
    const moved = await page.evaluate(async () => {
      const t = window.__t
      t.r.setHold({ gesture: true })
      const view = t.pan(576, 0)
      await t.frames(4)
      return { view, s: t.r.stats() }
    })
    const single = blend(rgbOf('#F9FAFB'), rgbOf('#FF971E'), 0.5)
    const double = blend(single, rgbOf('#FF971E'), 0.5)
    const during = await shot(page)
    const yDev = (526 * moved.view.s + moved.view.ty) * dsf
    const left = pixel(during, 0.08 * 1280 * dsf, yDev)
    const right = pixel(during, 0.8 * 1280 * dsf, yDev)
    check(`${tag} 2: 제스처 중에도 형광펜이 한 번만 칠해진다 (inkBase 쪽 / inkDetail 쪽)`, near(left, single, 3) && near(right, single, 3), `${hex(left)} / ${hex(right)}, 한 번 ${hex(single)}, 두 번이면 ${hex(double)}`)
    check(`${tag} 2: 제스처 중에는 선명하게 다시 그리기를 시작하지 않는다`, moved.s.needsSettle && moved.s.rebuildStarts === before.rebuildStarts && moved.s.inkFills === before.inkFills, `needsSettle ${moved.s.needsSettle}`)
    await page.evaluate(() => window.__t.r.setHold({ gesture: false }))
    await settle(page)
    await compare(page, `${tag} 2: 손을 뗀 뒤 = 기준 그림`)

    // 3. 하나씩 더하고 지운 결과 = 같은 목록을 깨끗하게 다시 그린 결과
    await page.evaluate(() => {
      window.__t.seed(60, 5)
      window.__t.fit()
      window.__t.zoomTo(1.6)
    })
    await settle(page)
    const s3a = await stats(page)
    await page.evaluate(async () => {
      const t = window.__t
      for (let i = 0; i < 20; i += 1) {
        t.addRandom(100 + i)
        if (i % 3 === 0) await t.frames(1)
      }
      const back = t.removeAt(3) // 나중에 같은 ID로 다시 넣는다 (목록 사이에 끼어든다)
      for (const index of [10, 30, 0]) t.removeAt(index)
      t.removeAt(t.strokeCount() - 1)
      await t.frames(1)
      t.removeAt(20)
      t.restore(back)
      await t.frames(3)
    })
    const s3b = await stats(page)
    const count = await page.evaluate(() => window.__t.strokeCount())
    const incremental = await compare(page, `${tag} 3: 하나씩 더하고 지운 화면 = 기준 그림`)
    check(`${tag} 3: 통째로 다시 그리지 않고 고쳤다 (선 ${count}개)`, count === 75 && s3b.rebuildStarts === s3a.rebuildStarts && s3b.dirtyRepaints > s3a.dirtyRepaints, `부분 다시 그리기 ${s3b.dirtyRepaints - s3a.dirtyRepaints}번, 선 칠하기 ${s3b.inkFills - s3a.inkFills}번`)
    await page.evaluate(() => window.__t.resetInk())
    await settle(page)
    await compareWithCleanRebuild(page, `${tag} 3: 깨끗하게 다시 그린 화면과 똑같다`, incremental.actual)

    // 7. 화면 크기 바꾸기: 빈 화면이 한 번도 보이지 않는다
    await page.evaluate(() => {
      window.__t.fit()
    })
    await settle(page)
    const resized = await page.evaluate(async () => {
      const t = window.__t
      t.resizeLog.length = 0
      t.setStageSize(1000, 700)
      await t.frames(2) // 크기 콜백은 다음 프레임의 rAF 뒤에 온다
      return { log: t.resizeLog.slice(), main: t.r.stats().surfaces.main }
    })
    const right7 = await shot(page)
    const board = rgbOf('#F9FAFB')
    const last = resized.log[resized.log.length - 1]
    const painted = (rgb) => near(rgb, board, 40) // 판 바닥이나 점무늬·필기 가장자리. 지워진 캔버스는 검정이다
    check(`${tag} 7: 크기를 바꾼 그 콜백 안에서 다시 칠했다`, Boolean(last) && last.w === 1000 * dsf && last.h === 700 * dsf && painted(last.center) && near(last.corner, rgbOf('#E9EFF0'), 3), last ? `${last.w}×${last.h}, 가운데 ${hex(last.center)}, 귀퉁이 ${hex(last.corner)}` : '기록 없음')
    check(`${tag} 7: 바로 찍은 화면도 비어 있지 않다`, painted(pixel(right7, 500 * dsf, 350 * dsf)) && near(pixel(right7, 3, 3), rgbOf('#E9EFF0'), 3), `가운데 ${hex(pixel(right7, 500 * dsf, 350 * dsf))}`)
    await settle(page)
    await compare(page, `${tag} 7: 크기를 바꾸고 멈춘 뒤 = 기준 그림`)
    await page.evaluate(() => window.__t.setStageSize(1280, 800))
    await settle(page)

    // 11. 손가락 확대 한 번에 드는 것
    for (const n of [300, 1000]) {
      await page.evaluate((count11) => {
        window.__t.seed(count11, 31)
        window.__t.fit()
      }, n)
      await settle(page)
      const g = await page.evaluate(() => window.__t.pinch({ to: window.__t.view().s * 3, frameCount: 60 }))
      check(`${tag} 11: 선 ${n}개, 확대 중에는 선을 다시 그리지 않는다`, g.inkFills === 0 && g.rebuildStarts === 0 && g.frames >= 55, `선 칠하기 ${g.inkFills}번, main ${g.frames}프레임`)
      note(`${tag} 확대 제스처, 선 ${n}개: rAF 간격 중앙 ${quantile(g.gaps, 0.5).toFixed(1)} / p95 ${quantile(g.gaps, 0.95).toFixed(1)} / 최대 ${Math.max(...g.gaps).toFixed(1)} ms, 프레임당 스크립트 중앙 ${quantile(g.costs, 0.5).toFixed(2)} / p95 ${quantile(g.costs, 0.95).toFixed(2)} / 최대 ${Math.max(...g.costs).toFixed(2)} ms, stats.maxFrameGapMs ${g.maxFrameGapMs}`)
      const t0 = Date.now()
      await settle(page)
      const after = await stats(page)
      note(`${tag} 선 ${n}개: 손을 뗀 뒤 선명해질 때까지 약 ${Date.now() - t0} ms (0.2초 기다림 포함), 한 프레임 몫 ${after.slicePoints}점`)
    }
    await compare(page, `${tag} 11: 선 1000개, 확대 뒤 = 기준 그림`)
    check(`${tag}: 화이트보드 시험 중 콘솔 오류가 없다`, messages.length === 0, messages.join(' | '))
  } finally {
    await context.close()
  }
}

// ── 4, 6: 나눠 그리기 (한 프레임 몫을 작게 고정) ───────────────────────────
async function sliceTests(browser, dsf) {
  const tag = `배율 ${dsf}`
  const { context, page, messages } = await open(browser, `slice@${dsf}`, { query: '?slice=120' })
  try {
    await page.evaluate(() => {
      window.__t.seed(300, 7)
      window.__t.fit()
    })
    check(`${tag} 4: 준비 (한 프레임 120점)`, (await settle(page)) && (await stats(page)).slicePoints === 120)
    const waitBuilding = () => page.waitForFunction(() => (window.__t.r.stats().ink.detail.progress?.index ?? 0) > 0, null, { timeout: 5000 })
    const interleave = () =>
      page.evaluate(async () => {
        const t = window.__t
        let rounds = 0
        let logged = 0
        let back = null
        for (let i = 0; i < 8; i += 1) {
          const progress = t.r.stats().ink.detail.progress ?? t.r.stats().ink.base.progress
          if (progress) rounds += 1
          t.addSpec({ kind: 'h', color: '#FCD718', width: 18, points: [[300 + i * 90, 300], [420 + i * 90, 700]] })
          const gone = t.removeAt(5 + i * 7)
          t.addRandom(500 + i)
          if (back) t.restore(back) // 앞에서 지운 선을 되돌린다 (사이에 끼는 ID)
          back = gone
          logged = Math.max(logged, t.r.stats().ink.detail.progress?.log ?? 0, t.r.stats().ink.base.progress?.log ?? 0)
          await t.frames(3)
        }
        return { rounds, logged }
      })

    // 4-가: 옛 그림을 보여 주면서 새 배율로 다시 그리는 도중
    const s4a = await stats(page)
    await page.evaluate(() => window.__t.zoomTo(2.2))
    await waitBuilding()
    const mixA = await interleave()
    await settle(page)
    const s4b = await stats(page)
    const mixedA = await compare(page, `${tag} 4: 다시 그리는 도중에 더하고 지운 화면 = 기준 그림`)
    await compareWithCleanRebuild(page, `${tag} 4: 그 화면 = 깨끗하게 다시 그린 화면`, mixedA.actual)
    check(`${tag} 4: 도중에 들어온 변경을 적어 두었다가 반영했다`, mixA.rounds >= 4 && mixA.logged > 0 && s4b.rebuildRestarts === s4a.rebuildRestarts && s4b.rebuildStarts === s4a.rebuildStarts + 1, `도중 ${mixA.rounds}번, 적어 둔 것 최대 ${mixA.logged}개, 시작 ${s4b.rebuildStarts - s4a.rebuildStarts}번`)

    // 4-나: 보여 줄 그림이 하나도 없을 때 (페이지 넘김 직후와 같다)
    await page.evaluate(() => window.__t.resetInk())
    const mixB = await interleave()
    await settle(page)
    const mixedB = await compare(page, `${tag} 4: 처음부터 다시 그리는 도중에 더하고 지운 화면 = 기준 그림`)
    await compareWithCleanRebuild(page, `${tag} 4: 그 화면 = 깨끗하게 다시 그린 화면 (처음부터)`, mixedB.actual)
    check(`${tag} 4: 처음부터 다시 그리는 도중이었다`, mixB.rounds >= 4 && mixB.logged > 0, `도중 ${mixB.rounds}번, 적어 둔 것 최대 ${mixB.logged}개`)

    // 6. 펜이 닿으면 멈췄다가, 떼면 이어서 한다 (처음부터 다시 하지 않는다)
    const s6a = await stats(page)
    await page.evaluate(() => window.__t.zoomTo(3))
    await waitBuilding()
    const paused = await page.evaluate(async () => {
      const t = window.__t
      t.r.setHold({ pen: true })
      await t.frames(2)
      const a = t.r.stats()
      await t.frames(25)
      const b = t.r.stats()
      return { a: a.ink.detail.progress, b: b.ink.detail.progress, fills: b.inkFills - a.inkFills, needsSettle: b.needsSettle }
    })
    check(`${tag} 6: 펜이 닿아 있는 동안 다시 그리기가 멈춘다`, paused.a && paused.b && paused.a.index === paused.b.index && paused.a.index > 0 && paused.a.index < paused.a.total && paused.fills === 0 && paused.needsSettle, paused.a ? `${paused.a.index} / ${paused.a.total}에서 멈춤` : '다시 그리는 중이 아님')
    await page.evaluate(() => window.__t.r.setHold({ pen: false }))
    await settle(page)
    const s6b = await stats(page)
    check(`${tag} 6: 펜을 떼면 이어서 끝낸다 (다시 시작 0번)`, s6b.rebuildStarts === s6a.rebuildStarts + 1 && s6b.rebuildRestarts === s6a.rebuildRestarts && s6b.rebuildsCancelled === s6a.rebuildsCancelled && !s6b.needsSettle, `시작 ${s6b.rebuildStarts - s6a.rebuildStarts}번, 취소 ${s6b.rebuildsCancelled - s6a.rebuildsCancelled}번`)
    const resumed = await compare(page, `${tag} 6: 이어서 끝낸 화면 = 기준 그림`)
    await compareWithCleanRebuild(page, `${tag} 6: 그 화면 = 깨끗하게 다시 그린 화면`, resumed.actual)
    // 방금 확정된 선: 보여 줄 캐시가 하나도 없는 동안에는 live에 남아 있다가, 캐시에 들어가면 main으로 넘어간다
    const keptNow = await page.evaluate(async () => {
      const t = window.__t
      const view = t.view()
      const cx = (640 - view.tx) / view.s
      const cy = (400 - view.ty) / view.s
      t.resetInk()
      t.addSpec({ kind: 'p', color: '#FF508B', width: 12, points: [[cx - 30, cy], [cx + 30, cy]] }, { keep: true })
      t.setLive([])
      await t.frames(3)
      const s = t.r.stats()
      return { kept: s.kept, building: Boolean(s.ink.base.build || s.ink.detail.build), shown: s.surfaces.inkBase }
    })
    // 화면을 찍는 동안 다시 그리기가 끝날 수도 있다. "그리는 중에 live에 남아 있었다"는 위의 keptNow로 확인하고,
    // 여기서는 어느 쪽에 있든 그 선이 보이는지만 본다 (stillKept는 알려 주기만 한다)
    const whileKept = pixel(await shot(page), 640 * dsf, 400 * dsf)
    const stillKept = (await stats(page)).kept
    await settle(page)
    const afterKept = await stats(page)
    const onMain = pixel(await shot(page), 640 * dsf, 400 * dsf)
    check(`${tag} live에 남기기: 캐시를 다시 그리는 동안에도 방금 쓴 선이 보이고, 끝나면 main으로 넘어간다`, keptNow.kept === 1 && keptNow.building && hex(whileKept) === '#ff508b' && afterKept.kept === 0 && hex(onMain) === '#ff508b', `그리는 중 ${hex(whileKept)} (live에 ${stillKept}개), 끝난 뒤 ${hex(onMain)} (live에 ${afterKept.kept}개)`)
    check(`${tag}: 나눠 그리기 시험 중 콘솔 오류가 없다`, messages.length === 0, messages.join(' | '))
  } finally {
    await context.close()
  }
}

// ── 5, 9, 10: PDF 페이지 ───────────────────────────────────────────────────
async function pdfTests(browser, dsf, { dark = false } = {}) {
  const tag = `배율 ${dsf}${dark ? ' 강제 다크' : ''}`
  const { context, page, messages } = await open(browser, `pdf@${dsf}${dark ? 'dark' : ''}`, { dark })
  try {
    await page.evaluate((b64) => window.__t.loadPdf(b64), PDF_BASE64)
    if (dark) {
      // 9. 강제 다크: 캔버스 안의 색은 그대로
      await setPage(page, { pageIndex: 3 })
      await page.evaluate(() => {
        const t = window.__t
        t.seed(0)
        t.addSpec({ kind: 'p', color: '#2E3542', width: 12, points: [[600, 400], [1300, 400]] })
        t.addSpec({ kind: 'p', color: '#FF508B', width: 12, points: [[600, 460], [1300, 460]] })
        t.addSpec({ kind: 'p', color: '#0A99FF', width: 12, points: [[600, 520], [1300, 520]] })
        t.addSpec({ kind: 'h', color: '#FF971E', width: 20, points: [[600, 600], [1300, 600]] })
        t.zoomTo(0.55) // 판 바깥까지 보이게 줄인다
        t.centerOn(960, 540)
      })
      await settle(page)
      const image = await shot(page)
      const view = (await stats(page)).view
      const at = (x, y) => pixel(image, (x * view.s + view.tx) * dsf, (y * view.s + view.ty) * dsf)
      const got = {
        paper: hex(at(960, 330)),
        pen: hex(at(900, 400)),
        pink: hex(at(900, 460)),
        blue: hex(at(900, 520)),
        highlighter: hex(at(900, 600)),
        board: hex(at(210, 330)),
        outside: hex(pixel(image, 4, 4)),
      }
      const want = { paper: '#ffffff', pen: '#2e3542', pink: '#ff508b', blue: '#0a99ff', highlighter: hex(blend([255, 255, 255], rgbOf('#FF971E'), 0.5)), board: '#f9fafb', outside: '#e9eff0' }
      const exact = ['paper', 'pen', 'pink', 'blue', 'board', 'outside'].every((key) => got[key] === want[key]) && near(rgbOf(got.highlighter), rgbOf(want.highlighter), 1)
      check(`${tag} 9: 종이·필기·판의 색이 그대로다`, exact, JSON.stringify(got))
      await compare(page, `${tag} 9: 화면 = 기준 그림`)
      return
    }

    // 5. 맞춤: 페이지 전체 그림을 1:1로 붙인다 (pdf.js가 같은 크기로 바로 그린 것과 같다)
    await page.evaluate(() => window.__t.seed(0))
    await setPage(page, { pageIndex: 0 })
    const loading = await shot(page) // 아직 그리는 중일 수 있다: 그래도 종이는 칠해져 있다
    const v0 = (await stats(page)).view
    const early = pixel(loading, (700 * v0.s + v0.tx) * dsf, (300 * v0.s + v0.ty) * dsf)
    check(`${tag} 5: 페이지를 그리기 전에도 종이는 칠해져 있다`, near(early, [255, 255, 255], 2) || near(early, [255, 255, 204], 2), hex(early))
    await settle(page)
    const fit = await stats(page)
    const fitPage = await compare(page, `${tag} 5: 맞춤에서 페이지 픽셀 = pdf.js가 바로 그린 것 (최대 차이 2 이하)`, { rect: await pageRect(page), maxAllowed: 2 })
    check(`${tag} 5: 맞춤에서는 detail 없이 base를 그대로 쓴다`, fit.surfaces.pageBase !== null && fit.surfaces.pageDetail === null && fit.images.bases.find((b) => b.pageIndex === 0)?.exact === true, `base ${fit.surfaces.pageBase}, 캐시 ${fit.pageBases.join(', ')}`)
    await compare(page, `${tag} 5: 맞춤 화면 전체 = 기준 그림`)
    note(`${tag} 맞춤: 페이지 픽셀 차이 ${describe(fitPage.d)}`)

    // 3배: detail이 끼워지고 선명하다
    await page.evaluate(() => {
      window.__t.seed(40, 3)
      window.__t.zoomTo(window.__t.view().s * 3)
    })
    await settle(page)
    const zoomed = await stats(page)
    check(`${tag} 5: 3배에서 detail이 끼워졌다`, zoomed.surfaces.pageDetail !== null && !zoomed.needsSettle, `detail ${zoomed.surfaces.pageDetail}, inkDetail ${zoomed.surfaces.inkDetail}`)
    await compare(page, `${tag} 5: 3배 화면(필기 포함) = 기준 그림`)
    await page.evaluate(() => window.__t.seed(0))
    await settle(page)
    await compare(page, `${tag} 5: 3배 페이지 픽셀 = pdf.js가 그 부분을 바로 그린 것 (최대 차이 2 이하)`, { rect: await pageRect(page), maxAllowed: 2 })

    // 회전 90도
    await setPage(page, { pageIndex: 0, userRotation: 90 })
    await settle(page)
    await compare(page, `${tag} 5: 90도 회전 = 기준 그림 (최대 차이 2 이하)`, { rect: await pageRect(page), maxAllowed: 2 })

    // 페이지 넘김: 미리 그려 둔 옆 페이지를 바로 보여 준다
    await setPage(page, { pageIndex: 0 })
    await settle(page)
    const before = await stats(page)
    await setPage(page, { pageIndex: 1 })
    await page.evaluate(() => window.__t.frames(2))
    const turned = await shot(page)
    const after = await stats(page)
    const v1 = after.view
    const colour = pixel(turned, (700 * v1.s + v1.tx) * dsf, (300 * v1.s + v1.ty) * dsf)
    check(`${tag} 5: 넘기자마자 옆 페이지 그림이 보인다`, near(colour, [204, 255, 255], 2) && before.images.bases.some((b) => b.pageIndex === 1 && b.exact), `색 ${hex(colour)}, 넘기기 전 캐시 ${before.pageBases.join(', ')}`)
    await settle(page)
    await compare(page, `${tag} 5: 넘긴 뒤 = 기준 그림`)

    // 10. 한계: 15배에서 모든 캔버스의 한 변 4096 이하, detail은 max(600만, 화면 픽셀) 이하
    const size = dsf === 2 ? [1280, 800] : [1334, 800]
    await page.evaluate(([w, h]) => {
      window.__t.setStageSize(w, h)
      window.__t.seed(300, 13)
      window.__t.fit()
    }, size)
    await settle(page)
    const atFit = await stats(page)
    await page.evaluate(() => window.__t.zoomTo(window.__t.view().s * 3))
    await settle(page)
    const at3 = await stats(page)
    note(`${tag} 화면 ${at3.surfaces.main}: 3배 ${at3.estimatedMB} MB (${Object.entries(at3.surfaces).map(([k, v]) => `${k} ${v}`).join(', ')})`)
    await page.evaluate(() => {
      window.__t.zoomTo(15)
      window.__t.centerOn(960, 520)
    })
    await settle(page)
    const at15 = await stats(page)
    const sides = Object.entries(at15.surfaces).filter(([, v]) => v).map(([k, v]) => [k, ...v.split('×').map(Number)])
    const stagePixels = sides.find(([k]) => k === 'main').slice(1).reduce((a, b) => a * b)
    const budget = Math.max(6e6, stagePixels)
    const details = sides.filter(([k]) => k === 'inkDetail' || k === 'pageDetail')
    check(`${tag} 10: 15배에서 모든 캔버스의 한 변이 4096 이하`, sides.length === 6 && sides.every(([, w, h]) => w <= 4096 && h <= 4096), sides.map(([k, w, h]) => `${k} ${w}×${h}`).join(', '))
    check(`${tag} 10: detail 캐시는 max(600만, 화면 픽셀) 이하`, details.length === 2 && details.every(([, w, h]) => w * h <= budget), details.map(([k, w, h]) => `${k} ${(w * h / 1e6).toFixed(2)}MP`).join(', '))
    await compare(page, `${tag} 10: 15배 PDF 화면 = 기준 그림`)
    note(`${tag} 화면 ${atFit.surfaces.main}: 맞춤 ${atFit.estimatedMB} MB (${Object.entries(atFit.surfaces).map(([k, v]) => `${k} ${v}`).join(', ')}; 페이지 캐시 ${atFit.pageBases.join(', ')})`)
    note(`${tag} 화면 ${at15.surfaces.main}: 15배 ${at15.estimatedMB} MB (${Object.entries(at15.surfaces).map(([k, v]) => `${k} ${v}`).join(', ')}), MAX_TEXTURE_SIZE ${at15.maxTextureSize}`)
    await page.evaluate(() => window.__t.setStageSize(1280, 800))
    check(`${tag}: PDF 시험 중 콘솔 오류가 없다`, messages.length === 0, messages.join(' | '))
  } finally {
    await context.close()
  }
}

// ── 8: GPU가 죽었다 살아날 때 ──────────────────────────────────────────────
async function gpuTests(browser, dsf) {
  const tag = `배율 ${dsf}`
  const { context, page, messages } = await open(browser, `gpu@${dsf}`)
  try {
    await page.evaluate((b64) => window.__t.loadPdf(b64), PDF_BASE64)
    for (const kind of ['whiteboard', 'pdf']) {
      await setPage(page, kind === 'pdf' ? { pageIndex: 0 } : { kind: 'whiteboard' })
      await page.evaluate(() => {
        const t = window.__t
        t.seed(120, 9)
        t.zoomTo(t.view().s * 1.5)
      })
      await settle(page)
      await page.evaluate(() => {
        // 쓰는 중인 선 두 개 (펜 하나, 형광펜 하나)
        window.__t.setLive([
          { kind: 'p', color: '#0A99FF', width: 6, points: [[800, 450], [900, 520], [1000, 470], [1100, 540]] },
          { kind: 'h', color: '#FF508B', width: 18, points: [[820, 560], [1120, 580]] },
        ])
      })
      const before = await stats(page)
      const session = await browser.newBrowserCDPSession()
      await session.send('Browser.crashGpuProcess').catch(() => {})
      const recovered = await page
        .waitForFunction((n) => window.__t.r.stats().recoveries > n, before.recoveries, { timeout: 12000 })
        .then(() => true, () => false)
      const mid = await stats(page)
      if (!recovered && mid.contextLosses === before.contextLosses) {
        note(`${tag} 8 (${kind}): GPU 프로세스를 죽여도 캔버스가 죽지 않았다(이 크롬은 캔버스를 GPU로 그리지 않는다) — 복구 시험을 하지 못함`)
        await compare(page, `${tag} 8 (${kind}): 죽지 않은 화면 = 기준 그림`)
        continue
      }
      check(`${tag} 8 (${kind}): GPU가 죽은 뒤 contextrestored에서 복구를 시작했다`, recovered && mid.contextLosses === before.contextLosses + 1, `죽음 ${mid.contextLosses - before.contextLosses}번, 복구 ${mid.recoveries - before.recoveries}번`)
      await sleep(300)
      check(`${tag} 8 (${kind}): 복구 뒤 다시 선명해진다`, await settle(page))
      const after = await stats(page)
      await compare(page, `${tag} 8 (${kind}): 복구 뒤 화면(쓰는 중인 선 포함) = 기준 그림`)
      check(`${tag} 8 (${kind}): 캐시를 새로 만들었다`, after.surfaces.inkBase !== null && after.surfaces.inkDetail !== null && after.rebuildStarts >= before.rebuildStarts + 2 && (kind !== 'pdf' || after.surfaces.pageBase !== null), `inkBase ${after.surfaces.inkBase}, inkDetail ${after.surfaces.inkDetail}, pageBase ${after.surfaces.pageBase}`)
      await page.evaluate(() => window.__t.setLive([]))
    }
    check(`${tag}: GPU 시험 중 콘솔 오류가 없다`, messages.length === 0, messages.join(' | '))
  } finally {
    await context.close()
  }
}

const deadline = setTimeout(() => {
  console.error('\n시험이 8분 안에 끝나지 않아 멈춥니다.')
  process.exit(1)
}, 8 * 60 * 1000)

try {
  for (const dsf of [1.5, 2]) {
    const browser = await launch({ args: [`--force-device-scale-factor=${dsf}`, '--window-size=1400,900'] })
    try {
      await whiteboardTests(browser, dsf)
      await sliceTests(browser, dsf)
      await pdfTests(browser, dsf)
      await pdfTests(browser, dsf, { dark: true })
      await gpuTests(browser, dsf) // 맨 끝에: GPU를 죽인다
    } finally {
      await browser.close()
    }
  }
} catch (error) {
  check('시험이 끝까지 돌았다', false, error?.stack ?? String(error))
} finally {
  clearTimeout(deadline)
}
report('그리기 모듈 (boardRenderer, inkSurface)')
if (notes.length) console.log(`\n잰 값\n${notes.map((line) => `  ${line}`).join('\n')}`)
