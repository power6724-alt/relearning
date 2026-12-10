import { useEffect, useState } from 'react'
import { getModelInfo, thisDevice } from '../../lib/device.js'
import CheckCard from './CheckCard.jsx'
import StatusPill from './StatusPill.jsx'
import styles from './check.module.css'

// 이 기기 정보. 화면 크기와 배율은 2번(판서 화면)에서 도구 배치와 선 굵기를 정할 때 참고한다.

// 화면 나눔 재기용 줄은 주소 끝에 ?debug=1일 때만 보인다 (늘 보이면 아래 펜 점검 칸의 자리가 바뀌어 자동 시험이 흔들린다)
const SHOW_FULL = typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('debug') === '1'

function readScreen() {
  const s = window.screen || {}
  return {
    width: window.innerWidth,
    height: window.innerHeight,
    dpr: window.devicePixelRatio || 1,
    // 화면 나눔을 알아보려고(2026-12-03): 기기 전체 화면, 쓸 수 있는 넓이, 창 바깥 크기, 기기 방향
    full: `${s.width ?? '?'} × ${s.height ?? '?'} (쓸 수 있는 곳 ${s.availWidth ?? '?'} × ${s.availHeight ?? '?'}) · 창 바깥 ${window.outerWidth} × ${window.outerHeight} · 방향 ${s.orientation?.type ?? '?'}`,
  }
}

export default function DeviceInfo() {
  const [screen, setScreen] = useState(readScreen)
  const [online, setOnline] = useState(() => navigator.onLine)
  const [model, setModel] = useState(undefined) // undefined = 확인 중, null = 알 수 없음

  useEffect(() => {
    let cancelled = false
    const onResize = () => setScreen(readScreen())
    const onOnline = () => setOnline(true)
    const onOffline = () => setOnline(false)
    window.addEventListener('resize', onResize)
    window.addEventListener('online', onOnline)
    window.addEventListener('offline', onOffline)
    getModelInfo().then((info) => {
      if (!cancelled) setModel(info)
    })
    return () => {
      cancelled = true
      window.removeEventListener('resize', onResize)
      window.removeEventListener('online', onOnline)
      window.removeEventListener('offline', onOffline)
    }
  }, [])

  const secure = window.isSecureContext
  let modelText = '확인하는 중…'
  if (model === null) {
    modelText = secure ? '이 브라우저는 알려 주지 않아요' : 'https 주소에서만 확인돼요'
  } else if (model) {
    const os = [model.platform, model.platformVersion].filter(Boolean).join(' ')
    modelText = model.model
      ? [model.model, os].filter(Boolean).join(' · ')
      : `모델명은 알려 주지 않아요${os ? ` (${os})` : ''}`
  }

  return (
    <CheckCard
      title="이 기기 정보"
      status={online ? <StatusPill tone="ok">인터넷 연결됨</StatusPill> : <StatusPill tone="bad">인터넷 끊김</StatusPill>}
    >
      <dl className={styles.rows}>
        <dt>기기</dt>
        <dd>{thisDevice.kind}</dd>
        <dt>브라우저</dt>
        <dd>{thisDevice.browser}</dd>
        <dt>모델·운영체제</dt>
        <dd>{modelText}</dd>
        <dt>화면</dt>
        <dd>
          {screen.width} × {screen.height} · {screen.width > screen.height ? '가로' : '세로'} · 배율 {screen.dpr}
        </dd>
        <dt>동시 터치</dt>
        <dd>최대 {navigator.maxTouchPoints}곳</dd>
        <dt>보안 연결(https)</dt>
        <dd>
          {secure ? (
            '예'
          ) : (
            <>
              아니요 <span className={styles.hint}>(링크 복사, 펜 필기감 같은 일부 기능은 배포한 https 주소에서 시험)</span>
            </>
          )}
        </dd>
      </dl>
      {SHOW_FULL && (
        <p className={styles.hint} data-full-screen="" style={{ overflowWrap: 'anywhere' }}>
          기기 전체 화면: {screen.full}
        </p>
      )}
      <p className={styles.mono}>{navigator.userAgent}</p>
      <p className={styles.hint}>
        위 글자는 브라우저가 보내는 정보예요. 크롬은 일부러 고정된 값(예: ‘Android 10; K’, ‘X11; Linux x86_64’)을
        보내서 실제 기기·버전과 다를 수 있어요.
      </p>
    </CheckCard>
  )
}
