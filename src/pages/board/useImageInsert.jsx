import { useCallback, useEffect, useRef, useState } from 'react'
import { isTypingTarget } from './hooks.js'

const MSG_NO_STORE = '이미지를 넣으려면 설정에서 교재 저장소(구글 드라이브)를 먼저 연결해 주세요.'
const MSG_NO_SPOT = '지금은 이미지를 넣을 수 없어요. 화이트보드나 교재를 연 뒤 다시 해 보세요.'
const MSG_GONE = '이미지를 넣을 자료가 사라졌어요. 다시 넣어 주세요.'
const MSG_FAILED = '이미지를 넣지 못했어요. 다시 해 보세요.'
const ERROR_MS = 5000

/**
 * 이미지 넣기 (design 25장): [이미지]로 파일 고르기, PC에서 Ctrl+V. 올리는 동안은 그 자리에 흐린 미리 보기.
 * @param {{ engine: object | null, store: { url: string, key: string } | null | undefined, enabled: boolean, paste: boolean, showToast: (message: string, ms?: number) => void }} options
 *   store: 교재 저장소(연결하지 않았으면 null). enabled: 이 화면에서 쓸 수 있는가(선생님의 수업 판). paste: 지금 Ctrl+V를 받을까
 * @returns {{ pick: () => void, input: import('react').ReactNode, pending: Array<object> }} input: 숨은 파일 칸(어딘가에 그려 둔다), pending: 올리는 중인 것들
 */
export function useImageInsert({ engine, store, enabled, paste, showToast }) {
  const [pending, setPending] = useState([]) // { id, url, spot, fraction }
  const inputRef = useRef(null)
  const seq = useRef(0)
  const chain = useRef(Promise.resolve()) // 여러 장을 붙여 넣으면 차례로 올린다
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  const insert = useCallback(
    async (file) => {
      if (!engine) return
      if (!store?.url) {
        showToast(MSG_NO_STORE, ERROR_MS)
        return
      }
      let url = null
      seq.current += 1
      const id = seq.current
      try {
        const lib = await import('../../lib/boardImage.js') // 처음 쓸 때 받는다
        const { blob, width, height } = await lib.prepareImage(file)
        const spot = engine.imageSpot(width, height)
        if (!spot) {
          showToast(MSG_NO_SPOT, ERROR_MS)
          return
        }
        url = URL.createObjectURL(blob)
        setPending((list) => [...list, { id, url, spot, fraction: 0 }])
        const job = chain.current.then(() =>
          lib.uploadImage(store, blob, { onProgress: (fraction) => alive.current && setPending((list) => list.map((item) => (item.id === id ? { ...item, fraction } : item))) }),
        )
        chain.current = job.catch(() => {})
        const image = await job
        if (alive.current && !engine.addImage(spot, image)) showToast(MSG_GONE, ERROR_MS)
      } catch (error) {
        if (alive.current) showToast(/[가-힣]/.test(error?.message ?? '') ? error.message : MSG_FAILED, ERROR_MS)
      } finally {
        setPending((list) => list.filter((item) => item.id !== id))
        if (url) URL.revokeObjectURL(url)
      }
    },
    [engine, store, showToast],
  )

  useEffect(() => {
    if (!enabled || !paste) return undefined
    const onPaste = (e) => {
      if (isTypingTarget(e.target) || document.querySelector('[data-dialog]')) return
      const files = [...(e.clipboardData?.files ?? [])].filter((file) => file.type.startsWith('image/'))
      if (files.length === 0) return
      e.preventDefault()
      for (const file of files) insert(file)
    }
    document.addEventListener('paste', onPaste)
    return () => document.removeEventListener('paste', onPaste)
  }, [enabled, paste, insert])

  const input = enabled ? (
    <input
      ref={inputRef}
      type="file"
      accept="image/*"
      multiple
      hidden
      data-image-input=""
      onChange={(e) => {
        const files = [...e.target.files]
        e.target.value = ''
        for (const file of files) insert(file)
      }}
    />
  ) : null
  const pick = () => {
    if (store?.url) inputRef.current?.click()
    else showToast(MSG_NO_STORE, ERROR_MS)
  }
  return { pick, input, pending }
}
