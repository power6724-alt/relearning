// 학생 모니터링 시험 (docs/board-design.md 21.3): 크롬 창 셋(교사, 학생 둘)과 Firebase 에뮬레이터.
// 학생이 보는 곳(v) → 모니터링 창의 카드(이름·점·작은 화면의 필기 색) → 한 학생만 다시 그리기 → 화면 벗어남·미접속
// → 창이 떠 있는 동안 판에 펜이 닿지 않음 → [종료]·Esc로 닫으면 듣기가 모두 끊김.
// 실행 (저장소 폴더에서. 개발 서버가 http://localhost:5180 에 떠 있어야 한다):
//   npx firebase emulators:exec --only database,auth --project demo-relearning "node tests/e2e/monitor.mjs"
// 이름은 모두 가짜다(학생01). 실제 명단은 시험에 넣지 않는다.
import { encodeStroke } from '../../src/board/ink/codec.js'
import { admin, adminPatch, seedClass } from '../rtdb/kit.js'
import { BASE_URL, createChecker, launch, makeTestPdf, newTabletContext, penStroke, sleep, watchConsole } from './lib.mjs'

const { check, report } = createChecker()
const RUN = Math.random().toString(36).slice(2, 8)
const PDF_WAIT_MS = 20000
// 시험 PDF의 바탕(분홍빛)·빨간 네모·파란 띠와 헷갈리지 않는 색들
const COLOR = { s1: 0xff971e, s2: 0x8873f3, s2p1: 0xff508b, t1: 0x29b9b6, t2: 0xfcd718, s1b: 0x0a99ff }
const ID = (n) => `-Mon${RUN}${String(n).padStart(10, '0')}` // 20글자

/** 판 좌표(bu)의 가로 선 (굵기 24 bu) */
const stroke = (color, y, x0 = 600, x1 = 1300) => encodeStroke({ kind: 'p', color, width: 24 * 32, dash: 0, pressure: false }, [x0 * 32, y * 32, 0.5, x1 * 32, y * 32, 0.5], 2)

async function waitFor(fn, ms = 5000) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (await fn()) return true
    await sleep(60)
  }
  return false
}
const count = (page, sel) => page.locator(sel).count()
const engineState = (page) => page.evaluate(() => {
  const s = window.__board.engine.getState()
  return { materialId: s.materialId, pageIndex: s.pageIndex, pageStatus: s.page.status, strokes: window.__board.engine.getDebugStats().scene.strokes }
})

/** 카드의 작은 화면에서 그 색에 가까운 픽셀 수 */
const cardPixels = (page, who, color) =>
  page.evaluate(
    ([w, want]) => {
      const canvas = document.querySelector(`[data-monitor-card="${w}"] canvas`)
      if (!canvas || canvas.width === 0) return -1
      const data = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data
      const rgb = [(want >> 16) & 255, (want >> 8) & 255, want & 255]
      let n = 0
      for (let i = 0; i < data.length; i += 4) if (Math.abs(data[i] - rgb[0]) <= 30 && Math.abs(data[i + 1] - rgb[1]) <= 30 && Math.abs(data[i + 2] - rgb[2]) <= 30) n += 1
      return n
    },
    [who, color],
  )
const draws = async (page, who) => Number((await page.getAttribute(`[data-monitor-card="${who}"]`, 'data-draws')) ?? 0)

const setHidden = (page, hidden) =>
  page.evaluate((h) => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => h })
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (h ? 'hidden' : 'visible') })
    document.dispatchEvent(new Event('visibilitychange'))
  }, hidden)

async function newEnv(browser, label) {
  const context = await newTabletContext(browser)
  const page = await context.newPage()
  const cdp = await context.newCDPSession(page)
  // willReadFrequently: 이 시험이 작은 화면의 픽셀을 여러 번 읽어서 나는 크롬 경고
  const errors = watchConsole(page, label, { ignore: ['Download the React DevTools', 'cross-tab polling failed', 'willReadFrequently'] })
  return { context, page, cdp, errors, label }
}
async function boardReady(env, role) {
  await env.page.waitForSelector(`[data-board-root][data-role="${role}"]`, { timeout: 20000 })
  await env.page.waitForFunction(() => window.__board?.engine.getDebugStats().stage?.w > 0)
  await env.page.addStyleTag({ content: '[data-debug-panel] { display: none !important }' })
}
async function enterClass(env, classId, number, pin) {
  await env.page.goto(`${BASE_URL}/c/${classId}?emu=1&debug=1`)
  await env.page.waitForSelector('[data-entry-screen="entry"]', { timeout: 15000 })
  await env.page.fill('[data-entry-number]', String(number))
  await env.page.fill('[data-entry-pin]', pin)
  await env.page.click('[data-entry-submit]')
  await boardReady(env, 'student')
}
/** 그 학생(sid)의 접속 기록 하나 */
const presenceOf = async (room, sid) => Object.values((await admin('GET', `presence/${room}/${sid}`)) ?? {})[0] ?? null

async function main() {
  if (!(await admin('GET', 'teachers').then(() => true, () => false))) {
    console.error('Firebase 에뮬레이터가 켜져 있어야 합니다.\n  npx firebase emulators:exec --only database,auth --project demo-relearning "node tests/e2e/monitor.mjs"')
    process.exit(1)
  }
  const browser = await launch()
  try {
    const teacher = await newEnv(browser, '교사')
    const one = await newEnv(browser, '학생1')
    const two = await newEnv(browser, '학생2')

    // ── 준비: 교사 로그인 → 반(학생 셋, 학생03은 들어오지 않는다) → 수업 열기 → PDF 3쪽 더하기 ──
    await teacher.page.goto(`${BASE_URL}/t?emu=1&as=mon${RUN}`)
    await teacher.page.click('[data-sign-in]')
    await teacher.page.waitForSelector('[data-teacher-uid]', { timeout: 15000 })
    const uid = (await teacher.page.textContent('[data-teacher-uid]')).trim()
    await admin('PUT', `teachers/${uid}`, true)
    const classId = await seedClass(uid, { pins: { u10801: '1111', u10802: '2222' } })
    await teacher.page.click('[data-recheck]')
    await teacher.page.click(`[data-class-card="${classId}"] [data-open-lesson]:not([disabled])`)
    await teacher.page.waitForURL(/\/t\/r[a-z0-9]{7}$/, { timeout: 15000 })
    const room = new URL(teacher.page.url()).pathname.split('/').pop()
    await teacher.page.goto(`${BASE_URL}/t/${room}?emu=1&debug=1`)
    await boardReady(teacher, 'teacher')
    await teacher.page.click('button:has-text("자료 추가")')
    const pages = Array.from({ length: 3 }, (_, i) => ({ width: 960, height: 540, color: [1, 0.9 - i * 0.1, 0.9] }))
    await teacher.page.setInputFiles('[data-pdf-input]', { name: 'lesson.pdf', mimeType: 'application/pdf', buffer: makeTestPdf(pages) })
    const pdfReady = await waitFor(async () => {
      const s = await engineState(teacher.page)
      return s.materialId === 'm2' && s.pageStatus === 'ready'
    }, PDF_WAIT_MS)
    check('준비: 교사가 PDF(m2)를 더하고 그 1쪽에 있다', pdfReady)

    // ── 1. 학생 둘이 들어오면 접속 기록에 보는 곳(v)이 실린다. 함께보기를 끄고 학생2가 2쪽으로 가면 v가 다르다 ──
    await enterClass(one, classId, 1, '1111')
    await enterClass(two, classId, 2, '2222')
    const bothOnFirst = await waitFor(async () => (await presenceOf(room, 'u10801'))?.v === 'm2-p001' && (await presenceOf(room, 'u10802'))?.v === 'm2-p001', 8000)
    check('두 학생의 접속 기록에 v = "m2-p001"(따라온 자료·쪽)이 있다', bothOnFirst, JSON.stringify([await presenceOf(room, 'u10801'), await presenceOf(room, 'u10802')]))
    await teacher.page.click('[data-follow-switch]')
    await waitFor(async () => (await admin('GET', `live/${room}/follow`)) === false)
    await waitFor(async () => !(await two.page.evaluate(() => window.__board.engine.getState().follow)))
    await two.page.evaluate(() => window.__board.engine.goToPage(1))
    const moved = await waitFor(async () => (await presenceOf(room, 'u10802'))?.v === 'm2-p002', 6000)
    check('함께보기를 끄고 학생2가 2쪽으로 가면 학생2의 v만 "m2-p002"가 된다', moved && (await presenceOf(room, 'u10801'))?.v === 'm2-p001', JSON.stringify(await presenceOf(room, 'u10802')))

    // 필기: 교사 1쪽(청록)·2쪽(노랑), 학생1 1쪽(주황), 학생2 2쪽(보라)과 1쪽(분홍)
    await adminPatch({
      [`ink/${room}/t/m2/p001/${ID(1)}`]: stroke(COLOR.t1, 650),
      [`ink/${room}/t/m2/p002/${ID(2)}`]: stroke(COLOR.t2, 700),
      [`ink/${room}/s/m2/p001/u10801/${ID(3)}`]: stroke(COLOR.s1, 350),
      [`ink/${room}/s/m2/p002/u10802/${ID(4)}`]: stroke(COLOR.s2, 450),
      [`ink/${room}/s/m2/p001/u10802/${ID(5)}`]: stroke(COLOR.s2p1, 550),
    })

    // ── 2. 모니터링 창: 카드 둘, 이름과 초록 점, 각자 보는 쪽의 필기 ──
    check('위 막대에 [학생 모니터링]이 있다', (await count(teacher.page, '[data-open-monitor]')) === 1)
    await teacher.page.click('[data-open-monitor]')
    await teacher.page.waitForSelector('[data-monitor]', { timeout: 10000 })
    const cardsUp = await waitFor(async () => (await count(teacher.page, '[data-monitor-card]')) === 2, 8000)
    const names = await teacher.page.$$eval('[data-monitor-card]', (els) => els.map((el) => `${el.dataset.monitorCard}:${el.dataset.state}:${el.textContent.trim()}`).join(' | '))
    check('창이 열리고 카드 둘: "1번 학생01"·"2번 학생02", 둘 다 초록 점(on)', cardsUp && names === 'u10801:on:1번 학생01 | u10802:on:2번 학생02', names)
    await waitFor(async () => (await cardPixels(teacher.page, 'u10801', COLOR.s1)) > 100 && (await cardPixels(teacher.page, 'u10802', COLOR.s2)) > 100, 6000)
    await sleep(1500) // 쪽 그림이 도착해 한 번 더 그려지기를 기다린다
    const px = {}
    for (const who of ['u10801', 'u10802']) for (const [name, color] of Object.entries(COLOR)) px[`${who}.${name}`] = await cardPixels(teacher.page, who, color)
    check('학생1의 카드: 자기 필기(주황)와 1쪽의 교사 필기(청록)가 있고, 학생2의 필기·2쪽 교사 필기는 없다',
      px['u10801.s1'] > 100 && px['u10801.t1'] > 100 && px['u10801.s2'] === 0 && px['u10801.s2p1'] === 0 && px['u10801.t2'] === 0, JSON.stringify(px))
    check('학생2의 카드: 2쪽의 자기 필기(보라)와 2쪽 교사 필기(노랑)가 있고, 학생1의 필기·1쪽의 것은 없다',
      px['u10802.s2'] > 100 && px['u10802.t2'] > 100 && px['u10802.s1'] === 0 && px['u10802.s2p1'] === 0 && px['u10802.t1'] === 0, JSON.stringify(px))
    const band = await teacher.page.evaluate(() => {
      const canvas = document.querySelector('[data-monitor-card="u10801"] canvas')
      const data = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data
      let n = 0
      for (let i = 0; i < data.length; i += 4) if (data[i] < 30 && data[i + 1] < 30 && data[i + 2] > 220) n += 1
      return n
    })
    check('교사가 열어 둔 PDF의 쪽 그림(가운데 파란 띠)이 작은 화면에 있다', band > 50, `파란 픽셀 ${band}`)
    check('?debug=1이면 아래에 점검 줄이 보인다', await waitFor(async () => /그린 학생 2/.test((await teacher.page.textContent('[data-monitor-debug]').catch(() => '')) ?? ''), 3000))

    // ── 3. 학생1이 쓰면 학생1의 카드만 다시 그린다 ──
    await sleep(800)
    const before = { one: await draws(teacher.page, 'u10801'), two: await draws(teacher.page, 'u10802') }
    const t0 = Date.now()
    await adminPatch({ [`ink/${room}/s/m2/p001/u10801/${ID(6)}`]: stroke(COLOR.s1b, 400) })
    const redrawn = await waitFor(async () => (await cardPixels(teacher.page, 'u10801', COLOR.s1b)) > 100, 2500)
    const took = Date.now() - t0
    await sleep(1000)
    const after = { one: await draws(teacher.page, 'u10801'), two: await draws(teacher.page, 'u10802') }
    check('학생1의 새 필기가 2초 안에 학생1의 카드에 나오고, 학생2의 카드는 다시 그리지 않는다', redrawn && took < 2500 && after.one > before.one && after.two === before.two,
      `${took}ms, 학생1 ${before.one}→${after.one}, 학생2 ${before.two}→${after.two}`)
    // 학생2가 1쪽으로 돌아오면 학생2의 카드에 1쪽(교사 청록 + 학생2 분홍)이 나온다
    await two.page.evaluate(() => window.__board.engine.goToPage(0))
    const back = await waitFor(async () => (await cardPixels(teacher.page, 'u10802', COLOR.t1)) > 100 && (await cardPixels(teacher.page, 'u10802', COLOR.s2p1)) > 100 && (await cardPixels(teacher.page, 'u10802', COLOR.s2)) === 0, 8000)
    check('학생2가 1쪽으로 돌아오면 카드도 1쪽(같은 쪽이면 교사 필기가 둘 다에 보인다)', back)

    // ── 4. 화면 벗어남(빨간 점), 들어오지 않은 학생은 미접속 ──
    await setHidden(one.page, true)
    const red = await waitFor(async () => (await teacher.page.getAttribute('[data-monitor-card="u10801"]', 'data-state')) === 'away', 8000)
    check('학생1이 화면을 벗어나면 카드와 목록이 빨간 점(away)', red && (await count(teacher.page, '[data-monitor-online] [data-monitor-person="u10801"][data-state="away"]')) === 1)
    check('들어오지 않은 학생03은 "미접속 학생 (1)"에 있다',
      (await count(teacher.page, '[data-monitor-offline] [data-monitor-person="u10803"]')) === 1 && /미접속 학생\s*\(1\)/.test(await teacher.page.textContent('[data-monitor]')))
    await setHidden(one.page, false)

    // ── 5. 창이 떠 있는 동안 펜이 판에 닿지 않는다. [종료]·Esc로 닫으면 듣기가 모두 끊긴다 ──
    const strokesBefore = (await engineState(teacher.page)).strokes
    await penStroke(teacher.cdp, Array.from({ length: 10 }, (_, k) => ({ x: 400 + k * 30, y: 500 })))
    await sleep(300)
    check('모니터링 창 위에서 펜을 그어도 밑의 수업 판에 선이 생기지 않는다', (await engineState(teacher.page)).strokes === strokesBefore && (await count(teacher.page, '[data-dialog]')) >= 1)
    const openStats = await teacher.page.evaluate(() => window.__monitor.stats())
    await teacher.page.click('[data-monitor-close]')
    await teacher.page.waitForSelector('[data-monitor]', { state: 'detached', timeout: 3000 })
    const closedStats = await teacher.page.evaluate(() => window.__monitor.stats())
    check('[종료]로 닫으면 창이 사라지고 듣기가 모두 끊긴다', openStats.listeners > 0 && closedStats.listeners === 0 && closedStats.pages === 0, `${JSON.stringify(openStats)} → ${JSON.stringify(closedStats)}`)
    await teacher.page.click('[data-open-monitor]')
    await teacher.page.waitForSelector('[data-monitor-card]', { timeout: 8000 })
    await teacher.page.keyboard.press('Escape')
    const escClosed = await waitFor(async () => (await count(teacher.page, '[data-monitor]')) === 0, 3000)
    check('Esc로도 닫힌다. 닫은 뒤 듣기 0', escClosed && (await teacher.page.evaluate(() => window.__monitor.stats().listeners)) === 0)
    await penStroke(teacher.cdp, Array.from({ length: 10 }, (_, k) => ({ x: 400 + k * 30, y: 520 })))
    check('창을 닫으면 다시 판에 쓸 수 있다', await waitFor(async () => (await engineState(teacher.page)).strokes > strokesBefore, 3000))

    const errors = [...teacher.errors, ...one.errors, ...two.errors]
    check('콘솔 오류 없음', errors.length === 0, errors.slice(0, 3).join(' / '))
  } finally {
    await browser.close()
  }
  report('학생 모니터링')
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
