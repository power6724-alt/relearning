// 물건(텍스트·메모·그림)을 main 캔버스에 칠한다 (docs/board-design.md 15.4, 그림은 25장).
//
// 캐시 없이 main을 칠할 때마다 바로 그린다(몇 개 안 되고, 배치는 미리 계산해 둔다).
// 보기 변환을 그대로 걸고 bu 좌표로 글자를 쓴다: 확대하면 글꼴이 그 배율로 다시 그려져 선명하다.
// 다크 모드(10장): 캔버스 안에 칠하므로 브라우저가 색을 바꾸지 않는다.
import { BOARD_W, BOARD_H, OBJECTS } from '../config.js'
import { objectFont } from '../objects/objectLayout.js'
import { boardImages } from './imageCache.js'

const MEMO_BORDER = 'rgba(46, 53, 66, 0.14)' // 메모의 아주 옅은 테두리

function roundedRect(ctx, x, y, w, h, r) {
  const radius = Math.max(0, Math.min(r, w / 2, h / 2))
  ctx.beginPath()
  ctx.moveTo(x + radius, y)
  ctx.arcTo(x + w, y, x + w, y + h, radius)
  ctx.arcTo(x + w, y + h, x, y + h, radius)
  ctx.arcTo(x, y + h, x, y, radius)
  ctx.arcTo(x, y, x + w, y, radius)
  ctx.closePath()
}

/**
 * 물건들을 ID순으로 칠한다.
 * @param {CanvasRenderingContext2D} ctx main 컨텍스트 (변환은 단위 행렬이라고 본다)
 * @param {ReadonlyArray<object>} list SceneObject[] (ID순)
 * @param {Object} o
 * @param {number} o.S  기기 px / bu
 * @param {number} o.tx 판 왼쪽 위의 기기 px
 * @param {number} o.ty
 * @param {number} o.W  캔버스 폭 (기기 px)
 * @param {number} o.H
 * @param {(obj: object) => object} o.layoutOf 배치 (objectLayout의 ObjectLayout)
 * @param {(obj: object) => (object | null)} o.resolve 대신 그릴 것 (옮기는 중 미리 보기). null이면 그리지 않는다
 * @returns {number} 칠한 물건 수
 */
// 글꼴 크기마다 글꼴의 위·아래 높이 (CSS가 줄 상자 안에 글자를 놓을 때 쓰는 값과 같다)
const fontBoxes = new Map()
function fontBox(ctx, fontPx) {
  let box = fontBoxes.get(fontPx)
  if (!box) {
    const m = ctx.measureText('가Ag')
    const ascent = m.fontBoundingBoxAscent ?? fontPx * 0.8
    const descent = m.fontBoundingBoxDescent ?? fontPx * 0.2
    box = { ascent, descent }
    if (fontBoxes.size > 64) fontBoxes.clear()
    fontBoxes.set(fontPx, box)
  }
  return box
}

// 그림 하나 (ctx에는 판 변환이 걸려 있다). 아직 받지 못했으면 회색 상자와 안내
function paintImage(ctx, obj, S, images) {
  const { state, image } = images.get(obj)
  if (image) {
    const turned = obj.rot === 90 || obj.rot === 270
    const [w, h] = turned ? [obj.h, obj.w] : [obj.w, obj.h]
    ctx.save()
    ctx.imageSmoothingEnabled = true
    ctx.imageSmoothingQuality = 'high'
    ctx.translate(obj.x + obj.w / 2, obj.y + obj.h / 2)
    if (obj.rot) ctx.rotate((obj.rot * Math.PI) / 180)
    ctx.drawImage(image, -w / 2, -h / 2, w, h)
    ctx.restore()
    return
  }
  ctx.fillStyle = '#EEF0F4'
  ctx.fillRect(obj.x, obj.y, obj.w, obj.h)
  ctx.lineWidth = 1 / S
  ctx.strokeStyle = MEMO_BORDER
  ctx.strokeRect(obj.x, obj.y, obj.w, obj.h)
  const px = Math.min(28, obj.h / 3, obj.w / 12)
  ctx.save()
  ctx.fillStyle = '#6B7484'
  ctx.font = objectFont(px)
  ctx.textAlign = 'center'
  ctx.fillText(state === 'failed' ? '그림을 받지 못했어요' : '그림을 받는 중…', obj.x + obj.w / 2, obj.y + obj.h / 2 + px / 3)
  ctx.restore()
}

export function paintObjects(ctx, list, { S, tx, ty, W, H, layoutOf, resolve, images = boardImages }) {
  if (!list.length) return 0
  let drawn = 0
  ctx.save()
  // 판 밖은 칠하지 않는다 (물건은 판 안에 있게 막지만, 글꼴 차이로 조금 넘칠 수 있다)
  ctx.beginPath()
  ctx.rect(tx, ty, BOARD_W * S, BOARD_H * S)
  ctx.clip()
  ctx.setTransform(S, 0, 0, S, tx, ty)
  ctx.globalAlpha = 1
  ctx.textAlign = 'left'
  ctx.textBaseline = 'alphabetic'
  for (const item of list) {
    const obj = resolve(item)
    if (!obj) continue
    const layout = layoutOf(obj)
    const x0 = tx + obj.x * S
    const y0 = ty + obj.y * S
    if (x0 > W || y0 > H || x0 + layout.width * S < 0 || y0 + layout.height * S < 0) continue // 화면 밖
    if (obj.type === 'image') {
      paintImage(ctx, obj, S, images)
      drawn += 1
      continue
    }
    if (obj.type === 'memo') {
      roundedRect(ctx, obj.x, obj.y, layout.width, layout.height, OBJECTS.memoRadius)
      ctx.fillStyle = obj.color
      ctx.fill()
      ctx.lineWidth = 1 / S // 화면에서 늘 1 기기 px
      ctx.strokeStyle = MEMO_BORDER
      ctx.stroke()
      ctx.fillStyle = OBJECTS.memoTextColor
    } else {
      ctx.fillStyle = obj.color
    }
    ctx.font = objectFont(layout.fontPx)
    const left = obj.x + layout.padding
    // 편집 창(CSS)과 같은 규칙으로 놓는다: 줄 상자의 남는 높이를 위아래로 나누고 그 아래에 글꼴의 위 높이만큼 내려 기준선.
    // ('middle' 기준선으로 놓으면 글자 크기의 1/8쯤 위로 떠서, 편집을 마칠 때 글이 튀어 오른다)
    const box = fontBox(ctx, layout.fontPx)
    let y = obj.y + layout.padding + (layout.lineHeightPx - (box.ascent + box.descent)) / 2 + box.ascent
    for (const line of layout.lines) {
      if (line) ctx.fillText(line, left, y)
      y += layout.lineHeightPx
    }
    drawn += 1
  }
  ctx.restore()
  return drawn
}
