// 페이지를 판(1920 × 1080 bu)에 놓는 규칙과, "화면에 맞춤"이 보여 줄 사각형 (docs/board-design.md 3장).
//
// 여기의 배치 규칙은 저장 형식의 일부다. 필기는 판 좌표로 저장되므로, 필기가 하나라도 저장된 뒤에
// 이 규칙(숫자, 반올림하는 자리, 계산 순서)을 바꾸면 옛 필기가 페이지와 어긋난다.
// 꼭 바꿔야 한다면 저장 형식 버전(V)을 올리고 옛 규칙을 남겨 두어야 한다.
import { BOARD_W, BOARD_H, GRID, CARD } from '../config.js'

/** @typedef {{ x: number, y: number, w: number, h: number }} Rect  사각형 (bu) */
/** @typedef {{ card: Rect, image: Rect, footer: Rect }} PageLayout  카드, 페이지 그림, 쪽 번호 줄 (bu) */

/** 판 전체 (bu). 실수로 바꾸지 못하게 얼려 둔다. */
export const BOARD_RECT = Object.freeze({ x: 0, y: 0, w: BOARD_W, h: BOARD_H })

/**
 * 페이지를 판에 놓는다. 그림은 1036 × 996 안에 비율을 지켜 꽉 차게, 카드는 판 가운데에 둔다.
 * 그림 크기는 반올림하지 않고 카드 위치만 정수로 반올림한다(저장 형식의 일부라 바꾸면 안 된다).
 * @param {number} aspect 보이는 방향(회전 반영)의 가로 ÷ 세로
 * @returns {PageLayout}
 * @throws {RangeError} aspect가 0보다 큰 유한한 수가 아닐 때
 */
export function layoutPage(aspect) {
  if (!(Number.isFinite(aspect) && aspect > 0)) {
    const shown = typeof aspect === 'number' ? String(aspect) : typeof aspect
    throw new RangeError(`layoutPage: 가로세로비는 0보다 큰 수여야 합니다 (받은 값: ${shown})`)
  }
  const { frame, footerGap, footerH, maxImageW, maxImageH } = CARD
  // 가로를 꽉 채워 보고, 세로가 넘치면 세로를 꽉 채운다. 꽉 찬 쪽은 계산 오차 없이 정확한 값이 된다.
  let imgW = maxImageW
  let imgH = maxImageW / aspect
  if (imgH > maxImageH) {
    imgH = maxImageH
    imgW = maxImageH * aspect
  }
  const cardW = imgW + frame * 2
  const cardH = imgH + frame * 2 + footerGap + footerH
  const cardX = Math.round((BOARD_W - cardW) / 2)
  const cardY = Math.round((BOARD_H - cardH) / 2)
  const image = { x: cardX + frame, y: cardY + frame, w: imgW, h: imgH }
  return {
    card: { x: cardX, y: cardY, w: cardW, h: cardH },
    image,
    footer: { x: image.x, y: image.y + imgH + footerGap, w: imgW, h: footerH },
  }
}

/**
 * "화면에 맞춤"이 포함해야 하는 사각형: 페이지 카드와 모든 선을 감싸고, 판 안으로 자른 것.
 * @param {PageLayout | null} layout layoutPage의 결과. 화이트보드는 null
 * @param {Iterable<{ bounds: ArrayLike<number> }>} [strokes] 선들. bounds = [minX, minY, maxX, maxY] (gu)
 * @returns {Rect} bu. 화이트보드는 선이 어디에 있든 판 전체
 */
export function contentBounds(layout, strokes) {
  if (!layout) return { ...BOARD_RECT }
  const card = layout.card
  const cardRight = card.x + card.w
  const cardBottom = card.y + card.h
  let minX = card.x
  let minY = card.y
  let maxX = cardRight
  let maxY = cardBottom
  if (strokes) {
    for (const stroke of strokes) {
      const b = stroke && stroke.bounds
      if (!b) continue
      const x0 = b[0] / GRID
      const y0 = b[1] / GRID
      const x1 = b[2] / GRID
      const y1 = b[3] / GRID
      // 숫자가 아닌 값이 하나라도 섞이면 그 선은 뺀다 (맞춤 결과가 NaN이 되면 화면이 통째로 사라진다)
      if (!(x0 <= x1 && y0 <= y1 && x0 > -Infinity && y0 > -Infinity && x1 < Infinity && y1 < Infinity)) continue
      if (x0 < minX) minX = x0
      if (y0 < minY) minY = y0
      if (x1 > maxX) maxX = x1
      if (y1 > maxY) maxY = y1
    }
  }
  // 선의 사각형은 굵기만큼 판 밖으로 나갈 수 있다. 카드는 언제나 판 안에 있다.
  if (minX < 0) minX = 0
  if (minY < 0) minY = 0
  if (maxX > BOARD_W) maxX = BOARD_W
  if (maxY > BOARD_H) maxY = BOARD_H
  // 카드 밖으로 나간 선이 없는 방향은 카드의 값을 그대로 쓴다 (뺄셈의 계산 오차가 맞춤 배율에 끼지 않게)
  return {
    x: minX,
    y: minY,
    w: minX === card.x && maxX === cardRight ? card.w : maxX - minX,
    h: minY === card.y && maxY === cardBottom ? card.h : maxY - minY,
  }
}
