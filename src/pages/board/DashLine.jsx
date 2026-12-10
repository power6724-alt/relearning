import { DASH_ARRAYS } from './dash.js'

/**
 * 선 모양 그림 (실선·점선·파선). 색은 글자색을 따른다.
 * @param {{ dash: 0 | 1 | 2 }} props
 */
export default function DashLine({ dash }) {
  return (
    <svg viewBox="0 0 32 12" width="32" height="12" aria-hidden="true">
      <line x1="2" y1="6" x2="30" y2="6" stroke="currentColor" strokeWidth="2" strokeDasharray={DASH_ARRAYS[dash]} />
    </svg>
  )
}
