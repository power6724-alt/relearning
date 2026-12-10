import { useLayoutEffect, useRef, useState } from 'react'
import { applyCanvasSize, observeDeviceSize } from '../../board/render/canvasFit.js'
import CheckCard from './CheckCard.jsx'
import StatusPill from './StatusPill.jsx'
import styles from './check.module.css'

// S펜과 손가락을 구분할 수 있는지 점검.
// 리러닝은 S펜(pointerType 'pen')으로만 필기하고 손가락('touch')은 확대·이동에 쓸 계획이다.
// 여기서는 펜이면 선을 긋고, 손가락·손바닥이면 닿은 자리에 옅은 동그라미만 그린다. (저장하지 않음)

// 종이색은 캔버스 "안에" 칠한다. 삼성 인터넷의 다크 모드는 CSS 배경색을 강제로 어둡게 바꾸지만
// 캔버스 안에 칠한 색은 그대로 둔다. CSS 배경을 종이로 쓰면 어두워진 바탕에 검은 펜 선이 묻혀 안 보인다.
// (check.module.css의 .pad 배경과 같은 값)
const PAPER_COLOR = '#fcfcfd'

const TYPE_NAMES = { pen: 'S펜 (펜)', touch: '손가락 (터치)', mouse: '마우스' }
const EMPTY_COUNTS = { pen: 0, touch: 0, mouse: 0, cancel: 0 }
// 펜으로 쓰는 동안의 기록 (펜을 떼거나 띄워도 지워지지 않게 따로 모은다)
const EMPTY_PEN = { strokes: 0, minPressure: 1, maxPressure: 0, maxTilt: 0, maxBatch: 0 }
// 크롬은 http 주소에서 getCoalescedEvents(화면 갱신 사이의 펜 중간 점)를 꺼 버린다
const supportsCoalesced =
  typeof PointerEvent !== 'undefined' && 'getCoalescedEvents' in PointerEvent.prototype
const isSecure = window.isSecureContext

export default function PenCheck() {
  const boxRef = useRef(null)
  const canvasRef = useRef(null)
  const activeRef = useRef(new Map()) // 지금 화면에 닿아 있는 입력: pointerId → { x, y, type }
  const penRef = useRef({ ...EMPTY_PEN })
  const pendingRef = useRef(null)
  const frameRef = useRef(0)
  const [last, setLast] = useState(null) // 마지막 입력 정보 (화면 표시용)
  const [counts, setCounts] = useState(EMPTY_COUNTS)
  const [hoverSeen, setHoverSeen] = useState(false)
  const [touching, setTouching] = useState(0)

  // 캔버스를 칸 안쪽 크기(테두리 제외)의 기기 픽셀에 정확히 맞춘다 (그래야 선이 흐리지 않다).
  // 칸 크기나 화면 배율이 바뀌면(화면 회전, 브라우저 확대·축소, 창을 TV 모니터로 옮김) canvasFit이 알려 준다.
  // 크기를 다시 맞추면 그림이 지워지므로, 같은 콜백 안에서 곧바로 종이색을 다시 칠한다.
  // 점검용이라 그렸던 선은 되살리지 않는다(판서 화면은 저장된 선으로 다시 그린다).
  // useLayoutEffect: 화면에 처음 보이기 전에 지켜보기를 시작해야, 종이를 칠하기 전의 빈 캔버스가 보이지 않는다.
  useLayoutEffect(() => {
    const canvas = canvasRef.current
    const ctx = getContext(canvas)
    let scale = 1 // CSS 픽셀 하나에 들어가는 캔버스 픽셀 수
    let painted = false
    const stopWatching = observeDeviceSize(boxRef.current, (size) => {
      const resized = applyCanvasSize(canvas, size, { setCssSize: true })
      if (resized || !painted) {
        paintPaper(ctx)
        painted = true
      }
      // 이 뒤로는 CSS 픽셀 좌표로 그린다. 캔버스 크기를 바꾸면 변환도 처음으로 돌아가므로 매번 다시 건다.
      scale = size.dpr
      ctx.setTransform(scale, 0, 0, scale, 0, 0)
    })
    // 다른 앱에 다녀온 뒤처럼 GPU가 죽었다 살아나면 캔버스가 투명하게 비워진다. 종이를 다시 칠한다.
    const onContextRestored = () => {
      paintPaper(ctx)
      ctx.setTransform(scale, 0, 0, scale, 0, 0)
    }
    canvas.addEventListener('contextrestored', onContextRestored)

    return () => {
      stopWatching()
      canvas.removeEventListener('contextrestored', onContextRestored)
      cancelAnimationFrame(frameRef.current)
      frameRef.current = 0
    }
  }, [])

  const toLocal = (ev) => {
    const rect = canvasRef.current.getBoundingClientRect()
    return { x: ev.clientX - rect.left, y: ev.clientY - rect.top }
  }

  // 펜은 1초에 수백 번 움직이므로, 화면의 글자 정보는 한 프레임에 한 번만 바꾼다
  const showInfo = (ev, phase) => {
    pendingRef.current = {
      type: ev.pointerType,
      phase,
      pressure: ev.pressure,
      tiltX: ev.tiltX,
      tiltY: ev.tiltY,
      width: ev.width,
      height: ev.height,
      pen: { ...penRef.current },
    }
    if (!frameRef.current) {
      frameRef.current = requestAnimationFrame(() => {
        frameRef.current = 0
        setLast(pendingRef.current)
      })
    }
  }

  const recordPen = (ev) => {
    const pen = penRef.current
    pen.minPressure = Math.min(pen.minPressure, ev.pressure)
    pen.maxPressure = Math.max(pen.maxPressure, ev.pressure)
    pen.maxTilt = Math.max(pen.maxTilt, Math.abs(ev.tiltX || 0), Math.abs(ev.tiltY || 0))
  }

  const draw = (from, to, ev, type) => {
    const ctx = getContext(canvasRef.current)
    if (type === 'touch') {
      // 손가락·손바닥: 선을 긋지 않고 닿은 자리만 옅게 표시 (손바닥은 크게 보인다)
      const radius = Math.min(40, Math.max(8, Math.max(ev.width || 0, ev.height || 0) / 2))
      ctx.fillStyle = 'rgba(239, 106, 95, 0.15)'
      ctx.beginPath()
      ctx.arc(to.x, to.y, radius, 0, Math.PI * 2)
      ctx.fill()
      return
    }
    ctx.strokeStyle = type === 'pen' ? '#1f2329' : '#7b61ff'
    ctx.lineWidth = type === 'pen' ? 1 + (ev.pressure || 0) * 6 : 2
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    ctx.beginPath()
    ctx.moveTo(from.x, from.y)
    ctx.lineTo(to.x, to.y)
    ctx.stroke()
  }

  const handleDown = (e) => {
    e.preventDefault()
    try {
      e.currentTarget.setPointerCapture(e.pointerId)
    } catch {
      // 캡처에 실패해도 그리기는 계속한다
    }
    const point = toLocal(e)
    activeRef.current.set(e.pointerId, { ...point, type: e.pointerType })
    if (e.pointerType === 'pen') {
      penRef.current.strokes += 1
      recordPen(e)
    }
    draw(point, point, e, e.pointerType)
    setCounts((c) => ({ ...c, [e.pointerType]: (c[e.pointerType] ?? 0) + 1 }))
    if (e.pointerType === 'touch') setTouching(countTouches(activeRef.current))
    showInfo(e, '누름')
  }

  const handleMove = (e) => {
    const active = activeRef.current.get(e.pointerId)
    if (!active) {
      // 펜을 화면에 대지 않고 띄운 채 움직이면(호버) 여기로 온다
      if (e.pointerType === 'pen') {
        setHoverSeen(true)
        showInfo(e, '띄운 채 움직임')
      }
      return
    }
    const native = e.nativeEvent
    const batch = supportsCoalesced ? native.getCoalescedEvents() : []
    const events = batch.length > 0 ? batch : [native]
    for (const ev of events) {
      const point = toLocal(ev)
      draw(active, point, ev, active.type)
      if (active.type === 'pen') recordPen(ev)
      active.x = point.x
      active.y = point.y
    }
    if (active.type === 'pen') penRef.current.maxBatch = Math.max(penRef.current.maxBatch, events.length)
    showInfo(e, '긋는 중')
  }

  // 손을 뗄 때(pointerup), 기기·브라우저가 입력을 취소할 때(pointercancel, 예: 손바닥으로 판단),
  // 캡처가 풀릴 때(lostpointercapture) 모두 여기로 온다. 이미 처리한 입력은 두 번 세지 않는다.
  const handleEnd = (e) => {
    if (!activeRef.current.delete(e.pointerId)) return
    if (e.pointerType === 'touch') setTouching(countTouches(activeRef.current))
    if (e.type === 'pointercancel') {
      setCounts((c) => ({ ...c, cancel: c.cancel + 1 }))
      showInfo(e, '취소됨 (기기나 브라우저가 이 입력을 무효로 함)')
    } else {
      showInfo(e, '뗌')
    }
  }

  const clear = () => {
    // 투명하게 지우지 않고 종이색으로 덮는다 (투명해지면 다크 모드의 어두운 바탕이 비친다)
    paintPaper(getContext(canvasRef.current))
    penRef.current = { ...EMPTY_PEN }
    setCounts(EMPTY_COUNTS)
    setLast(null)
    setHoverSeen(false)
  }

  const pen = last?.pen ?? EMPTY_PEN
  const pressureFlat = pen.strokes > 0 && pen.maxPressure - pen.minPressure < 0.05

  let batchText = '-'
  if (!supportsCoalesced) batchText = isSecure ? '지원 안 함' : 'http 주소라서 꺼짐 (https 주소에서 확인)'
  else if (pen.maxBatch > 0) batchText = `가장 많을 때 ${pen.maxBatch}개`

  let verdict = null
  if (counts.pen > 0) {
    verdict = {
      tone: pressureFlat ? 'wait' : 'ok',
      text: pressureFlat
        ? 'S펜이 ‘펜’으로 인식돼요. 다만 필압이 거의 일정하게 나와요. 이 화면을 캡처해서 알려 주세요.'
        : 'S펜이 ‘펜’으로 인식돼요. 펜으로만 필기하고 손가락으로는 확대·이동하는 방식을 쓸 수 있어요.',
    }
  } else if (counts.touch > 0) {
    verdict = {
      tone: 'wait',
      text: '지금까지는 손가락만 감지됐어요. S펜으로 써 보세요. 펜으로 써도 ‘손가락’으로 나오면 알려 주세요.',
    }
  } else if (counts.mouse > 0) {
    verdict = { tone: 'idle', text: '마우스가 감지됐어요(PC). 태블릿에서는 S펜으로 시험해 주세요.' }
  }

  const status =
    counts.pen > 0 ? <StatusPill tone="ok">펜 인식됨</StatusPill> : <StatusPill>시험 전</StatusPill>

  return (
    <CheckCard title="S펜·손가락 구분" status={status} wide>
      <p className={styles.hint}>
        아래 칸에 S펜으로 글씨를 쓰고, 손바닥을 대거나 손가락으로도 눌러 보세요. 펜은 선이 그어지고, 손가락과
        손바닥은 옅은 동그라미만 생겨야 해요.
      </p>
      <ul className={styles.tips}>
        <li>손바닥을 댔을 때 동그라미가 생긴 뒤 ‘취소된 입력’이 늘면, 기기가 손바닥을 스스로 걸러 낸 거예요.</li>
        <li>S펜 옆 버튼을 누른 채 화면에 대면 크롬이 글자 선택으로 가져가서 선이 안 그어져요. 정상이에요.</li>
        {!isSecure && (
          <li className={styles.tipWarn}>
            지금은 http 주소라서 크롬이 펜의 중간 점을 빼고 보내요(선이 조금 각져 보일 수 있어요). S펜 필기감은
            https 주소(배포한 주소)에서 판단해 주세요.
          </li>
        )}
      </ul>

      <div className={styles.padLayout}>
        <div
          ref={boxRef}
          className={styles.pad}
          onPointerDown={handleDown}
          onPointerMove={handleMove}
          onPointerUp={handleEnd}
          onPointerCancel={handleEnd}
          onLostPointerCapture={handleEnd}
          onContextMenu={(e) => e.preventDefault()}
        >
          <canvas ref={canvasRef} className={styles.padCanvas} />
          {!last && (
            <div className={styles.padHint}>
              <span className={styles.padHintChip}>여기에 써 보세요</span>
            </div>
          )}
        </div>

        <dl className={styles.rows}>
          <dt>지금 입력</dt>
          <dd>{last ? `${TYPE_NAMES[last.type] ?? last.type} · ${last.phase}` : '-'}</dd>
          <dt>지금 필압</dt>
          <dd>{last ? last.pressure.toFixed(2) : '-'}</dd>
          <dt>지금 기울기</dt>
          <dd>{last ? `${last.tiltX}°, ${last.tiltY}°` : '-'}</dd>
          <dt>닿은 크기</dt>
          <dd>{last ? `${Math.round(last.width)} × ${Math.round(last.height)}` : '-'}</dd>
          <dt>펜 획 수</dt>
          <dd>{pen.strokes}번</dd>
          <dt>펜 필압 범위</dt>
          <dd>{pen.strokes > 0 ? `${pen.minPressure.toFixed(2)} ~ ${pen.maxPressure.toFixed(2)}` : '-'}</dd>
          <dt>펜 기울기 최고</dt>
          <dd>{pen.strokes > 0 ? `${pen.maxTilt}°` : '-'}</dd>
          <dt>한 번에 받은 점</dt>
          <dd>{batchText}</dd>
          <dt>펜 띄운 채 감지</dt>
          <dd>{hoverSeen ? '예' : '아직 없음'}</dd>
          <dt>입력 횟수</dt>
          <dd>
            S펜 {counts.pen} · 손가락 {counts.touch} · 마우스 {counts.mouse}
          </dd>
          <dt>취소된 입력</dt>
          <dd>{counts.cancel}번</dd>
          <dt>지금 닿은 손가락</dt>
          <dd>{touching}개</dd>
        </dl>
      </div>

      {verdict && (
        <div className={`${styles.notice} ${verdict.tone === 'wait' ? styles.noticeWarn : ''}`}>
          <p>{verdict.text}</p>
        </div>
      )}

      <div className={styles.buttons}>
        <button type="button" className={styles.button} onClick={clear}>
          지우기
        </button>
      </div>
    </CheckCard>
  )
}

function countTouches(active) {
  let n = 0
  for (const entry of active.values()) if (entry.type === 'touch') n += 1
  return n
}

// 2D 컨텍스트는 처음 만들 때의 옵션이 끝까지 쓰인다. 그래서 어디서 부르든 같은 옵션으로 얻는다.
// 이 캔버스에서는 픽셀을 읽어 오지 않으므로(getImageData) 빠른 GPU 캔버스로 둔다.
function getContext(canvas) {
  return canvas.getContext('2d', { willReadFrequently: false })
}

// 캔버스 전체를 종이색으로 덮는다(그려 둔 것은 지워진다). 걸어 둔 좌표 변환은 건드리지 않는다.
function paintPaper(ctx) {
  ctx.save()
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  ctx.fillStyle = PAPER_COLOR
  ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height)
  ctx.restore()
}
