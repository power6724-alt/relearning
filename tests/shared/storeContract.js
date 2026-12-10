// 메모리 저장소와 실시간 저장소가 함께 지키는 약속 (docs/board-design.md 4.4, 16.5).
// 엔진이 두 저장소에서 똑같이 기대는 동작만 담는다. 시험 파일이 아니라, 저장소를 만드는 함수를 받아 시험을 등록한다.
import { test } from 'node:test'
import assert from 'node:assert/strict'

/** 규칙을 통과하는 선 ID (20글자). n이 크면 뒤에 온다 */
export const CID = (n) => `-CtrId${String(n).padStart(14, '0')}`
/** 규칙을 통과하는 선 글자열. n이 다르면 다른 값 */
export const CDATA = (n = 0) => `1p------0-AA${'B'.repeat(n)}`

const eq = assert.deepStrictEqual
const tick = () => new Promise((resolve) => setImmediate(resolve))

async function until(check, what) {
  const start = Date.now()
  while (!check()) {
    if (Date.now() - start > 5000) throw new Error(`기다렸지만 오지 않음: ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

// 층의 알림을 모은다
function watchLayer(layer) {
  const calls = []
  const stop = layer.subscribe((change, info) => calls.push({ change, info }))
  return { calls, stop }
}

/**
 * 약속 시험을 등록한다.
 * @param {string} name 저장소 이름 (시험 제목에 붙는다)
 * @param {() => Promise<{ teacher: object, student: object, self: string }>} open
 *   같은 방을 보는 교사 저장소와 학생 저장소를 새로 만든다. 방에는 자료 m1과 live(follow, allowInk, until)가 있어야 한다
 */
export function storeContract(name, open) {
  const T1 = { material: 'm1', page: 'p001', kind: 't' }
  const T2 = { material: 'm1', page: 'p002', kind: 't' }
  const mine = (owner) => ({ material: 'm1', page: 'p001', kind: 's', owner })

  const run = (title, body) =>
    test(`${name} 약속: ${title}`, async () => {
      const stores = await open()
      try {
        await body(stores)
      } finally {
        stores.teacher.destroy()
        stores.student.destroy()
      }
    })

  run('같은 ref에는 같은 층, writable은 역할대로, 쓸 수 없는 층에 쓰면 거절', async ({ teacher, student, self }) => {
    eq(teacher.layer({ ...T1 }), teacher.layer(T1))
    eq(teacher.layer(T1).ref, T1)
    eq(teacher.layer(T1).writable, true)
    eq(teacher.layer(mine(self)).writable, false)
    eq(student.layer(T1).writable, false)
    eq(student.layer(mine(self)).writable, true)
    eq(student.layer(mine('someone')).writable, false)
    const seen = watchLayer(student.layer(T1))
    await until(() => seen.calls.length === 1, '처음 묶음')
    await assert.rejects(student.apply([{ layer: student.layer(T1), add: { [CID(1)]: CDATA() } }]), { code: 'PERMISSION_DENIED' })
    await assert.rejects(teacher.apply([{ layer: teacher.layer(mine(self)), add: { [CID(1)]: CDATA() } }]), { code: 'PERMISSION_DENIED' })
    await tick()
    eq(seen.calls.length, 1, '거절된 쓰기는 알림이 없다')
    assert.throws(() => teacher.apply([{ layer: student.layer(T1), add: { [CID(1)]: CDATA() } }]), TypeError, '다른 저장소의 층')
    assert.throws(() => teacher.apply([{ layer: teacher.layer(T1), add: { [CID(1)]: '' } }]), TypeError, '빈 글자열')
  })

  run('처음 묶음은 subscribe()가 돌아온 뒤에 한 번, 비어 있어도 온다', async ({ teacher }) => {
    const layer = teacher.layer(T1)
    const seen = watchLayer(layer)
    eq(seen.calls.length, 0, 'subscribe() 안에서는 부르지 않는다')
    await until(() => seen.calls.length === 1, '처음 묶음')
    eq(seen.calls[0], { change: { add: {}, remove: {} }, info: { initial: true } })
    await tick()
    eq(seen.calls.length, 1)
    eq(layer.size, 0)
    eq(layer.entries(), [])
  })

  run('apply: 알림은 apply 안에서 바로, 층마다 한 번, 바뀐 것만. 같은 ID의 값이 바뀌면 add + remove', async ({ teacher }) => {
    const a = teacher.layer(T1)
    const b = teacher.layer(T2)
    const seenA = watchLayer(a)
    const seenB = watchLayer(b)
    await until(() => seenA.calls.length === 1 && seenB.calls.length === 1, '처음 묶음 둘')

    const first = teacher.apply([
      { layer: a, add: { [CID(2)]: CDATA(2) } },
      { layer: b, add: { [CID(3)]: CDATA(3) } },
      { layer: a, add: { [CID(1)]: CDATA(1) } },
    ])
    eq(seenA.calls.length, 2, 'Promise를 기다리지 않아도 와 있다')
    eq(seenA.calls[1], { change: { add: { [CID(1)]: CDATA(1), [CID(2)]: CDATA(2) }, remove: {} }, info: { initial: false } })
    eq(seenB.calls[1], { change: { add: { [CID(3)]: CDATA(3) }, remove: {} }, info: { initial: false } })
    eq(await first, undefined)

    // 없는 ID 지우기와 같은 값 더하기는 조용히 건너뛴다
    await teacher.apply([{ layer: a, add: { [CID(1)]: CDATA(1) }, remove: { [CID(9)]: CDATA(9) } }])
    await teacher.apply([])
    eq(seenA.calls.length, 2)

    const second = teacher.apply([{ layer: a, add: { [CID(1)]: CDATA(7) } }])
    eq(seenA.calls[2], { change: { add: { [CID(1)]: CDATA(7) }, remove: { [CID(1)]: CDATA(1) } }, info: { initial: false } })
    await second

    // 같은 ID가 remove와 add에 다 있으면 바꾸기다
    await teacher.apply([{ layer: a, remove: { [CID(2)]: CDATA(2) }, add: { [CID(2)]: CDATA(8) } }])
    eq(seenA.calls[3].change, { add: { [CID(2)]: CDATA(8) }, remove: { [CID(2)]: CDATA(2) } })

    await teacher.apply([{ layer: a, remove: { [CID(2)]: CDATA(8) } }])
    eq(seenA.calls[4].change, { add: {}, remove: { [CID(2)]: CDATA(8) } })
    eq([a.size, a.has(CID(2)), a.get(CID(1))], [1, false, CDATA(7)])
    eq(a.entries(), [[CID(1), CDATA(7)]])
    eq(seenB.calls.length, 2)
    await tick()
    eq(seenA.calls.length, 5, '뒤늦게 겹쳐 오는 알림이 없다')

    seenA.stop()
    await teacher.apply([{ layer: a, add: { [CID(4)]: CDATA(4) } }])
    eq(seenA.calls.length, 5, '듣기를 그만둔 뒤에는 오지 않는다')
  })

  run('한쪽이 쓴 것을 다른 쪽이 본다: 처음 묶음에도, 그 뒤의 알림에도', async ({ teacher, student, self }) => {
    const board = teacher.layer(T1)
    await teacher.apply([{ layer: board, add: { [CID(1)]: CDATA(1) } }])
    const seen = watchLayer(student.layer(T1))
    await until(() => seen.calls.length === 1, '처음 묶음')
    eq(seen.calls[0], { change: { add: { [CID(1)]: CDATA(1) }, remove: {} }, info: { initial: true } })

    await teacher.apply([{ layer: board, add: { [CID(2)]: CDATA(2), [CID(1)]: CDATA(5) } }])
    await until(() => seen.calls.length === 2, '교사의 쓰기')
    eq(seen.calls[1], { change: { add: { [CID(1)]: CDATA(5), [CID(2)]: CDATA(2) }, remove: { [CID(1)]: CDATA(1) } }, info: { initial: false } })
    eq(student.layer(T1).entries(), [[CID(1), CDATA(5)], [CID(2), CDATA(2)]])

    // 학생은 자기 층에 쓴다
    const own = student.layer(mine(self))
    const ownSeen = watchLayer(own)
    await until(() => ownSeen.calls.length === 1, '내 층의 처음 묶음')
    await student.apply([{ layer: own, add: { [CID(3)]: CDATA(3) } }])
    eq(ownSeen.calls[1].change, { add: { [CID(3)]: CDATA(3) }, remove: {} })
    eq(seen.calls.length, 2, '교사 층에는 알림이 없다')
  })

  run('doc: 늘 같은 객체, set은 그 자리에서 바꾸고 알린다, 다른 쪽도 받는다', async ({ teacher, student }) => {
    const live = teacher.doc('live')
    eq(teacher.doc('live'), live)
    assert.throws(() => teacher.doc('other'), TypeError)
    await live.whenReady()
    eq(live.ready, true)
    eq([live.get('follow'), live.get('allowInk'), typeof live.get('until')], [true, true, 'number'])
    const calls = []
    const stop = live.subscribe((key, value) => calls.push([key, value]))
    eq(calls.length, 0)
    await tick()
    eq(calls.map(([key]) => key), ['allowInk', 'follow', 'until'], '지금 있는 값들을 한 번씩 알려 준다')
    calls.length = 0

    const at = 'm1/p002 -10,0,1920,1080'
    const write = live.set('at', at)
    eq(live.get('at'), at)
    eq(calls, [['at', at]])
    eq(await write, undefined)
    await live.set('at', at)
    eq(calls.length, 1, '같은 값은 알리지 않는다')
    live.set('follow', false)
    eq(live.all().follow, false)

    const theirs = student.doc('live')
    await theirs.whenReady()
    await until(() => theirs.get('at') === at && theirs.get('follow') === false, '학생 쪽 live')

    const erase = live.set('at', null)
    eq(live.get('at'), undefined)
    eq(calls.at(-1), ['at', undefined])
    await erase
    await until(() => theirs.get('at') === undefined, '학생 쪽에서 at이 사라짐')
    stop()

    const mats = teacher.doc('mats')
    await mats.whenReady()
    eq(Object.keys(mats.all()), ['m1'])
    const pdf = '{"k":"p","t":"가","n":2,"o":2,"z":[595,842],"b":10}'
    mats.set('m2', pdf)
    eq(mats.get('m2'), pdf)
    const theirMats = student.doc('mats')
    await theirMats.whenReady()
    await until(() => theirMats.get('m2') === pdf, '학생 쪽 자료 목록')
    assert.throws(() => mats.set('m3', { k: 'w' }), TypeError)
  })

  run('props: ready, set은 get을 그 자리에서 바꾸고 알린다, 다른 쪽도 받는다', async ({ teacher, student }) => {
    const page = teacher.props({ material: 'm1', page: 'p001' })
    eq(teacher.props({ material: 'm1', page: 'p001', kind: 't' }), page)
    await page.whenReady()
    eq(page.ready, true)
    eq(page.get('rot'), undefined)
    const calls = []
    page.subscribe((key, value) => calls.push([key, value]))
    await tick()
    const write = page.set('rot', 90)
    eq(page.get('rot'), 90)
    eq(calls, [['rot', 90]])
    eq(await write, undefined)
    eq(page.all(), { rot: 90 })
    eq(teacher.props({ material: 'm1', page: 'p002' }).get('rot'), undefined)
    const theirs = student.props({ material: 'm1', page: 'p001' })
    await theirs.whenReady()
    await until(() => theirs.get('rot') === 90, '학생 쪽 회전')
    page.set('rot', null)
    eq(page.get('rot'), undefined)
    eq(calls.at(-1), ['rot', undefined])
  })

  run('쓰는 중인 선: 교사가 낸 조각을 학생이 듣고, clearLive로 선과 함께 지워진다', async ({ teacher, student }) => {
    const got = []
    student.live.subscribe((chunks) => got.push([...chunks]))
    await until(() => teacher.connection.connected && student.connection.connected, '연결')
    teacher.live.publish(0, `${CID(1)} m1/p001:1p------0`)
    teacher.live.publish(1, '-AA')
    teacher.live.publish(2, 'BB')
    await until(() => got.at(-1)?.length === 3, '조각 3개')
    eq(got.at(-1), [`${CID(1)} m1/p001:1p------0`, '-AA', 'BB'])
    const seen = watchLayer(student.layer(T1))
    await teacher.apply([{ layer: teacher.layer(T1), add: { [CID(1)]: CDATA(1) } }], { clearLive: true })
    await until(() => got.at(-1).length === 0, '조각 지워짐')
    await until(() => seen.calls.some(({ change }) => change.add[CID(1)] === CDATA(1)), '완성된 선')
    teacher.live.publish(0, 'next')
    await until(() => got.at(-1).length === 1, '다음 선의 첫 조각')
    teacher.live.clear()
    await until(() => got.at(-1).length === 0, '버린 선')
  })

  run('그 밖: 연결, 저장 대기, 시각, 미리 듣기, 오류 듣기, destroy', async ({ teacher, student }) => {
    await until(() => teacher.connection.connected, '연결')
    eq([teacher.connection.connected, teacher.connection.everConnected], [true, true])
    const stops = [teacher.connection.subscribe(() => {}), teacher.pending.subscribe(() => {}), teacher.onError(() => {})]
    for (const stop of stops) eq(typeof stop, 'function')
    assert.ok(Math.abs(teacher.now() - Date.now()) < 60000)
    teacher.keepWarm([T2, teacher.layer(T1)])
    await teacher.apply([{ layer: teacher.layer(T1), add: { [CID(1)]: CDATA(1) } }])
    eq(teacher.pending.count, 0)
    for (const stop of stops) stop()

    const seen = watchLayer(student.layer(T1))
    await until(() => seen.calls.length === 1, '처음 묶음')
    student.destroy()
    await teacher.apply([{ layer: teacher.layer(T1), add: { [CID(2)]: CDATA(2) } }])
    await tick()
    eq(seen.calls.length, 1, 'destroy 뒤에는 알림이 오지 않는다')
    await assert.rejects(student.apply([{ layer: student.layer(T1), remove: { [CID(1)]: CDATA(1) } }]))
  })
}
