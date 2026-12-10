// 첨삭 시험 (docs/board-design.md 21.4): 크롬 창 셋(교사, 학생 둘)과 Firebase 에뮬레이터.
// 모니터링에서 학생1의 카드 → 학생1이 보는 쪽의 첨삭 판 → 펜·메모가 f 층에만 → 학생1 화면에 보이고 학생1은 지우지 못한다
// → 학생2는 못 본다(읽기 거절, 저장소는 빈 층으로) → 선생님 지우개·되돌리기 → "그 쪽으로" → 다른 학생으로 바꾸기·뒤로 가기
// → 수업이 끝난 뒤 필기 열람·PDF에 첨삭이 들어간다.
// 실행 (저장소 폴더에서. 개발 서버가 http://localhost:5180 에 떠 있어야 한다):
//   npx firebase emulators:exec --only database,auth --project demo-relearning "node tests/e2e/coach.mjs"
// 이름은 모두 가짜다(학생01). 실제 명단은 시험에 넣지 않는다.
import fs from 'node:fs'
import { PDFDocument, PDFName } from 'pdf-lib'
import { get, ref } from 'firebase/database'
import { encodeStroke } from '../../src/board/ink/codec.js'
import { createRtdbStore } from '../../src/board/store/rtdbStore.js'
import { admin, adminPatch, client, closeAll, seedClass } from '../rtdb/kit.js'
import { BASE_URL, capture, createChecker, lessonMenu, launch, makeTestPdf, newTabletContext, penStroke, sleep, watchConsole } from './lib.mjs'

const { check, report } = createChecker()

// 화면을 눈으로 확인하고 싶을 때: RL_SHOTS=폴더 로 돌리면 몇 장을 그 폴더에 남긴다
const shot = (page, name) => (process.env.RL_SHOTS ? page.screenshot({ path: `${process.env.RL_SHOTS}/${name}.png` }).catch(() => {}) : null)
const RUN = Math.random().toString(36).slice(2, 8)
const FB = '#0AA64B' // 첨삭 펜 색 (시험 PDF의 분홍 바탕·빨간 네모·파란 띠와 다른 초록)
const OWN = 0xff971e // 학생1의 자기 선 (주황)
const ID = (n) => `-Coa${RUN}${String(n).padStart(10, '0')}` // 20글자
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
const size = async (path) => Object.keys((await admin('GET', path)) ?? {}).length
const settle = (page) => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))

/** 그 화면의 엔진 손잡이: 학생은 window.__board, 첨삭 판은 window.__coach */
const HANDLE = { board: '__board', coach: '__coach' }
const engineState = (page, which = 'board') =>
  page.evaluate((h) => {
    const engine = window[h]?.engine
    if (!engine) return null
    const s = engine.getState()
    return { materialId: s.materialId, pageIndex: s.pageIndex, status: s.page.status, role: s.role, tool: s.tool }
  }, HANDLE[which])
/** 판 좌표(bu) → 화면 좌표(CSS px) */
async function geo(page, which = 'board') {
  return page.evaluate(([h, sel]) => {
    const v = window[h].engine.getDebugStats().view
    const r = document.querySelector(sel).getBoundingClientRect()
    return { s: v.s, tx: v.tx + r.left, ty: v.ty + r.top, box: { x: r.left, y: r.top, width: r.width - 110, height: r.height } }
  }, [HANDLE[which], which === 'coach' ? '[data-coach] [data-live-canvas]' : '[data-live-canvas]'])
}
const at = (g, x, y) => ({ x: g.tx + x * g.s, y: g.ty + y * g.s })
/** 판 좌표의 두 점 사이를 S펜으로 긋는다 */
async function penLine(env, which, from, to) {
  const g = await geo(env.page, which)
  const a = at(g, ...from)
  const b = at(g, ...to)
  await penStroke(env.cdp, Array.from({ length: 16 }, (_, i) => ({ x: a.x + ((b.x - a.x) * i) / 15, y: a.y + ((b.y - a.y) * i) / 15 })))
  await sleep(150)
}
/** 판(오른쪽 도구 막대는 빼고)에서 첨삭 색 픽셀 수 */
async function fbPixels(page, which = 'board', sel = null) {
  await settle(page)
  const box = sel ? await page.locator(sel).first().boundingBox() : (await geo(page, which)).box
  const want = [0x0a, 0xa6, 0x4b]
  return (await capture(page)).count(sel ? { ...box, width: box.width - 100 } : box, (c) => c.every((v, i) => Math.abs(v - want[i]) <= 40))
}
const cardPixels = (page, who) =>
  page.evaluate((w) => {
    const canvas = document.querySelector(`[data-monitor-card="${w}"] canvas`)
    if (!canvas || canvas.width === 0) return -1
    const data = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data
    let n = 0
    for (let i = 0; i < data.length; i += 4) if (Math.abs(data[i] - 0x0a) <= 40 && Math.abs(data[i + 1] - 0xa6) <= 40 && Math.abs(data[i + 2] - 0x4b) <= 40) n += 1
    return n
  }, who)
const images = (p) => {
  const xobjects = p.node.Resources()?.lookup(PDFName.of('XObject'))
  return xobjects ? xobjects.keys().length : 0
}

async function newEnv(browser, label, options) {
  const context = await newTabletContext(browser, options)
  const page = await context.newPage()
  const cdp = await context.newCDPSession(page)
  const errors = watchConsole(page, label, { ignore: ['Download the React DevTools', 'cross-tab polling failed', 'willReadFrequently', 'set at /presence/'] }) // 수업을 끝내는 순간 학생의 접속 기록 쓰기가 한 번 거절될 수 있다(화면이 닫히기 직전). 해롭지 않다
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
const presenceOf = async (room, sid) => Object.values((await admin('GET', `presence/${room}/${sid}`)) ?? {})[0] ?? null
/** 그 탭의 실시간 DB 연결을 끊거나 다시 잇는다 (앱이 쓰는 것과 같은 SDK 모듈) */
const setOnline = (page, on) =>
  page.evaluate(async (online) => {
    const sdkUrl = performance.getEntriesByType('resource').map((entry) => entry.name).find((name) => /firebase_database\.js/.test(name))
    const sdk = await import(/* @vite-ignore */ sdkUrl)
    const { db } = await import('/src/lib/firebase.js')
    if (online) sdk.goOnline(db)
    else sdk.goOffline(db)
  }, on)
const level = (page) => page.evaluate(() => window.history.state?.lessonMonitor ?? 0)
const goTo = async (env, index) => env.page.evaluate((i) => window.__board.engine.goToPage(i), index)

async function main() {
  if (!(await admin('GET', 'teachers').then(() => true, () => false))) {
    console.error('Firebase 에뮬레이터가 켜져 있어야 합니다.\n  npx firebase emulators:exec --only database,auth --project demo-relearning "node tests/e2e/coach.mjs"')
    process.exit(1)
  }
  const browser = await launch()
  try {
    const teacher = await newEnv(browser, '교사', { acceptDownloads: true })
    const one = await newEnv(browser, '학생1')
    const two = await newEnv(browser, '학생2')

    // ── 준비: 교사 로그인 → 반(학생 셋) → 수업 열기 → PDF 3쪽(m2) → 학생 둘 입장 → 함께보기 끄기 → 학생1은 2쪽 ──
    await teacher.page.goto(`${BASE_URL}/t?emu=1&as=coach${RUN}`)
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
    check('준비: 교사가 PDF(m2)를 더했다', await waitFor(async () => {
      const s = await engineState(teacher.page)
      return s?.materialId === 'm2' && s.status === 'ready'
    }, 20000))
    await enterClass(one, classId, 1, '1111')
    await enterClass(two, classId, 2, '2222')
    await teacher.page.click('[data-follow-switch]')
    await waitFor(async () => (await admin('GET', `live/${room}/follow`)) === false)
    await waitFor(async () => !(await one.page.evaluate(() => window.__board.engine.getState().follow)))
    await goTo(one, 1)
    check('준비: 학생1이 2쪽으로 가서 v = m2-p002', await waitFor(async () => (await presenceOf(room, 'u10801'))?.v === 'm2-p002', 6000))
    await adminPatch({ [`ink/${room}/s/m2/p002/u10801/${ID(1)}`]: stroke(OWN, 350) })

    // ── 1. 모니터링 → 학생1의 카드 → 학생1이 보는 2쪽의 첨삭 판 ──
    await teacher.page.click('[data-open-monitor]')
    await teacher.page.waitForSelector('[data-monitor-card="u10801"]', { timeout: 10000 })
    await shot(teacher.page, 'monitor-grid')
    await teacher.page.click('[data-monitor-card="u10801"]')
    await teacher.page.waitForSelector('[data-coach="u10801"] [data-board-root][data-role="coach"]', { timeout: 15000 })
    await teacher.page.waitForFunction(() => window.__coach?.engine.getDebugStats().stage?.w > 0, null, { timeout: 10000 })
    let c = await engineState(teacher.page, 'coach')
    check('1. 카드를 누르면 첨삭 판(role coach)이 학생1이 보는 m2 2쪽에서 열린다. 목록은 그대로, 머리에 "1번 학생01"', c?.role === 'coach' && c.materialId === 'm2' && c.pageIndex === 1 &&
      (await count(teacher.page, '[data-monitor-online]')) === 1 && (await teacher.page.textContent('[data-coach-label]')) === '1번 학생01', JSON.stringify(c))
    check('1. 옛 PDF의 파일은 수업 화면 엔진에서 넘겨받아 쪽 그림이 뜬다', await waitFor(async () => (await engineState(teacher.page, 'coach'))?.status === 'ready', 10000))
    check('1. 첨삭 판에는 위 막대·자료 목록이 없고 오른쪽 도구·쪽 번호가 있다',
      (await count(teacher.page, '[data-coach] button:has-text("자료 추가"), [data-coach] [data-follow-switch]')) === 0 && (await count(teacher.page, '[data-coach] [data-rail="undo"]')) === 1)
    const heap = await teacher.page.textContent('[data-coach-debug]').catch(() => '')
    check('1. ?debug=1이면 머리에 JS 메모리 한 줄', /^메모리 \d+MB$/.test(heap ?? ''), heap)
    // 태블릿에서 오른쪽 도구·메모리 글이 잘린다는 보고(2026-12-05): 잴 줄과 메모리는 머리의 왼쪽, 도구 막대·머리는 창 안
    await waitFor(async () => /도구 \d+/.test((await teacher.page.textContent('[data-coach-measure]').catch(() => '')) ?? ''), 3000)
    const fit = await teacher.page.evaluate(() => {
      const r = (sel) => document.querySelector(sel)?.getBoundingClientRect()
      const head = r('[data-coach] header')
      const rail = r('[data-coach] [data-tool-rail]')
      return {
        text: document.querySelector('[data-coach-measure]')?.textContent ?? '',
        left: [r('[data-coach-measure]')?.left, r('[data-coach-debug]')?.left].every((x) => x < head.left + head.width / 2),
        inside: [head, rail].every((b) => b && b.left >= 0 && b.right <= innerWidth && b.bottom <= innerHeight),
        scroll: document.documentElement.scrollWidth > innerWidth,
      }
    })
    check('1. ?debug=1이면 "창 · 화면 · 배율 · 넓이 · 판 · 도구" 한 줄이 메모리와 함께 머리 왼쪽에. 도구 막대·머리는 창 안, 가로 넘침 없음',
      /^창 \d+×\d+ · 화면 \d+×\d+ · 배율 [\d.]+ · 넓이 \d+ · 판 \d+ · 도구 \d+/.test(fit.text) && fit.left && fit.inside && !fit.scroll, JSON.stringify(fit))

    // ── 1b. 뒤로 가기는 첨삭 → 격자 → 창 닫기로 한 칸씩. 수업 화면은 그대로이고 남는 기록 칸이 없다. 첨삭 중 Esc는 격자로 ──
    const url = teacher.page.url()
    check('1b. 창 + 첨삭으로 기록이 두 칸(단계 2)', (await level(teacher.page)) === 2)
    await teacher.page.evaluate(() => window.history.back())
    const toGridByBack = await waitFor(async () => (await count(teacher.page, '[data-coach]')) === 0 && (await count(teacher.page, '[data-monitor-grid]')) === 1, 4000)
    check('1b. 뒤로 가기 한 번 → 격자 (단계 1)', toGridByBack && (await level(teacher.page)) === 1)
    await teacher.page.evaluate(() => window.history.back())
    const closedByBack = await waitFor(async () => (await count(teacher.page, '[data-monitor]')) === 0, 4000)
    await sleep(600)
    check('1b. 한 번 더 → 창이 닫히고 수업 화면에 그대로 (나갈까요? 없음, 주소 그대로)',
      closedByBack && teacher.page.url() === url && (await count(teacher.page, '[data-board-root][data-role="teacher"]')) === 1 && (await count(teacher.page, '[role="alertdialog"]')) === 0 && (await level(teacher.page)) === 0)
    await teacher.page.click('[data-open-monitor]')
    await teacher.page.click('[data-monitor-card="u10801"]')
    await teacher.page.waitForSelector('[data-coach="u10801"] [data-board-root]', { timeout: 15000 })
    await teacher.page.keyboard.press('Escape')
    const escGrid = await waitFor(async () => (await count(teacher.page, '[data-coach]')) === 0 && (await count(teacher.page, '[data-monitor-grid]')) === 1, 4000)
    check('1b. 첨삭 중 Esc → 격자 (창은 그대로)', escGrid && (await level(teacher.page)) === 1)
    await teacher.page.click('[data-monitor-close]')
    await waitFor(async () => (await count(teacher.page, '[data-monitor]')) === 0, 4000)
    check('1b. [종료]도 쌓은 칸을 물린다 (단계 0)', (await level(teacher.page)) === 0)
    await teacher.page.click('[data-open-monitor]')
    await teacher.page.click('[data-monitor-card="u10801"]')
    await teacher.page.waitForSelector('[data-coach="u10801"] [data-board-root]', { timeout: 15000 })
    await teacher.page.waitForFunction(() => window.__coach?.engine.getDebugStats().stage?.w > 0 && window.__coach.engine.getState().page.status === 'ready', null, { timeout: 10000 })

    // 펜 설정 창은 판 밖(모니터링 창 안)을 누르면 닫힌다
    await teacher.page.click('[data-coach] [data-rail="pen"]')
    if ((await count(teacher.page, '[data-coach] [data-popup]')) === 0) await teacher.page.click('[data-coach] [data-rail="pen"]')
    const popupOpen = (await count(teacher.page, '[data-coach] [data-popup]')) === 1
    await teacher.page.click('[data-coach-label]')
    check('1b. 첨삭 판의 펜 설정 창은 바깥(머리 줄)을 누르면 닫힌다', popupOpen && (await waitFor(async () => (await count(teacher.page, '[data-coach] [data-popup]')) === 0, 2000)))

    // ── 2. 펜 한 줄 + 메모 하나 → f/m2/p002/u10801에 둘. t·s·live/at는 그대로 ──
    const before = { t: await admin('GET', `ink/${room}/t`), s: await admin('GET', `ink/${room}/s`), at: await admin('GET', `live/${room}/at`) }
    await teacher.page.evaluate((color) => window.__coach.engine.setPenOption('pen', { color, width: 10 }), FB)
    await penLine(teacher, 'coach', [700, 550], [1200, 550])
    await teacher.page.click('[data-coach] [data-object-tool="memo"]')
    await penLine(teacher, 'coach', [1350, 200], [1350, 200])
    await penLine(teacher, 'coach', [1700, 1000], [1700, 1000])
    const fPath = `ink/${room}/f/m2/p002/u10801`
    const two1 = await waitFor(async () => (await size(fPath)) === 2, 5000)
    const after = { t: await admin('GET', `ink/${room}/t`), s: await admin('GET', `ink/${room}/s`), at: await admin('GET', `live/${room}/at`) }
    check('2. 첨삭 층에 둘(선·메모), 교사 층·학생 층·live/at는 그대로 (학생·TV를 끌고 다니지 않는다)',
      two1 && JSON.stringify(after) === JSON.stringify(before), `f ${await size(fPath)}, 같음 ${JSON.stringify(after.t) === JSON.stringify(before.t)}/${JSON.stringify(after.s) === JSON.stringify(before.s)}/${JSON.stringify(after.at) === JSON.stringify(before.at)}`)

    // ── 3. 학생1의 화면에 보이고, 지우개·모두 지우기로 지워지지 않는다. 자기 선만 지워진다 ──
    check('3. 학생1의 화면에 첨삭(초록)이 보인다', await waitFor(async () => (await fbPixels(one.page)) > 100, 5000))
    await one.page.click('[data-rail="eraser"]')
    await penLine(one, 'board', [950, 450], [950, 650]) // 펜이 판에 닿으면 지우개 창은 닫힌다
    await one.page.click('[data-rail="eraser"]')
    await one.page.click('button:has-text("My")')
    await one.page.click('[role="alertdialog"] button:has-text("삭제")')
    const ownGone = await waitFor(async () => (await size(`ink/${room}/s/m2/p002/u10801`)) === 0, 5000)
    check('3. 학생1의 지우개·"내 필기 모두 지우기" 뒤: 자기 선은 지워지고 첨삭 둘은 서버와 화면에 그대로', ownGone && (await size(fPath)) === 2 && (await fbPixels(one.page)) > 100, `f ${await size(fPath)}`)

    // ── 4. 학생2는 보지 못한다: 화면에 없고, 학생2로 읽으면 거절, 저장소는 빈 층으로 보고 오류를 알리지 않는다 ──
    await goTo(two, 1)
    await sleep(800)
    check('4. 같은 쪽의 학생2 화면에는 첨삭이 없다', (await fbPixels(two.page)) === 0)
    const uid2 = await admin('GET', `holder/${classId}/u10802`)
    const db2 = client(uid2)
    const denied = await get(ref(db2, fPath)).then(() => false, (e) => /permission/i.test(String(e)))
    const store2 = createRtdbStore({ db: db2, room, role: 'student', self: 'u10802' })
    const events = []
    store2.onError((e) => events.push(e.code))
    const layer2 = store2.layer({ material: 'm2', page: 'p002', kind: 'f', owner: 'u10801' })
    const initial = await new Promise((resolve) => {
      const stop = layer2.subscribe((change, info) => {
        if (info?.initial) {
          resolve(layer2.size)
          queueMicrotask(stop)
        }
      })
      setTimeout(() => resolve('시간 초과'), 5000)
    })
    await sleep(300)
    check('4. 학생2로 학생1의 첨삭을 읽으면 거절. 저장소는 그 층을 빈 층(0)으로 주고 오류를 알리지 않는다(옛 규칙에서 수업이 멈추지 않는 길)',
      denied && initial === 0 && events.length === 0, `거절 ${denied}, 처음 ${initial}, 오류 ${JSON.stringify(events)}`)
    store2.destroy()
    await closeAll()

    // ── 5. 선생님 지우개는 첨삭 선만 지우고 그 밑의 학생 선은 남긴다. 되돌리기로 돌아온다 ──
    await adminPatch({ [`ink/${room}/s/m2/p002/u10801/${ID(2)}`]: stroke(OWN, 550) })
    await sleep(500)
    await teacher.page.click('[data-coach] [data-rail="eraser"]')
    await penLine(teacher, 'coach', [950, 450], [950, 650])
    const erased = await waitFor(async () => (await size(fPath)) === 1, 4000)
    check('5. 선생님 지우개: 첨삭 선만 지워지고(메모는 남음) 같은 자리의 학생 선은 남는다', erased && (await size(`ink/${room}/s/m2/p002/u10801`)) === 1, `f ${await size(fPath)}`)
    await teacher.page.click('[data-coach] [data-rail="undo"]')
    check('5. 되돌리기로 첨삭 선이 돌아온다', await waitFor(async () => (await size(fPath)) === 2, 4000))

    // ── 6. 학생1이 3쪽으로 가면 "학생01은 지금 3쪽을 보고 있어요", [그 쪽으로]로 간다 ──
    check('6. 같은 쪽을 보는 동안에는 안내가 없다', (await count(teacher.page, '[data-coach-jump]')) === 0)
    await goTo(one, 2)
    const chip = await waitFor(async () => (await count(teacher.page, '[data-coach-jump]')) === 1, 6000)
    const chipText = chip ? await teacher.page.textContent('[data-coach-where]') : ''
    check('6. 학생1이 3쪽으로 가면 안내가 뜬다', chip && chipText.includes('학생01은 지금 3쪽을 보고 있어요'), chipText)
    await teacher.page.click('[data-coach-jump]')
    c = await engineState(teacher.page, 'coach')
    check('6. [그 쪽으로] → 첨삭 판이 3쪽, 안내가 사라진다', c.pageIndex === 2 && (await waitFor(async () => (await count(teacher.page, '[data-coach-jump]')) === 0, 2000)), JSON.stringify(c))
    // 화이트보드(m1)로 옮겨 한 줄 더 (8번 복습에서 본다). 자료를 옮겨도 live/at은 그대로
    await teacher.page.evaluate(() => window.__coach.engine.selectMaterial('m1'))
    await teacher.page.click('[data-coach] [data-rail="pen"]')
    await penLine(teacher, 'coach', [600, 500], [1300, 500])
    check('6. 화이트보드의 첨삭도 그 학생의 f 층에, live/at는 그대로', await waitFor(async () => (await size(`ink/${room}/f/m1/p001/u10801`)) === 1, 4000) &&
      JSON.stringify(await admin('GET', `live/${room}/at`)) === JSON.stringify(before.at))
    // 끊긴 채 쓴 첨삭이 남아 있으면 다른 학생으로 바꾸기 전에 묻는다. [계속 쓰기] → 그대로, 다시 이어지면 저장된다
    await setOnline(teacher.page, false)
    await penLine(teacher, 'coach', [600, 700], [1300, 700])
    await teacher.page.click('[data-monitor-person="u10802"] button')
    const asked = await waitFor(async () => (await count(teacher.page, '[data-monitor-ask]')) === 1, 3000)
    const askText = asked ? await teacher.page.textContent('[data-monitor-ask]') : ''
    await teacher.page.click('[data-monitor-ask] button:has-text("계속 쓰기")')
    check('6. 끊긴 채 쓴 첨삭이 있으면 학생을 바꾸기 전에 묻고, [계속 쓰기]면 그 학생에 머문다',
      asked && askText.includes('아직 저장되지 않은 첨삭이 있어요') && (await count(teacher.page, '[data-monitor-ask]')) === 0 && (await count(teacher.page, '[data-coach="u10801"]')) === 1, askText)
    await setOnline(teacher.page, true)
    check('6. 다시 이어지면 그 첨삭이 저장된다', await waitFor(async () => (await size(`ink/${room}/f/m1/p001/u10801`)) === 2, 8000))

    // ── 7. 학생2의 이름 → 학생2의 판. 뒤로 가기 → 격자, 학생1의 작은 화면에 첨삭 색 ──
    await teacher.page.click('[data-monitor-person="u10802"] button')
    await shot(teacher.page, 'coach-student1')
    const switched = await waitFor(async () => (await count(teacher.page, '[data-coach="u10802"]')) === 1 && (await teacher.page.evaluate(() => window.__coach?.who)) === 'u10802', 8000)
    check('7. 학생2의 이름을 누르면 학생2의 첨삭 판으로 바뀐다', switched && (await teacher.page.textContent('[data-coach-label]')) === '2번 학생02')
    await goTo(one, 1)
    await teacher.page.click('[data-coach-back]')
    await teacher.page.waitForSelector('[data-monitor-grid]', { timeout: 5000 })
    check('7. 뒤로 가기 → 격자. 학생1(2쪽)의 작은 화면에 첨삭 색', await waitFor(async () => (await cardPixels(teacher.page, 'u10801')) > 30, 6000), `${await cardPixels(teacher.page, 'u10801')}`)

    // ── 8. 수업을 끝낸 뒤 필기 열람: 학생1을 고르면 첨삭이 보이고 PDF에 들어간다. 선생님을 고르면 없다 ──
    await teacher.page.evaluate(() => window.history.back()) // 격자에서 뒤로 가기 → 창이 닫힌다
    check('8. (격자에서 뒤로 가기 → 창이 닫힌다)', await waitFor(async () => (await count(teacher.page, '[data-monitor]')) === 0, 4000))
    await lessonMenu(teacher.page, '[data-end-lesson]')
    await teacher.page.click('[data-dialog-ok]')
    await teacher.page.waitForURL(/\/t$/, { timeout: 10000 })
    const people = [{ key: 't', label: '선생님' }, { key: 'u10801', label: '1번 학생01' }, { key: 'u10802', label: '2번 학생02' }]
    await teacher.page.evaluate(async (p) => {
      await import('/src/pages/review/Viewer.jsx')
      window.__closeReview = window.__openReviewViewer(p)
    }, { room, materialId: 'm1', title: '화이트보드', people, initialPerson: 'u10801' })
    await teacher.page.waitForSelector('[data-review-viewer]', { timeout: 10000 })
    const viewerCanvas = '[data-review-viewer] canvas'
    check('8. 필기 열람에서 학생1을 고르면 첨삭이 보인다', await waitFor(async () => (await fbPixels(teacher.page, 'board', viewerCanvas)) > 100, 8000))
    const [download] = await Promise.all([teacher.page.waitForEvent('download', { timeout: 30000 }), teacher.page.click('[data-review-pdf]')])
    const doc = await PDFDocument.load(fs.readFileSync(await download.path()))
    check('8. 학생1의 [PDF]: 첨삭이 있는 1쪽에 그림이 있다', doc.getPages().map(images)[0] === 1, JSON.stringify(doc.getPages().map(images)))
    await teacher.page.selectOption('[data-person-select]', 't')
    await sleep(800)
    check('8. 선생님을 고르면 첨삭이 보이지 않는다', (await fbPixels(teacher.page, 'board', viewerCanvas)) === 0)

    const errors = [...teacher.errors, ...one.errors, ...two.errors]
    check('콘솔 오류 없음', errors.length === 0, errors.slice(0, 3).join(' / '))
  } finally {
    await browser.close()
  }
  report('첨삭')
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
