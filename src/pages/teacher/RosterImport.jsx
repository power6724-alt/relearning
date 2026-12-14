import { useEffect, useRef, useState } from 'react'
import { applyRoster, createClass } from '../../lib/classes.js'
import { sidOf, studentNoOf } from '../../lib/codes.js'
import { db } from '../../lib/firebase.js'
import { rosterDiff, tooDifferent } from '../../lib/rosterDiff.js'
import { findRoster, guessGrade, readXlsx } from '../../lib/xlsxRoster.js'
import Confirm from './Confirm.jsx'
import { useBusy, useConfirm } from './hooks.js'
import styles from './teacher.module.css'

// 명단 올리기 (docs/board-design.md 17.9).
// 엑셀 파일은 이 브라우저 안에서만 읽는다(어디에도 올리거나 넣어 두지 않는다). 서버에는 고른 반의 "달라지는 것"만 쓴다.
// 순서: 파일 고르기 → 학년 → 찾은 반과 인원 → 넣을 반 고르기 → 반마다 달라지는 것 → [적용]

const GRADES = ['1', '2', '3', '4', '5', '6']
const NOT_FOUND =
  "이 파일에서 명단을 찾지 못했어요. 한 줄에 '1반', '2반'처럼 반 이름이 나란히 있고, 그 왼쪽에 번호(1, 2, 3…)가 내려가는 표인지 확인해 주세요. 위의 [빈 양식 받기]에 반 이름과 학생 이름을 적어 올려도 돼요."

// 학번 목록을 "3번, 12번"처럼 번호로 보여 준다 (이름은 미리보기에 띄우지 않는다)
const numbers = (sids, p) => sids.map((sid) => `${Number(studentNoOf(sid).slice(p.length))}번`).join(', ')

/** 파일에서 찾은 반 하나가 서버의 어느 반과 맞고, 무엇이 달라지는지 계산한다 */
function planFor(found, grade, classes, rosters, ready) {
  const p = `${grade}${String(found.no).padStart(2, '0')}`
  const existing = classes.find((c) => c.p === p) ?? null
  const next = {}
  let skipped = 0
  for (const student of found.students) {
    const sid = sidOf(p, student.no)
    if (sid) next[sid] = student.name
    else skipped += 1 // 번호가 1~99가 아니다
  }
  const current = existing ? rosters[existing.id] : {}
  const diff = rosterDiff(current ?? {}, next)
  return {
    no: found.no,
    name: `${grade}학년 ${found.no}반`,
    p,
    count: Object.keys(next).length,
    skipped,
    existing,
    // 내 반 목록이나 있는 반의 명단을 아직 받지 못했다. 이때 적용하면 이미 있는 반을 "새 반"으로 또 만들게 된다
    waiting: !ready || current === undefined,
    diff,
    changes: diff.add.length + diff.remove.length + diff.rename.length,
    stop: Boolean(existing) && tooDifferent(diff, Object.keys(current ?? {}).length),
  }
}

/**
 * 명단 올리기 상자.
 * @param {{
 *   uid: string, classes: Array<{ id: string, name: string, p: string }>, rosters: { [classId: string]: { [sid: string]: string } },
 *   ready: boolean, onClose: () => void,
 * }} props classes·rosters: 지금의 내 반과 명단(달라지는 것을 계산하는 데 쓴다). ready: 내 반 목록을 다 받았는가
 */
export default function RosterImport({ uid, classes, rosters, ready, onClose }) {
  const [file, setFile] = useState(null) // { name, sheets: [{ name, classes, warnings }] } — 명단이 있는 시트들
  const [sheetIndex, setSheetIndex] = useState(0)
  // [적용]을 누른 뒤에도 가장 새 반 목록을 본다 (누른 순간의 목록으로 "새 반"이라 믿고 만들지 않게)
  const latest = useRef(classes)
  useEffect(() => {
    latest.current = classes
  }, [classes])
  const [grade, setGrade] = useState('')
  const [chosen, setChosen] = useState(() => new Set()) // 고른 반 번호들 (처음에는 아무것도 고르지 않는다)
  const [done, setDone] = useState('')
  const work = useBusy()
  const confirm = useConfirm()
  const locked = work.busy !== null

  const onFile = (input) => {
    const picked = input.files?.[0]
    if (!picked) return
    work.run('read', async () => {
      setFile(null)
      setChosen(new Set())
      setDone('')
      try {
        const { sheets } = await readXlsx(await picked.arrayBuffer())
        // 명단이 첫 시트가 아닐 수도 있고, 학년마다 시트가 따로일 수도 있다. 명단이 있는 시트를 모두 찾아 두고 고르게 한다.
        // 숨긴 시트(지난해 명단을 남겨 둔 것 등)는 쓰지 않는다
        const found = []
        for (const sheet of sheets) {
          if (sheet.hidden) continue
          const roster = findRoster(sheet.rows)
          if (roster) found.push({ name: sheet.name, classes: roster.classes, warnings: roster.warnings })
        }
        if (found.length === 0) throw new Error(NOT_FOUND)
        setSheetIndex(0)
        setFile({ name: picked.name, sheets: found })
        setGrade(String(guessGrade(picked.name) ?? ''))
      } finally {
        input.value = '' // 같은 파일을 다시 고를 수 있게
      }
    })
  }

  const sheet = file ? file.sheets[Math.min(sheetIndex, file.sheets.length - 1)] : null
  const plans = sheet && grade ? sheet.classes.map((found) => planFor(found, grade, classes, rosters, ready)) : []
  const targets = plans.filter((plan) => chosen.has(plan.no))
  const toggle = (no, on) =>
    setChosen((old) => {
      const next = new Set(old)
      if (on) next.add(no)
      else next.delete(no)
      return next
    })

  const onApply = () =>
    work.run('apply', async () => {
      setDone('')
      // 있던 반의 명단이 절반 넘게 달라지면 멈추고 묻는다 (새 학년도 파일을 옛 반에 덮어쓰는 실수를 막는다)
      for (const plan of targets) {
        if (!plan.stop) continue
        const go = await confirm.ask({
          message: `${plan.name} 명단이 많이 달라요.`,
          detail: '새 학년도라면 [취소]를 누르고, 설정의 [새 학년도 시작]으로 지난 반을 보관한 뒤 다시 올려 주세요. 그대로 고치면 이름이 바뀐 번호는 새 학생으로 보고 핀번호를 0000으로 되돌려요.',
          okLabel: '그래도 고치기',
          danger: true,
        })
        if (!go) return
      }
      const applied = []
      for (const plan of targets) {
        // 그 사이 같은 반이 생겼으면(다른 기기에서 만들었거나, 누를 때 목록이 덜 와 있었다) 또 만들지 않고 멈춘다
        if (!plan.existing && latest.current.some((c) => c.p === plan.p)) throw new Error(`${plan.name}이(가) 이미 있어요. 달라지는 것을 다시 확인하고 눌러 주세요.`)
        const classId = plan.existing ? plan.existing.id : await createClass(db, uid, { name: plan.name, p: plan.p, o: plan.no })
        await applyRoster(db, classId, { add: plan.diff.add, remove: plan.diff.remove, rename: plan.diff.rename.map(({ sid, name }) => ({ sid, name })) })
        applied.push(plan.name)
        toggle(plan.no, false) // 끝난 반은 고른 것에서 뺀다(도중에 실패해도 남은 반만 다시 하면 된다)
      }
      setDone(`적용했어요: ${applied.join(', ')}`)
    })

  return (
    <section className={styles.panel} data-import="">
      <div className={styles.topRow}>
        <h2 className={styles.subheading}>명단 올리기</h2>
        <button type="button" className={`${styles.plain} ${styles.mini}`} disabled={locked} data-close-import="" onClick={onClose}>
          닫기
        </button>
      </div>
      <p className={`${styles.muted} ${styles.small}`}>엑셀 파일(.xlsx)은 이 기기 안에서만 읽어요. 파일은 어디에도 올라가지 않고, 고른 반의 이름과 번호만 넣어요.</p>
      <p className={styles.small}>
        학교 명렬표의 모양이 달라 읽히지 않으면{' '}
        <a href="/roster-template.xlsx" download="리러닝 명단 양식.xlsx" data-roster-template="">
          빈 양식 받기
        </a>
        에 반 이름과 학생 이름을 적어 올려 주세요.
      </p>
      <input
        type="file"
        className={styles.file}
        accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        disabled={locked}
        aria-label="명단 엑셀 파일 고르기"
        data-import-file=""
        onChange={(e) => onFile(e.target)}
      />
      {work.busy === 'read' && (
        <p className={styles.muted} role="status">
          파일을 읽는 중…
        </p>
      )}
      {work.message && (
        <p className={styles.error} role="alert" data-import-error="">
          {work.message}
        </p>
      )}

      {file && (
        <>
          <p data-import-name="">
            읽은 파일: {file.name}
            {sheet.name && <span data-import-sheet=""> · 시트: {sheet.name}</span>}
          </p>
          {file.sheets.length > 1 && (
            <label className={styles.field}>
              <span>명단이 있는 시트가 {file.sheets.length}개예요. 어느 시트를 쓸까요?</span>
              <select
                className={styles.select}
                value={sheetIndex}
                disabled={locked}
                data-import-sheets=""
                onChange={(e) => {
                  setSheetIndex(Number(e.target.value))
                  setChosen(new Set()) // 시트가 바뀌면 고른 반을 비운다
                }}
              >
                {file.sheets.map((item, index) => (
                  <option key={`${index}-${item.name}`} value={index}>
                    {item.name || `${index + 1}번째 시트`} ({item.classes.length}개 반)
                  </option>
                ))}
              </select>
            </label>
          )}
          {sheet.warnings.map((text) => (
            <p key={text} className={styles.tag} data-import-warning="">
              {text}
            </p>
          ))}
          <label className={styles.field}>
            <span>학년 (학번의 첫 자리가 돼요)</span>
            <select className={styles.select} value={grade} disabled={locked} data-import-grade="" onChange={(e) => setGrade(e.target.value)}>
              <option value="">학년을 골라 주세요</option>
              {GRADES.map((g) => (
                <option key={g} value={g}>
                  {g}학년
                </option>
              ))}
            </select>
          </label>
          {grade && (
            <>
              <p>넣을 반을 골라 주세요. 그대로인 학생은 건드리지 않아요(핀번호가 유지돼요).</p>
              <ul className={styles.list}>
                {plans.map((plan) => (
                  <li key={plan.no} className={styles.listRow} data-import-class={plan.no}>
                    <label className={styles.importPick}>
                      <input type="checkbox" checked={chosen.has(plan.no)} disabled={locked || plan.waiting} onChange={(e) => toggle(plan.no, e.target.checked)} />
                      <span data-import-count={plan.count}>
                        {plan.name} · {plan.count}명
                      </span>
                    </label>
                    <span className={styles.importDiff}>
                      {plan.waiting ? (
                        <span className={styles.muted}>지금 명단을 확인하는 중…</span>
                      ) : !plan.existing ? (
                        <span data-import-new="">새 반 · {plan.count}명을 넣어요</span>
                      ) : plan.changes === 0 ? (
                        <span className={styles.muted} data-import-same="">
                          이미 있는 반 · 달라지는 것이 없어요
                        </span>
                      ) : (
                        <span data-import-diff="" data-add={plan.diff.add.length} data-remove={plan.diff.remove.length} data-rename={plan.diff.rename.length}>
                          이미 있는 반 · 더함 {plan.diff.add.length} · 빠짐 {plan.diff.remove.length} · 이름 바뀜 {plan.diff.rename.length}
                          {plan.diff.remove.length > 0 && <span className={styles.muted}> · 빠지는 번호 {numbers(plan.diff.remove, plan.p)}</span>}
                          {plan.diff.rename.length > 0 && (
                            <span className={styles.muted}> · 이름이 바뀌는 번호 {numbers(plan.diff.rename.map((r) => r.sid), plan.p)}</span>
                          )}
                        </span>
                      )}
                      {plan.stop && <strong className={styles.locked}> · 많이 달라요</strong>}
                      {plan.skipped > 0 && <span className={styles.muted}> · 번호가 1~99가 아닌 {plan.skipped}명은 뺐어요</span>}
                    </span>
                  </li>
                ))}
              </ul>
              <div className={styles.row}>
                <button type="button" className={styles.primary} disabled={locked || targets.length === 0} data-import-apply="" onClick={onApply}>
                  {work.busy === 'apply' ? '적용하는 중…' : targets.length > 0 ? `고른 ${targets.length}개 반에 적용` : '적용'}
                </button>
              </div>
            </>
          )}
        </>
      )}
      {done && (
        <p className={styles.done} role="status" data-import-done="">
          {done}
        </p>
      )}
      {confirm.props && <Confirm {...confirm.props} />}
    </section>
  )
}
