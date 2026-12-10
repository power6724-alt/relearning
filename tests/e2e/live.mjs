// 실시간 수업 시험: 크롬 창 세 개(교사, 학생, 다크 모드 학생)와 Firebase 에뮬레이터 (docs/board-design.md 16.9, 17.11).
// 교사 로그인 → 반의 수업 열기 → 학생이 번호·핀으로 들어가기 → 교사 필기가 학생 화면에 보임 → PDF(파일 없는 쪽) → 함께보기 → 필기 허용
// → 끊김 → 새로고침 → 학생은 교사 층에 못 씀 → 자료를 기다리는 수업 → 수업(방)이 지워질 때.
// 입장 화면 자체(닫힌 화면, 핀 정하기, 잠금, 게스트, 접속 현황…)는 entry.mjs가 본다.
// 실행 (저장소 폴더에서. 개발 서버가 http://localhost:5180 에 떠 있어야 한다):
//   npx firebase emulators:exec --only database,auth --project demo-relearning "node tests/e2e/live.mjs"
// 이름은 모두 가짜다(학생01). 실제 명단은 시험에 넣지 않는다.
import fs from 'node:fs'
import path from 'node:path'
import { followRect, visibleRect } from '../../src/board/view/viewport.js'
import { admin, adminPatch, seedClass, seedLesson } from '../rtdb/kit.js'
import { BASE_URL, capture, colorNear, createChecker, lessonMenu, fingerDrag, forceDark, launch, makeTestPdf, newTabletContext, penStroke, penUp, sleep, watchConsole } from './lib.mjs'

const SHOTS = process.env.BOARD_SHOTS || path.join(process.env.TEMP || '.', 'live-shots')
fs.mkdirSync(SHOTS, { recursive: true })
const { check, report } = createChecker()

const RUN = Math.random().toString(36).slice(2, 8) // 에뮬레이터를 켜 둔 채 여러 번 돌려도 계정이 겹치지 않게
const INK = '#2e3542' // 펜의 처음 색
const PDF_WAIT_MS = 20000
const pdfFile = (pages) => ({
  name: 'lesson.pdf',
  mimeType: 'application/pdf',
  buffer: makeTestPdf(Array.from({ length: pages }, (_, i) => ({ width: 960, height: 540, color: [1, 0.9 - i * 0.1, 0.9] }))),
})

async function waitFor(fn, ms = 5000) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (await fn()) return true
    await sleep(40)
  }
  return false
}

const frames = (page) => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
const visible = (page, sel) => page.locator(sel).first().isVisible()
const count = (page, sel) => page.locator(sel).count()
const railIds = (page) => page.$$eval('[data-rail]', (els) => els.map((el) => el.dataset.rail).join())

/** 엔진과 화면의 지금 모습 */
const info = (page) =>
  page.evaluate(() => {
    const engine = window.__board.engine
    const d = engine.getDebugStats()
    const s = engine.getState()
    const r = document.querySelector('[data-live-canvas]').getBoundingClientRect()
    return {
      box: { x: r.x, y: r.y, w: r.width, h: r.height },
      view: d.view,
      stage: d.stage,
      strokes: d.scene.strokes,
      following: d.following,
      role: s.role,
      follow: s.follow,
      canWrite: s.canWrite,
      connected: s.connected,
      unsaved: s.unsaved,
      tool: s.tool,
      materialId: s.materialId,
      pageIndex: s.pageIndex,
      pageCount: s.pageCount,
      pageStatus: s.page.status,
      image: s.page.layout?.image ?? null,
      notice: s.notice?.message ?? '',
      materials: s.materials.map((m) => `${m.id}:${m.kind}:${m.status}`).join(),
    }
  })
const until = (page, test, ms) => waitFor(async () => test(await info(page)), ms)
const toScreen = (i, bx, by) => ({ x: i.box.x + bx * i.view.s + i.view.tx, y: i.box.y + by * i.view.s + i.view.ty })
const near = (color, tolerance = 40) => (rgb) => colorNear(rgb, color, tolerance)
/** 종이 안의 자리 (0..1)를 판 좌표로 */
const onPage = (i, fx, fy) => ({ x: i.image.x + i.image.w * fx, y: i.image.y + i.image.h * fy })

/** 판 좌표(bu)의 선분 위에 그 색이 보이는가: 선분을 따라 9곳에서 둘레 ±3px을 본다. 돌려주는 값: 색이 보인 곳의 비율 */
async function inkAlong(page, a, b, color = INK) {
  const i = await info(page)
  const pic = await capture(page)
  let hit = 0
  for (let k = 0; k < 9; k += 1) {
    const p = toScreen(i, a.x + ((b.x - a.x) * (k + 0.5)) / 9, a.y + ((b.y - a.y) * (k + 0.5)) / 9)
    if (pic.count({ x: p.x - 3, y: p.y - 3, width: 6, height: 6 }, near(color)) > 0) hit += 1
  }
  return hit / 9
}

/** 판 좌표의 한 점의 화면 색 */
async function colorAt(page, point) {
  const i = await info(page)
  const p = toScreen(i, point.x, point.y)
  return (await capture(page)).hex(p.x, p.y)
}

/** 판 좌표의 점들을 따라 펜으로 긋는다 */
async function penPath(env, boardPoints, options = {}) {
  const i = await info(env.page)
  const points = boardPoints.map((p) => toScreen(i, p.x, p.y))
  await penStroke(env.cdp, points, options)
  return points
}
const line = (a, b, n = 12) => Array.from({ length: n }, (_, k) => ({ x: a.x + ((b.x - a.x) * k) / (n - 1), y: a.y + ((b.y - a.y) * k) / (n - 1) }))

/** 학생의 보기가 "교사가 보는 사각형을 내 화면에 맞춘 것"과 같은가 (16.6) */
async function followsTeacher(teacher, student) {
  const t = await info(teacher.page)
  const s = await info(student.page)
  const r = visibleRect(t.view, t.stage)
  const want = followRect(s.stage, { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.w), h: Math.round(r.h) })
  return s.following && Math.abs(s.view.s / want.s - 1) < 0.01 && Math.abs(s.view.tx - want.tx) < 3 && Math.abs(s.view.ty - want.ty) < 3
}

/** 판서 화면이 뜰 때까지 기다린다 (?debug=1: 엔진을 들여다본다) */
async function boardReady(env, role) {
  await env.page.waitForSelector(`[data-board-root][data-role="${role}"]`, { timeout: 20000 })
  await env.page.waitForFunction(() => window.__board?.engine.getDebugStats().stage?.w > 0)
  await env.page.addStyleTag({ content: '[data-debug-panel], [data-presence-probe] { display: none !important }' }) // 숫자판이 화면을 가리지 않게
  await frames(env.page)
}

/** 수업 화면을 (새로) 연다. 교사: /t/{방}. 학생: /c/{반} — 이미 들어와 있는 학생은 묻지 않고 바로 수업 화면이 된다 */
async function openRoom(env, role, where) {
  await env.page.goto(`${BASE_URL}/${role === 'teacher' ? 't' : 'c'}/${where}?emu=1&debug=1`)
  await boardReady(env, role)
}

/** 학생이 번호와 핀으로 들어간다 */
async function enterClass(env, classId, number, pin) {
  await env.page.goto(`${BASE_URL}/c/${classId}?emu=1&debug=1`)
  await env.page.waitForSelector('[data-entry-screen="entry"]', { timeout: 15000 })
  await env.page.fill('[data-entry-number]', String(number))
  await env.page.fill('[data-entry-pin]', pin)
  await env.page.click('[data-entry-submit]')
  await boardReady(env, 'student')
}

/** 그 탭에서 앱이 쓰는 SDK로 DB에 직접 써 본다. 돌려주는 값: 'ok' 또는 거절된 까닭 */
const tryWrite = (page, where, value) =>
  page.evaluate(
    async ([target, data]) => {
      const sdkUrl = performance.getEntriesByType('resource').map((entry) => entry.name).find((name) => /firebase_database\.js/.test(name))
      const sdk = await import(/* @vite-ignore */ sdkUrl)
      const { db } = await import('/src/lib/firebase.js')
      return sdk.set(sdk.ref(db, target), data).then(() => 'ok', (error) => String(error?.message ?? error))
    },
    [where, value],
  )

async function newEnv(browser, label, { dark = false } = {}) {
  const context = await newTabletContext(browser, dark ? { colorScheme: 'light' } : {})
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: BASE_URL }).catch(() => {})
  const page = await context.newPage()
  const cdp = dark ? await forceDark(context, page) : await context.newCDPSession(page)
  // 걸러 내는 콘솔 글: 리액트 안내, 이 시험이 일부러 보내는 거절될 쓰기(10번), 방을 통째로 지웠을 때 진행 표시(host)를 다시 쓰려다 거절된 것(12번),
  // 로그인 부품이 브라우저 저장소를 2.5초 안에 읽지 못했을 때 내는 경고(창을 여러 개 띄운 시험 PC가 바쁠 때 가끔 나온다)
  const errors = watchConsole(page, label, { ignore: ['Download the React DevTools', '-TestHack', '/allowInk failed: permission_denied', '/host failed: permission_denied', 'cross-tab polling failed'] })
  return { context, page, cdp, errors, label }
}

/** 그 탭의 실시간 DB 연결을 끊거나 다시 잇는다 (앱이 쓰는 것과 같은 SDK 모듈을 불러 goOffline / goOnline) */
const setOnline = (page, on) =>
  page.evaluate(async (online) => {
    const sdkUrl = performance.getEntriesByType('resource').map((entry) => entry.name).find((name) => /firebase_database\.js/.test(name))
    const sdk = await import(/* @vite-ignore */ sdkUrl)
    const { db } = await import('/src/lib/firebase.js')
    if (online) sdk.goOnline(db)
    else sdk.goOffline(db)
  }, on)

async function main() {
  if (!(await admin('GET', 'teachers').then(() => true, () => false))) {
    console.error('Firebase 에뮬레이터가 켜져 있어야 합니다.\n  npx firebase emulators:exec --only database,auth --project demo-relearning "node tests/e2e/live.mjs"')
    process.exit(1)
  }
  const browser = await launch()
  try {
    const teacher = await newEnv(browser, '교사')
    const student = await newEnv(browser, '학생')
    const other = await newEnv(browser, '학생2(다크)', { dark: true })
    const shot = (env, name) => env.page.screenshot({ path: path.join(SHOTS, `${name}.png`) })

    // ── 1. 교사: 로그인(시험용 구글 계정) → 등록 → 반의 [수업 열기] ──
    await teacher.page.goto(`${BASE_URL}/t?emu=1&as=live${RUN}`)
    await teacher.page.click('[data-sign-in]')
    await teacher.page.waitForSelector('[data-teacher-uid]', { timeout: 15000 })
    const uid = (await teacher.page.textContent('[data-teacher-uid]')).trim()
    await admin('PUT', `teachers/${uid}`, true) // 콘솔에서 하는 등록
    const classId = await seedClass(uid, { pins: { u10801: '1111', u10802: '2222' } }) // 핀을 이미 정한 학생들
    await teacher.page.click('[data-recheck]')
    await teacher.page.click(`[data-class-card="${classId}"] [data-open-lesson]:not([disabled])`)
    await teacher.page.waitForURL(/\/t\/r[a-z0-9]{7}$/, { timeout: 15000 })
    const room = new URL(teacher.page.url()).pathname.split('/').pop()
    await teacher.page.waitForSelector('[data-board-root][data-role="teacher"]', { timeout: 20000 })
    const seeded = await admin('GET', `live/${room}`)
    check('수업을 열면 교사 화면으로 간다. 처음 값: 함께보기·필기 허용 켜짐, until은 앞으로 12시간쯤, 진행하는 화면(host)이 적힌다',
      seeded.follow === true && seeded.allowInk === true && seeded.until > Date.now() + 11 * 3600e3 && typeof seeded.host === 'string' && (await admin('GET', `now/${classId}/room`)) === room,
      JSON.stringify(seeded))

    await openRoom(teacher, 'teacher', room)
    const t0 = await info(teacher.page)
    check('교사 화면: 화이트보드 한 장, 함께보기 스위치 켜짐, 자료 목록 있음',
      t0.role === 'teacher' && t0.materials === 'm1:whiteboard:ready' && (await teacher.page.getAttribute('[data-follow-switch]', 'aria-checked')) === 'true' && (await visible(teacher.page, '[aria-label="자료 목록"]')),
      t0.materials)
    await teacher.page.waitForSelector('[data-presence-count][data-total="3"]', { timeout: 8000 }).catch(() => {})
    await teacher.page.click('[data-lesson-menu-button]')
    check('교사의 위 막대: 반 이름, 접속 인원(0 / 3), [수업 메뉴]에 [게스트]·[수업 끝내기]가 있고, 3번의 방 코드·[학생 주소 복사]는 없다',
      (await teacher.page.textContent('h1')) === '1학년 8반' &&
        (await teacher.page.getAttribute('[data-presence-count]', 'data-online')) === '0' &&
        (await teacher.page.getAttribute('[data-presence-count]', 'data-total')) === '3' &&
        (await count(teacher.page, '[data-guest-button]')) === 1 &&
        (await count(teacher.page, '[data-end-lesson]')) === 1 &&
        (await count(teacher.page, '[data-room-code], [data-copy-address]')) === 0,
      await teacher.page.textContent('[data-lesson-bar]'))
    await teacher.page.click('[data-lesson-menu-button]')

    // ── 2. 학생: 반 주소에서 번호와 핀으로 들어간다 ──
    await enterClass(student, classId, 1, '1111')
    const s0 = await info(student.page)
    check('학생 화면: 주소는 /c/{반} 그대로, 화이트보드, 자료 목록 없음, "선생님 따라보기 중" 표시, 쓸 수 있음',
      new URL(student.page.url()).pathname === `/c/${classId}` && s0.role === 'student' && s0.materials === 'm1:whiteboard:ready' && (await count(student.page, '[aria-label="자료"]')) === 0 && (await visible(student.page, '[data-follow-badge]')) && s0.canWrite && s0.follow,
      `${s0.materials} follow ${s0.follow} canWrite ${s0.canWrite}`)
    const named = await waitFor(async () => (await student.page.textContent('[data-who]')).trim() === '10801 학생01')
    check('학생의 위 막대에 학번과 이름("10801 학생01")이 보이고, 교사의 접속 인원이 1 / 3이 된다',
      named && (await waitFor(async () => (await teacher.page.getAttribute('[data-presence-count]', 'data-online')) === '1')),
      await student.page.textContent('[data-who]'))
    check('학생 화면이 교사가 보는 사각형을 따라 맞춰져 있다', await waitFor(() => followsTeacher(teacher, student)))
    await student.page.click('[data-rail="eraser"]')
    check('학생의 지우개 창에는 All이 없다 (선택, My만)', (await count(student.page, '[data-popup] button:has-text("My")')) === 1 && (await count(student.page, '[data-popup] button:has-text("All")')) === 0)
    await student.page.click('[data-rail="pen"]') // 펜으로 돌아간다 (펜 설정 창이 열린다)
    await student.page.keyboard.press('Escape')

    // ── 3. 교사의 펜 선이 학생 화면에 보인다 ──
    const A = { x: 500, y: 400 }
    const B = { x: 900, y: 520 }
    await penPath(teacher, line(A, B))
    check('교사가 그은 선이 학생의 엔진에 온다', await until(student.page, (i) => i.strokes === 1), `학생 선 ${(await info(student.page)).strokes}개`)
    await frames(student.page)
    check('교사 화면과 학생 화면의 같은 판 자리에 펜 색이 보인다', (await inkAlong(teacher.page, A, B)) === 1 && (await inkAlong(student.page, A, B)) === 1)

    // 긴 선(구불구불): 펜을 떼기 전에 미리 보기가 학생 화면에 나온다 (16.8)
    const wave = Array.from({ length: 70 }, (_, k) => ({ x: 500 + k * 11, y: 720 + 50 * Math.sin(k / 5) }))
    const wavePoints = await penPath(teacher, wave, { stepMs: 20, keepDown: true })
    const firstHalf = async () => {
      const i = await info(student.page)
      const p = toScreen(i, 500, 660)
      return (await capture(student.page)).count({ x: p.x, y: p.y, width: 380 * i.view.s, height: 120 * i.view.s }, near(INK))
    }
    const preview = await waitFor(async () => (await firstHalf()) > 100, 3000)
    const beforeUp = await info(student.page)
    check('긴 선을 긋는 동안(펜을 떼기 전) 학생 화면에 미리 보기가 보인다', preview && beforeUp.strokes === 1, `확정된 선 ${beforeUp.strokes}개, 미리 보기 픽셀 ${await firstHalf()}`)
    await shot(student, '02-student-preview-before-pen-up')
    await penUp(teacher.cdp, wavePoints.at(-1))
    check('펜을 떼면 확정된 선이 된다 (미리 보기는 사라지고 선은 그대로)', (await until(student.page, (i) => i.strokes === 2)) && (await firstHalf()) > 100)

    // ── 4. 학생의 선: 교사 화면에도, 다른 학생 화면에도 보이지 않는다 ──
    const E = { x: 1200, y: 300 }
    const F = { x: 1500, y: 420 }
    await penPath(student, line(E, F))
    await until(student.page, (i) => i.strokes === 3 && !i.unsaved)
    await enterClass(other, classId, 2, '2222')
    await until(other.page, (i) => i.strokes === 2)
    await sleep(300)
    const [ti, oi] = [await info(teacher.page), await info(other.page)]
    const studentLayers = (await admin('GET', `ink/${room}/s/m1/p001`)) ?? {}
    const owners = Object.keys(studentLayers)
    check('학생의 선은 자기 화면에만 있다: 교사 화면·다른 학생 화면의 엔진에도 픽셀에도 없다',
      ti.strokes === 2 && oi.strokes === 2 && (await inkAlong(student.page, E, F)) === 1 && (await inkAlong(teacher.page, E, F)) === 0 && (await inkAlong(other.page, E, F)) === 0,
      `교사 ${ti.strokes}개, 학생2 ${oi.strokes}개`)
    check('학생의 선은 서버의 그 학생 층(학생 키 u10801)에만 저장된다', owners.length === 1 && owners[0] === 'u10801' && Object.keys(studentLayers[owners[0]]).length === 1 && Object.keys(await admin('GET', `ink/${room}/t/m1/p001`)).length === 2)
    await shot(teacher, '03-teacher-whiteboard')
    await shot(student, '04-student-own-stroke')

    // ── 5. PDF: 교사가 더한다 → 학생은 "파일 없는 쪽"에서 교사 필기를 보고, 같은 파일을 열어 붙인다 ──
    await teacher.page.click('button:has-text("자료 추가")')
    await teacher.page.setInputFiles('[data-pdf-input]', pdfFile(3))
    check('교사가 PDF를 더하면 교사는 그 자료로 간다', await until(teacher.page, (i) => i.materialId === 'm2' && i.pageStatus === 'ready', PDF_WAIT_MS), (await info(teacher.page)).materials)
    const gotNoFile = await until(student.page, (i) => i.materialId === 'm2' && i.pageStatus === 'nofile' && i.pageCount === 3)
    check('학생은 그 자료의 "파일 없는 쪽"으로 따라간다: [PDF 파일 열기]와 안내가 보인다',
      gotNoFile && (await visible(student.page, '[data-nofile] button')) && (await student.page.textContent('[data-nofile]')).includes('선생님과 같은 PDF 파일을 이 기기에서 열어 주세요'),
      (await info(student.page)).materials)
    await teacher.page.evaluate(() => window.__board.engine.setPenOption('pen', { width: 10 }))
    const tp = await info(teacher.page)
    const G = onPage(tp, 0.15, 0.2)
    const H = onPage(tp, 0.6, 0.3)
    await penPath(teacher, line(G, H))
    await until(student.page, (i) => i.strokes === 1)
    await until(other.page, (i) => i.materialId === 'm2' && i.strokes === 1)
    await frames(student.page)
    const mid = { x: (G.x + H.x) / 2, y: (G.y + H.y) / 2 }
    const clear = onPage(tp, 0.12, 0.6) // 종이 위의 빈 자리 (안내 상자 밖)
    check('파일 없는 쪽: 흰 종이 위, 교사와 같은 판 자리에 교사의 필기가 보인다',
      (await inkAlong(student.page, G, H)) === 1 && (await colorAt(student.page, clear)) === '#ffffff' && (await info(student.page)).image.w === tp.image.w,
      `빈 자리 ${await colorAt(student.page, clear)}`)
    await shot(student, '05-student-nofile')
    // 다크 모드(강제로 어둡게)인 학생: 종이와 필기의 색은 그대로, 막대와 안내 상자만 어둡다 (10장)
    const darkPic = await capture(other.page, { path: path.join(SHOTS, '06-dark-student-nofile.png') })
    const darkInk = await colorAt(other.page, mid)
    const darkPaper = await colorAt(other.page, clear)
    const bar = darkPic.px(640, 6)
    check('다크 모드 학생: 종이 #ffffff, 필기 #2e3542 그대로이고 위 막대는 어둡다', darkPaper === '#ffffff' && colorNear(darkInk, INK, 2) && bar[0] + bar[1] + bar[2] < 300, `종이 ${darkPaper}, 필기 ${darkInk}, 위 막대 ${bar}`)

    await other.page.setInputFiles('[data-attach-input]', pdfFile(2))
    check('쪽수가 다른 PDF는 붙지 않고 알려 준다', (await until(other.page, (i) => i.notice.length > 0)) && (await info(other.page)).pageStatus === 'nofile', (await info(other.page)).notice)
    // 학생은 [PDF 파일 열기]를 눌러 고른다. 파일 고르는 창이 떠 있는 동안은 창이 선택되어 있지 않아도 "화면 벗어남"으로 치지 않는다 (17.6)
    const myPresence = async () => Object.values((await admin('GET', `presence/${room}/u10801`)) ?? {})[0]
    const setFocused = (focused) =>
      student.page.evaluate((f) => {
        document.hasFocus = () => f
        window.dispatchEvent(new Event(f ? 'focus' : 'blur'))
      }, focused)
    const chooserOpens = student.page.waitForEvent('filechooser')
    await student.page.click('[data-nofile] button')
    const chooser = await chooserOpens
    await setFocused(false)
    await sleep(3600)
    const quietWhilePicking = (await myPresence())?.away === false
    await chooser.setFiles(pdfFile(3))
    const attached = await until(student.page, (i) => i.pageStatus === 'ready', PDF_WAIT_MS)
    const awayAfterPicking = await waitFor(async () => (await myPresence())?.away === true, 6000) // 창이 닫힌 뒤에도 돌아오지 않으면 그때부터 잰다
    await setFocused(true)
    check('파일 고르는 창이 떠 있는 3초 남짓 동안은 "화면 벗어남"이 아니고, 창이 닫힌 뒤에도 돌아오지 않으면 벗어난 것이 되며, 돌아오면 바로 풀린다',
      quietWhilePicking && awayAfterPicking && (await waitFor(async () => (await myPresence())?.away === false, 3000)),
      `고르는 중 ${quietWhilePicking}, 닫힌 뒤 ${awayAfterPicking}`)
    await frames(student.page)
    await sleep(200)
    check('같은 PDF를 열면 종이에 그 쪽의 그림이 나오고(가운데 파란 띠, 바탕색) 안내 상자는 사라진다. 필기는 그대로',
      attached && (await colorAt(student.page, onPage(tp, 0.5, 0.5))) === '#0000ff' && colorNear(await colorAt(student.page, clear), '#ffe6e6', 2) && (await count(student.page, '[data-nofile]')) === 0 && (await inkAlong(student.page, G, H)) === 1,
      `가운데 ${await colorAt(student.page, onPage(tp, 0.5, 0.5))}, 바탕 ${await colorAt(student.page, clear)}`)
    await shot(student, '07-student-pdf-attached')

    // ── 6. 함께보기: 쪽 넘김·확대를 따라간다, 학생이 움직여도 교사가 움직이면 돌아온다 ──
    await teacher.page.click('[data-page-btn="next"]')
    check('교사가 쪽을 넘기면 학생도 넘어가고 보기를 따라 맞춘다', (await until(student.page, (i) => i.pageIndex === 1)) && (await waitFor(() => followsTeacher(teacher, student))))
    check('함께보기 중인 학생: 넘김 버튼·쪽 번호 입력칸·회전 버튼 없이 쪽 번호만 보인다',
      (await count(student.page, '[data-page-btn]')) === 0 && (await count(student.page, '[data-footer-chip] input, [data-footer-chip] button')) === 0 && (await student.page.textContent('[data-footer-chip]')).replace(/\s/g, '') === '2/3')
    await teacher.page.click('[data-rail="zoomIn"]')
    await teacher.page.click('[data-rail="zoomIn"]')
    const zoomed = await waitFor(() => followsTeacher(teacher, student))
    const sv = await info(student.page)
    check('교사가 확대하면 학생의 보기가 followRect(교사 사각형, 학생 화면)이 된다', zoomed, `학생 배율 ${sv.view.s.toFixed(3)}, 교사 배율 ${(await info(teacher.page)).view.s.toFixed(3)}`)
    await shot(teacher, '08-teacher-zoomed')
    await shot(student, '09-student-follows-zoom')
    await fingerDrag(student.cdp, { x: 600, y: 400 }, { x: 760, y: 480 })
    const away = await info(student.page)
    check('학생이 손가락으로 움직이면 따라보기에서 벗어난다 (표시는 그대로)', !away.following && Math.abs(away.view.tx - sv.view.tx) > 50 && (await visible(student.page, '[data-follow-badge]')), `이동 ${(away.view.tx - sv.view.tx).toFixed(0)}px`)
    await teacher.page.click('[data-rail="zoomOut"]')
    check('교사가 화면을 움직이면 학생이 교사의 보기로 돌아온다', await waitFor(() => followsTeacher(teacher, student)))

    await teacher.page.click('[data-follow-switch]')
    const freed = await until(student.page, (i) => !i.follow)
    // 엔진의 값이 바뀐 뒤 화면이 다시 그려질 때까지 잠깐 걸릴 수 있다
    const freeCounts = async () => [await count(student.page, '[data-follow-badge]'), await count(student.page, '[data-page-btn]'), await count(student.page, '[data-footer-chip] input'), await count(student.page, '[data-footer-chip] button')].join()
    check('함께보기를 끄면 학생에게 넘김 버튼과 쪽 번호 입력칸이 생긴다 (회전 버튼은 없다)', freed && (await waitFor(async () => (await freeCounts()) === '0,2,1,0', 2000)), await freeCounts())
    await student.page.click('[data-page-btn="next"]')
    await until(student.page, (i) => i.pageIndex === 2)
    await sleep(300)
    check('함께보기가 꺼져 있으면 학생이 혼자 쪽을 넘긴다 (교사는 그대로)', (await info(student.page)).pageIndex === 2 && (await info(teacher.page)).pageIndex === 1)
    // 2026-12-03 사용자 요청: 함께보기가 꺼지면 학생에게도 자료 목록이 보이고 고를 수 있다("+ 자료 추가"는 없다)
    const studentList = await waitFor(async () => (await count(student.page, '[data-material]')) >= 2, 3000)
    check('함께보기가 꺼지면 학생에게 자료 목록이 보이고 "+ 자료 추가"는 없다', studentList && (await count(student.page, 'button:has-text("자료 추가")')) === 0, `${await count(student.page, '[data-material]')}개`)
    await student.page.click('[data-material="m1"]')
    const picked = await until(student.page, (i) => i.materialId === 'm1')
    check('학생이 자료 목록에서 다른 자료를 고른다 (교사는 그대로)', picked && (await info(teacher.page)).materialId === 'm2')
    await teacher.page.click('[data-follow-switch]')
    check('함께보기를 다시 켜면 학생의 자료 목록이 사라진다', await waitFor(async () => (await count(student.page, '[data-material]')) === 0, 3000))
    await teacher.page.click('[data-follow-switch]')
    await until(student.page, (i) => !i.follow)
    await student.page.click('[data-material="m1"]')
    await until(student.page, (i) => i.materialId === 'm1')
    await student.page.click('[data-material="m2"]')
    const backTo = await until(student.page, (i) => i.materialId === 'm2' && i.pageIndex === 1)
    await student.page.click('[data-page-btn="next"]')
    check('학생이 자료를 오가면 그 자료에서 보던 쪽으로 돌아가고, 쪽 넘김 버튼이 가리지 않는다', backTo && (await until(student.page, (i) => i.pageIndex === 2)))
    await teacher.page.click('[data-follow-switch]')
    check('함께보기를 다시 켜면 학생이 교사의 쪽과 보기로 돌아온다', (await until(student.page, (i) => i.follow && i.pageIndex === 1)) && (await waitFor(() => followsTeacher(teacher, student))))

    // ── 7. 필기 허용 끄기 / 켜기 ──
    await lessonMenu(teacher.page, '[aria-label="설정"]')
    await teacher.page.click('[data-allow-ink]')
    const locked = await until(student.page, (i) => !i.canWrite)
    await frames(student.page)
    const lockedInfo = await info(student.page)
    check('필기 허용을 끄면 학생 툴바에 화면 이동과 확대 3개만 남고, 도구 바로가기 막대가 없어지고, 알림이 뜬다',
      locked && lockedInfo.tool === 'move' && (await railIds(student.page)) === 'move,zoomIn,fit,zoomOut' && (await count(student.page, '[aria-label="도구 바로가기"]')) === 0 && lockedInfo.notice.includes('잠갔어요'),
      `${await railIds(student.page)} / ${lockedInfo.notice}`)
    await shot(student, '10-student-locked')
    const P = onPage(tp, 0.2, 0.75)
    const Q = onPage(tp, 0.5, 0.8)
    await penPath(student, line(P, Q))
    await sleep(400)
    check('잠긴 동안 학생의 펜은 아무것도 쓰지 않는다', (await info(student.page)).strokes === 0 && (await admin('GET', `ink/${room}/s/m2`)) === null)
    await teacher.page.click('[data-allow-ink]')
    await teacher.page.click('[data-lesson-menu-button]') // 설정 메뉴를 닫는다
    const unlocked = await until(student.page, (i) => i.canWrite && i.tool === 'pen')
    await teacher.page.click('[data-rail="fit"]') // 학생이 펜으로 화면을 끌어 놓았으므로, 교사가 움직여 학생을 다시 데려온다
    await waitFor(() => followsTeacher(teacher, student))
    await frames(student.page)
    await penPath(student, line(P, Q))
    check('다시 켜면 쓰던 도구(펜)로 돌아오고 쓸 수 있다', unlocked && (await until(student.page, (i) => i.strokes === 1 && !i.unsaved)) && (await railIds(student.page)).startsWith('pen,highlighter,eraser,move'), await railIds(student.page))

    // ── 8. 끊김: 2초 넘게 끊기면 띠, 그동안 쓴 것은 다시 연결되면 저장된다 ──
    const beforeCut = (await info(student.page)).strokes
    await setOnline(teacher.page, false)
    const cut = await until(teacher.page, (i) => !i.connected)
    await teacher.page.waitForSelector('[data-band]', { timeout: 5000 }).catch(() => {})
    const R = onPage(tp, 0.65, 0.7)
    const S = onPage(tp, 0.9, 0.85)
    await penPath(teacher, line(R, S))
    await frames(teacher.page)
    const bandText = (await count(teacher.page, '[data-band]')) ? await teacher.page.textContent('[data-band]') : ''
    check('교사의 연결이 끊기면 띠가 뜨고, 그동안 쓴 선은 "저장 대기"로 센다', cut && bandText.includes('연결이 끊겼어요') && /저장 대기 [1-9]\d*개/.test(bandText) && (await info(teacher.page)).unsaved, bandText)
    await shot(teacher, '11-teacher-offline-band')
    await teacher.page.click('button:has-text("나가기")')
    const asked = (await count(teacher.page, '[data-dialog]')) === 1 && (await teacher.page.textContent('[data-dialog]')).includes('아직 저장되지 않은 필기가 있어요')
    await teacher.page.click('[data-dialog] button:has-text("취소")')
    check('저장되지 않은 필기가 있을 때 나가려 하면 묻는다', asked && new URL(teacher.page.url()).pathname === `/t/${room}`)
    await setOnline(teacher.page, true)
    check('다시 연결되면 띠가 사라지고, 끊긴 동안 쓴 선이 학생에게 간다',
      (await until(teacher.page, (i) => i.connected && !i.unsaved, 10000)) && (await until(student.page, (i) => i.strokes === beforeCut + 1)) && (await count(teacher.page, '[data-band]')) === 0,
      `학생 선 ${(await info(student.page)).strokes}개`)

    // ── 9. 새로고침: 필기가 남아 있고, 교사는 보던 쪽으로 돌아온다 ──
    const tBefore = await info(teacher.page)
    const sBefore = await info(student.page)
    await openRoom(teacher, 'teacher', room)
    const tBack = await until(teacher.page, (i) => i.materialId === 'm2' && i.pageIndex === tBefore.pageIndex && i.strokes === tBefore.strokes)
    const tAfter = await info(teacher.page)
    check('교사 새로고침: 보던 자료·쪽으로 돌아오고 필기가 남아 있다. PDF는 "파일 없음"이 되어 다시 열라고 안내한다',
      tBack && tAfter.pageStatus === 'nofile' && (await visible(teacher.page, '[data-nofile] button')) && (await visible(teacher.page, '[data-nofile-mark]')) && (await inkAlong(teacher.page, R, S)) === 1,
      `${tAfter.materialId} ${tAfter.pageIndex + 1}쪽, 선 ${tAfter.strokes}개 (전 ${tBefore.strokes}개), ${tAfter.materials}`)
    await shot(teacher, '12-teacher-after-reload')
    await openRoom(student, 'student', classId)
    check('학생 새로고침: 번호·핀을 다시 묻지 않고 바로 들어가고, 교사의 필기와 내 필기가 남아 있다',
      (await until(student.page, (i) => i.materialId === 'm2' && i.pageIndex === sBefore.pageIndex && i.strokes === sBefore.strokes)) && (await waitFor(async () => (await inkAlong(student.page, P, Q)) === 1 && (await inkAlong(student.page, R, S)) === 1)),
      `선 ${(await info(student.page)).strokes}개 (전 ${sBefore.strokes}개)`)
    await teacher.page.setInputFiles('[data-attach-input]', pdfFile(3))
    check('교사가 같은 PDF를 다시 열면 종이 그림이 돌아온다', (await until(teacher.page, (i) => i.pageStatus === 'ready', PDF_WAIT_MS)) && (await count(teacher.page, '[data-nofile-mark]')) === 0)

    // ── 10. 학생은 교사 층과 수업 값을 쓰지 못한다 (서버가 거절한다) ──
    const beforeHack = Object.keys(await admin('GET', `ink/${room}/t/m1/p001`)).length
    const hackInk = await tryWrite(student.page, `ink/${room}/t/m1/p001/-TestHack00000000000`, '1p------0-AA')
    const hackLive = await tryWrite(student.page, `live/${room}/allowInk`, false)
    check('학생이 교사 층에 선을 쓰거나 "필기 허용"을 바꾸려 하면 서버가 거절한다',
      /permission/i.test(hackInk) && /permission/i.test(hackLive) && Object.keys(await admin('GET', `ink/${room}/t/m1/p001`)).length === beforeHack && (await admin('GET', `live/${room}/allowInk`)) === true,
      `${hackInk} / ${hackLive}`)

    // ── 11. 자료가 아직 없는 수업: 학생은 기다리다가 자료가 생기면 들어간다 ──
    const waiter = await newEnv(browser, '기다리는 학생')
    const class2 = await seedClass(uid, { p: '109', o: 9, students: { u10901: '학생11' }, pins: { u10901: '3333' } })
    const room2 = await seedLesson(uid, class2)
    await admin('DELETE', `meta/${room2}/mats`)
    await waiter.page.goto(`${BASE_URL}/c/${class2}?emu=1&debug=1`)
    await waiter.page.waitForSelector('[data-entry-screen="entry"]', { timeout: 15000 })
    await waiter.page.fill('[data-entry-number]', '1')
    await waiter.page.fill('[data-entry-pin]', '3333')
    await waiter.page.click('[data-entry-submit]')
    await waiter.page.waitForSelector('[data-room-loading="waiting"]', { timeout: 15000 })
    const waitingText = await waiter.page.textContent('h1')
    await admin('PUT', `meta/${room2}/mats/m1`, '{"k":"w","t":"화이트보드","o":1}')
    await boardReady(waiter, 'student')
    check('자료가 아직 없는 수업: 학생은 "선생님이 수업을 준비하고 있어요"에서 기다리다가, 자료가 생기면 들어간다',
      waitingText.includes('선생님이 수업을 준비하고 있어요') && (await info(waiter.page)).materials === 'm1:whiteboard:ready', (await info(waiter.page)).materials)
    // 방만 지워지고 "열린 수업" 표시는 남은 경우: 빈 판서 화면에 남지 않고, 몇 번 다시 해 본 뒤 알려 준다
    await adminPatch({ [`rooms/${room2}`]: null, [`meta/${room2}`]: null, [`live/${room2}`]: null })
    check('수업 표시는 남았는데 방이 지워졌으면 판서 화면이 닫히고 "수업에 들어가지 못했어요"와 [다시 시도]가 나온다',
      (await waiter.page.waitForSelector('[data-entry-screen="stuck"] button', { timeout: 15000 }).then(() => true, () => false)) && (await count(waiter.page, '[data-board-root]')) === 0)
    await waiter.context.close()

    // ── 12. 나가기, 수업(방)이 지워질 때 ──
    await teacher.page.click('button:has-text("나가기")')
    await teacher.page.waitForSelector('[data-teacher-home]', { timeout: 10000 })
    check('교사의 [나가기]: 저장이 끝났으면 묻지 않고 내 반(/t)으로 간다. 수업은 열린 채다', new URL(teacher.page.url()).pathname === '/t' && (await admin('GET', `now/${classId}/room`)) === room)
    await openRoom(teacher, 'teacher', room)
    // 방 지우기(deleteRoom)가 지우는 것을 그대로 지운다: 방·자료·필기·수업 값과, 열린 수업 표시·표·자리
    const wipe = {}
    for (const top of ['rooms', 'meta', 'live', 'wet', 'ink', 'presence']) wipe[`${top}/${room}`] = null
    for (const top of ['now', 'members', 'holder']) wipe[`${top}/${classId}`] = null
    await adminPatch(wipe)
    const teacherClosed = await teacher.page.waitForSelector('[data-room-error="closed"]', { timeout: 8000 }).then(() => true, () => false)
    check('수업(방)이 지워지면 안에 있던 교사는 판서 화면이 닫히고 "수업이 끝났어요"를 본다', teacherClosed && (await teacher.page.textContent('h1')).includes('수업이 끝났어요') && (await count(teacher.page, '[data-board-root]')) === 0)
    const sawEnded = await other.page.waitForSelector('[data-entry-screen="ended"]', { timeout: 8000 }).then(() => true, () => false)
    const backToClosed = await other.page.waitForSelector('[data-entry-screen="entry"] [data-entry-idle]', { timeout: 8000 }).then(() => true, () => false)
    const closedText = (await other.page.locator('main').innerText()).replace(/\s+/g, ' ')
    check('안에 있던 학생은 "수업이 끝났어요"를 본 뒤 "지금은 수업이 없어요" 입장 화면으로 간다 (20.4. 개발자용 문구 없음)',
      sawEnded && backToClosed && (await count(other.page, '[data-board-root]')) === 0 && !/Firebase|규칙|콘솔|권한/.test(closedText),
      closedText.slice(0, 80))
    await shot(other, '13-student-after-room-deleted')

    const errors = [...teacher.errors, ...student.errors, ...other.errors]
    check('콘솔 오류·경고 없음', errors.length === 0, errors.slice(0, 6).join(' | ').slice(0, 900))
  } catch (error) {
    check('시험이 도중에 멈췄다', false, String(error?.stack ?? error).slice(0, 700))
  } finally {
    await browser.close()
  }
  report('실시간 수업 (교사·학생, 에뮬레이터)')
}

await main()
