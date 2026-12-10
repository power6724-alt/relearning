// PDF 파일 → 자료 목록 한 줄에 넣을 정보 { title, n, z, zs?, b } (docs/board-design.md 18.5 "자료", 18.6).
// 수업 설계 화면에서 쓴다. 파일은 올리지 않고 쪽수·크기만 읽는다(수업 때 각 기기에서 같은 파일을 연다).
// pdf.js는 판서 화면과 같은 것(src/board/pdf/pdfDoc.js)을 쓰고, 덩치가 커서 부를 때에야 불러온다.
// 쪽 크기를 적는 규칙은 판서 엔진의 formatEntry(src/board/engine/materials.js)와 같다: 1쪽과 다른 쪽만, 60쪽까지.
import { FOLLOW } from '../board/config.js'

const MAX_ENTRY_CHARS = 2000 // 자료 목록 한 줄의 최대 길이 (규칙과 같다)
const MAX_FILE_REF = 'x'.repeat(301) // 교재의 f("배포 번호/파일 번호")가 가장 길 때 (19.5: 200 + 1 + 100)
const MAX_THUMB_CHARS = 12000 // 교재 목록의 작은 그림 (규칙과 같다)
const round2 = (v) => Math.round(v * 100) / 100

/**
 * 파일 이름으로 자료 제목을 만든다: 끝의 .pdf를 떼고 120자까지.
 * @param {string} fileName
 * @returns {string} 비면 'PDF'
 */
export function pdfTitle(fileName) {
  const text = String(fileName ?? '')
    .replace(/\.pdf$/i, '')
    .trim()
  return (text || 'PDF').slice(0, FOLLOW.maxTitleChars)
}

/**
 * 쪽 크기들로 자료 정보를 만든다 (readPdfInfo의 순수한 부분).
 * @param {{ title: string, sizes: Array<{ width: number, height: number }>, bytes?: number }} input sizes: 1쪽부터 모든 쪽의 크기(pt)
 * @returns {{ title: string, n: number, z: [number, number], zs?: { [page: string]: [number, number] }, b?: number }}
 *   n: 쪽수, z: 1쪽 크기, zs: 1쪽과 크기가 다른 쪽(1부터 센 쪽 번호 → 크기. 1~60쪽일 때만), b: 파일 바이트 수.
 *   { k: 'p', ...정보, o: 순서 }를 JSON으로 만들면 자료 목록 한 줄이 된다
 */
export function pdfInfoOf({ title, sizes, bytes }) {
  const first = sizes[0]
  const out = { title: String(title ?? '').slice(0, FOLLOW.maxTitleChars), n: sizes.length, z: [round2(first.width), round2(first.height)] }
  const zs = {}
  let count = 0
  for (let i = 1; i < sizes.length; i++) {
    const pair = [round2(sizes[i].width), round2(sizes[i].height)]
    if (pair[0] === out.z[0] && pair[1] === out.z[1]) continue
    zs[i + 1] = pair
    count += 1
  }
  if (count > 0 && count <= FOLLOW.maxSizedPages) out.zs = zs
  if (Number.isFinite(bytes)) out.b = bytes
  // 순서(o)가 네 자리이고 교재의 f가 가장 길어도 2000자 안에 들게, 넘으면 쪽별 크기를 뺀다 (엔진과 같다)
  if (out.zs && JSON.stringify({ k: 'p', ...out, o: 9999, f: MAX_FILE_REF }).length > MAX_ENTRY_CHARS) delete out.zs
  return out
}

/**
 * 자료 목록 한 줄(JSON 글자열)을 만든다: {"k":"p","t":제목,"n":쪽수,"o":순서,"z":…,"zs":…,"b":…} (엔진의 formatEntry와 같은 모양).
 * @param {{ title: string, n: number, z: [number, number], zs?: object, b?: number }} info readPdfInfo / pdfInfoOf의 결과
 * @param {number} order 자료 순서(o)
 * @returns {string}
 */
export function pdfEntry(info, order) {
  const out = { k: 'p', t: info.title, n: info.n, o: order, z: info.z }
  if (info.zs) out.zs = info.zs
  if (Number.isFinite(info.b)) out.b = info.b
  return JSON.stringify(out)
}

/**
 * PDF 파일을 열어 쪽수와 쪽 크기를 읽는다. 다 읽으면 문서를 닫는다.
 * @param {Blob} file File 또는 이름 없는 Blob(받은 교재)
 * @param {{ title?: string }} [options] title: 자료 제목. 없으면 파일 이름에서 만든다
 * @returns {Promise<{ title: string, n: number, z: [number, number], zs?: object, b: number }>}
 *   열지 못하면 보여 줄 수 있는 우리말 message를 가진 Error로 거절한다 ('PDF 파일이 아니거나 파일이 손상됐어요.' 등)
 */
export async function readPdfInfo(file, { title } = {}) {
  const { openPdfDocument } = await import('../board/pdf/pdfDoc.js')
  const doc = await openPdfDocument(file)
  try {
    if (doc.pageCount < 1 || doc.pageCount > 999) throw Object.assign(new Error('쪽수가 1~999쪽인 PDF만 쓸 수 있어요.'), { code: 'bad-input' })
    const sizes = []
    for (let i = 0; i < doc.pageCount; i++) sizes.push(await doc.pageSize(i))
    return pdfInfoOf({ title: title ?? pdfTitle(file.name), sizes, bytes: file.size })
  } finally {
    doc.destroy()
  }
}

/**
 * 1쪽 작은 그림을 만든다 (교재 목록에 보인다). 브라우저에서만 된다.
 * 12000자를 넘으면 화질과 폭을 줄여 다시 만든다.
 * @param {Blob} file
 * @param {number} [width] 그림 폭(px)
 * @returns {Promise<string | null>} data:image/jpeg;base64,… (12000자 이하). 만들지 못하면 null
 */
export async function pdfThumb(file, width = 120) {
  let doc = null
  let page = null
  try {
    const { openPdfDocument } = await import('../board/pdf/pdfDoc.js')
    doc = await openPdfDocument(file)
    page = await doc.render(0, { widthPx: width }).promise
    for (const scale of [1, 0.75, 0.5]) {
      const canvas = document.createElement('canvas')
      canvas.width = Math.max(1, Math.round(page.width * scale))
      canvas.height = Math.max(1, Math.round(page.height * scale))
      const ctx = canvas.getContext('2d')
      ctx.fillStyle = '#fff' // JPEG에는 투명이 없다: 흰 바탕
      ctx.fillRect(0, 0, canvas.width, canvas.height)
      ctx.drawImage(page, 0, 0, canvas.width, canvas.height)
      for (const quality of [0.7, 0.5, 0.35]) {
        const url = canvas.toDataURL('image/jpeg', quality)
        if (url.startsWith('data:image/jpeg') && url.length <= MAX_THUMB_CHARS) {
          canvas.width = 0
          return url
        }
      }
      canvas.width = 0
    }
    return null
  } catch {
    return null
  } finally {
    if (page) page.width = 0
    doc?.destroy()
  }
}
