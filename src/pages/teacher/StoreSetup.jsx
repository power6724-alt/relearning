import { useEffect, useRef, useState } from 'react'
import code from '../../../apps-script/Code.gs?raw'
import { db } from '../../lib/firebase.js'
import { checkStoreUrl, clearStore, ensureStoreKey, pingStore, runStoreCheck, saveStore } from '../../lib/bookStore.js'
import { copyText } from '../board/clipboard.js'
import { useConfirm, useStore } from './hooks.js'
import Confirm from './Confirm.jsx'
import styles from './teacher.module.css'
import lib from './library.module.css'

// 설정의 "교재 저장소 (구글 드라이브)" 칸 (docs/board-design.md 19.8):
// 연결 전 — 6단계 안내, [스크립트 복사](열쇠가 든 코드), 웹 앱 주소 칸, [연결 확인](ping → 저장).
// 연결 뒤 — "연결됨", [점검](줄마다 ✓/✗·걸린 시간·오류 글자), [연결 끊기], [스크립트 다시 복사].
// 열쇠는 이 칸을 처음 열 때 만들어 먼저 저장한다(복사해 간 스크립트의 열쇠와 연결할 때의 열쇠가 같아야 하므로).

// 줄은 runStoreCheck가 돌려주는 차례 그대로 보인다
const STEP_TEXT = { ping: '연결', upload: '시험 파일 올리기', viaEdge: '조각 받기(빠른 길)', direct: '조각 받기(직접)', warm: 'Cloudflare에 미리 저장', delete: '지우기' }
// 개발 서버에는 Cloudflare 함수(/api/file)가 없어 늘 실패하는 줄
const EDGE_STEPS = ['viaEdge', 'warm']
const MSG_SHAPE = '웹 앱 주소 모양이 아니에요. [배포]에서 복사한 https://script.google.com/macros/s/…/exec 주소를 붙여 넣어 주세요.'
const MSG_KEY = '스크립트의 열쇠가 달라요. [스크립트 복사]로 다시 복사해 붙여 넣고, 배포 관리에서 새 버전으로 배포해 주세요.'

/** 열쇠를 넣은 스크립트 코드 */
const scriptWith = (key) => code.replace("'__KEY__'", `'${key}'`)

/** [스크립트 복사] 단추와, 복사가 안 되는 곳에서 보이는 글 칸 */
function CopyScript({ storeKey, label }) {
  const [copied, setCopied] = useState(null) // true: 복사함, false: 직접 복사해야 함
  const boxRef = useRef(null)
  useEffect(() => {
    if (copied === false) boxRef.current?.select()
  }, [copied])
  const copy = async () => setCopied(await copyText(scriptWith(storeKey)))
  return (
    <span className={lib.copyWrap}>
      <span className={styles.row}>
        <button type="button" className={styles.primary} disabled={!storeKey} data-copy-script="" onClick={copy}>
          {label}
        </button>
        {copied && (
          <span className={lib.okText} role="status" data-copied="">
            복사했어요
          </span>
        )}
      </span>
      {copied === false && (
        <span className={lib.copyFallback}>
          <span className={`${styles.muted} ${styles.small}`}>이 기기에서는 바로 복사가 안 돼요. 아래 글을 길게 눌러 복사해 주세요.</span>
          <textarea ref={boxRef} className={lib.codeBox} readOnly rows={6} value={scriptWith(storeKey)} onFocus={(e) => e.target.select()} data-script-text="" />
        </span>
      )}
    </span>
  )
}

/** [점검] 결과 한 줄 */
function CheckRow({ row }) {
  return (
    <li className={lib.checkRow} data-check-step={row.step} data-ok={row.ok ? 'true' : 'false'}>
      <span className={row.ok ? lib.okMark : lib.badMark} aria-hidden="true">
        {row.ok ? '✓' : '✗'}
      </span>
      <span className={lib.checkName}>{STEP_TEXT[row.step] ?? row.step}</span>
      <span className={`${styles.muted} ${styles.small}`}>{row.ms}ms</span>
      {!row.ok && row.detail && <span className={lib.detail}>{row.detail}</span>}
    </li>
  )
}

/**
 * 설정 화면의 교재 저장소 칸.
 * @param {{ uid: string }} props uid: 내 번호
 */
export default function StoreSetup({ uid }) {
  const store = useStore(uid)
  const confirm = useConfirm()
  const [keyError, setKeyError] = useState('')
  const [url, setUrl] = useState('')
  const [busy, setBusy] = useState(null) // 'connect' | 'check' | 'clear' | null
  const [problem, setProblem] = useState(null) // { message, detail }
  const [steps, setSteps] = useState(null) // 점검 결과 줄들 (null: 아직 안 함)

  // 열쇠는 처음 열 때 만들어 둔다 (이미 있으면 그대로)
  useEffect(() => {
    let cancelled = false
    ensureStoreKey(db, uid).catch((error) => !cancelled && setKeyError(error.message))
    return () => {
      cancelled = true
    }
  }, [uid])

  const key = store?.key ?? ''
  const connected = Boolean(store?.url)

  const connect = async () => {
    if (busy) return
    setProblem(null)
    const checked = checkStoreUrl(url)
    if (!checked) {
      setProblem({ message: MSG_SHAPE, detail: '' })
      return
    }
    setBusy('connect')
    try {
      await pingStore({ url: checked.url, key })
      await saveStore(db, uid, { url: checked.url })
      setUrl('')
      setSteps(null)
    } catch (error) {
      const message = error?.where === 'key' ? MSG_KEY : /[가-힣]/.test(error?.message ?? '') ? error.message : '연결하지 못했어요. 잠시 뒤 다시 해 보세요.'
      setProblem({ message, detail: error?.detail ?? '' })
    }
    setBusy(null)
  }

  const check = async () => {
    if (busy || !store?.url) return
    setBusy('check')
    setSteps([])
    await runStoreCheck(store, { onStep: (row) => setSteps((old) => [...(old ?? []), row]) })
    setBusy(null)
  }

  const disconnect = async () => {
    if (busy) return
    const ok = await confirm.ask({
      message: '교재 저장소 연결을 끊을까요?',
      detail: '드라이브의 교재 파일은 그대로 남아요. 연결을 끊으면 새 교재를 올릴 수 없고, 수업 설계의 [PDF]는 각 기기에서 여는 방식으로 돌아가요.',
      okLabel: '연결 끊기',
      danger: true,
    })
    if (!ok) return
    setBusy('clear')
    setProblem(null)
    try {
      await clearStore(db, uid)
      setSteps(null)
    } catch (error) {
      setProblem({ message: error.message, detail: '' })
    }
    setBusy(null)
  }

  const direct = steps?.find((row) => row.step === 'direct')
  const edgeFailed = Boolean(steps?.some((row) => EDGE_STEPS.includes(row.step) && !row.ok))

  return (
    <section className={styles.panel} data-store-setup="" data-store-state={store === undefined ? 'loading' : connected ? 'connected' : 'none'}>
      <h2 className={styles.subheading}>교재 저장소 (구글 드라이브)</h2>
      {keyError && (
        <p className={styles.error} role="alert">
          {keyError}
        </p>
      )}
      {store === undefined && !keyError && (
        <p className={styles.muted} role="status">
          불러오는 중…
        </p>
      )}

      {store !== undefined && !connected && (
        <>
          <p className={`${styles.muted} ${styles.small}`}>
            선생님 구글 계정에 교재 저장소를 한 번 만들어 두면, PDF·PPT를 올려 두고 수업 때 학생 기기에서 저절로 열 수 있어요.
          </p>
          <ol className={`${styles.steps} ${lib.setupSteps}`} data-store-steps="">
            <li>
              <CopyScript storeKey={key} label="스크립트 복사" />
            </li>
            <li>script.google.com 에서 새 프로젝트를 만들고, 있던 내용을 지운 뒤 붙여 넣고 저장</li>
            <li>왼쪽 [서비스]의 + 를 눌러 Drive API 추가</li>
            <li>위의 함수 고르기에서 setup 을 골라 [실행] → 권한 허용</li>
            <li>[배포] → [새 배포] → 웹 앱, 실행: 나, 액세스: 모든 사용자 → 웹 앱 주소 복사</li>
            <li>
              <span>아래 칸에 주소를 붙여 넣고 [연결 확인]</span>
              <span className={lib.connectRow}>
                <input
                  className={`${styles.input} ${styles.grow}`}
                  inputMode="url"
                  autoComplete="off"
                  placeholder="https://script.google.com/macros/s/…/exec"
                  aria-label="웹 앱 주소"
                  value={url}
                  data-store-url=""
                  onChange={(e) => {
                    setUrl(e.target.value)
                    setProblem(null)
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') connect()
                  }}
                />
                <button type="button" className={styles.primary} disabled={busy !== null || !key || !url.trim()} data-store-connect="" onClick={connect}>
                  {busy === 'connect' ? '확인하는 중…' : '연결 확인'}
                </button>
              </span>
            </li>
          </ol>
        </>
      )}

      {connected && (
        <>
          <p className={styles.done} data-store-connected="">
            연결됨 · 드라이브 폴더 ‘리러닝 교재’
          </p>
          <div className={styles.row}>
            <button type="button" className={styles.primary} disabled={busy !== null} data-store-check="" onClick={check}>
              {busy === 'check' ? '점검하는 중…' : '점검'}
            </button>
            <button type="button" className={styles.plain} disabled={busy !== null} data-store-disconnect="" onClick={disconnect}>
              {busy === 'clear' ? '끊는 중…' : '연결 끊기'}
            </button>
          </div>
          <CopyScript storeKey={key} label="스크립트 다시 복사" />
          <p className={`${styles.muted} ${styles.small}`}>스크립트를 새로 붙여 넣었으면 [배포] → [배포 관리]에서 새 버전으로 배포해 주세요. 주소는 그대로예요.</p>
          {busy === 'check' && (
            <p className={`${styles.muted} ${styles.small}`} data-check-hint="">
              시험 파일(약 8MB)을 올려 보는 중이에요. 1분쯤 걸릴 수 있어요.
            </p>
          )}
          {steps && (
            <ul className={lib.checkList} data-store-check-list="">
              {steps.map((row) => (
                <CheckRow key={row.step} row={row} />
              ))}
              {busy === 'check' && <li className={`${styles.muted} ${styles.small}`}>하는 중…</li>}
            </ul>
          )}
          {import.meta.env.DEV && edgeFailed && direct?.ok && (
            <p className={`${styles.muted} ${styles.small}`} data-dev-edge-note="">
              개발용 주소에서는 빠른 길(조각 받기·Cloudflare에 미리 저장)이 없어요.
            </p>
          )}
        </>
      )}

      {problem && (
        <div className={styles.error} role="alert" data-store-error="">
          <span>{problem.message}</span>
          {problem.detail && <span className={lib.detail}>{problem.detail}</span>}
        </div>
      )}
      {confirm.props && <Confirm {...confirm.props} />}
    </section>
  )
}
