// 층의 글자열들(선·텍스트·메모)을 캔버스 하나에 그린다. 복습 PDF(src/lib/reviewPdf.js)와 모니터링의 작은 화면(Monitor.jsx)이 함께 쓴다.
// 화면의 그리는 코드(선 윤곽 strokePaths, 물건 objectPaint)를 그대로 써서 판서 화면과 똑같이 보이게 한다.
// 순서도 화면과 같다: 모든 층의 물건(텍스트·메모)을 아래 층부터 먼저, 그 위에 모든 층의 선을 아래 층부터.
// 선 윤곽은 선 객체를 열쇠로 기억된다(strokePaths): 같은 그림을 자주 다시 그리는 곳(모니터링)은 createEntryDecoder로
// 읽은 선·물건을 들고 있다가 바뀐 글자열만 다시 읽는다. 그래야 윤곽 기억이 맞아 다시 그리기가 가볍다.
import { GRID } from '../config.js'
import { strokeFromData, strokeAlpha, strokeCssColor } from '../ink/stroke.js'
import { isObjectData, objectFromData } from '../objects/objectCodec.js'
import { createLayoutCache, canvasMeasure } from '../objects/objectLayout.js'
import { paintObjects } from './objectPaint.js'
import { getStrokePath } from './strokePaths.js'

const NONE = Object.freeze({ strokes: Object.freeze([]), objects: Object.freeze([]) })

/**
 * 층 하나의 글자열을 읽는 곳을 만든다. 읽은 것을 기억해 두고, 다음에는 ID·글자열이 바뀐 것만 다시 읽는다.
 * @param {{ decodeStroke?: Function, decodeObject?: Function }} [deps] 시험에서 읽는 함수를 바꿔 끼운다
 * @returns {{ decode: (entries: Array<[string, string]>) => { strokes: object[], objects: object[] }, clear: () => void }}
 *   decode는 같은 entries 배열을 다시 받으면 지난 결과를 그대로 돌려준다
 */
export function createEntryDecoder({ decodeStroke = strokeFromData, decodeObject = objectFromData } = {}) {
  let known = new Map() // ID → { data, item, object }
  let lastEntries = null
  let lastResult = NONE
  return {
    decode(entries) {
      if (!Array.isArray(entries) || entries.length === 0) {
        known = new Map()
        lastEntries = entries
        lastResult = NONE
        return NONE
      }
      if (entries === lastEntries) return lastResult
      const next = new Map()
      const strokes = []
      const objects = []
      for (const [id, data] of entries) {
        let hit = known.get(id)
        if (!hit || hit.data !== data) {
          const object = isObjectData(data)
          let item = null
          try {
            item = object ? decodeObject(id, data) : decodeStroke(id, data)
          } catch {
            item = null // 읽지 못하는 글자열은 화면처럼 건너뛴다
          }
          hit = { data, item, object }
        }
        next.set(id, hit)
        if (hit.item) (hit.object ? objects : strokes).push(hit.item)
      }
      known = next
      lastEntries = entries
      lastResult = { strokes, objects }
      return lastResult
    },
    clear() {
      known = new Map()
      lastEntries = null
      lastResult = NONE
    },
  }
}

/**
 * 글자열들을 한 번 읽는다 (기억하지 않는다).
 * @param {Array<[string, string]>} entries
 * @returns {{ strokes: object[], objects: object[] }}
 */
export function decodeEntries(entries) {
  return createEntryDecoder().decode(entries)
}

/**
 * 읽어 둔 층들을 화면과 같은 순서로 그린다: 모든 층의 물건을 먼저(아래 층부터), 그 위에 모든 층의 선(아래 층부터).
 * @param {CanvasRenderingContext2D} ctx
 * @param {Array<{ strokes: object[], objects: object[] }>} layers 아래 → 위
 * @param {{ x: number, y: number, w: number, h: number }} region 그림이 덮는 판의 사각형 (bu)
 * @param {number} S 그림 px / bu
 * @param {number} W 그림 폭 (px)
 * @param {number} H 그림 높이 (px)
 * @param {{ layouts?: { get: (obj: object) => object } }} [options] layouts: 물건 배치 기억 (자주 그리는 곳이 들고 있는다)
 * @returns {number} 그린 것의 수
 */
export function paintItems(ctx, layers, region, S, W, H, { layouts } = {}) {
  const objects = []
  const strokes = []
  for (const layer of layers) {
    if (!layer) continue
    for (const obj of layer.objects) objects.push(obj)
    for (const stroke of layer.strokes) strokes.push(stroke)
  }
  const tx = -region.x * S
  const ty = -region.y * S
  let count = 0
  if (objects.length > 0) {
    const cache = layouts ?? createLayoutCache(canvasMeasure(ctx))
    count += paintObjects(ctx, objects, { S, tx, ty, W, H, layoutOf: (obj) => cache.get(obj), resolve: (obj) => obj })
  }
  if (strokes.length === 0) return count
  const k = S / GRID
  ctx.save()
  ctx.setTransform(k, 0, 0, k, tx, ty)
  for (const stroke of strokes) {
    ctx.globalAlpha = strokeAlpha(stroke)
    ctx.fillStyle = strokeCssColor(stroke)
    ctx.fill(getStrokePath(stroke))
    count += 1
  }
  ctx.restore()
  return count
}

/**
 * 층 하나의 글자열들을 캔버스에 화면과 같은 모습으로 그린다: 물건(텍스트·메모)을 먼저, 그 위에 선.
 * @param {CanvasRenderingContext2D} ctx
 * @param {Array<[string, string]>} entries
 * @param {{ x: number, y: number, w: number, h: number }} region 그림이 덮는 판의 사각형 (bu)
 * @param {number} S 그림 px / bu
 * @param {number} W 그림 폭 (px)
 * @param {number} H 그림 높이 (px)
 * @returns {number} 그린 것의 수
 */
export function paintEntries(ctx, entries, region, S, W, H) {
  return paintItems(ctx, [decodeEntries(entries)], region, S, W, H)
}
