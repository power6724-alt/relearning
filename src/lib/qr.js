// QR 코드 그림 (docs/board-design.md 17.7: 학생 입장 주소와 게스트 주소).
// 부품 qrcode-generator가 칸의 검정·하양을 정하고, 여기서는 그것을 SVG 선 하나로 바꾼다.
// 그림 파일이나 캔버스를 만들지 않으므로 크게 띄워도(인쇄·TV) 깨지지 않는다.
import qrcode from 'qrcode-generator'

/**
 * 글자열을 한 글자가 1바이트인 글자열(UTF-8)로 바꾼다.
 * 부품은 글자 코드의 아래 8비트만 쓰기 때문에, 한글이 든 주소를 그대로 주면 깨진다.
 */
function toByteString(text) {
  let out = ''
  for (const byte of new TextEncoder().encode(text)) out += String.fromCharCode(byte)
  return out
}

/**
 * QR 코드를 SVG path로 만든다. `<svg viewBox="0 0 size size"><path d={d} /></svg>`로 그린다.
 * 오류 복구 수준은 M(15%), 크기는 글자 수에 맞춰 저절로 정해진다.
 * @param {string} text 담을 글자 (주소)
 * @param {{ margin?: number }} [options] margin: 둘레의 흰 여백(칸 수)
 * @returns {{ size: number, d: string }} size: 여백을 더한 한 변의 칸 수, d: 검은 칸들의 path (줄마다 이어진 칸을 한 조각으로)
 */
export function qrPath(text, { margin = 2 } = {}) {
  const pad = Math.max(0, Math.floor(Number(margin) || 0))
  const qr = qrcode(0, 'M')
  qr.addData(toByteString(String(text)), 'Byte')
  try {
    qr.make()
  } catch {
    throw new Error('주소가 너무 길어서 QR 코드를 만들 수 없어요.')
  }
  const count = qr.getModuleCount()
  let d = ''
  for (let row = 0; row < count; row++) {
    for (let col = 0; col < count; col++) {
      if (!qr.isDark(row, col)) continue
      let end = col + 1
      while (end < count && qr.isDark(row, end)) end++
      const width = end - col
      d += `M${col + pad} ${row + pad}h${width}v1h-${width}z`
      col = end
    }
  }
  return { size: count + pad * 2, d }
}
