// 수업 도구 화면들이 같이 쓰는 것 (docs/board-design.md 23장): 값 듣기, 서버 시각, 흐르는 시간 글자, 끌어 옮기기, 타이머 소리.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { playAlarm } from '../../../lib/chime.js'
import { db } from '../../../lib/firebase.js'
import { watchValue } from '../../../lib/rooms.js'
import { timerLeft } from '../../../lib/tools.js'

const noop = () => {}
const asIs = (value) => value ?? null

/**
 * 수업 도구 칸 하나(live/{방}/{칸})를 듣는다.
 * @param {string} room
 * @param {'timer' | 'watch' | 'bell' | 'pick' | 'open'} key
 * @param {(value: unknown) => any} [parse] 모듈에 있는 함수(바뀌지 않는 것)
 * @returns {any} 없으면 null
 */
export function useTool(room, key, parse = asIs) {
  const [raw, setRaw] = useState(null)
  useEffect(() => {
    const stop = watchValue(db, `live/${room}/${key}`, asIs, setRaw, noop)
    return () => {
      stop()
      setRaw(null)
    }
  }, [room, key])
  return useMemo(() => parse(raw), [raw, parse])
}

/** 서버 시각에 맞춘 지금을 돌려주는 함수 (함수는 바뀌지 않는다) */
export function useServerNow() {
  const offset = useRef(0)
  useEffect(() => watchValue(db, '.info/serverTimeOffset', (value) => Number(value) || 0, (value) => (offset.current = value), noop), [])
  return useCallback(() => Date.now() + offset.current, [])
}

/**
 * 흐르는 글자: ms마다 read()를 다시 불러, 달라졌을 때만 글자를 바꾼다(React를 거치지 않는다: 선생님이 쓰는 동안 화면을 다시 그리지 않게).
 * @param {() => string} read useCallback으로 감싼 함수
 * @param {number} ms
 * @param {boolean} running 멈춰 있으면 한 번만 쓴다
 * @param {((el: HTMLElement) => void) | null} [onTick] 글자를 바꾼 뒤 부른다
 * @returns {{ current: HTMLElement | null }}
 */
export function useRunningText(read, ms, running, onTick = null) {
  const ref = useRef(null)
  const tickRef = useRef(onTick)
  useLayoutEffect(() => {
    tickRef.current = onTick
  })
  useLayoutEffect(() => {
    const paint = () => {
      const el = ref.current
      if (!el) return
      const text = read()
      if (el.textContent !== text) el.textContent = text
      tickRef.current?.(el)
    }
    paint()
    if (!running) return undefined
    const timer = setInterval(paint, ms)
    return () => clearInterval(timer)
  }, [read, ms, running])
  return ref
}

/**
 * 타이머가 끝나면 소리를 내고 참이 된다. 끝난 지 오래된 타이머(방금 연 화면)는 소리 없이 참. 타이머가 바뀌거나 사라지면 소리를 멈춘다.
 * @param {ReturnType<import('../../../lib/tools.js').parseTimer>} timer
 * @param {() => number} now
 * @returns {boolean} 끝났는가
 */
export function useTimerEnd(timer, now) {
  const [ended, setEnded] = useState(null) // 끝난 타이머 객체
  useEffect(() => {
    if (!timer?.run) return undefined
    let stopSound = null
    let handle = 0
    const look = () => {
      const left = timerLeft(timer, now())
      if (left > 0) {
        handle = setTimeout(look, left + 5)
        return
      }
      setEnded(timer)
      if (now() - timer.end < 3000) stopSound = playAlarm()
    }
    look()
    return () => {
      clearTimeout(handle)
      stopSound?.()
    }
  }, [timer, now])
  return Boolean(timer) && ended === timer
}

/**
 * 끌어서 옮기는 창. 창에 ref와 style을, 손잡이에 handle을 준다. 화면 밖으로는 나가지 않는다.
 * @param {{ right: number, top: number }} start 처음 자리(오른쪽·위에서 px)
 */
export function useDrag(start) {
  const ref = useRef(null)
  const [at, setAt] = useState(null) // { x, y } 옮긴 뒤의 왼쪽·위
  const grab = useRef(null)
  const place = (x, y) => {
    const box = ref.current?.getBoundingClientRect()
    if (!box) return
    setAt({ x: Math.max(0, Math.min(window.innerWidth - box.width, x)), y: Math.max(0, Math.min(window.innerHeight - box.height, y)) })
  }
  // 화면을 돌리거나 창 크기가 바뀌면 안으로 들인다
  useEffect(() => {
    if (!at) return undefined
    const onResize = () => place(at.x, at.y)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [at])
  const handle = {
    onPointerDown: (e) => {
      if (e.button > 0 || e.target.closest('button, input')) return
      const box = ref.current.getBoundingClientRect()
      grab.current = { id: e.pointerId, dx: e.clientX - box.left, dy: e.clientY - box.top }
      e.currentTarget.setPointerCapture(e.pointerId)
      e.preventDefault()
    },
    onPointerMove: (e) => {
      if (grab.current?.id === e.pointerId) place(e.clientX - grab.current.dx, e.clientY - grab.current.dy)
    },
    onPointerUp: (e) => {
      if (grab.current?.id === e.pointerId) grab.current = null
    },
    onPointerCancel: () => (grab.current = null),
  }
  return { ref, style: at ? { left: at.x, top: at.y } : { right: start.right, top: start.top }, handle }
}
