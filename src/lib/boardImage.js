// 판에 넣을 그림 (docs/board-design.md 25장): 줄여서 교재 저장소에 올리고, 학생들이 한꺼번에 묻지 않게 데워 둔다.
// 저장소의 스크립트는 PDF를 올리는 길 그대로 쓴다(바이트를 들여다보지 않는다). 파일 이름만 그림 이름이다.
import { boardImages } from '../board/render/imageCache.js'
import { deployIdOf, imageFiles, makeFileRef } from './bookFiles.js'
import { uploadFile } from './bookStore.js'

const MAX_SIDE = 1600 // 긴 쪽 (px)
const JPEG_QUALITY = 0.86
const MAX_PNG_BYTES = 1.5 * 1024 * 1024 // 비치는 그림이라도 이보다 크면 흰 바탕의 JPEG로
const WARM_MS = 6000

export const MSG_BAD_IMAGE = '이 그림은 열 수 없어요. JPG나 PNG 그림으로 다시 해 보세요.'
export const MSG_UPLOAD_FAILED = '그림을 올리지 못했어요. 인터넷 연결을 확인하고 다시 해 보세요.'

const toBlob = (canvas, type, quality) =>
  new Promise((resolve, reject) => canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error(MSG_BAD_IMAGE))), type, quality))

function draw(source, w, h, background = null) {
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d')
  if (background) {
    ctx.fillStyle = background
    ctx.fillRect(0, 0, w, h)
  }
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(source, 0, 0, w, h)
  return canvas
}

/** 비치는 곳이 있는가 (작게 그려서 본다) */
function isSeeThrough(source) {
  const { data } = draw(source, 64, 64).getContext('2d').getImageData(0, 0, 64, 64)
  for (let i = 3; i < data.length; i += 4) if (data[i] < 250) return true
  return false
}

/**
 * 고른 그림을 열어 올릴 크기로 줄인다. 휴대폰 사진의 방향(EXIF)은 브라우저가 맞춰 그린다.
 * @param {Blob} file
 * @returns {Promise<{ blob: Blob, width: number, height: number }>} JPEG 또는 (비치는 그림) PNG. 열 수 없으면 우리말 오류
 */
export async function prepareImage(file) {
  const url = URL.createObjectURL(file)
  try {
    const img = new Image()
    img.src = url
    await img.decode().catch(() => {
      throw new Error(MSG_BAD_IMAGE)
    })
    // 크기가 적혀 있지 않은 SVG는 0으로 나온다
    const [nw, nh] = [img.naturalWidth || 800, img.naturalHeight || 600]
    const k = Math.min(1, MAX_SIDE / Math.max(nw, nh))
    const width = Math.max(1, Math.round(nw * k))
    const height = Math.max(1, Math.round(nh * k))
    if (/jpe?g/i.test(file.type) || !isSeeThrough(img)) return { blob: await toBlob(draw(img, width, height, '#ffffff'), 'image/jpeg', JPEG_QUALITY), width, height }
    const png = await toBlob(draw(img, width, height), 'image/png')
    if (png.size <= MAX_PNG_BYTES) return { blob: png, width, height }
    return { blob: await toBlob(draw(img, width, height, '#ffffff'), 'image/jpeg', JPEG_QUALITY), width, height }
  } finally {
    URL.revokeObjectURL(url)
  }
}

const stamp = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 19).replace('T', ' ').replaceAll(':', '-')

/**
 * 줄인 그림을 저장소에 올린다. 다 올리면 이 기기의 보관함과 그리는 쪽에 바로 넣고(다시 받지 않게), 학생들이 받을 곳을 데워 둔다.
 * @param {{ url: string, key: string }} store 교재 저장소
 * @param {Blob} blob prepareImage의 blob
 * @param {{ onProgress?: (fraction: number) => void, signal?: AbortSignal }} [options]
 * @returns {Promise<{ file: string, bytes: number }>}
 */
export async function uploadImage(store, blob, { onProgress, signal } = {}) {
  const s = deployIdOf(store?.url)
  if (!s) throw new Error(MSG_UPLOAD_FAILED)
  const named = new File([blob], `수업 그림 ${stamp()}.${blob.type === 'image/png' ? 'png' : 'jpg'}`, { type: blob.type })
  let sent
  try {
    sent = await uploadFile(store, named, { kind: 'pdf', onProgress, signal })
  } catch (error) {
    if (error.name === 'AbortError') throw error
    // 주소·열쇠·옛 스크립트처럼 까닭이 분명한 것은 그 말을 그대로
    throw new Error(error.kind === 'lost' || error.kind === 'busy' || error.kind === 'network' || /자세히/.test(error.message ?? '') ? MSG_UPLOAD_FAILED : error.message, { cause: error })
  }
  const file = makeFileRef(s, sent.f)
  const files = imageFiles()
  await files.putBook(file, blob)
  boardImages.put(file, await createImageBitmap(blob))
  await Promise.race([files.warmBook(file, sent.b), new Promise((resolve) => setTimeout(resolve, WARM_MS))])
  return { file, bytes: sent.b }
}
