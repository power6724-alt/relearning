// 화면 꺼짐 방지 시험 (docs/board-design.md 17.6). 가짜 navigator.wakeLock과 가짜 document로 한다.
import { test, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { keepScreenOn } from '../../src/lib/wakeLock.js'

const eq = assert.deepStrictEqual
const settle = () => new Promise((resolve) => setImmediate(resolve))
const original = {
  navigator: Object.getOwnPropertyDescriptor(globalThis, 'navigator'),
  document: Object.getOwnPropertyDescriptor(globalThis, 'document'),
}
const restore = (key) => {
  if (original[key]) Object.defineProperty(globalThis, key, original[key])
  else delete globalThis[key]
}
afterEach(() => {
  restore('navigator')
  restore('document')
})

/** 가짜 브라우저를 끼운다. mode: 'ok' | 'reject' | 'throw' | 'none'(기능 없음) */
function browser({ mode = 'ok', visible = true } = {}) {
  const b = { mode, visible, requests: 0, locks: [], listeners: [] }
  const request = (type) => {
    eq(type, 'screen')
    b.requests++
    if (b.mode === 'throw') throw new Error('지원하지 않음')
    if (b.mode === 'reject') return Promise.reject(new Error('절전 모드'))
    const lock = {
      released: false,
      handlers: [],
      addEventListener: (event, fn) => lock.handlers.push(fn),
      // 브라우저가 화면이 가려질 때 스스로 푸는 것도 이 함수로 흉내 낸다
      release: () => {
        lock.released = true
        for (const fn of lock.handlers) fn()
        return Promise.resolve()
      },
    }
    b.locks.push(lock)
    return Promise.resolve(lock)
  }
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: b.mode === 'none' ? {} : { wakeLock: { request } },
  })
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {
      get visibilityState() {
        return b.visible ? 'visible' : 'hidden'
      },
      addEventListener: (type, fn) => b.listeners.push(fn),
      removeEventListener: (type, fn) => b.listeners.splice(b.listeners.indexOf(fn), 1),
    },
  })
  b.setVisible = (on) => {
    b.visible = on
    if (!on) for (const lock of b.locks) if (!lock.released) lock.release()
    for (const fn of [...b.listeners]) fn()
  }
  b.held = () => b.locks.filter((lock) => !lock.released).length
  return b
}

test('여러 곳에서 불러도 잠금은 하나, 모두 그만둘 때 풀린다', async () => {
  const b = browser()
  const first = keepScreenOn()
  const second = keepScreenOn()
  await settle()
  eq([b.requests, b.held(), b.listeners.length], [1, 1, 1])
  first()
  first() // 같은 곳이 두 번 그만둬도 한 번만 센다
  await settle()
  eq(b.held(), 1, '아직 한 곳이 쓰고 있다')
  second()
  await settle()
  eq([b.requests, b.held(), b.listeners.length], [1, 0, 0])
  b.setVisible(true)
  await settle()
  eq(b.requests, 1, '그만둔 뒤에는 다시 걸지 않는다')
})

test('화면이 가려지면 풀리고, 다시 보이면 다시 건다', async () => {
  const b = browser({ visible: false })
  const release = keepScreenOn()
  await settle()
  eq(b.requests, 0, '가려져 있을 때는 걸지 않는다')
  b.setVisible(true)
  await settle()
  eq([b.requests, b.held()], [1, 1])
  b.setVisible(false)
  await settle()
  eq([b.requests, b.held()], [1, 0])
  b.setVisible(true)
  b.setVisible(true)
  await settle()
  eq([b.requests, b.held()], [2, 1], '한 번만 다시 건다')
  release()
  await settle()
  eq(b.held(), 0)
})

test('안 되는 곳에서는 조용히 넘어가고, 다음에 다시 해 본다', async () => {
  for (const mode of ['none', 'throw', 'reject']) {
    const b = browser({ mode })
    const release = keepScreenOn()
    await settle()
    eq(b.held(), 0, mode)
    if (mode !== 'none') {
      b.mode = 'ok' // 절전 모드가 풀린 뒤 화면이 다시 보임
      b.setVisible(true)
      await settle()
      eq([b.requests, b.held()], [2, 1], mode)
    }
    release()
    await settle()
    eq([b.held(), b.listeners.length], [0, 0], mode)
  }
  // document가 없는 곳(시험, 서버)에서도 오류가 없다
  restore('navigator')
  restore('document')
  keepScreenOn()()
})

test('잠금을 받기 전에 그만두면 받자마자 푼다', async () => {
  const b = browser()
  const release = keepScreenOn()
  release()
  await settle()
  eq([b.requests, b.locks.length, b.held()], [1, 1, 0])
  // 받기 전에 그만뒀다가 곧바로 다시 쓰면 그 잠금을 그대로 쓴다
  keepScreenOn()()
  const again = keepScreenOn()
  await settle()
  eq([b.requests, b.held()], [2, 1])
  again()
  await settle()
  eq(b.held(), 0)
})
