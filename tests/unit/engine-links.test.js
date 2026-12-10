// 링크 자료 (18.2, 18.5): 유튜브·웹 주소 자료 읽기·쓰기, addLink, 학생이 따라가기, 링크 쪽에서는 펜·지우개·물건·되돌리기가 쉰다.
import test from 'node:test'
import assert from 'node:assert/strict'
import { makeRoom, makeKit, flush } from './engine-kit.js'
import { parseEntry, formatEntry } from '../../src/board/engine/materials.js'

const eq = assert.deepStrictEqual
const st = (kit) => kit.engine.getState()
const ID = 'dQw4w9WgXcQ'
const YT = `{"k":"y","t":"영상","u":"https://www.youtube.com/watch?v=${ID}","o":2}`
const WEB = '{"k":"u","t":"역사넷","u":"https://contents.history.go.kr/","o":3}'

test('1. 자료 목록 한 줄: 유튜브 k:y → youtube, 웹 주소 k:u → link (한 쪽, PDF 아님). 맞지 않는 주소는 읽지 않는다', () => {
  const y = parseEntry(YT)
  eq([y.kind, y.title, y.pages, y.url, y.videoId, y.z], ['youtube', '영상', 1, `https://www.youtube.com/watch?v=${ID}`, ID, null])
  eq(parseEntry(`{"k":"y","u":"https://youtu.be/${ID}?t=5","o":1}`).url, `https://www.youtube.com/watch?v=${ID}`, '표준 주소로 다듬는다')
  eq(parseEntry(`{"k":"y","u":"https://youtu.be/${ID}","o":1}`).title, '유튜브 영상')
  const u = parseEntry(WEB)
  eq([u.kind, u.title, u.url, u.videoId], ['link', '역사넷', 'https://contents.history.go.kr/', null])
  eq(parseEntry('{"k":"u","u":"https://www.history.go.kr/a","o":1}').title, 'history.go.kr')
  for (const bad of ['{"k":"y","u":"https://example.com","o":1}', '{"k":"u","u":"http://a.kr","o":1}', '{"k":"u","o":1}', '{"k":"y","u":"javascript:alert(1)"}']) {
    eq(parseEntry(bad), null, bad)
  }
  // 쓰기: 읽은 것을 다시 쓰면 같은 줄 (o·t·u 순서는 links.js의 linkEntry를 따른다)
  eq(JSON.parse(formatEntry({ kind: 'youtube', title: '영상', url: y.url, order: 2 })), JSON.parse(YT))
  eq(JSON.parse(formatEntry({ kind: 'link', title: '역사넷', url: u.url, order: 3 })), JSON.parse(WEB))
  eq(formatEntry({ kind: 'link', title: 'x', url: 'http://a.kr', order: 1 }), null)
})

test('2. addLink: 교사·판서 연습이 목록에 쓰고 그 자료로 간다. 맞지 않는 주소·학생은 null', async () => {
  const k = makeKit()
  await flush()
  const id = k.engine.addLink({ kind: 'youtube', title: '', url: `https://youtu.be/${ID}?si=x` })
  eq([id, st(k).materialId, st(k).page.status, st(k).pageCount, st(k).page.layout], ['m2', 'm2', 'link', 1, null])
  eq(st(k).link, { kind: 'youtube', title: '유튜브 영상', url: `https://www.youtube.com/watch?v=${ID}`, videoId: ID, tvOnly: false })
  eq(st(k).materials[1], { id: 'm2', kind: 'youtube', title: '유튜브 영상', pageCount: 1, status: 'ready', thumbSeq: 0, url: `https://www.youtube.com/watch?v=${ID}`, videoId: ID, tvOnly: false })
  eq(JSON.parse(k.store.doc('mats').get('m2')), { k: 'y', t: '유튜브 영상', u: `https://www.youtube.com/watch?v=${ID}`, o: 2 })
  eq(k.engine.addLink({ kind: 'link', title: '', url: 'http://a.kr' }), null)
  eq(k.engine.addLink({ kind: 'pdf', url: 'https://a.kr' }), null)
  eq(k.engine.addLink({ kind: 'link', title: '자료실', url: 'www.history.go.kr' }), 'm3')
  eq([st(k).link.kind, st(k).link.title, st(k).link.url, st(k).link.videoId], ['link', '자료실', 'https://www.history.go.kr/', null])
  k.engine.selectMaterial('m1')
  eq([st(k).page.status, st(k).link], ['ready', null], '화이트보드로 돌아오면 link는 null')

  const room = makeRoom()
  const s = room.student('s1')
  await flush()
  eq([s.engine.addLink({ kind: 'link', url: 'https://a.kr' }), Object.keys(room.mats.all())], [null, ['m1']])
})

test('3. 링크 자료의 쪽: 층을 불러오지 않고, 펜·지우개·물건·되돌리기·쪽 넘기기가 아무 일도 하지 않는다', async () => {
  const k = makeKit()
  await flush()
  k.draw([[100, 100], [300, 300]])
  eq(k.layer().size, 1)
  k.engine.addLink({ kind: 'link', title: '역사넷', url: 'https://contents.history.go.kr/' })
  eq(k.renderer.args.getStrokes().length, 0, '링크 쪽에는 보여 줄 층이 없다')
  for (const tool of ['pen', 'highlighter', 'eraser', 'memo', 'move']) {
    k.engine.setTool(tool)
    eq(k.down(500, 400), false, `${tool}: 접촉을 받지 않는다`)
    k.up()
  }
  k.engine.setTool('pen')
  eq(k.draw([[400, 400], [600, 500]]), false)
  k.handlers.fingerTap(k.css(500, 400))
  eq(k.handlers.fingerGrab(k.css(500, 400)), false)
  k.engine.undo()
  k.engine.nextPage()
  k.engine.clearAll()
  eq([st(k).canUndo, st(k).pageIndex, st(k).editing, k.layer('m2').size, k.layer().size], [false, 0, null, 0, 1])
  // 화이트보드로 돌아오면 다시 쓴다 (되돌리기도 그 쪽의 기록 그대로)
  k.engine.selectMaterial('m1')
  eq([st(k).canUndo, k.draw([[700, 700], [800, 800]]), k.layer().size], [true, true, 2])
})

test('4. 함께보기: 교사가 링크 자료로 가면 학생도 간다 (live.at = m2/p001). 학생도 그 쪽에 쓰지 못한다', async () => {
  const room = makeRoom()
  const t = room.teacher()
  await flush()
  const s = room.student('s1')
  await flush()
  t.engine.addLink({ kind: 'youtube', title: '3·1 운동', url: `https://www.youtube.com/watch?v=${ID}` })
  eq(room.live.get('at').split(' ')[0], 'm2/p001')
  eq([st(s).materialId, st(s).page.status, st(s).link], ['m2', 'link', { kind: 'youtube', title: '3·1 운동', url: `https://www.youtube.com/watch?v=${ID}`, videoId: ID, tvOnly: false }])
  eq([s.draw([[100, 100], [200, 200]]), s.myLayer('m2').size], [false, 0])
  // 이미 링크 자료에 가 있는 방에 들어온 학생은 처음부터 그 자료
  const s2 = room.student('s2')
  await flush()
  eq([st(s2).materialId, st(s2).page.status, st(s2).link.videoId], ['m2', 'link', ID])
  // 교사가 화이트보드로 돌아오면 학생도 돌아와 다시 쓴다
  t.engine.selectMaterial('m1')
  eq([st(s).materialId, st(s).link, s.draw([[100, 100], [200, 200]]), s.myLayer().size], ['m1', null, true, 1])
  // 목록에 먼저 들어온 링크 자료(다른 기기의 교사가 씀)도 학생 목록에 생긴다
  room.mats.set('m3', WEB)
  await flush()
  eq(st(s).materials.map((m) => `${m.id}:${m.kind}`), ['m1:whiteboard', 'm2:youtube', 'm3:link'])
})

test('유튜브 "선생님 화면(TV)에서만": 목록에 tv:1로 쓰고 읽으며, 학생 엔진도 그 값을 받는다', async () => {
  const entry = parseEntry('{"k":"y","t":"영상","u":"https://www.youtube.com/watch?v=abcdefghijk","o":2,"tv":1}')
  assert.equal(entry.tvOnly, true)
  assert.equal(parseEntry('{"k":"y","t":"영상","u":"https://www.youtube.com/watch?v=abcdefghijk","o":2}').tvOnly, false)
  const room = makeRoom()
  const t = room.teacher()
  await flush()
  const s = room.student('s1')
  await flush()
  const id = t.engine.addLink({ kind: 'youtube', url: 'https://youtu.be/abcdefghijk', tvOnly: true })
  room.tick(500)
  await flush()
  assert.equal(JSON.parse(room.mats.get(id)).tv, 1)
  assert.equal(t.engine.getState().link.tvOnly, true)
  assert.equal(s.engine.getState().link?.tvOnly, true)
  t.engine.destroy()
  s.engine.destroy()
})
