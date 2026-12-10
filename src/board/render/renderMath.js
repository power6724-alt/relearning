// 그리기 모듈의 계산만 모은 파일. 화면(DOM)을 모른다 → Node에서 시험한다 (tests/unit/render-math.test.js).
// 규칙과 이유: docs/board-design.md 5장.
//
// 좌표
//   기기 px = (bu × s + t) × dpr.  아래에서 S = s × dpr (기기 px / bu), T = t × dpr.
//   필기 캐시의 모양(geom) = { width, height, k, ox, oy }: 캐시 픽셀 = gu × k + o.
import { BOARD_W, BOARD_H, GRID, RENDER, PDF } from '../config.js'
import { fitRect, fitPadding } from '../view/viewport.js'

/** 배율이 이만큼(상대값) 안에서 같으면 같은 배율로 본다 */
export const SCALE_EPSILON = 1e-6
/** 위치가 정수에서 이만큼(기기 px) 안이면 픽셀에 맞은 것으로 본다 */
export const ALIGN_EPSILON = 1e-3
/** 부분 다시 그리기에서 선의 사각형을 이만큼(기기 px) 넓힌다 (가장자리의 흐린 픽셀까지 지우게) */
export const DIRTY_PAD_PX = 2

const SIZE_EPSILON = 1e-6 // pdfDoc.js가 캔버스 크기를 올림할 때 쓰는 값과 같다

/**
 * 두 배율이 같은가 (계산 오차만 봐준다).
 * @param {number} a
 * @param {number} b
 * @returns {boolean}
 */
export function sameScale(a, b) {
  return Math.abs(a - b) <= SCALE_EPSILON * Math.max(Math.abs(a), Math.abs(b))
}

// ── 나눠 그리기의 한 프레임 몫 ─────────────────────────────────────────────

/**
 * 필기 캐시를 통째로 다시 그릴 때 한 프레임에 그릴 조절점 수를 정한다.
 * 직전 프레임 간격이 slowMs를 넘으면 절반으로, 세 프레임 연속 fastMs 이하면 1.25배로 (min ~ max).
 * @param {{ points?: { start: number, min: number, max: number }, slowMs?: number, fastMs?: number }} [options]
 * @returns {{ readonly points: number, frame(intervalMs: number): number, reset(): void }}
 */
export function createSliceController({
  points = RENDER.slicePoints,
  slowMs = RENDER.sliceSlowMs,
  fastMs = RENDER.sliceFastMs,
} = {}) {
  let value = points.start
  let fast = 0
  return {
    get points() {
      return value
    },
    /** 직전 프레임 간격(ms)을 알려 준다. 돌려주는 값은 이번 프레임의 몫 */
    frame(intervalMs) {
      if (!(intervalMs >= 0)) return value
      if (intervalMs > slowMs) {
        value = Math.max(points.min, Math.floor(value / 2))
        fast = 0
      } else if (intervalMs <= fastMs) {
        fast += 1
        if (fast >= 3) {
          value = Math.min(points.max, Math.round(value * 1.25))
          fast = 0
        }
      } else {
        fast = 0
      }
      return value
    },
    reset() {
      value = points.start
      fast = 0
    },
  }
}

// ── 보이는 부분과 여백 ─────────────────────────────────────────────────────

/**
 * detail 캐시가 보이는 부분 바깥으로 더 그려 두는 여백 (화면 크기의 비율, 한쪽 기준).
 * 캐시 한 장이 max(600만, 화면 픽셀) 픽셀을 넘지 않게 한다.
 * @param {number} stagePixels 화면 캔버스의 기기 픽셀 수
 * @returns {number} 0 ~ RENDER.detailMaxMargin
 */
export function detailMargin(stagePixels) {
  if (!(stagePixels > 0)) return 0
  const m = (Math.sqrt(Math.max(RENDER.detailMaxPixels, stagePixels) / stagePixels) - 1) / 2
  return Math.min(RENDER.detailMaxMargin, Math.max(0, m))
}

/**
 * 여백을 기기 px 정수로. 여백을 더한 한 변이 RENDER.maxSidePx를 넘지 않게 줄인다.
 * @param {number} deviceW 화면 캔버스 가로 (기기 px)
 * @param {number} deviceH
 * @returns {{ mx: number, my: number }}
 */
export function detailMarginPx(deviceW, deviceH) {
  const m = detailMargin(deviceW * deviceH)
  const cap = (side) => Math.max(0, Math.min(Math.floor(side * m), Math.floor((RENDER.maxSidePx - side) / 2)))
  return { mx: cap(deviceW), my: cap(deviceH) }
}

/**
 * 판이 화면에서 차지하는 사각형 (기기 px, 소수).
 * @param {{ s: number, tx: number, ty: number }} view
 * @param {number} dpr
 * @returns {{ x: number, y: number, w: number, h: number }}
 */
export function boardDest(view, dpr) {
  const S = view.s * dpr
  return { x: view.tx * dpr, y: view.ty * dpr, w: BOARD_W * S, h: BOARD_H * S }
}

/**
 * 화면에 보이는 판의 부분 (기기 px). 판이 화면 밖이면 null.
 * @returns {{ x: number, y: number, w: number, h: number } | null}
 */
export function visibleBoard(view, dpr, deviceW, deviceH) {
  const b = boardDest(view, dpr)
  const x0 = Math.max(0, b.x)
  const y0 = Math.max(0, b.y)
  const x1 = Math.min(deviceW, b.x + b.w)
  const y1 = Math.min(deviceH, b.y + b.h)
  if (!(x1 > x0 && y1 > y0)) return null
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }
}

/**
 * outer가 inner를 덮는가.
 * @param {{ x: number, y: number, w: number, h: number }} outer
 * @param {{ x: number, y: number, w: number, h: number }} inner
 * @param {number} [eps]
 * @returns {boolean}
 */
export function rectCovers(outer, inner, eps = ALIGN_EPSILON) {
  return (
    outer.x <= inner.x + eps &&
    outer.y <= inner.y + eps &&
    outer.x + outer.w >= inner.x + inner.w - eps &&
    outer.y + outer.h >= inner.y + inner.h - eps
  )
}

// ── 필기 캐시의 모양 ───────────────────────────────────────────────────────

/**
 * inkBase의 모양: 판 전체, 늘 같은 크기 (화면 크기·배율과 상관없다).
 * @returns {{ width: number, height: number, k: number, ox: number, oy: number }}
 */
export function inkBaseGeometry() {
  const perBu = RENDER.inkBasePxPerBu
  return { width: Math.round(BOARD_W * perBu), height: Math.round(BOARD_H * perBu), k: perBu / GRID, ox: 0, oy: 0 }
}

/**
 * inkDetail의 모양: 지금 보이는 판의 부분 + 여백을 판 안으로 자른 것, 지금 배율 그대로.
 * 캐시의 왼쪽 위는 화면의 정수 기기 픽셀에 놓인다(멈춘 화면에서 1:1로 붙이기 위해).
 * @returns {{ width: number, height: number, k: number, ox: number, oy: number } | null} 판이 화면 밖이면 null
 */
export function inkDetailGeometry(view, dpr, deviceW, deviceH) {
  const S = view.s * dpr
  const tx = view.tx * dpr
  const ty = view.ty * dpr
  const { mx, my } = detailMarginPx(deviceW, deviceH)
  const x0 = Math.max(-mx, Math.floor(tx))
  const y0 = Math.max(-my, Math.floor(ty))
  const x1 = Math.min(deviceW + mx, Math.ceil(tx + BOARD_W * S))
  const y1 = Math.min(deviceH + my, Math.ceil(ty + BOARD_H * S))
  if (!(x1 > x0 && y1 > y0)) return null
  return { width: x1 - x0, height: y1 - y0, k: S / GRID, ox: tx - x0, oy: ty - y0 }
}

/**
 * 그 모양의 캐시를 지금 보기로 화면에 붙일 자리 (기기 px). f = 늘리는 배수 (1이면 그대로).
 * @returns {{ x: number, y: number, w: number, h: number, f: number }}
 */
export function surfaceDest(geom, view, dpr) {
  const f = (view.s * dpr) / (geom.k * GRID)
  return { x: view.tx * dpr - geom.ox * f, y: view.ty * dpr - geom.oy * f, w: geom.width * f, h: geom.height * f, f }
}

/**
 * 그 모양의 inkDetail을 지금 보기에서 그대로 쓸 수 있는가: 배율이 같고, 보이는 판을 덮고,
 * (aligned를 요구하면) 정수 픽셀 자리에 놓인다.
 * @param {{ width: number, height: number, k: number, ox: number, oy: number } | null} geom
 * @param {{ aligned?: boolean }} [options]
 * @returns {boolean}
 */
export function inkDetailUsable(geom, view, dpr, deviceW, deviceH, { aligned = false } = {}) {
  if (!geom) return false
  if (!sameScale(geom.k * GRID, view.s * dpr)) return false
  const dest = surfaceDest(geom, view, dpr)
  const visible = visibleBoard(view, dpr, deviceW, deviceH)
  if (visible && !rectCovers(dest, visible)) return false
  if (aligned && !(isAligned(dest.x) && isAligned(dest.y))) return false
  return true
}

/** 정수 기기 픽셀에 놓였는가 */
export function isAligned(value) {
  return Math.abs(value - Math.round(value)) <= ALIGN_EPSILON
}

/**
 * 그림을 붙일 자리를 정한다. 배율이 정확히 1이고 정수 자리면 exact: true (보간 없이, 정수 좌표로 붙인다).
 * @param {{ x: number, y: number, w: number, h: number }} dest
 * @param {number} canvasW 그림의 실제 픽셀 크기
 * @param {number} canvasH
 * @returns {{ x: number, y: number, w: number, h: number, exact: boolean }}
 */
export function placeBlit(dest, canvasW, canvasH) {
  const exact =
    Math.abs(dest.w - canvasW) <= SCALE_EPSILON * canvasW &&
    Math.abs(dest.h - canvasH) <= SCALE_EPSILON * canvasH &&
    isAligned(dest.x) &&
    isAligned(dest.y)
  if (!exact) return { x: dest.x, y: dest.y, w: dest.w, h: dest.h, exact: false }
  return { x: Math.round(dest.x), y: Math.round(dest.y), w: canvasW, h: canvasH, exact: true }
}

// ── 부분 다시 그리기의 사각형 ──────────────────────────────────────────────

/**
 * 선의 사각형(gu)을 캐시의 정수 픽셀 사각형으로. 캐시 밖이면 null.
 * @param {ArrayLike<number>} bounds [minX, minY, maxX, maxY] gu
 * @param {{ width: number, height: number, k: number, ox: number, oy: number }} geom
 * @param {number} [pad] 넓힐 픽셀 수
 * @returns {{ x0: number, y0: number, x1: number, y1: number } | null}
 */
export function boundsToRect(bounds, geom, pad = 0) {
  const x0 = Math.max(0, Math.floor(bounds[0] * geom.k + geom.ox) - pad)
  const y0 = Math.max(0, Math.floor(bounds[1] * geom.k + geom.oy) - pad)
  const x1 = Math.min(geom.width, Math.ceil(bounds[2] * geom.k + geom.ox) + pad)
  const y1 = Math.min(geom.height, Math.ceil(bounds[3] * geom.k + geom.oy) + pad)
  if (!(x1 > x0 && y1 > y0)) return null
  return { x0, y0, x1, y1 }
}

/** 두 사각형({ x0, y0, x1, y1 })이 겹치는가 (맞닿기만 한 것은 겹치지 않는다) */
export function rectsIntersect(a, b) {
  return a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1
}

// ── 페이지 그림 ────────────────────────────────────────────────────────────

/**
 * 페이지 전체 그림(base)의 배율 (기기 px / bu): "카드만 화면에 맞춘" 배율 × dpr. 긴 변이 4096을 넘지 않게.
 * @param {{ card: object, image: { w: number, h: number } }} layout layoutPage의 결과
 * @param {{ w: number, h: number, dpr: number }} stage
 * @param {'right' | 'left' | 'bottom'} toolbarPosition
 * @returns {number}
 */
export function basePageScale(layout, stage, toolbarPosition) {
  const fit = fitRect({ w: stage.w, h: stage.h }, layout.card, fitPadding(toolbarPosition)).s
  return Math.min(fit * stage.dpr, RENDER.maxSidePx / Math.max(layout.image.w, layout.image.h))
}

/**
 * 지금 보기에서 필요한 페이지 detail: 배율과, 그 배율의 페이지 픽셀로 잰 "보이는 부분 + 여백".
 * 배율은 페이지 전체로 환산한 긴 변이 PDF.maxDetailPagePx를 넘지 않게 한다(더 확대하면 그 그림을 늘려 쓴다).
 * @param {{ s: number, tx: number, ty: number }} view
 * @param {number} dpr
 * @param {number} deviceW
 * @param {number} deviceH
 * @param {{ x: number, y: number, w: number, h: number }} image 페이지 그림 자리 (bu)
 * @returns {{ scale: number, widthPx: number, region: { x: number, y: number, w: number, h: number } | null,
 *   visible: { x0: number, y0: number, x1: number, y1: number } | null }} 페이지가 화면에 안 보이면 region·visible이 null
 */
export function pageDetailPlan(view, dpr, deviceW, deviceH, image) {
  const S = view.s * dpr
  const scale = Math.min(S, PDF.maxDetailPagePx / Math.max(image.w, image.h))
  const widthPx = image.w * scale
  const pageW = Math.ceil(widthPx - SIZE_EPSILON)
  const pageH = Math.ceil(image.h * scale - SIZE_EPSILON)
  const r = scale / S // 화면의 기기 px → 페이지 픽셀
  const ix = view.tx * dpr + image.x * S
  const iy = view.ty * dpr + image.y * S
  const vx0 = Math.max(0, (0 - ix) * r)
  const vy0 = Math.max(0, (0 - iy) * r)
  const vx1 = Math.min(pageW, (deviceW - ix) * r)
  const vy1 = Math.min(pageH, (deviceH - iy) * r)
  if (!(vx1 > vx0 && vy1 > vy0)) return { scale, widthPx, region: null, visible: null }
  const { mx, my } = detailMarginPx(deviceW, deviceH)
  const max = RENDER.maxSidePx
  const x0 = Math.max(0, Math.floor(vx0 + SIZE_EPSILON) - Math.floor(mx * r))
  const y0 = Math.max(0, Math.floor(vy0 + SIZE_EPSILON) - Math.floor(my * r))
  const x1 = Math.min(pageW, Math.ceil(vx1 - SIZE_EPSILON) + Math.floor(mx * r), x0 + max)
  const y1 = Math.min(pageH, Math.ceil(vy1 - SIZE_EPSILON) + Math.floor(my * r), y0 + max)
  return {
    scale,
    widthPx,
    region: { x: x0, y: y0, w: x1 - x0, h: y1 - y0 },
    visible: { x0: vx0, y0: vy0, x1: vx1, y1: vy1 },
  }
}

/**
 * 다 그려진 detail이 그 계획을 채우는가: 배율이 같고, 보이는 부분을 덮는다.
 * @param {{ widthPx: number, region: { x: number, y: number, w: number, h: number } } | null} detail
 * @param {ReturnType<typeof pageDetailPlan>} plan
 * @returns {boolean}
 */
export function pageDetailCovers(detail, plan) {
  if (!detail || !plan.visible) return false
  if (!sameScale(detail.widthPx, plan.widthPx)) return false
  const { region } = detail
  const v = plan.visible
  const eps = ALIGN_EPSILON
  return (
    region.x <= v.x0 + eps && region.y <= v.y0 + eps && region.x + region.w >= v.x1 - eps && region.y + region.h >= v.y1 - eps
  )
}
