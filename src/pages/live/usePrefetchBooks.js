import { useEffect, useState } from 'react'
import { bookFiles as defaultBookFiles, parseFileRef } from '../../lib/bookFiles.js'
import { db } from '../../lib/firebase.js'
import { watchValue } from '../../lib/rooms.js'

// 대기 화면에서 이 수업의 교재를 미리 받아 둔다 (design 19.7 마지막 줄). 받은 파일은 기기 보관함에 들어가,
// 수업이 시작되면 판서 화면이 바로 연다. 실패는 알리지 않는다(판서 화면이 다시 받는다). 화면이 바뀌어도 받던 것은 마저 받는다.
// 선생님 기기는 교재를 Cloudflare에도 하나씩 미리 저장해 둔다(warmBook): 학생들이 받을 때 바로 나오게.
// 학생 기기는 첫 조각을 묻기 전에 조금씩 다른 때를 기다린다(stagger): 25대가 한꺼번에 묻지 않게.

// 자료 목록의 줄에서 교재 파일을 꺼낸다: { ref, bytes } | null
function bookOf(text) {
  let raw
  try {
    raw = JSON.parse(text)
  } catch {
    return null
  }
  if (!raw || raw.k !== 'p' || typeof raw.f !== 'string' || !parseFileRef(raw.f)) return null
  return { ref: raw.f, bytes: Number.isInteger(raw.b) && raw.b > 0 ? raw.b : undefined }
}

/**
 * 수업 방의 교재를 하나씩 미리 받는다.
 * @param {string} room 방 코드
 * @param {{ role?: 'teacher' | 'student', bookFiles?: { fetchBook: Function, warmBook?: Function } }} [options]
 *   role: 'teacher'면 Cloudflare에 미리 저장도 하고, 'student'(게스트 포함)면 받기를 조금씩 늦춰 시작한다. bookFiles: 시험용
 * @returns {{ done: number, total: number, ok: number } | null} 교재가 없으면 null. done: 끝난 수(실패 포함), ok: 받은 수
 */
export function usePrefetchBooks(room, { role = 'student', bookFiles = defaultBookFiles } = {}) {
  const [progress, setProgress] = useState(null)
  useEffect(() => {
    let alive = true
    const seen = new Set()
    const queue = []
    const teacher = role === 'teacher'
    let warmChain = Promise.resolve()
    let running = false
    let done = 0
    let ok = 0
    const show = () => {
      if (alive && seen.size > 0) setProgress({ done, total: seen.size, ok })
    }
    const pump = async () => {
      if (running) return
      running = true
      while (alive && queue.length > 0) {
        const { ref, bytes } = queue.shift()
        try {
          await bookFiles.fetchBook(ref, bytes, teacher ? {} : { stagger: true })
          ok += 1
        } catch {
          // 알리지 않는다: 판서 화면이 다시 받는다
        }
        done += 1
        show()
      }
      running = false
    }
    const off = watchValue(
      db,
      `meta/${room}/mats`,
      (value) => (value && typeof value === 'object' ? Object.values(value) : []),
      (lines) => {
        for (const line of lines) {
          const book = bookOf(line)
          if (!book || seen.has(book.ref)) continue
          seen.add(book.ref)
          queue.push(book)
          // 기다리지 않고 하나씩 (실패해도 조용히. 화면이 바뀌어도 마저 한다)
          if (teacher) warmChain = warmChain.then(() => bookFiles.warmBook?.(book.ref, book.bytes)).catch(() => {})
        }
        show()
        pump()
      },
      () => {},
    )
    return () => {
      alive = false
      off()
    }
  }, [room, role, bookFiles])
  return progress
}
