// 차시 수업 시험 (docs/board-design.md 18.4, 18.5): 대기 화면 → [수업 시작] → 판서, 유튜브·웹 주소 자료 (교사·학생, 에뮬레이터).
// 대기 화면(카운트다운·공지), 학생은 started를 못 씀, 새로고침해도 대기, [수업 시작] → 두 화면 모두 판서, 유튜브 자료 → 학생 화면에 영상 틀,
// 웹 주소 카드, 링크 쪽의 펜은 아무 일도 안 함, 화이트보드로 돌아오면 필기, "+ 자료 추가"의 유튜브·웹 URL 창, started 없는 방은 바로 판서,
// 판서 연습(/board)에도 같은 링크 자료.
// 유튜브·영상 그림 주소는 이 시험 안에서 가짜 응답으로 바꾼다(밖으로 요청을 보내지 않는다).
// 실행 (저장소 폴더에서. 개발 서버가 http://localhost:5180 에 떠 있어야 한다):
//   npx firebase emulators:exec --only database,auth --project demo-relearning "node tests/e2e/lesson-room.mjs"
// 이름은 모두 가짜다(학생01).
import fs from 'node:fs'
import path from 'node:path'
import { admin, adminPatch, joinCode, seedClass, seedLesson } from '../rtdb/kit.js'
import { BASE_URL, createChecker, materialDrawer, launch, newTabletContext, penStroke, sleep, watchConsole } from './lib.mjs'

const SHOTS = process.env.BOARD_SHOTS || path.join(process.env.TEMP || '.', 'lesson-room-shots')
fs.mkdirSync(SHOTS, { recursive: true })
const { check, report } = createChecker()

const RUN = Math.random().toString(36).slice(2, 8)
const VIDEO = 'dQw4w9WgXcQ'
const WEB_URL = 'https://contents.history.go.kr/'
const MATS = {
  m1: '{"k":"w","t":"화이트보드","o":1}',
  m2: `{"k":"y","t":"3·1 운동 영상","u":"https://www.youtube.com/watch?v=${VIDEO}","o":2}`,
  m3: `{"k":"u","t":"우리역사넷","u":"${WEB_URL}","o":3}`,
}

async function waitFor(fn, ms = 5000) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (await fn()) return true
    await sleep(40)
  }
  return false
}

const frames = (page) => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
const count = (page, sel) => page.locator(sel).count()
const text = (page, sel) => page.locator(sel).first().innerText()

/** 엔진의 지금 모습 */
const info = (page) =>
  page.evaluate(() => {
    const engine = window.__board.engine
    const d = engine.getDebugStats()
    const s = engine.getState()
    const r = document.querySelector('[data-live-canvas]').getBoundingClientRect()
    return { box: { x: r.x, y: r.y }, view: d.view, strokes: d.scene.strokes, materialId: s.materialId, pageStatus: s.page.status, link: s.link, unsaved: s.unsaved, materials: s.materials.map((m) => `${m.id}:${m.kind}`).join() }
  })
const until = (page, test, ms) => waitFor(async () => test(await info(page)), ms)
const toScreen = (i, bx, by) => ({ x: i.box.x + bx * i.view.s + i.view.tx, y: i.box.y + by * i.view.s + i.view.ty })
const line = (a, b, n = 12) => Array.from({ length: n }, (_, k) => ({ x: a.x + ((b.x - a.x) * k) / (n - 1), y: a.y + ((b.y - a.y) * k) / (n - 1) }))
async function penPath(env, a, b) {
  const i = await info(env.page)
  await penStroke(env.cdp, line(a, b).map((p) => toScreen(i, p.x, p.y)))
}

async function boardReady(env, role) {
  await env.page.waitForSelector(`[data-board-root][data-role="${role}"]`, { timeout: 20000 })
  await env.page.waitForFunction(() => window.__board?.engine.getDebugStats().stage?.w > 0)
  await env.page.addStyleTag({ content: '[data-debug-panel] { display: none !important }' })
  await frames(env.page)
}

/** 그 탭에서 앱이 쓰는 SDK로 DB에 직접 써 본다. 'ok' 또는 거절된 까닭 */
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

async function newEnv(browser, label) {
  const context = await newTabletContext(browser)
  // 유튜브 영상 틀과 영상 그림: 밖으로 나가지 않게 가짜로 답한다
  await context.route(/youtube-nocookie\.com|youtube\.com/, (route) => route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>영상</title><body style="background:#222"></body>' }))
  await context.route(/i\.ytimg\.com/, (route) =>
    route.fulfill({ status: 200, contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"><rect width="320" height="180" fill="#c33"/></svg>' }),
  )
  const page = await context.newPage()
  const cdp = await context.newCDPSession(page)
  // 걸러 내는 콘솔 글: 리액트 안내, 이 시험이 일부러 보내는 거절될 쓰기, 로그인 부품의 바쁜 PC 경고
  const errors = watchConsole(page, label, { ignore: ['Download the React DevTools', '/started failed: permission_denied', 'cross-tab polling failed'] })
  return { context, page, cdp, errors, label }
}

async function main() {
  if (!(await admin('GET', 'teachers').then(() => true, () => false))) {
    console.error('Firebase 에뮬레이터가 켜져 있어야 합니다.\n  npx firebase emulators:exec --only database,auth --project demo-relearning "node tests/e2e/lesson-room.mjs"')
    process.exit(1)
  }
  const browser = await launch()
  try {
    const teacher = await newEnv(browser, '교사')
    const student = await newEnv(browser, '학생')
    const shot = (env, name) => env.page.screenshot({ path: path.join(SHOTS, `${name}.png`) })

    // ── 준비: 교사 로그인·등록, 반, 차시 수업의 방(시작 전, 자료 셋, 대기 화면 정보) ──
    await teacher.page.goto(`${BASE_URL}/t?emu=1&as=lesson${RUN}`)
    await teacher.page.click('[data-sign-in]')
    await teacher.page.waitForSelector('[data-teacher-uid]', { timeout: 15000 })
    const uid = (await teacher.page.textContent('[data-teacher-uid]')).trim()
    await admin('PUT', `teachers/${uid}`, true)
    await admin('PUT', `mine/${uid}/join`, joinCode()) // 학생 입장 QR의 주소
    const classId = await seedClass(uid, { pins: { u10801: '1111' } })
    const room = await seedLesson(uid, classId, { started: false })
    const at = Date.now() + 10 * 60 * 1000
    const notice = '교과서 120쪽을 펴 두세요.'
    const topic = '3·1 운동의 배경과 전개를 알아본다.'
    await adminPatch({
      [`meta/${room}/mats/m2`]: MATS.m2,
      [`meta/${room}/mats/m3`]: MATS.m3,
      [`meta/${room}/info`]: JSON.stringify({ t: '한국사2. 3·1 운동', no: 6, topic, notice, at }),
    })

    // ── 1. 대기 화면: 교사 ──
    await teacher.page.goto(`${BASE_URL}/t/${room}?emu=1&debug=1`)
    await teacher.page.waitForSelector('[data-waiting="teacher"]', { timeout: 20000 })
    await teacher.page.waitForSelector('[data-countdown]', { timeout: 8000 })
    const tCount = await teacher.page.getAttribute('[data-countdown]', 'data-countdown')
    check('교사 대기 화면: 남은 시간(분:초), 수업명·차시, 학습 주제, 공지, [수업 시작]·[나가기], 판서 화면(엔진)은 아직 없다',
      /^(09:5\d|10:00)$/.test(tCount) &&
        (await text(teacher.page, '[data-wait-title]')).replace(/\s+/g, ' ') === '6차시 한국사2. 3·1 운동' &&
        (await text(teacher.page, '[data-wait-topic]')) === topic &&
        (await text(teacher.page, '[data-wait-notice]')) === notice &&
        (await count(teacher.page, '[data-start-lesson]')) === 1 &&
        (await count(teacher.page, '[data-wait-exit]')) === 1 &&
        (await count(teacher.page, '[data-board-root]')) === 0 &&
        (await teacher.page.evaluate(() => !window.__board)),
      tCount)
    await sleep(1100)
    check('카운트다운이 1초마다 줄어든다', (await teacher.page.getAttribute('[data-countdown]', 'data-countdown')) !== tCount)
    check('교사 대기 화면에 접속 현황 패널(미접속 3명)과 학생 입장 QR이 있다',
      (await teacher.page.waitForSelector('[data-presence-panel] [data-group="absent"] [data-presence-row]', { timeout: 8000 }).then(() => true, () => false)) &&
        (await count(teacher.page, '[data-presence-row]')) === 3 &&
        (await teacher.page.waitForSelector('[data-join-qr] svg', { timeout: 8000 }).then(() => true, () => false)) &&
        (await count(teacher.page, '[data-big-qr]')) === 1)

    // ── 2. 대기 화면: 학생 ──
    await student.page.goto(`${BASE_URL}/c/${classId}?emu=1&debug=1`)
    await student.page.waitForSelector('[data-entry-screen="entry"]', { timeout: 15000 })
    await student.page.fill('[data-entry-number]', '1')
    await student.page.fill('[data-entry-pin]', '1111')
    await student.page.click('[data-entry-submit]')
    await student.page.waitForSelector('[data-waiting="student"]', { timeout: 20000 })
    await student.page.waitForSelector('[data-countdown]', { timeout: 8000 })
    const sText = (await student.page.locator('[data-waiting]').innerText()).replace(/\s+/g, ' ')
    check('학생 대기 화면: 남은 시간, 공지, 학습 주제, "선생님이 수업을 시작하면 바로 시작돼요", 이름표, 판서 화면 없음',
      /^(09:\d\d|10:00)$/.test(await student.page.getAttribute('[data-countdown]', 'data-countdown')) &&
        (await text(student.page, '[data-wait-notice]')) === notice &&
        (await text(student.page, '[data-wait-topic]')) === topic &&
        (await text(student.page, '[data-wait-lead]')) === '선생님이 수업을 시작하면 바로 시작돼요.' &&
        (await text(student.page, '[data-who]')).trim() === '10801 학생01' &&
        (await count(student.page, '[data-board-root]')) === 0 &&
        !/Firebase|규칙|콘솔/.test(sText),
      sText.slice(0, 160))
    check('대기 중에도 학생의 접속 기록이 쓰여 교사의 접속 현황에 "접속"으로 보인다',
      await teacher.page.waitForSelector('[data-presence-row="u10801"][data-state="on"]', { timeout: 10000 }).then(() => true, () => false))
    await shot(teacher, '01-teacher-waiting')
    await shot(student, '02-student-waiting')
    const denied = await tryWrite(student.page, `live/${room}/started`, true)
    check('학생은 live/{방}/started를 쓰지 못한다', denied !== 'ok' && (await admin('GET', `live/${room}/started`)) === false, denied)

    // ── 3. 새로고침해도 대기 화면 ──
    await student.page.reload()
    await teacher.page.reload()
    const stillWaiting =
      (await student.page.waitForSelector('[data-waiting="student"]', { timeout: 20000 }).then(() => true, () => false)) &&
      (await teacher.page.waitForSelector('[data-waiting="teacher"]', { timeout: 20000 }).then(() => true, () => false))
    check('대기 중에 새로고침해도 교사·학생 모두 대기 화면이다 (판서 화면 없음)', stillWaiting && (await count(student.page, '[data-board-root]')) === 0 && (await count(teacher.page, '[data-board-root]')) === 0)

    // ── 4. [수업 시작] → 두 화면 모두 판서 ──
    await teacher.page.click('[data-start-lesson]')
    await boardReady(teacher, 'teacher')
    await boardReady(student, 'student')
    check('[수업 시작]: started가 true가 되고 교사·학생 화면이 판서로 바뀐다 (학생은 저절로)',
      (await admin('GET', `live/${room}/started`)) === true && (await count(student.page, '[data-waiting]')) === 0 && (await info(student.page)).materials === 'm1:whiteboard,m2:youtube,m3:link')

    // ── 5. 자료함 서랍의 작은 그림 ──
    await materialDrawer(teacher.page)
    await teacher.page.waitForFunction(() => document.querySelector('[data-material-card="m2"] img[data-link-thumb="youtube"]')?.complete, null, { timeout: 8000 }).catch(() => {})
    const thumbs = await teacher.page.evaluate(() => ({
      img: document.querySelector('[data-material-card="m2"] img[data-link-thumb="youtube"]')?.getAttribute('src') ?? '',
      loaded: document.querySelector('[data-material-card="m2"] img[data-link-thumb="youtube"]')?.naturalWidth ?? 0,
      link: document.querySelector('[data-material-card="m3"] [data-link-thumb="link"]')?.innerText ?? '',
    }))
    check('자료 목록: 유튜브는 영상 그림(i.ytimg.com, 영상 ID만), 웹 주소는 링크 표시와 사이트 이름', thumbs.img === `https://i.ytimg.com/vi/${VIDEO}/mqdefault.jpg` && thumbs.link.includes('contents.history.go.kr'), JSON.stringify(thumbs))
    await materialDrawer(teacher.page, false)

    // ── 6. 교사가 유튜브 자료를 고르면 학생 화면에도 같은 영상 틀 ──
    await teacher.page.click('[data-material="m2"]')
    const frameOf = (page) =>
      page.evaluate(() => {
        const f = document.querySelector('iframe[data-youtube-frame]')
        return f ? { src: f.getAttribute('src'), allow: f.getAttribute('allow'), ref: f.getAttribute('referrerpolicy'), w: f.clientWidth, h: f.clientHeight } : null
      })
    const gotFrame = await student.page.waitForSelector('iframe[data-youtube-frame]', { timeout: 8000 }).then(() => true, () => false)
    const sf = await frameOf(student.page)
    const tf = await frameOf(teacher.page)
    check('교사가 유튜브 자료로 가면 학생 화면에 같은 영상 틀이 뜬다 (학생은 youtube-nocookie, 선생님은 프리미엄 로그인이 통하는 youtube.com 틀, 전체 화면 허용, 16:9)',
      gotFrame && sf.src === `https://www.youtube-nocookie.com/embed/${VIDEO}` && tf?.src === `https://www.youtube.com/embed/${VIDEO}` && sf.allow === 'encrypted-media; picture-in-picture; fullscreen' && sf.ref === 'strict-origin-when-cross-origin' && Math.abs(sf.w / sf.h - 16 / 9) < 0.02,
      JSON.stringify(sf))
    const si = await info(student.page)
    check('학생 엔진: 자료 m2, page.status "link", link 상태에 영상 ID', si.materialId === 'm2' && si.pageStatus === 'link' && si.link?.videoId === VIDEO, JSON.stringify(si.link))
    const railPen = await teacher.page.evaluate(() => ['pen', 'highlighter', 'eraser', 'more', 'move'].map((id) => document.querySelector(`[data-rail="${id}"]`)?.disabled ?? 'none').join())
    check('링크 자료를 보는 동안 툴바는 남고 쓰기 도구(펜·형광펜·지우개·더 보기)만 잠긴다', railPen === 'true,true,true,true,false', railPen)
    await shot(student, '03-student-youtube')

    // ── 7. 링크 쪽에서는 펜이 아무 일도 하지 않는다 (덮은 화면 위에서도, 그 화면을 걷어 내고 캔버스에 직접 대도) ──
    await penPath(student, { x: 300, y: 300 }, { x: 900, y: 700 })
    await penPath(teacher, { x: 300, y: 300 }, { x: 900, y: 700 })
    const hide = await student.page.addStyleTag({ content: '[data-link-view] { display: none !important }' })
    const hideT = await teacher.page.addStyleTag({ content: '[data-link-view] { display: none !important }' })
    await penPath(student, { x: 400, y: 300 }, { x: 1000, y: 700 })
    await penPath(teacher, { x: 400, y: 300 }, { x: 1000, y: 700 })
    await sleep(400)
    const [ti, sj] = [await info(teacher.page), await info(student.page)]
    const m2ink = [await admin('GET', `ink/${room}/t/m2`), await admin('GET', `ink/${room}/s/m2`)].find((v) => v !== null) ?? null
    check('링크 쪽에 펜을 대도 선이 생기지 않는다 (교사·학생, DB에도 없음)', ti.strokes === 0 && sj.strokes === 0 && m2ink === null, `${ti.strokes} / ${sj.strokes} / ${JSON.stringify(m2ink)}`)
    await hide.evaluate((el) => el.remove())
    await hideT.evaluate((el) => el.remove())

    // ── 8. 웹 주소 카드 ──
    await teacher.page.click('[data-material="m3"]')
    const gotCard = await student.page.waitForSelector('[data-link-card]', { timeout: 8000 }).then(() => true, () => false)
    check('교사가 웹 주소 자료로 가면 학생 화면에 제목·주소 카드와 [새 창에서 열기]가 뜬다 (영상 틀은 사라짐)',
      gotCard && (await text(student.page, '[data-link-address]')) === WEB_URL && (await text(student.page, '[data-link-card] h2')) === '우리역사넷' && (await count(student.page, '[data-open-link]')) === 1 && (await count(student.page, 'iframe[data-youtube-frame]')) === 0)
    await student.page.evaluate(() => {
      window.__opened = []
      window.open = (...args) => void window.__opened.push(args)
    })
    await student.page.click('[data-open-link]')
    const opened = await student.page.evaluate(() => window.__opened)
    check('[새 창에서 열기]는 그 주소를 새 창으로 연다 (noopener)', JSON.stringify(opened) === JSON.stringify([[WEB_URL, '_blank', 'noopener']]), JSON.stringify(opened))
    await shot(student, '04-student-link-card')

    // ── 9. 화이트보드로 돌아오면 필기가 된다 ──
    await teacher.page.click('[data-material="m1"]')
    await until(student.page, (i) => i.materialId === 'm1' && i.link === null)
    await frames(teacher.page)
    await penPath(teacher, { x: 500, y: 400 }, { x: 900, y: 520 })
    check('화이트보드로 돌아오면 교사의 선이 학생 화면에 온다', await until(student.page, (i) => i.strokes === 1), `학생 선 ${(await info(student.page)).strokes}개`)
    await penPath(student, { x: 500, y: 700 }, { x: 900, y: 800 })
    check('학생도 화이트보드에 다시 쓴다', await until(student.page, (i) => i.strokes === 2 && !i.unsaved))

    // ── 10. "+ 자료 추가"의 웹 URL·유튜브 창 ──
    await teacher.page.click('button:has-text("자료 추가")')
    await teacher.page.click('[data-add-link="link"]')
    await teacher.page.fill('[data-link-url]', 'http://example.com')
    await teacher.page.click('[data-link-submit]')
    const urlError = await text(teacher.page, '[data-link-error]').catch(() => '')
    await teacher.page.fill('[data-link-url]', 'example.org/page')
    await teacher.page.fill('[data-link-title]', '예시 자료')
    await teacher.page.click('[data-link-submit]')
    const added = await until(teacher.page, (i) => i.materialId === 'm4' && i.link?.kind === 'link')
    check('웹 URL 창: http 주소는 links.js의 안내로 거절, https를 붙여 더하면 그 자료로 가고 목록에 쓴다',
      urlError === 'https://로 시작하는 주소만 쓸 수 있어요.' && added && (await count(teacher.page, '[data-link-dialog]')) === 0 && JSON.parse((await admin('GET', `meta/${room}/mats/m4`)) ?? '{}').u === 'https://example.org/page',
      urlError)
    check('학생은 새 웹 주소 자료로 따라간다', await student.page.waitForSelector('[data-link-card]', { timeout: 8000 }).then(async () => (await text(student.page, '[data-link-address]')) === 'https://example.org/page', () => false))
    await teacher.page.click('button:has-text("자료 추가")')
    await teacher.page.click('[data-add-link="youtube"]')
    await teacher.page.fill('[data-link-url]', 'https://example.com/video')
    await teacher.page.click('[data-link-submit]')
    const ytError = await text(teacher.page, '[data-link-error]').catch(() => '')
    await teacher.page.fill('[data-link-url]', `https://youtu.be/${VIDEO}?si=abc`)
    await teacher.page.click('[data-link-submit]')
    const ytAdded = await until(teacher.page, (i) => i.materialId === 'm5' && i.link?.videoId === VIDEO)
    const m5 = JSON.parse((await admin('GET', `meta/${room}/mats/m5`)) ?? '{}')
    check('유튜브 창: 유튜브가 아닌 주소는 거절, youtu.be 주소는 표준 주소로 바꿔 넣고 제목이 비면 "유튜브 영상"',
      /유튜브/.test(ytError) && ytAdded && m5.k === 'y' && m5.u === `https://www.youtube.com/watch?v=${VIDEO}` && m5.t === '유튜브 영상',
      `${ytError} ${JSON.stringify(m5)}`)

    // 선생님 화면(TV)에서만 재생 (2026-12-03 사용자 요청): 학생 태블릿에는 안내만, 선생님 화면은 일반 유튜브 틀
    await teacher.page.click('button:has-text("자료 추가")')
    await teacher.page.click('[data-add-link="youtube"]')
    await teacher.page.fill('[data-link-url]', `https://www.youtube.com/watch?v=${VIDEO}`)
    await teacher.page.check('[data-tv-only-check]')
    await teacher.page.click('[data-link-submit]')
    const tvAdded = await until(teacher.page, (i) => i.materialId === 'm6' && i.link?.tvOnly === true)
    const m6 = JSON.parse((await admin('GET', `meta/${room}/mats/m6`)) ?? '{}')
    const teacherSrc = (await teacher.page.getAttribute('[data-youtube-frame]', 'src').catch(() => '')) ?? ''
    const studentTv = await student.page.waitForSelector('[data-tv-only]', { timeout: 8000 }).then(() => true, () => false)
    await materialDrawer(teacher.page)
    check('TV에서만: 목록에 tv:1, 선생님 화면은 youtube.com 틀, 학생은 영상 없이 "선생님 화면(TV)을 보세요", 작은 그림에 TV 표시',
      tvAdded && m6.tv === 1 && teacherSrc.startsWith('https://www.youtube.com/embed/') && studentTv && (await count(student.page, '[data-youtube-frame]')) === 0 && (await count(teacher.page, '[data-tv-badge]')) === 1,
      `${JSON.stringify(m6)} ${teacherSrc}`)
    await materialDrawer(teacher.page, false)

    // ── 11. 시작한 뒤 새로고침하면 바로 판서 ──
    await teacher.page.reload()
    await boardReady(teacher, 'teacher')
    check('시작한 수업을 새로고침하면 대기 화면 없이 판서, 보던 자료(m6)로 돌아온다', (await count(teacher.page, '[data-waiting]')) === 0 && (await info(teacher.page)).materialId === 'm6')

    // 자료 목록에서 고른 자료의 ✕(빼기)·↑(위로) (2026-12-03 사용자 요청)
    const order = async (page) => (await page.$$eval('[data-material]', (els) => els.map((el) => el.getAttribute('data-material')))).join()
    const beforeOrder = await order(teacher.page)
    await materialDrawer(teacher.page)
    await teacher.page.click('[data-material-tools="m6"] [data-material-remove]')
    await teacher.page.click('[data-dialog-ok], [data-confirm-ok], button:has-text("빼기")')
    const removed = await until(teacher.page, (i) => i.materialId === 'm5' && !i.materials.includes('m6:'))
    check('✕: 한 번 묻고 목록에서 뺀다. 보던 자료면 이웃 자료로 가고, 서버에는 "지운 자료" 표시만 남는다(번호를 다시 쓰지 않게)',
      removed && (await admin('GET', `meta/${room}/mats/m6`)) === '{"k":"x"}' && (await waitFor(async () => !(await order(student.page)).includes('m6'), 4000)),
      `${beforeOrder} → ${await order(teacher.page)}`)
    await teacher.page.click('[data-material-tools="m5"] [data-material-up]')
    const moved = await waitFor(async () => (await order(teacher.page)).endsWith('m5,m4'), 3000)
    check('↑: 고른 자료가 한 칸 위로 가고, 학생 목록도 같은 순서가 된다(함께보기를 끄면 학생에게 보이는 목록)', moved, await order(teacher.page))

    // ── 12. started가 없는 방(4번까지의 방, 빈 수업)은 바로 판서 ──
    const class2 = await seedClass(uid, { o: 9 })
    const room2 = await seedLesson(uid, class2)
    await teacher.page.goto(`${BASE_URL}/t/${room2}?emu=1&debug=1`)
    await boardReady(teacher, 'teacher')
    check('started가 없는 방은 대기 화면 없이 바로 판서 화면', (await count(teacher.page, '[data-waiting]')) === 0 && (await admin('GET', `live/${room2}/started`)) === null)

    // ── 13. 판서 연습(/board)에도 같은 링크 자료 ──
    await teacher.page.goto(`${BASE_URL}/board?debug=1`)
    await boardReady(teacher, 'solo')
    await teacher.page.click('button:has-text("자료 추가")')
    await teacher.page.click('[data-add-link="youtube"]')
    await teacher.page.fill('[data-link-url]', `https://www.youtube.com/shorts/${VIDEO}`)
    await teacher.page.click('[data-link-submit]')
    check('판서 연습에서도 유튜브 자료를 더하면 영상 틀이 뜬다', await teacher.page.waitForSelector(`iframe[data-youtube-frame="${VIDEO}"]`, { timeout: 8000 }).then(() => true, () => false))

    const errors = [...teacher.errors, ...student.errors]
    check('콘솔 오류·경고 없음', errors.length === 0, errors.slice(0, 6).join(' | ').slice(0, 900))
  } catch (error) {
    check('시험이 도중에 멈췄다', false, String(error?.stack ?? error).slice(0, 700))
  } finally {
    await browser.close()
  }
  report('차시 수업: 대기 화면, 유튜브·웹 주소 자료 (에뮬레이터)')
}

await main()
