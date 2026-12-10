// 실제 크롬으로 하는 시험을 모두 돌린다 (npm run test:e2e).
// 개발 서버가 켜져 있어야 한다. 이 폴더의 시험 파일(*.mjs)을 하나씩 따로 돌리고, 파일마다 한 줄로 결과를 알려 준다.
// 몇 개만 돌리려면 이름을 적는다: node tests/e2e/run.mjs board board-ui
// classboard.mjs(클래스보드) · live.mjs(실시간 수업) · teacher.mjs(선생님 화면) · entry.mjs(학생 입장) · lesson-room.mjs(차시 수업: 대기 화면·링크 자료) · lessons.mjs(설정·수업 설계·차시 목록)는 Firebase 에뮬레이터가 켜져 있을 때만 돌린다. 꺼져 있으면 건너뛰고 알려 준다:
//   npx firebase emulators:exec --only database,auth --project demo-relearning "node tests/e2e/run.mjs"
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { BASE_URL } from './lib.mjs'

// 에뮬레이터가 있어야 하는 시험 파일
const NEEDS_EMULATOR = ['live.mjs', 'teacher.mjs', 'entry.mjs', 'lesson-room.mjs', 'lessons.mjs', 'books.mjs', 'library.mjs', 'review-viewer.mjs', 'classboard.mjs', 'tv.mjs', 'monitor.mjs', 'coach.mjs', 'group.mjs', 'group-board.mjs', 'group-live.mjs', 'group-review.mjs', 'tools.mjs', 'years.mjs', 'images.mjs']

const here = path.dirname(fileURLToPath(import.meta.url))
const self = path.basename(fileURLToPath(import.meta.url))
const wanted = process.argv.slice(2).map((name) => name.replace(/\.mjs$/, ''))

async function serverIsUp() {
  try {
    const response = await fetch(BASE_URL, { signal: AbortSignal.timeout(5000) })
    return response.ok
  } catch {
    return false
  }
}

/** Firebase 에뮬레이터(이 PC 안의 시험 서버, 127.0.0.1:9000)가 켜져 있는가 */
async function emulatorIsUp() {
  try {
    const response = await fetch('http://127.0.0.1:9000/.json?ns=demo-relearning-default-rtdb&shallow=true', {
      headers: { Authorization: 'Bearer owner' },
      signal: AbortSignal.timeout(2000),
    })
    return response.ok
  } catch {
    return false
  }
}

/** 시험 파일 하나를 따로 돌린다. 화면에 찍은 글자를 모아 돌려준다 */
function runDriver(file) {
  return new Promise((resolve) => {
    const started = Date.now()
    let output = ''
    const child = spawn(process.execPath, [path.join(here, file)], { stdio: ['ignore', 'pipe', 'pipe'], env: process.env })
    child.stdout.on('data', (chunk) => (output += chunk))
    child.stderr.on('data', (chunk) => (output += chunk))
    child.on('error', (error) => resolve({ file, code: 1, output: `${output}\n${error.message}`, seconds: 0 }))
    child.on('close', (code) => resolve({ file, code: code ?? 1, output, seconds: Math.round((Date.now() - started) / 1000) }))
  })
}

if (!(await serverIsUp())) {
  console.error(`개발 서버가 켜져 있어야 합니다: npm run dev   (찾아본 주소: ${BASE_URL})`)
  process.exit(1)
}

const drivers = fs
  .readdirSync(here)
  .filter((name) => name.endsWith('.mjs') && name !== 'lib.mjs' && name !== self)
  .filter((name) => wanted.length === 0 || wanted.includes(name.replace(/\.mjs$/, '')))
  .sort()

let failed = 0
let skipped = 0
for (const file of drivers) {
  if (NEEDS_EMULATOR.includes(file) && !(await emulatorIsUp())) {
    skipped += 1
    console.log(`  건너뜀 ${file} — Firebase 에뮬레이터가 꺼져 있습니다 (127.0.0.1:9000). 돌리려면: npx firebase emulators:exec --only database,auth --project demo-relearning "node tests/e2e/${file}"`)
    continue
  }
  const result = await runDriver(file)
  const lines = result.output.split(/\r?\n/)
  // 시험 파일마다 끝에 "통과한 수 / 전체 통과"를 찍는다. 여러 번 찍으면 모두 더한다
  let pass = 0
  let total = 0
  for (const line of lines) {
    const match = /^(\d+) \/ (\d+) 통과/.exec(line.trim())
    if (match) {
      pass += Number(match[1])
      total += Number(match[2])
    }
  }
  const ok = result.code === 0 && total > 0 && pass === total
  if (!ok) failed += 1
  console.log(`${ok ? '  ok  ' : '  FAIL'} ${file} — ${total ? `${pass} / ${total} 통과` : '결과를 읽지 못함'} (${result.seconds}초)`)
  if (!ok) {
    // 실패한 줄만 골라 보여 준다. 하나도 없으면(도중에 멈춤) 마지막 몇 줄을 보여 준다
    const fails = lines.filter((line) => line.includes('FAIL'))
    for (const line of (fails.length ? fails : lines.filter(Boolean).slice(-8)).slice(0, 20)) console.log(`         ${line.trim().slice(0, 400)}`)
  }
}
const ran = drivers.length - skipped
const note = skipped ? ` (건너뜀 ${skipped}개)` : ''
console.log(failed ? `\n시험 파일 ${ran}개 중 ${failed}개 실패${note}` : `\n시험 파일 ${ran}개 모두 통과${note}`)
if (failed || ran === 0) process.exitCode = 1
