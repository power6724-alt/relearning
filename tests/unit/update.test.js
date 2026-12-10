// 새 버전 알림 계산 시험. src/lib/update.js
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { CHECK_EVERY, compareVersions, dismissVersion, latestVersion, parseVersion, repoLinks, repoReady, versionToShow } from '../../src/lib/update.js'

function memoryStorage() {
  const data = new Map()
  return {
    getItem: (key) => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => data.set(key, String(value)),
  }
}

function fakeFetch(answer) {
  const calls = []
  const fn = async (url, options) => {
    calls.push({ url, options })
    if (answer instanceof Error) throw answer
    return answer
  }
  fn.calls = calls
  return fn
}

const ok = (body) => ({ ok: true, json: async () => body })

test('버전 번호 읽기와 비교', () => {
  assert.deepEqual(parseVersion('1.2.3'), [1, 2, 3])
  assert.deepEqual(parseVersion('v10.0.1'), [10, 0, 1])
  assert.equal(parseVersion('1.2'), null)
  assert.equal(parseVersion(undefined), null)
  assert.ok(compareVersions('1.10.0', '1.9.9') > 0) // 글자 순서가 아니라 숫자 순서
  assert.ok(compareVersions('1.0.0', '1.0.1') < 0)
  assert.equal(compareVersions('2.0.0', '2.0.0'), 0)
  assert.equal(compareVersions('이상한', '1.0.0'), 0)
})

test('저장소 자리를 채우지 않았으면 묻지 않는다', async () => {
  assert.equal(repoReady('OWNER' + '/relearning'), false)
  assert.equal(repoReady(''), false)
  assert.equal(repoReady('a/b/c'), false)
  assert.equal(repoReady('teacher-1/relearning'), true)
  const fetchImpl = fakeFetch(ok({ version: '9.0.0' }))
  assert.equal(await latestVersion({ repo: 'OWNER' + '/relearning', fetchImpl, storage: memoryStorage() }), null)
  assert.equal(fetchImpl.calls.length, 0)
})

test('원래 저장소의 package.json에서 버전을 읽고, 12시간 동안은 다시 묻지 않는다', async () => {
  const storage = memoryStorage()
  const fetchImpl = fakeFetch(ok({ name: 'relearning', version: '1.2.0' }))
  const repo = 'teacher-1/relearning'
  assert.equal(await latestVersion({ repo, fetchImpl, storage, now: 1000 }), '1.2.0')
  assert.equal(fetchImpl.calls[0].url, 'https://raw.githubusercontent.com/teacher-1/relearning/main/package.json')
  assert.equal(fetchImpl.calls[0].options.referrerPolicy, 'no-referrer') // 어느 리러닝에서 물었는지 알리지 않는다
  assert.equal(fetchImpl.calls[0].options.credentials, 'omit')
  assert.equal(await latestVersion({ repo, fetchImpl, storage, now: 1000 + CHECK_EVERY - 1 }), '1.2.0')
  assert.equal(fetchImpl.calls.length, 1)
  assert.equal(await latestVersion({ repo, fetchImpl, storage, now: 1000 + CHECK_EVERY }), '1.2.0')
  assert.equal(fetchImpl.calls.length, 2)
  // 저장소가 바뀌면 기억한 값을 쓰지 않는다
  await latestVersion({ repo: 'other/relearning', fetchImpl, storage, now: 1000 + CHECK_EVERY })
  assert.equal(fetchImpl.calls.length, 3)
})

test('실패하면 조용히 null', async () => {
  const storage = memoryStorage()
  assert.equal(await latestVersion({ repo: 'a/b', fetchImpl: fakeFetch(new Error('offline')), storage, now: 1 }), null)
  assert.equal(await latestVersion({ repo: 'a/b', fetchImpl: fakeFetch({ ok: false }), storage, now: 1 }), null)
  assert.equal(await latestVersion({ repo: 'c/d', fetchImpl: fakeFetch(ok({ version: '<script>' })), storage, now: 1 }), null)
  const broken = { getItem: () => { throw new Error('blocked') }, setItem: () => { throw new Error('blocked') } }
  assert.equal(await latestVersion({ repo: 'a/b', fetchImpl: fakeFetch(ok({ version: '1.0.0' })), storage: broken, now: 1 }), '1.0.0')
})

test('내 것보다 새 버전일 때만, 닫은 버전은 빼고 알린다', () => {
  const storage = memoryStorage()
  assert.equal(versionToShow({ current: '1.0.0', latest: null, storage }), null)
  assert.equal(versionToShow({ current: '1.0.0', latest: '1.0.0', storage }), null)
  assert.equal(versionToShow({ current: '1.2.0', latest: '1.1.0', storage }), null) // 내 것이 더 새것
  assert.equal(versionToShow({ current: '1.0.0', latest: '1.1.0', storage }), '1.1.0')
  dismissVersion('1.1.0', storage)
  assert.equal(versionToShow({ current: '1.0.0', latest: '1.1.0', storage }), null)
  assert.equal(versionToShow({ current: '1.0.0', latest: '1.2.0', storage }), '1.2.0') // 더 새 버전은 다시 알린다
})

test('안내 주소', () => {
  const links = repoLinks('teacher-1/relearning')
  assert.equal(links.changes, 'https://github.com/teacher-1/relearning/blob/main/CHANGES.md')
  assert.ok(links.howTo.startsWith('https://github.com/teacher-1/relearning/blob/main/docs/install.md#'))
  assert.equal(decodeURIComponent(links.howTo.split('#')[1]), '새-버전-받기')
})
