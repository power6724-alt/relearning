import { useState } from 'react'
import { useNavigate } from 'react-router'
import { MAX_CLASS_NO, classPlan } from '../../lib/classForm.js'
import { createClass } from '../../lib/classes.js'
import { db } from '../../lib/firebase.js'
import { useBusy } from './hooks.js'
import styles from './teacher.module.css'

// 반 만들기 (2026-12-13 사용자 요청: 엑셀 없이 리러닝 안에서 반을 더한다. 반 지우기는 반 화면에 있다).
// 만든 뒤에는 그 반 화면으로 가서 [여러 명 붙여 넣기]나 [학생 더하기]로 명단을 넣는다.

const GRADES = ['1', '2', '3', '4', '5', '6']

/**
 * @param {{ uid: string, classes: Array<{ name: string, p: string }>, ready: boolean, onClose: () => void }} props
 *   classes: 지금 내 반 (같은 반을 또 만들지 않게). ready: 내 반 목록을 다 받았는가
 */
export default function ClassCreate({ uid, classes, ready, onClose }) {
  const navigate = useNavigate()
  const [kind, setKind] = useState('number')
  const [grade, setGrade] = useState('')
  const [no, setNo] = useState('')
  const [name, setName] = useState('')
  const work = useBusy()
  const locked = work.busy !== null

  const onSubmit = (e) => {
    e.preventDefault()
    work.run('create', async () => {
      if (!ready) throw new Error('내 반 목록을 확인하는 중이에요. 잠시 뒤 다시 눌러 주세요.')
      const info = classPlan({ kind, grade, no, name }, classes)
      const id = await createClass(db, uid, info)
      navigate(`/t/class/${id}`)
    })
  }

  return (
    <section className={styles.panel} data-create-class="">
      <div className={styles.topRow}>
        <h2 className={styles.subheading}>반 만들기</h2>
        <button type="button" className={`${styles.plain} ${styles.mini}`} disabled={locked} data-close-create="" onClick={onClose}>
          닫기
        </button>
      </div>
      <form className={styles.pasteBox} onSubmit={onSubmit}>
        <fieldset className={styles.choices}>
          <legend className={styles.field}>학생은 어떻게 들어오나요?</legend>
          <label className={styles.importPick}>
            <input type="radio" name="kind" value="number" checked={kind === 'number'} disabled={locked} data-create-kind="number" onChange={() => setKind('number')} />
            <span>
              반을 고르고 번호로 <span className={styles.muted}>(학년·반이 정해진 반)</span>
            </span>
          </label>
          <label className={styles.importPick}>
            <input type="radio" name="kind" value="sid" checked={kind === 'sid'} disabled={locked} data-create-kind="sid" onChange={() => setKind('sid')} />
            <span>
              학번으로 <span className={styles.muted}>(선택과목·동아리처럼 여러 반 학생이 섞인 반)</span>
            </span>
          </label>
        </fieldset>
        {kind === 'number' ? (
          <div className={styles.fields}>
            <label className={styles.field}>
              <span>학년</span>
              <select className={styles.select} value={grade} disabled={locked} data-create-grade="" onChange={(e) => setGrade(e.target.value)}>
                <option value="">학년</option>
                {GRADES.map((g) => (
                  <option key={g} value={g}>
                    {g}학년
                  </option>
                ))}
              </select>
            </label>
            <label className={styles.field}>
              <span>반</span>
              <input
                className={`${styles.input} ${styles.inputNo}`}
                inputMode="numeric"
                maxLength={2}
                value={no}
                disabled={locked}
                placeholder={`1~${MAX_CLASS_NO}`}
                data-create-no=""
                onChange={(e) => setNo(e.target.value.replace(/[^0-9]/g, ''))}
              />
            </label>
          </div>
        ) : (
          <label className={styles.field}>
            <span>반 이름 (20자까지)</span>
            <input className={`${styles.input} ${styles.inputName}`} maxLength={20} value={name} disabled={locked} placeholder="예: 한국사 탐구" data-create-name="" onChange={(e) => setName(e.target.value)} />
          </label>
        )}
        <p className={`${styles.muted} ${styles.small}`}>
          {kind === 'number'
            ? '학번은 학년 + 반 두 자리 + 번호 두 자리예요(1학년 8반 5번 → 10805). 만든 뒤 반 화면에서 학생 이름을 붙여 넣어요.'
            : '학생은 반을 고른 뒤 자기 학번을 통째로 넣어요. 만든 뒤 반 화면에서 "학번 이름"을 한 줄에 한 명씩 붙여 넣어요.'}
        </p>
        {work.message && (
          <p className={styles.error} role="alert" data-create-error="">
            {work.message}
          </p>
        )}
        <div className={styles.row}>
          <button type="submit" className={styles.primary} disabled={locked} data-create-submit="">
            {work.busy === 'create' ? '만드는 중…' : '반 만들기'}
          </button>
        </div>
      </form>
    </section>
  )
}
