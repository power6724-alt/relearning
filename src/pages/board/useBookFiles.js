import { useCallback, useEffect, useState } from 'react'
import { bookFiles as defaultBookFiles } from '../../lib/bookFiles.js'
import { useBoardState } from './useBoardState.js'

// 판서 화면: 교재 자료(f가 있는 PDF)의 파일을 저절로 받아 붙인다 (design 19.7).
//   - 지금 보는 교재는 바로 받는다(뒤에서 다른 교재를 받고 있어도 기다리지 않는다. 한꺼번에 둘까지).
//     나머지 교재는 목록 순서로 하나씩 뒤에서 받는다(지금 보는 교재를 받는 동안에는 쉰다).
//   - 지금 보는 교재의 파일이 준비되면 engine.attachPdfFile로 붙인다. 엔진은 보고 있는 자료에만 붙이므로
//     다른 교재로 옮겨 가면(학생은 선생님을 따라 저절로 옮겨 간다) 그때 다시 붙인다.
//   - 받지 못한 교재는 그 교재로 다시 올 때와 인터넷이 다시 이어질 때(online) 한 번씩 저절로 다시 받는다.
//   - 붙이지 못하면(쪽수가 다름 등) 다시 하지 않고 실패로 둔다: 화면이 [다시 받기]와 [이 기기의 파일 열기]를 보인다.
//   - 선생님 기기는 수업의 교재를 하나씩 Cloudflare에 미리 저장해 둔다(warmBook): 학생들이 받을 때 바로 나오게.
//   - 필기 열람(복습)은 연 교재 하나만 받는다(only): 집에서 휴대폰 데이터로 수업의 교재를 모두 받지 않게.
//   - 화면이 사라지면 기다리기만 그만둔다. 받던 파일은 뒤에서 마저 받아 기기 보관함에 들어간다(다음에 열 때 바로 쓴다).

const MSG_DOWNLOAD = '교재를 받지 못했어요'
const MSG_OPEN = '교재 파일을 열지 못했어요'
const LOADING = Object.freeze({ state: 'loading', fraction: 0 })

/**
 * 교재 받기를 맡는 것 (React 밖의 보통 객체: 받는 중인 일과 받은 파일을 화면이 다시 그려져도 기억한다). 시험에서도 쓴다.
 * @returns {{ connect: Function, sync: Function, heal: Function, retry: Function, statusOf: Function }}
 */
export function createBookFetcher() {
  // 받은 Blob은 지금 보고 있는 교재의 것만 메모리에 둔다(큰 PDF 여러 개를 태블릿 메모리에 들고 있지 않게).
  // 다른 교재는 "받았다"(loads의 ready)만 기억하고, 그 교재로 가면 fetchBook을 다시 부른다(기기 보관함에서 바로 나온다)
  const blobs = new Map() // 파일 번호(fileRef) → 받은 Blob (붙이기 시작하면 버린다)
  const loads = new Map() // 파일 번호 → { state, fraction, message? }
  const failed = new Map() // 자료 키 → 붙이지 못한 까닭
  const dropFirst = new Set() // [다시 받기]: 기기 보관함의 것을 버리고 받을 파일 번호
  const slots = { view: null, back: null } // 받고 있는 파일 번호: view = 보던 교재(바로 시작), back = 뒤에서 하나씩
  const warmed = new Set() // Cloudflare에 미리 저장하라고 맡긴 파일 번호 (선생님만)
  let warmChain = Promise.resolve()
  let attaching = null // 붙이고 있는 자료 키
  let lastView // 지난번에 본 자료 키 (보는 자료가 바뀔 때 실패한 교재를 한 번 다시 받는다)
  let conn = null // { engine, bookFiles, onChange, role, only }

  // 받기는 엔진보다 오래 산다: 진행률과 끝남은 언제나 지금 이어진 화면에 알린다
  const notify = () => conn?.onChange()

  function download(ref, bytes, slot) {
    const { bookFiles } = conn
    slots[slot] = ref
    let percent = 0
    loads.set(ref, LOADING)
    const drop = dropFirst.delete(ref)
    Promise.resolve(drop ? bookFiles.dropBook?.(ref) : null)
      .then(() =>
        bookFiles.fetchBook(ref, bytes, {
          onProgress: (fraction) => {
            // 1%가 바뀔 때만 다시 그린다
            const now = Math.floor(fraction * 100)
            if (now === percent) return
            percent = now
            loads.set(ref, { state: 'loading', fraction })
            notify()
          },
        }),
      )
      .then(
        (blob) => {
          // 다 받은 그때 보고 있는 교재의 것이면 붙이려고 들고 있고, 아니면 버린다
          const state = conn?.engine.getState()
          const viewing = state?.materials?.find((m) => m.id === state.materialId)
          if (viewing?.fileRef === ref) blobs.set(ref, blob)
          loads.set(ref, { state: 'ready', fraction: 1 })
        },
        () => void loads.set(ref, { state: 'error', fraction: 0, message: MSG_DOWNLOAD }),
      )
      .finally(() => {
        slots[slot] = null
        notify() // 다음 일을 하게 알린다 (화면이 사라졌으면 받은 것만 기억해 둔다)
      })
  }

  function attach(m) {
    const { engine } = conn
    const from = conn
    const id = m.id
    const ref = m.fileRef
    attaching = id
    const held = blobs.get(ref)
    blobs.delete(ref) // 붙이는 동안만 이 함수가 들고 있다
    // 들고 있지 않으면(다른 교재를 보던 때 받은 것) 다시 부른다: 기기 보관함에서 바로 나온다
    const getBlob = held ? Promise.resolve(held) : Promise.resolve().then(() => from.bookFiles.fetchBook(ref, m.bytes))
    const done = (attached) => {
      if (conn !== from || attaching !== id) return
      attaching = null
      // 그사이 다른 자료로 옮겨 가 거절된 것이면 돌아왔을 때 다시 붙인다(파일은 기기 보관함에서 다시 꺼낸다). 보던 그대로인데 거절됐으면 실패로 둔다
      if (!attached && engine.getState().materialId === id) failed.set(id, MSG_OPEN)
      notify()
    }
    getBlob.then(
      (blob) => {
        if (conn !== from || attaching !== id) return
        const file = new File([blob], `${m.title || '교재'}.pdf`, { type: 'application/pdf' })
        engine.attachPdfFile(id, file).then(done, () => done(false))
      },
      () => {
        if (conn !== from || attaching !== id) return
        attaching = null
        loads.set(ref, { state: 'error', fraction: 0, message: MSG_DOWNLOAD })
        notify()
      },
    )
  }

  // 선생님 기기: 교재를 하나씩 차례로 Cloudflare에 미리 저장해 둔다 (기다리지 않는다. 실패해도 조용히)
  function warm(materials) {
    for (const m of materials) {
      if (m.kind !== 'pdf' || !m.fileRef || warmed.has(m.fileRef)) continue
      warmed.add(m.fileRef)
      const { bookFiles } = conn
      const { fileRef, bytes } = m
      warmChain = warmChain.then(() => bookFiles.warmBook?.(fileRef, bytes)).catch(() => {})
    }
  }

  return {
    /** 엔진에 잇는다. only: 이 자료 키의 교재만 받는다(없으면 모두). @returns {() => void} 끊기 */
    connect(engine, bookFiles, onChange, role, only = null) {
      const mine = { engine, bookFiles, onChange, role, only }
      conn = mine
      failed.clear() // 자료마다의 기억은 엔진마다 새로. 받은 파일은 그대로 쓴다
      attaching = null
      lastView = undefined
      return () => {
        if (conn === mine) conn = null
      }
    },

    /** 엔진의 자료 목록을 보고 할 일을 한다: 보고 있는 교재를 붙이고, 받을 교재를 받기 시작한다 */
    sync(materials, materialId) {
      if (!conn || !Array.isArray(materials)) return
      if (conn.role === 'teacher') warm(materials)
      const books = materials.filter((m) => m.kind === 'pdf' && m.fileRef && m.status === 'nofile' && (!conn.only || m.id === conn.only))
      const viewed = books.find((m) => m.id === materialId) ?? null
      const stateOf = (m) => loads.get(m.fileRef)?.state
      // 보는 자료가 바뀌었다: 그 교재를 받지 못했었으면 한 번 저절로 다시 받는다
      if (materialId !== lastView) {
        lastView = materialId
        if (viewed && stateOf(viewed) === 'error') loads.delete(viewed.fileRef)
      }
      if (viewed && stateOf(viewed) === 'ready' && !failed.has(viewed.id) && attaching !== viewed.id) attach(viewed)
      const running = (m) => slots.view === m.fileRef || slots.back === m.fileRef
      const want = (m) => stateOf(m) !== 'ready' && stateOf(m) !== 'error' && !running(m)
      // 보는 교재는 바로 (뒤에서 받던 것이 있어도). 보는 칸이 차 있으면(앞서 보던 교재) 뒤 칸이 비었을 때 뒤 칸으로
      if (viewed && want(viewed)) {
        if (!slots.view) download(viewed.fileRef, viewed.bytes, 'view')
        else if (!slots.back) download(viewed.fileRef, viewed.bytes, 'back')
      }
      // 나머지는 뒤에서 하나씩. 보는 교재를 받는 동안에는 쉰다
      const viewing = viewed && running(viewed)
      if (!slots.back && !viewing) {
        const next = books.find(want)
        if (next) download(next.fileRef, next.bytes, 'back')
      }
    },

    /** 인터넷이 다시 이어졌다: 받지 못한 교재를 한 번씩 다시 받는다 */
    heal() {
      let any = false
      for (const [ref, load] of loads) {
        if (load.state !== 'error') continue
        loads.delete(ref)
        any = true
      }
      if (any) notify()
    },

    /** 받지 못했거나 붙이지 못한 교재를 처음부터 다시 받는다 */
    retry(materials, id) {
      const m = materials?.find((x) => x.id === id)
      if (!m?.fileRef) return
      if (failed.delete(id)) {
        // 받기는 됐지만 붙이지 못했다: 기기 보관함의 것도 버리고 다시 받는다
        blobs.delete(m.fileRef)
        loads.delete(m.fileRef)
        dropFirst.add(m.fileRef)
      }
      if (loads.get(m.fileRef)?.state === 'error') loads.delete(m.fileRef)
      notify()
    },

    /** @returns {Object<string, object>} 자료 키 → 받는 상태 */
    statusOf(materials) {
      const out = {}
      for (const m of materials ?? []) {
        if (m.kind !== 'pdf' || !m.fileRef || m.status !== 'nofile') continue
        const why = failed.get(m.id)
        out[m.id] = why ? { state: 'error', fraction: 0, message: why } : (loads.get(m.fileRef) ?? LOADING)
      }
      return out
    },
  }
}

/**
 * 교재 자료의 파일을 받아 붙이고, 자료마다 받는 상태를 알려 준다 (판서 화면에서 한 번 쓴다).
 * @param {object | null} engine 판서 엔진
 * @param {{ role?: string, only?: string | null, bookFiles?: { fetchBook: Function, dropBook?: Function, warmBook?: Function } }} [options]
 *   role: 판서 화면의 역할. 'teacher'면 교재를 Cloudflare에 미리 저장해 둔다. only: 이 자료 키의 교재만 받는다(필기 열람).
 *   bookFiles: 시험용으로 바꿔 끼울 것
 * @returns {{ status: Object<string, { state: 'loading' | 'ready' | 'error', fraction: number, message?: string }>, retry: (materialId: string) => void }}
 *   status: 교재 자료(fileRef가 있고 이 기기에 파일이 없는 것)의 키 → 상태. ready = 파일을 받아 두었다(붙이는 중)
 */
export function useBookFiles(engine, { role = 'solo', only = null, bookFiles = defaultBookFiles } = {}) {
  const materials = useBoardState(engine, (s) => s.materials)
  const materialId = useBoardState(engine, (s) => s.materialId)
  const [fetcher] = useState(createBookFetcher)
  const [version, setVersion] = useState(0) // 받는 상태가 바뀔 때마다 올라 다시 그린다

  useEffect(() => {
    if (!engine) return undefined
    return fetcher.connect(engine, bookFiles, () => setVersion((v) => v + 1), role, only)
  }, [fetcher, engine, bookFiles, role, only])

  useEffect(() => {
    fetcher.sync(materials, materialId)
  }, [fetcher, materials, materialId, version])

  // 인터넷이 다시 이어지면 받지 못한 교재를 한 번 다시 받는다
  useEffect(() => {
    const onOnline = () => fetcher.heal()
    window.addEventListener('online', onOnline)
    return () => window.removeEventListener('online', onOnline)
  }, [fetcher])

  const retry = useCallback((id) => fetcher.retry(engine?.getState().materials, id), [fetcher, engine])
  return { status: fetcher.statusOf(materials), retry }
}
