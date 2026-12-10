// 판서 화면의 아이콘. 모두 직접 그린 단순한 SVG이고, 색은 글자색(currentColor)을 따른다.
// (다크 모드에서 글자색과 함께 바뀌어야 하므로 그림 파일이나 배경 그림을 쓰지 않는다)

function Svg({ size = 24, children, strokeWidth = 1.8 }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {children}
    </svg>
  )
}

// 필기 도구 세 개는 28칸 격자에 그린 것을 24칸으로 줄여 쓴다 (펜: 갈라진 펜촉, 형광펜: 넓은 사선 끝, 지우개: 사선으로 나뉜 몸체)
const TOOL_SCALE = 'scale(0.857)'
const PATHS = {
  pen: (
    <g transform={TOOL_SCALE}>
      <path d="m4.2 22.3 2.5-9.2 7-4.3 4.8 4.8-4.3 7z" />
      <path d="m13.7 8.8 4-4a2 2 0 0 1 2.8 0l2 2a2 2 0 0 1 0 2.8l-4 4" />
      <path d="m5 21.5 5.2-5.2" />
      <circle cx="11.5" cy="15" r="1.35" />
    </g>
  ),
  highlighter: (
    <g transform={TOOL_SCALE}>
      <path d="m6.5 16.2 10.4-12a1.6 1.6 0 0 1 2.2-.2l3.1 2.6a1.6 1.6 0 0 1 .2 2.3L12 21.1z" />
      <path d="m6.5 16.2-1.7 2.1.6 1.2-2 2.3 4.5 1 2-2.3 2.1.6M14.8 6.7l5.6 4.8" />
    </g>
  ),
  eraser: (
    <g transform={TOOL_SCALE}>
      <path d="m3.8 15 10.5-11a1.8 1.8 0 0 1 2.6-.1l6 5.7a1.8 1.8 0 0 1 .1 2.6L13 22.5H9.6l-5.7-5.1a1.7 1.7 0 0 1-.1-2.4z" />
      <path d="m8.1 10.5 8.8 8.3m-3.9 3.7h10" />
    </g>
  ),
  move: (
    <>
      <path d="M12 3v18M3 12h18" />
      <path d="M9 6l3-3 3 3M9 18l3 3 3-3M6 9l-3 3 3 3M18 9l3 3-3 3" />
    </>
  ),
  zoomIn: (
    <>
      <circle cx="11" cy="11" r="7" />
      <path d="M20 20l-4-4M8 11h6M11 8v6" />
    </>
  ),
  zoomOut: (
    <>
      <circle cx="11" cy="11" r="7" />
      <path d="M20 20l-4-4M8 11h6" />
    </>
  ),
  fit: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M7 11V8h3M17 13v3h-3" />
    </>
  ),
  more: (
    <>
      <rect x="4" y="4" width="16" height="16" rx="3" />
      <path d="M12 8v8M8 12h8" />
    </>
  ),
  text: <path d="M5 6V4.5h14V6M12 4.5v15M9 19.5h6" />,
  memo: (
    <>
      <path d="M5 4h14v10l-5 6H5z" />
      <path d="M14 20v-6h5M8.5 9h7M8.5 12.5h4" />
    </>
  ),
  image: (
    <>
      <rect x="3.5" y="4.5" width="17" height="15" rx="2" />
      <circle cx="8.5" cy="9.5" r="1.6" />
      <path d="M4 17l5-4.5 3.5 3 3.5-4 4.5 5" />
    </>
  ),
  edit: <path d="M4 20l1-4L15.5 5.5l3 3L8 19l-4 1zM13.5 7.5l3 3" />,
  trash: (
    <>
      <path d="M4 7h16M9.5 7V4.5h5V7M6.5 7l1 13h9l1-13" />
      <path d="M10 11v5.5M14 11v5.5" />
    </>
  ),
  caretDown: <path d="M7 10l5 5 5-5" />,
  undo: <path d="M9 7L5 11l4 4M5 11h9a5 5 0 010 10h-2" />,
  redo: <path d="M15 7l4 4-4 4M19 11h-9a5 5 0 000 10h2" />,
  chevronUp: <path d="M6 15l6-6 6 6" />,
  chevronDown: <path d="M6 9l6 6 6-6" />,
  chevronLeft: <path d="M15 6l-6 6 6 6" />,
  chevronRight: <path d="M9 6l6 6-6 6" />,
  gear: (
    <>
      <circle cx="12" cy="12" r="3" />
      <path d="M12 2.5l2 2.2 3-.4.9 2.9 2.7 1.4-.9 2.9.9 2.9-2.7 1.4-.9 2.9-3-.4-2 2.2-2-2.2-3 .4-.9-2.9-2.7-1.4.9-2.9-.9-2.9 2.7-1.4.9-2.9 3 .4z" />
    </>
  ),
  fullscreen: <path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5" />,
  exitFullscreen: <path d="M9 4v5H4M20 9h-5V4M15 20v-5h5M4 15h5v5" />,
  rotateLeft: (
    <>
      <path d="M4 5v5h5" />
      <path d="M4.5 10A8 8 0 1112 20" />
    </>
  ),
  rotateRight: (
    <>
      <path d="M20 5v5h-5" />
      <path d="M19.5 10A8 8 0 1012 20" />
    </>
  ),
  plus: <path d="M12 5v14M5 12h14" />,
  close: <path d="M6 6l12 12M18 6L6 18" />,
  file: (
    <>
      <path d="M14 3H6a1 1 0 00-1 1v16a1 1 0 001 1h12a1 1 0 001-1V8z" />
      <path d="M14 3v5h5M8 14h8M8 17h5" />
    </>
  ),
  board: (
    <>
      <rect x="3" y="4" width="18" height="13" rx="1.5" />
      <path d="M8 21l4-4 4 4" />
    </>
  ),
  // 링크 자료 (18.5): 웹 주소, 유튜브 영상, 새 창으로 열기
  link: <path d="M10 14a4.5 4.5 0 006.4 0l3-3a4.5 4.5 0 00-6.4-6.4l-1 1M14 10a4.5 4.5 0 00-6.4 0l-3 3a4.5 4.5 0 006.4 6.4l1-1" />,
  play: (
    <>
      <rect x="2.5" y="5" width="19" height="14" rx="4" />
      <path d="M10 9v6l5-3z" />
    </>
  ),
  external: <path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 01-1 1H5a1 1 0 01-1-1V7a1 1 0 011-1h5" />,
  // 위 막대: 접속 인원, 나가기, 자료함, 화면 공유 켜짐·꺼짐
  users: (
    <>
      <circle cx="9" cy="8" r="3" />
      <path d="M2.5 20v-1.5a6.5 6.5 0 0113 0V20M16 5a3 3 0 010 6M18 14q3.5 1 3.5 5" />
    </>
  ),
  exit: <path d="M10 4H5v16h5M14.5 7.5L19 12l-4.5 4.5M19 12H9" />,
  layers: <path d="M3 8l9-5 9 5-9 5zM3 12.5l9 5 9-5M3 17l9 5 9-5" />,
  screenOn: (
    <>
      <rect x="2.5" y="4" width="19" height="13" rx="2.5" />
      <path d="M8 21h8M12 17v4M8.5 10.5l2.4 2.4 4.8-5" />
    </>
  ),
  screenOff: (
    <>
      <rect x="2.5" y="4" width="19" height="13" rx="2.5" />
      <path d="M8 21h8M12 17v4M9 10.5h6" />
    </>
  ),
  // 모둠 수업 (22장): 둘러앉은 세 사람
  group: (
    <>
      <circle cx="12" cy="7" r="2.6" />
      <circle cx="5.5" cy="10" r="2.2" />
      <circle cx="18.5" cy="10" r="2.2" />
      <path d="M7.5 20a4.5 4.5 0 019 0M2 19a3.5 3.5 0 015.5-2.9M22 19a3.5 3.5 0 00-5.5-2.9" />
    </>
  ),
}

/**
 * 이름으로 아이콘 하나를 그린다.
 * @param {{ name: keyof typeof PATHS, size?: number, strokeWidth?: number }} props
 */
export default function Icon({ name, size, strokeWidth }) {
  return (
    <Svg size={size} strokeWidth={strokeWidth}>
      {PATHS[name]}
    </Svg>
  )
}
