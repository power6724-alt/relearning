import { useEffect, useRef } from 'react'
import { fetchLinkTitle } from './linkTitle.js'

/**
 * 링크 자료의 주소가 바뀌면 잠시 뒤 제목을 알아 와 제목 칸을 채운다. 선생님이 제목을 직접 고친 뒤로는 덮어쓰지 않는다.
 * @param {{ kind: 'youtube' | 'link', url: string, title: string, setTitle: (title: string) => void }} options
 * @returns {{ edited: () => void }} 제목 칸에 직접 쓸 때 부른다
 */
export function useAutoTitle({ kind, url, title, setTitle }) {
  const auto = useRef('') // 마지막으로 채운 제목 (이것과 다르면 선생님이 고친 것이다)
  const touched = useRef(false)
  const titleRef = useRef(title)
  const setRef = useRef(setTitle)
  useEffect(() => {
    titleRef.current = title
    setRef.current = setTitle
  })
  useEffect(() => {
    const address = url.trim()
    if (!address || touched.current) return undefined
    let cancelled = false
    const timer = setTimeout(async () => {
      const found = await fetchLinkTitle(kind, address)
      if (cancelled || !found || touched.current) return
      if (titleRef.current !== '' && titleRef.current !== auto.current) return
      auto.current = found
      setRef.current(found)
    }, 500)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [kind, url])
  return {
    edited() {
      touched.current = true
    },
  }
}
