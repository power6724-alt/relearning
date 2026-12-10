// 판에 넣은 그림(25장)을 받아 풀어 두는 곳. 판서·TV·복습·모니터링의 작은 화면·PDF가 함께 쓴다.
// 그리는 쪽은 get(물건)으로 지금 있는 것을 바로 쓰고, 없으면 받기 시작한다. 다 받으면 onChange로 알려 다시 그리게 한다.
import { imageFiles } from '../../lib/bookFiles.js'

const KEEP = 24 // 풀어 둔 그림의 수 (긴 쪽 1600px이면 하나에 8~10MB)
const FRESH_MS = 5000 // 방금 그린 그림은 버리지 않는다 (한 쪽에 그림이 아주 많아도 버리고 다시 받기를 되풀이하지 않게)
const RETRY_MS = 20000

/** 파일의 첫 바이트로 형식을 알아낸다 (저장소는 형식을 알려 주지 않는다) */
export function sniffImageType(head) {
  if (head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4e && head[3] === 0x47) return 'image/png'
  if (head[0] === 0xff && head[1] === 0xd8) return 'image/jpeg'
  return null
}

async function loadBitmap(file, bytes) {
  const blob = await imageFiles().fetchBook(file, bytes)
  const type = sniffImageType(new Uint8Array(await blob.slice(0, 4).arrayBuffer()))
  if (!type) throw new Error('그림 파일이 아니에요.')
  return createImageBitmap(new Blob([blob], { type }))
}

/**
 * @param {{ load?: (file: string, bytes: number) => Promise<ImageBitmap>, now?: () => number, setTimer?: (fn: () => void, ms: number) => unknown, keep?: number }} [deps] 시험에서 바꿔 끼운다
 * @returns {{ get: (obj: { file: string, bytes: number }) => { state: 'ready' | 'loading' | 'failed', image: ImageBitmap | null },
 *   put: (file: string, image: ImageBitmap) => void, ensure: (list: Array<{ file: string, bytes: number }>) => Promise<void>, onChange: (fn: () => void) => () => void }}
 */
export function createImageCache({ load = loadBitmap, now = Date.now, setTimer = (fn, ms) => setTimeout(fn, ms), keep = KEEP } = {}) {
  const items = new Map() // 파일 자리 → { state, image, at(마지막으로 쓴 시각), promise } (쓴 차례대로)
  const listeners = new Set()
  const notify = () => {
    for (const fn of [...listeners]) fn()
  }
  function trim() {
    let ready = [...items.values()].filter((item) => item.state === 'ready').length
    for (const [file, item] of items) {
      if (ready <= keep) return
      if (item.state !== 'ready' || now() - item.at < FRESH_MS) continue
      item.image?.close?.()
      items.delete(file)
      ready -= 1
    }
  }
  function start(file, bytes) {
    const item = { state: 'loading', image: null, at: now(), promise: null }
    items.set(file, item)
    item.promise = Promise.resolve()
      .then(() => load(file, bytes))
      .then(
        (image) => {
          if (items.get(file) !== item) {
            image?.close?.() // 그 사이 put으로 같은 그림이 들어왔다
            return
          }
          item.state = 'ready'
          item.image = image
          trim()
          notify()
        },
        () => {
          if (items.get(file) !== item) return
          item.state = 'failed'
          notify()
          // 조금 뒤 잊는다: 다시 그릴 때 다시 받는다
          setTimer(() => {
            if (items.get(file) !== item) return
            items.delete(file)
            notify()
          }, RETRY_MS)
        },
      )
    return item
  }
  function touch(obj) {
    const item = items.get(obj.file) ?? start(obj.file, obj.bytes)
    item.at = now()
    if (item.state === 'ready') {
      // 맨 뒤로(가장 최근에 쓴 것)
      items.delete(obj.file)
      items.set(obj.file, item)
    }
    return item
  }
  return {
    get(obj) {
      const { state, image } = touch(obj)
      return { state, image }
    },
    put(file, image) {
      items.get(file)?.image?.close?.()
      items.set(file, { state: 'ready', image, at: now(), promise: null })
      trim()
      notify()
    },
    /** 그림들을 다 받을 때까지(못 받으면 그만둘 때까지) 기다린다 (PDF 만들기) */
    async ensure(list) {
      await Promise.all(list.map((obj) => touch(obj).promise))
    },
    onChange(fn) {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
  }
}

/** 앱이 함께 쓰는 하나 */
export const boardImages = createImageCache()
