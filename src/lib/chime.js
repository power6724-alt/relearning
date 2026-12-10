// 수업 도구의 소리(타이머 끝, 집중벨). 소리 파일 없이 브라우저가 만든다(Web Audio).
// 브라우저는 사람이 화면을 한 번이라도 누른 뒤에야 소리를 낸다: 누를 때 primeSound()를 불러 준비한다.

let context = null

function audio() {
  if (context) return context
  const Audio = window.AudioContext ?? window.webkitAudioContext
  if (!Audio) return null
  try {
    context = new Audio()
  } catch {
    context = null
  }
  return context
}

/** 소리를 낼 준비를 한다 (단추를 누른 순간에 부른다) */
export function primeSound() {
  const ctx = audio()
  if (ctx?.state === 'suspended') ctx.resume().catch(() => {})
}

/** 지금 소리를 낼 수 있는가 */
export const soundReady = () => audio()?.state === 'running'

/**
 * 음 하나: 종처럼 세게 시작해 잦아든다.
 * @param {AudioContext} ctx
 * @param {AudioNode} out
 * @param {number} freq
 * @param {number} at 시작(초, ctx.currentTime 기준)
 * @param {number} length 잦아드는 시간(초)
 * @param {number} volume
 */
function ring(ctx, out, freq, at, length, volume) {
  for (const [times, part] of [[1, 1], [2, 0.35], [3.01, 0.15]]) {
    const osc = ctx.createOscillator()
    const gain = ctx.createGain()
    osc.frequency.value = freq * times
    gain.gain.setValueAtTime(0.0001, at)
    gain.gain.exponentialRampToValueAtTime(volume * part, at + 0.01)
    gain.gain.exponentialRampToValueAtTime(0.0001, at + length)
    osc.connect(gain).connect(out)
    osc.start(at)
    osc.stop(at + length + 0.05)
  }
}

/** 음들을 내고, 멈추는 함수를 돌려준다 */
function play(notes) {
  const ctx = audio()
  if (!ctx) return () => {}
  primeSound()
  const out = ctx.createGain()
  out.gain.value = 0.5
  out.connect(ctx.destination)
  const start = ctx.currentTime + 0.03
  for (const [freq, at, length, volume] of notes) ring(ctx, out, freq, start + at, length, volume)
  return () => {
    try {
      out.gain.setTargetAtTime(0, ctx.currentTime, 0.02)
      setTimeout(() => out.disconnect(), 200)
    } catch {
      // 이미 끝난 소리
    }
  }
}

/** 타이머가 끝났을 때: 5초쯤의 가락 */
export function playAlarm() {
  const tune = [659.3, 784, 987.8, 1318.5] // 미 솔 시 미
  const notes = []
  for (let round = 0; round < 4; round++) tune.forEach((freq, i) => notes.push([freq, round * 1.25 + i * 0.18, i === 3 ? 0.7 : 0.35, 0.5]))
  return play(notes)
}

/** 집중벨: 종소리 세 번 */
export function playBell() {
  return play([0, 0.55, 1.1].map((at) => [1046.5, at, 1.6, 0.6]))
}
