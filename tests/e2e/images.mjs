// 이미지 넣기 시험 (docs/board-design.md 25장): 에뮬레이터 + 가짜 교재 저장소(tests/harness/fakeStore.mjs). 크롬 창 셋(선생님 태블릿, 학생, TV).
// 저장소를 연결하지 않았을 때의 안내 → ⊞ [이미지]로 파일 고르기(미리 보기, 올리기, 고른 상태) → 학생·TV에 같은 그림 → 그림 위에 쓰기
// → 손잡이로 크기, [회전], [삭제]와 되돌리기 → Ctrl+V 붙여넣기(올리는 사이 다른 자료로) → 그림이 아닌 파일 → 새로고침 → 모니터링 → 복습 PDF.
// 실행 (저장소 폴더에서. 개발 서버가 http://localhost:5180 에 떠 있어야 한다):
//   npx firebase emulators:exec --only database,auth --project demo-relearning "node tests/e2e/images.mjs"
// 이름은 모두 가짜다(학생01). 화면을 그림으로 남기려면 RL_SHOTS=폴더
import fs from 'node:fs'
import path from 'node:path'
import { objectFromData } from '../../src/board/objects/objectCodec.js'
import { startFakeStore } from '../harness/fakeStore.mjs'
import { admin, joinCode, seedClass, seedLesson } from '../rtdb/kit.js'
import { BASE_URL, capture, createChecker, launch, newTabletContext, penStroke, sleep, watchConsole } from './lib.mjs'

const { check, report } = createChecker()
const RUN = Math.random().toString(36).slice(2, 8)
const DEPLOY = `AKfycb${'i'.repeat(28)}${RUN}`
const RED = [220, 30, 30]
const BLUE = [30, 60, 220]
const near = (want, tolerance = 30) => (c) => c.every((v, i) => Math.abs(v - want[i]) <= tolerance)

async function waitFor(fn, ms = 10000) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (await fn().catch(() => false)) return true
    await sleep(60)
  }
  return false
}
const count = (page, sel) => page.locator(sel).count()
const has = (page, sel, ms = 12000) => page.waitForSelector(sel, { timeout: ms }).then(() => true, () => false)
const shot = (page, name) => (process.env.RL_SHOTS ? page.screenshot({ path: path.join(process.env.RL_SHOTS, `${name}.png`) }) : null)

async function newEnv(browser, fake, label, { tablet = true } = {}) {
  const context = tablet ? await newTabletContext(browser, { acceptDownloads: true }) : await browser.newContext({ viewport: { width: 1280, height: 720 }, locale: 'ko-KR' })
  await context.addInitScript((url) => localStorage.setItem('rl-fake-store', url), fake.url)
  const page = await context.newPage()
  const cdp = await context.newCDPSession(page)
  const errors = watchConsole(page, label, { ignore: ['Download the React DevTools', 'permission_denied', 'cross-tab polling failed', 'Failed to load resource', 'blocked by CORS policy'] }) // 뒤의 둘: 7번에서 일부러 낸 저장소 실패
  return { context, page, cdp, errors, label }
}

async function boardReady(page, sel) {
  await page.waitForSelector(sel, { timeout: 20000 })
  await page.waitForFunction(() => window.__board?.engine.getDebugStats().stage?.w > 0, null, { timeout: 20000 })
  await page.addStyleTag({ content: '[data-debug-panel], [data-presence-probe] { display: none !important }' })
}

/** 왼쪽 위 네모는 빨강, 나머지는 파랑인 그림 (방향이 보인다). type: 'image/png' | 'image/jpeg' */
const makeImage = (page, w, h, type = 'image/png') =>
  page.evaluate(
    async ([width, height, kind]) => {
      const canvas = Object.assign(document.createElement('canvas'), { width, height })
      const ctx = canvas.getContext('2d')
      ctx.fillStyle = 'rgb(30,60,220)'
      ctx.fillRect(0, 0, width, height)
      ctx.fillStyle = 'rgb(220,30,30)'
      ctx.fillRect(0, 0, width / 2, height / 2)
      return canvas.toDataURL(kind).split(',')[1]
    },
    [w, h, type],
  )

const view = (page) =>
  page.evaluate(() => {
    const d = window.__board.engine.getDebugStats()
    const r = document.querySelector('[data-live-canvas]').getBoundingClientRect()
    const s = window.__board.engine.getState()
    return { v: d.view, box: { x: r.x, y: r.y }, tool: s.tool, selection: s.selection, materialId: s.materialId, strokes: d.scene.strokes }
  })
const at = (i, x, y) => ({ x: i.box.x + x * i.v.s + i.v.tx, y: i.box.y + y * i.v.s + i.v.ty })
/** 물건 안의 (fx, fy) 비율 자리의 색 */
async function colorIn(page, obj, fx, fy) {
  const p = at(await view(page), obj.x + obj.w * fx, obj.y + obj.h * fy)
  return (await capture(page)).px(p.x, p.y).slice(0, 3)
}
/** 왼쪽 위·오른쪽 위·오른쪽 아래·왼쪽 아래 가운데 빨강인 곳 */
async function redCorner(page, obj) {
  const spots = { tl: [0.2, 0.2], tr: [0.8, 0.2], br: [0.8, 0.8], bl: [0.2, 0.8] }
  const red = []
  for (const [name, [x, y]] of Object.entries(spots)) {
    const c = await colorIn(page, obj, x, y)
    if (near(RED)(c)) red.push(name)
    else if (!near(BLUE)(c)) red.push(`${name}?${c}`)
  }
  return red.join()
}

async function main() {
  if (!(await admin('GET', 'teachers').then(() => true, () => false))) {
    console.error('Firebase 에뮬레이터가 켜져 있어야 합니다.\n  npx firebase emulators:exec --only database,auth --project demo-relearning "node tests/e2e/images.mjs"')
    process.exit(1)
  }
  const fake = await startFakeStore()
  const browser = await launch()
  try {
    const T = await newEnv(browser, fake, '선생님')
    const S = await newEnv(browser, fake, '학생')
    const V = await newEnv(browser, fake, 'TV', { tablet: false })
    const page = T.page
    // 진짜 저장소처럼 요청마다 조금 걸리게 한다 (미리 보기가 보일 틈)
    await T.context.route(`${fake.url}**`, async (route) => {
      await sleep(route.request().method() === 'POST' ? 400 : 0)
      await route.continue()
    })
    for (const env of [T, V]) {
      await env.page.goto(`${BASE_URL}/t?emu=1&as=images${RUN}`)
      await env.page.click('[data-sign-in]')
      await env.page.waitForSelector('[data-teacher-uid], [data-teacher-home]', { timeout: 15000 })
      if (env === T) {
        const uid = (await page.textContent('[data-teacher-uid]')).trim()
        T.uid = uid
        await admin('PUT', `teachers/${uid}`, true)
        await admin('PUT', `mine/${uid}/join`, joinCode())
      }
    }
    const { uid } = T
    const classId = await seedClass(uid, { students: { u10801: '학생01', u10802: '학생02' }, pins: { u10801: '1111' } })
    const room = await seedLesson(uid, classId)
    await admin('PUT', `meta/${room}/mats/m2`, '{"k":"w","t":"둘째 판","o":2}')
    const images = async (mat = 'm1') => Object.entries((await admin('GET', `ink/${room}/t/${mat}/p001`)) ?? {}).map(([id, data]) => objectFromData(id, data)).filter((o) => o?.type === 'image')
    await page.goto(`${BASE_URL}/t/${room}?emu=1&debug=1`)
    await boardReady(page, '[data-board-root][data-role="teacher"]')

    // ── 1. 저장소를 연결하지 않았으면 안내 ──
    await page.click('[data-rail="more"]')
    await page.click('[data-add-image]')
    check('교재 저장소를 연결하지 않았으면 연결하라고 알려 준다', await waitFor(async () => (await page.locator('[data-toast]').allTextContents()).join().includes('교재 저장소(구글 드라이브)를 먼저 연결')))
    await admin('PUT', `mine/${uid}/store`, { url: `https://script.google.com/macros/s/${DEPLOY}/exec`, key: fake.key })

    await S.page.goto(`${BASE_URL}/c/${classId}?emu=1&debug=1`)
    await S.page.fill('[data-entry-number]', '1')
    await S.page.fill('[data-entry-pin]', '1111')
    await S.page.click('[data-entry-submit]')
    await boardReady(S.page, '[data-board-root][data-role="student"]')
    await V.page.goto(`${BASE_URL}/t/${room}/tv?emu=1`)
    await boardReady(V.page, '[data-tv-root]')
    await S.page.click('[data-rail="more"]')
    check('학생의 ⊞에는 [이미지]가 없다', (await count(S.page, '[data-object-kind="memo"]')) === 1 && (await count(S.page, '[data-add-image]')) === 0)
    await S.page.click('[data-rail="more"]')

    // ── 2. ⊞ [이미지]로 파일 고르기 ──
    await page.click('[data-rail="more"]')
    await shot(page, '1-menu')
    const chooser = page.waitForEvent('filechooser')
    await page.click('[data-add-image]')
    const png = Buffer.from(await makeImage(page, 2400, 1200), 'base64')
    await (await chooser).setFiles({ name: '지도.png', mimeType: 'image/png', buffer: png })
    const preview = await has(page, '[data-pending-image]', 8000)
    await shot(page, '2-pending')
    check('고르면 그 자리에 미리 보기와 "올리는 중"이 뜬다', preview)
    await waitFor(async () => (await images()).length === 1, 20000)
    const [img] = await images()
    await waitFor(async () => (await count(page, '[data-pending-image]')) === 0)
    let t = await view(page)
    check('다 올리면 판에 들어가고, 화면 이동 도구로 고른 상태다. 가로세로비가 그대로다', Boolean(img) && t.tool === 'move' && t.selection?.kind === 'image' && Math.abs(img.w / img.h - 2) < 0.02 && (await count(page, '[data-action="rotate"]')) === 1 && (await count(page, '[data-action="edit"]')) === 0, JSON.stringify({ ...img, data: undefined }))
    check('저장소에는 줄인 그림이 올라간다 (1600px, 주소는 배포 번호/파일 번호)', img.file.startsWith(`${DEPLOY}/`) && img.bytes < png.length + 200000 && img.bytes > 500, `${png.length} → ${img.bytes}바이트`)
    await waitFor(async () => (await redCorner(page, img)) === 'tl')
    check('선생님 화면에 그림이 바른 방향으로 보인다', (await redCorner(page, img)) === 'tl', await redCorner(page, img))
    check('학생 화면에도 같은 그림', await waitFor(async () => (await redCorner(S.page, img)) === 'tl', 20000), await redCorner(S.page, img))
    check('TV에도 같은 그림', await waitFor(async () => (await redCorner(V.page, img)) === 'tl', 20000), await redCorner(V.page, img))
    await shot(page, '3-placed')
    await shot(V.page, '3-tv')

    // ── 3. 그림 위에 쓴다 ──
    const sv = await view(S.page)
    await penStroke(S.cdp, Array.from({ length: 12 }, (_, i) => at(sv, img.x + img.w * (0.3 + i * 0.035), img.y + img.h * 0.7)))
    check('학생이 그림 위에 펜으로 쓴다 (그림은 움직이지 않는다)', (await waitFor(async () => (await view(S.page)).strokes === 1)) && (await images())[0].x === img.x)

    // ── 4. 크기·회전·삭제·되돌리기 ──
    t = await view(page)
    const corner = at(t, img.x + img.w, img.y + img.h)
    const to = at(t, img.x + img.w * 0.6, img.y + img.h * 0.6)
    await penStroke(T.cdp, Array.from({ length: 10 }, (_, i) => ({ x: corner.x + ((to.x - corner.x) * i) / 9, y: corner.y + ((to.y - corner.y) * i) / 9 })))
    await waitFor(async () => (await images())[0].w < img.w)
    const small = (await images())[0]
    check('손잡이를 끌면 가로세로비를 지키며 작아진다', small.w < img.w * 0.65 && Math.abs(small.w / small.h - 2) < 0.03, `${img.w}×${img.h} → ${small.w}×${small.h}`)
    await page.click('[data-action="rotate"]')
    await waitFor(async () => (await images())[0].rot === 90)
    const turned = (await images())[0]
    await sleep(300)
    check('[회전]: 시계 방향 90도. 학생 화면도 같다', turned.w === small.h && turned.h === small.w && (await redCorner(page, turned)) === 'tr' && (await waitFor(async () => (await redCorner(S.page, turned)) === 'tr')), `${await redCorner(page, turned)} / ${await redCorner(S.page, turned)}`)
    await shot(page, '4-turned')
    await page.click('[data-action="delete"]')
    await page.click('[data-dialog] button:has-text("삭제")')
    const deleted = await waitFor(async () => (await images()).length === 0)
    await page.evaluate(() => window.__board.engine.undo())
    check('[삭제]하면 사라지고, 되돌리면 다시 나온다', deleted && (await waitFor(async () => (await images()).length === 1)) && (await waitFor(async () => (await redCorner(page, turned)) === 'tr')))

    // ── 5. Ctrl+V, 올리는 사이 다른 자료로 ──
    const jpg = await makeImage(page, 300, 600, 'image/jpeg')
    const pasteImage = (data, type) =>
      page.evaluate(
        async ([b64, kind]) => {
          const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
          const transfer = new DataTransfer()
          transfer.items.add(new File([bytes], 'image', { type: kind }))
          document.body.dispatchEvent(new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true }))
        },
        [data, type],
      )
    await page.evaluate(() => window.__board.engine.setTool('pen'))
    await pasteImage(jpg, 'image/jpeg')
    await has(page, '[data-pending-image]', 5000)
    await page.evaluate(() => window.__board.engine.selectMaterial('m2'))
    const hidden = await waitFor(async () => (await count(page, '[data-pending-image]')) === 0, 3000)
    const pasted = await waitFor(async () => (await images()).length === 2, 20000)
    t = await view(page)
    check('Ctrl+V로 붙여 넣는다. 올리는 사이 다른 자료로 가면 원래 자료에 들어가고 보던 화면과 도구는 그대로다', hidden && pasted && (await images('m2')).length === 0 && t.materialId === 'm2' && t.tool === 'pen', JSON.stringify([hidden, pasted, t.materialId, t.tool]))
    await page.evaluate(() => window.__board.engine.selectMaterial('m1'))
    const second = (await images()).find((o) => o.id !== turned.id)
    check('붙여 넣은 세로 그림(300×600)의 비율이 맞고 화면에 보인다', Math.abs(second.h / second.w - 2) < 0.03 && (await waitFor(async () => (await redCorner(S.page, second)) === 'tl', 15000)), `${second.w}×${second.h} ${await redCorner(S.page, second)}`)

    // 텍스트를 쓰는 중의 붙여넣기는 건드리지 않는다
    const typing = await page.evaluate(async () => {
      const el = document.querySelector('[data-object-editor]')
      const transfer = new DataTransfer()
      transfer.items.add(new File([new Uint8Array([1])], 'a.png', { type: 'image/png' }))
      const event = new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true })
      el.dispatchEvent(event)
      return event.defaultPrevented
    })
    check('글상자 안의 붙여넣기는 가로채지 않는다', typing === false)

    // ── 6. 열 수 없는 파일 ──
    await page.setInputFiles('[data-image-input]', { name: '가짜.png', mimeType: 'image/png', buffer: Buffer.from('그림이 아니다') })
    check('열 수 없는 파일은 알려 주고 아무것도 넣지 않는다', (await waitFor(async () => (await page.locator('[data-toast]').allTextContents()).join().includes('이 그림은 열 수 없어요'))) && (await images()).length === 2)

    // ── 7. 저장소가 실패하면 ──
    fake.fail(40, 'http')
    await pasteImage(jpg, 'image/jpeg')
    const told = await waitFor(async () => (await page.locator('[data-toast]').allTextContents()).join().includes('그림을 올리지 못했어요'), 40000)
    fake.fail(0)
    check('올리지 못하면 알려 주고 미리 보기를 치운다', told && (await waitFor(async () => (await count(page, '[data-pending-image]')) === 0)) && (await images()).length === 2)

    // ── 8. 새로고침, 모니터링, 복습 PDF ──
    await S.page.reload()
    await boardReady(S.page, '[data-board-root][data-role="student"]')
    check('학생이 새로고침해도 그림이 보인다 (기기 보관함에서)', await waitFor(async () => (await redCorner(S.page, turned)) === 'tr', 15000), await redCorner(S.page, turned))
    await page.click('[data-open-monitor]')
    const thumb = await waitFor(async () => {
      const pic = await capture(page)
      const box = await page.locator('[data-monitor] canvas').first().boundingBox()
      return pic.count(box, near(BLUE, 60)) > 20
    }, 15000)
    check('모니터링의 작은 화면에도 그림이 보인다', thumb)
    await shot(page, '5-monitor')
    await page.goto(`${BASE_URL}/t/class/${classId}/board/${room}?emu=1`)
    await page.click('[data-lesson-mat="m1"]')
    await has(page, '[data-review-pdf]')
    await waitFor(async () => !(await page.isDisabled('[data-review-pdf]')))
    const [download] = await Promise.all([page.waitForEvent('download', { timeout: 30000 }), page.click('[data-review-pdf]')])
    const size = fs.statSync(await download.path()).size
    await waitFor(async () => {
      const box = await page.locator('[data-review-viewer] canvas').first().boundingBox()
      return (await capture(page)).count(box, near(BLUE)) > 500
    }, 10000)
    const box = await page.locator('[data-review-viewer] canvas').first().boundingBox()
    check('복습 화면에 그림이 보이고 [PDF]에도 들어간다', (await capture(page)).count(box, near(BLUE)) > 500 && size > 3000, `${size}바이트`)
    await shot(page, '6-review')

    for (const env of [T, S, V]) check(`${env.label}: 콘솔 오류 없음`, env.errors.length === 0, env.errors.slice(0, 3).join(' | '))
  } finally {
    await browser.close()
    await fake.stop?.()
    await fake.close?.()
  }
  report('이미지 넣기')
}

main().then(
  () => process.exit(process.exitCode ?? 0),
  (error) => {
    console.error(error)
    process.exit(1)
  },
)
