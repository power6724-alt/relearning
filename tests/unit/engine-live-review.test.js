// 실시간 엔진 시험: 독립 검토에서 찾아 고친 것들이 다시 생기지 않게 지킨다 (docs/board-design.md 16.6).
// 메모리 저장소 하나에 교사 엔진과 학생 엔진을 붙인다 (engine-kit.js의 makeRoom).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { makeRoom, flush, makePdfFile, deferred } from './engine-kit.js'
import { followRect } from '../../src/board/view/viewport.js'
import { parseAt } from '../../src/board/engine/liveSync.js'

const st = (kit) => kit.engine.getState()
const PDF = (pages, order) => `{"k":"p","t":"pdf${order}","n":${pages},"o":${order},"z":[1920,1080]}`

test('다시 열던 PDF가, 그 사이 옮겨 간 "파일 없는 PDF" 밑에 그려지지 않는다', async () => {
  const room = makeRoom()
  room.mats.set('m2', PDF(5, 2))
  room.mats.set('m3', PDF(5, 3))
  const t = room.teacher()
  await flush()
  const s = room.student('s1')
  await flush()
  t.engine.selectMaterial('m2')
  await flush()
  // 학생은 m2의 파일만 붙였다 (m3은 파일 없음)
  const file = makePdfFile('two.pdf', Array.from({ length: 5 }, () => ({ width: 1920, height: 1080 })))
  assert.equal(await s.engine.attachPdfFile('m2', file), true)
  await flush()
  t.engine.selectMaterial('m3')
  await flush()
  // 교사가 m2로 돌아갔다가(학생의 파일이 다시 열리는 중) 곧바로 m3으로 온다
  const gate = deferred()
  file.gate = gate
  t.engine.selectMaterial('m2')
  await flush()
  t.engine.selectMaterial('m3')
  await flush()
  gate.resolve()
  await flush()
  await flush()
  assert.deepEqual([st(s).materialId, st(s).page.status], ['m3', 'nofile'])
  assert.equal(s.pageImages.doc ?? null, null, 'm3의 종이 밑에 m2의 문서가 열려 있으면 안 된다')
  // m2로 돌아가면 다시 열린다
  file.gate = null
  t.engine.selectMaterial('m2')
  await flush()
  await flush()
  assert.equal(s.pageImages.doc?.name, 'two.pdf')
  t.engine.destroy()
  s.engine.destroy()
})

test('손바닥으로 보고 되돌릴 때: 제스처 도중 교사가 옮겼으면 교사의 지금 사각형으로, 함께보기가 꺼졌으면 따라보기로 돌아가지 않는다', async () => {
  for (const variant of ['교사가 제스처 도중에 옮김', '교사가 제스처 뒤에 옮김', '함께보기가 꺼짐']) {
    const room = makeRoom({ follow: true })
    const t = room.teacher()
    await flush()
    const s = room.student('s1', { stage: [1000, 700] })
    await flush()
    const matches = () => {
      const want = followRect(s.renderer.stage, parseAt(room.live.get('at')).rect)
      const v = s.handlers.getView()
      return Math.abs(v.s - want.s) < 1e-9 && Math.abs(v.tx - want.tx) < 1e-6 && Math.abs(v.ty - want.ty) < 1e-6
    }
    const startView = { ...s.handlers.getView() }
    const teacherActs = async () => {
      if (variant === '함께보기가 꺼짐') t.engine.setFollow(false)
      else {
        t.engine.zoomIn()
        room.tick(300)
      }
      await flush()
    }
    // 손바닥이 화면을 조금 끌었다
    s.handlers.gestureStart()
    s.handlers.setView({ s: startView.s, tx: startView.tx + 30, ty: startView.ty + 12 }, { source: 'gesture' })
    if (variant === '교사가 제스처 도중에 옮김') await teacherActs()
    s.handlers.gestureEnd()
    if (variant !== '교사가 제스처 도중에 옮김') await teacherActs()
    await flush()
    // 입력 쪽이 그 제스처를 손바닥으로 보고 되돌린다
    s.handlers.setView(startView, { source: 'revert' })
    await flush()
    room.tick(2000)
    await flush()
    if (variant === '함께보기가 꺼짐') {
      assert.equal(s.engine.getDebugStats().following, false, `${variant}: 따라보기로 돌아가지 않는다`)
    } else {
      assert.equal(s.engine.getDebugStats().following, true, variant)
      assert.equal(matches(), true, `${variant}: 교사의 지금 사각형에 맞는다`)
    }
    t.engine.destroy()
    s.engine.destroy()
  }
})

test('긴 선을 긋는 도중에 필기가 잠기면: 이미 저장된 조각은 지우려 하지 않고, 되돌리기 한 칸으로 남긴다', async () => {
  const room = makeRoom({ follow: false })
  const t = room.teacher()
  await flush()
  // 조절점 한도를 작게 해서 선이 금방 나뉘게 한다
  const s = room.student('s1', { maxControlPoints: 6 })
  await flush()
  s.engine.setTool('pen')
  const zigzag = Array.from({ length: 30 }, (_, i) => [300 + i * 12, 300 + (i % 2) * 40])
  assert.notEqual(s.down(zigzag[0][0], zigzag[0][1]), false)
  s.move(zigzag.slice(1))
  const stored = s.myLayer().size
  assert.ok(stored >= 2, `선이 여러 조각으로 저장되어 있다 (${stored}개)`)
  const removes = []
  s.myLayer().subscribe((change, info) => {
    if (!info.initial && Object.keys(change.remove).length) removes.push(change)
  })
  await flush()
  t.engine.setAllowInk(false) // 잠금
  await flush()
  assert.equal(st(s).canWrite, false)
  assert.equal(removes.length, 0, '저장된 조각을 지우는 쓰기를 하지 않는다 (서버가 거절해 조각이 되살아난다)')
  assert.equal(s.myLayer().size, stored, '저장된 조각은 그대로')
  // 다시 허용되면 그 조각들을 되돌리기로 지울 수 있다
  s.input.busy = false
  t.engine.setAllowInk(true)
  await flush()
  assert.equal(st(s).canUndo, true)
  s.engine.undo()
  assert.equal(s.myLayer().size, 0)
  t.engine.destroy()
  s.engine.destroy()
})
