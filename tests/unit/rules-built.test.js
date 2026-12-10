// 저장소의 database.rules.json이 rules/build.mjs가 지금 조립한 것과 같은가 (docs/board-design.md 17.4).
// 다르면: rules/build.mjs를 고친 뒤 `npm run rules`를 돌리지 않았거나, JSON을 손으로 고쳤다.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { buildRules } from '../../rules/build.mjs'

test('database.rules.json은 rules/build.mjs의 조립 결과(들여쓰기 없는 한 줄)와 같고 60KB보다 작다 (Realtime Database의 한도를 확인하지 못해 넉넉히 잡은 우리 한도)', () => {
  const text = readFileSync(new URL('../../database.rules.json', import.meta.url), 'utf8')
  assert.deepStrictEqual(JSON.parse(text), buildRules(), 'npm run rules로 다시 만들어 주세요')
  assert.ok(Buffer.byteLength(text) < 60 * 1024, `규칙 파일이 너무 큽니다: ${Buffer.byteLength(text)}바이트`)
})

test('규칙의 모든 조건은 글자열이거나 참/거짓이고, 조립하다 빠진 값(undefined, null)이 섞이지 않았다', () => {
  let count = 0
  const walk = (node, path) => {
    for (const [key, value] of Object.entries(node)) {
      if (key.startsWith('.')) {
        assert.ok(typeof value === 'string' || typeof value === 'boolean', `${path}/${key}`)
        if (typeof value === 'string') assert.doesNotMatch(value, /undefined|null\)|\[object/, `${path}/${key}`)
        count++
      } else walk(value, `${path}/${key}`)
    }
  }
  walk(buildRules().rules, '')
  assert.ok(count > 100)
})
