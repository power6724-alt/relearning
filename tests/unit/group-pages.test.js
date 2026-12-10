// 모둠 카드의 작은 화면이 보여 줄 쪽 (docs/board-design.md 22.5): 보는 사람이 가장 많은 쪽, 글씨가 가장 많은 쪽, 시작할 때의 수업 판 자리 빼기
import test from 'node:test'
import assert from 'node:assert/strict'
import { busiestPage, freshViews, pickPage, staleViews } from '../../src/pages/live/group/groupPages.js'

const eq = assert.deepStrictEqual
const WB = '{"k":"w","t":"화이트보드","o":1}'
const PDF = '{"k":"p","t":"교재","n":3,"o":2,"z":[960,540]}'
const mats = { m1: WB, m2: PDF }
const at = (material, pageIndex) => ({ material, pageIndex })

test('글씨가 가장 많은 쪽: 쓴 사람을 모두 센다, 같으면 앞 자료·앞 쪽, 판에 없는 쪽은 뺀다', () => {
  const ink = {
    m1: { p001: { u1: { a: 's' } } },
    m2: { p002: { u1: { a: 's', b: 's' }, t: { c: 's' } }, p003: { u2: { d: 's', e: 's', f: 's' } }, p009: { u1: { x: 's', y: 's', z: 's', w: 's' } } },
    m5: { p001: { u1: { a: 's', b: 's', c: 's', d: 's', e: 's' } } },
  }
  eq(busiestPage(ink, mats), at('m2', 1), 'm2 2쪽과 3쪽이 3개로 같으면 앞 쪽. m2 9쪽·m5는 판에 없다')
  eq(busiestPage({}, mats), null)
  eq(busiestPage(null, mats), null)
  eq(busiestPage({ m1: { p001: { u1: {} } } }, mats), null, '글씨가 없으면 null')
})

test('pickPage: 보는 사람 > 글씨가 가장 많은 쪽 > 지난 쪽 > m1 1쪽', () => {
  const views = new Map([['u1', at('m2', 2)], ['u2', at('m2', 2)], ['u3', at('m1', 0)]])
  eq(pickPage(['u1', 'u2', 'u3'], views, mats, null, at('m1', 0)), at('m2', 2))
  eq(pickPage(['u9'], views, mats, at('m2', 0), at('m2', 1)), at('m2', 1), '보는 사람이 없으면 글씨가 가장 많은 쪽')
  eq(pickPage(['u9'], views, mats, at('m2', 0), null), at('m2', 0))
  eq(pickPage(['u9'], views, mats, null, at('m7', 0)), at('m1', 0), '없는 자료면 1쪽')
})

test('시작할 때의 v(수업 판 자리)는 모둠 판이 새 값을 알려 올 때까지 세지 않는다', () => {
  const start = new Map([['u1', at('m1', 4)], ['u2', at('m3', 0)]])
  const stale = staleViews(['u1', 'u2', 'u3'], start)
  eq([...stale.entries()], [['u1', 'm1-4'], ['u2', 'm3-0']])
  eq([...freshViews(start, stale).keys()], [], '같은 값이면 뺀다')
  const later = new Map([['u1', at('m1', 0)], ['u2', at('m3', 0)], ['u3', at('m1', 1)]])
  eq([...freshViews(later, stale).keys()], ['u1', 'u3'], 'u1은 새 값, u3은 처음부터 없었다')
  eq([...freshViews(new Map([['u1', at('m1', 4)]]), stale).keys()], ['u1'], '한 번 바뀐 사람은 옛 값으로 돌아가도 센다')
})
