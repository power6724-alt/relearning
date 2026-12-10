// 페이지 배치 규칙 시험 (docs/board-design.md 3장).
// 이 숫자들은 저장 형식의 일부다. 시험이 깨졌다면 배치 규칙이 바뀐 것이고, 저장된 필기가 페이지와 어긋난다.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { BOARD_RECT, layoutPage, contentBounds } from '../../src/board/view/layout.js'
import { BOARD_W, BOARD_H, GRID, CARD } from '../../src/board/config.js'

let checks = 0
const ok = (cond, msg) => {
  assert.ok(cond, msg)
  checks++
}
const eq = (a, b, msg) => {
  assert.deepStrictEqual(a, b, msg)
  checks++
}
const close = (a, b, eps = 1e-9, msg = '') => {
  assert.ok(Math.abs(a - b) <= eps, `${msg} ${a} vs ${b}`)
  checks++
}
const throws = (fn, expected, msg) => {
  assert.throws(fn, expected, msg)
  checks++
}
after(() => console.log(`view-layout: 확인 ${checks}건`))

// 사각형 a가 사각형 b 안에 있는가
const inside = (a, b) => a.x >= b.x && a.y >= b.y && a.x + a.w <= b.x + b.w && a.y + a.h <= b.y + b.h
// 선의 사각형(bu)을 Stroke의 bounds(gu)로
const stroke = (x0, y0, x1, y1) => ({ bounds: [x0 * GRID, y0 * GRID, x1 * GRID, y1 * GRID] })

test('판 사각형', () => {
  eq(BOARD_RECT, { x: 0, y: 0, w: 1920, h: 1080 })
  ok(Object.isFrozen(BOARD_RECT), '실수로 바꾸지 못하게 얼려 둔다')
  eq([BOARD_W, BOARD_H, GRID], [1920, 1080, 32])
  // 배치 규칙이 기대는 상수 (바뀌면 아래 숫자가 모두 달라진다)
  eq([CARD.frame, CARD.footerGap, CARD.footerH, CARD.maxImageW, CARD.maxImageH], [22, 16, 24, 1036, 996])
})

test('16:9 슬라이드: 고정 숫자', () => {
  const layout = layoutPage(16 / 9)
  eq(layout.image, { x: 442, y: 229, w: 1036, h: 582.75 })
  eq(layout.card, { x: 420, y: 207, w: 1080, h: 666.75 })
  eq(layout.footer, { x: 442, y: 229 + 582.75 + 16, w: 1036, h: 24 })
  // 페이지 크기로 비를 만들어도 같다 (1920 × 1080pt)
  eq(layoutPage(1920 / 1080), layout)
  // 쪽 번호 줄은 카드 아래 테두리에서 22 안쪽에서 끝난다
  close(layout.footer.y + layout.footer.h + CARD.frame, layout.card.y + layout.card.h)
})

test('4:3 슬라이드', () => {
  const layout = layoutPage(4 / 3)
  eq(layout.image, { x: 442, y: 132, w: 1036, h: 777 })
  eq(layout.card, { x: 420, y: 110, w: 1080, h: 861 }) // (1080 - 861) / 2 = 109.5 → 110
  eq(layout.footer, { x: 442, y: 925, w: 1036, h: 24 })
})

test('A4 세로: 세로가 꽉 차고 카드 높이가 정확히 1080', () => {
  const layout = layoutPage(1 / Math.SQRT2)
  eq(layout.image.h, 996)
  close(layout.image.w, 704.2783540618, 1e-9)
  eq(layout.card.h, 1080)
  eq(layout.card.y, 0)
  eq(layout.card.x, 586) // (1920 - 748.278…) / 2 = 585.86 → 586
  close(layout.card.w, 704.2783540618 + 44, 1e-9)
  eq(layout.image.x, 608)
  eq(layout.image.y, 22)
  eq(layout.footer, { x: 608, y: 22 + 996 + 16, w: layout.image.w, h: 24 })
})

test('A4 가로 (조사 보고서의 표와 같은 값)', () => {
  const layout = layoutPage(842 / 595)
  eq(layout.image.w, 1036)
  close(layout.image.h, 732.0902612826603, 1e-9)
  eq(layout.card.x, 420)
  eq(layout.card.y, 132) // (1080 - 816.09) / 2 = 131.95 → 132
})

test('그림은 1036 × 996 안에 비율을 지켜 꽉 찬다', () => {
  const maxAspect = CARD.maxImageW / CARD.maxImageH
  for (const aspect of [0.2, 0.5, 1 / Math.SQRT2, 0.99, 1, maxAspect, 1.05, 4 / 3, Math.SQRT2, 16 / 9, 2.35, 5]) {
    const { card, image, footer } = layoutPage(aspect)
    ok(image.w <= CARD.maxImageW && image.h <= CARD.maxImageH, `aspect ${aspect}: 최대 크기 안`)
    ok(image.w === CARD.maxImageW || image.h === CARD.maxImageH, `aspect ${aspect}: 한쪽은 꽉 찬다`)
    close(image.w / image.h, aspect, 1e-12, `aspect ${aspect}: 비율`)
    // 카드 = 그림 + 테두리·여백 22씩 + 아래 쪽 번호 줄(16 + 24)
    eq(card.w, image.w + 44)
    eq(card.h, image.h + 84)
    eq([image.x, image.y], [card.x + 22, card.y + 22])
    eq(footer, { x: image.x, y: image.y + image.h + 16, w: image.w, h: 24 })
    // 카드 위치만 정수다
    ok(Number.isInteger(card.x) && Number.isInteger(card.y), `aspect ${aspect}: 카드 위치는 정수`)
    eq(card.x, Math.round((1920 - card.w) / 2))
    eq(card.y, Math.round((1080 - card.h) / 2))
    ok(inside(card, BOARD_RECT), `aspect ${aspect}: 카드가 판 안`)
    ok(inside(image, card) && inside(footer, card), `aspect ${aspect}: 그림과 쪽 번호 줄이 카드 안`)
  }
})

test('극단적인 비율도 판 안에 머문다', () => {
  const tall = layoutPage(0.2)
  eq(tall.image, { x: 860, y: 22, w: 996 * 0.2, h: 996 })
  eq(tall.card, { x: 838, y: 0, w: 996 * 0.2 + 44, h: 1080 })
  const wide = layoutPage(5)
  eq(wide.image, { x: 442, y: 416, w: 1036, h: 207.2 })
  eq(wide.card, { x: 420, y: 394, w: 1080, h: 207.2 + 84 })
  // 씨앗이 고정된 난수로 넓은 범위를 훑는다
  let seed = 20261201
  const rand = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff)
  for (let i = 0; i < 2000; i++) {
    const aspect = Math.exp((rand() - 0.5) * 12) // 약 0.0025 ~ 400
    const { card, image, footer } = layoutPage(aspect)
    assert.ok(inside(card, BOARD_RECT), `aspect ${aspect}: 카드가 판 밖으로 나감`)
    assert.ok(inside(image, card) && inside(footer, card), `aspect ${aspect}`)
    assert.ok(image.w > 0 && image.h > 0, `aspect ${aspect}`)
  }
  checks += 2000
  for (const aspect of [1e-6, 1e6, Number.MIN_VALUE, Number.MAX_VALUE]) {
    const { card } = layoutPage(aspect)
    ok(inside(card, BOARD_RECT) && Number.isFinite(card.w) && Number.isFinite(card.h), `aspect ${aspect}`)
  }
})

test('같은 비율이면 늘 같은 결과이고, 부를 때마다 새 객체다', () => {
  const a = layoutPage(16 / 9)
  const b = layoutPage(16 / 9)
  eq(a, b)
  ok(a !== b && a.card !== b.card && a.image !== b.image && a.footer !== b.footer)
})

test('잘못된 비율은 RangeError', () => {
  for (const bad of [0, -1, -0, NaN, Infinity, -Infinity, undefined, null, '1.5', {}, [], true]) {
    throws(() => layoutPage(bad), RangeError, `layoutPage(${String(bad)})`)
  }
  throws(() => layoutPage(), RangeError)
})

test('contentBounds: 화이트보드는 선이 어디에 있든 판 전체', () => {
  eq(contentBounds(null, []), { x: 0, y: 0, w: 1920, h: 1080 })
  eq(contentBounds(null, [stroke(100, 100, 200, 200)]), { x: 0, y: 0, w: 1920, h: 1080 })
  eq(contentBounds(null), { x: 0, y: 0, w: 1920, h: 1080 })
  const rect = contentBounds(null, [])
  ok(rect !== BOARD_RECT && !Object.isFrozen(rect), '판 사각형 자체가 아니라 복사본')
})

test('contentBounds: 선이 없거나 카드 안에만 있으면 카드 그대로', () => {
  for (const aspect of [16 / 9, 4 / 3, 1 / Math.SQRT2, 0.2, 5]) {
    const layout = layoutPage(aspect)
    eq(contentBounds(layout, []), layout.card, `aspect ${aspect}: 선 없음`)
    eq(contentBounds(layout), layout.card, `aspect ${aspect}: 선 목록 없음`)
    const cx = layout.card.x + layout.card.w / 2
    const cy = layout.card.y + layout.card.h / 2
    eq(contentBounds(layout, [stroke(cx - 10, cy - 10, cx + 10, cy + 10)]), layout.card, `aspect ${aspect}: 카드 안의 선`)
  }
  const layout = layoutPage(16 / 9)
  ok(contentBounds(layout, []) !== layout.card, '카드 객체 자체가 아니라 새 객체')
})

test('contentBounds: 카드 왼쪽의 선까지 포함한다', () => {
  const layout = layoutPage(16 / 9) // 카드 (420, 207, 1080, 666.75)
  const left = stroke(100, 300, 180, 380)
  eq(contentBounds(layout, [left]), { x: 100, y: 207, w: 1400, h: 666.75 })
  // 위·아래·오른쪽으로도 넓어진다
  const more = [left, stroke(1600, 50.5, 1700.25, 120), stroke(900, 950, 960, 1000.5)]
  eq(contentBounds(layout, more), { x: 100, y: 50.5, w: 1600.25, h: 950 })
  // 순서와 상관없다
  eq(contentBounds(layout, [...more].reverse()), { x: 100, y: 50.5, w: 1600.25, h: 950 })
})

test('contentBounds: 판 밖으로 나간 부분은 잘라 낸다', () => {
  const layout = layoutPage(16 / 9)
  // 굵은 선이 판 가장자리에 걸치면 사각형이 굵기만큼 밖으로 나간다
  const edge = [stroke(-10, 400, 30, 440), stroke(1900, 1060, 1930, 1090)]
  eq(contentBounds(layout, edge), { x: 0, y: 207, w: 1920, h: 1080 - 207 })
  eq(contentBounds(layout, [stroke(-50, -50, 2000, 1200)]), { x: 0, y: 0, w: 1920, h: 1080 })
  // gu 정수 그대로: 1 gu = 1/32 bu
  eq(contentBounds(layout, [{ bounds: [3201, 9601, 3300, 9700] }]).x, 3201 / 32)
})

test('contentBounds: 사각형이 이상한 선은 뺀다', () => {
  const layout = layoutPage(16 / 9)
  const junk = [
    { bounds: [NaN, 0, 10, 10] },
    { bounds: [0, 0, Infinity, 10] },
    { bounds: [-Infinity, 0, 10, 10] },
    { bounds: [100, 100, 50, 50] }, // 뒤집힌 사각형
    { bounds: [] },
    {},
    null,
  ]
  eq(contentBounds(layout, junk), layout.card)
  eq(contentBounds(layout, [...junk, stroke(100, 300, 180, 380)]), { x: 100, y: 207, w: 1400, h: 666.75 })
})

test('contentBounds: 넘겨받은 것을 바꾸지 않는다', () => {
  const layout = layoutPage(4 / 3)
  const copy = structuredClone(layout)
  const strokes = Object.freeze([Object.freeze({ bounds: Object.freeze([0, 0, 64, 64]) })])
  contentBounds(layout, strokes)
  eq(layout, copy)
  // 배열이 아닌 반복 가능한 것도 받는다
  eq(contentBounds(layout, new Set(strokes)), contentBounds(layout, strokes))
})
