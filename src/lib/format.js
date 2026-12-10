// 숫자·시간을 사람이 읽기 쉬운 한국어로 바꾸는 도우미.

/** 밀리초 → '0.09초' */
export function seconds(ms) {
  return `${(Math.max(0, ms) / 1000).toFixed(2)}초`
}

/** 지난 시간(밀리초) → '12초 전', '3분 전' … (반올림은 한 번만) */
export function formatAgo(ms) {
  const sec = Math.max(0, ms) / 1000
  if (sec < 59.5) return `${Math.round(sec)}초 전`
  const min = sec / 60
  if (min < 59.5) return `${Math.round(min)}분 전`
  const hours = min / 60
  if (hours < 23.5) return `${Math.round(hours)}시간 전`
  return `${Math.round(hours / 24)}일 전`
}

/** Date → '14:03:12' */
export function clockTime(date) {
  const two = (n) => String(n).padStart(2, '0')
  return `${two(date.getHours())}:${two(date.getMinutes())}:${two(date.getSeconds())}`
}
