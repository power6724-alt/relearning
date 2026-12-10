// 판서 화면의 상수. 숫자를 고칠 일이 생기면 여기만 보면 된다.
// 뜻과 정한 이유는 docs/board-design.md 에 있다.
//
// 단위 세 가지
//   bu (판 단위)   : 판은 가로 1920 × 세로 1080 bu. 펜 굵기 "1.5pt"는 1.5 bu.
//   gu (격자 단위) : 1 bu = 32 gu. 저장하는 좌표와 굵기는 모두 gu 정수.
//   px             : 화면 픽셀(CSS px). 기기 픽셀 = CSS px × devicePixelRatio.

// ── 판과 격자 ──────────────────────────────────────────────────────────────
export const BOARD_W = 1920
export const BOARD_H = 1080
export const GRID = 32
export const GRID_W = BOARD_W * GRID // 61440
export const GRID_H = BOARD_H * GRID // 34560

// ── 페이지 카드 (bu). 이 값을 바꾸면 이미 저장된 필기가 페이지와 어긋난다. 바꾸지 말 것. ──
// 카드 위치는 정수로 반올림한다: cardX = round((1920 - cardW) / 2), cardY = round((1080 - cardH) / 2)
export const CARD = {
  frame: 22, // 카드 가장자리에서 페이지 그림까지 (테두리 + 여백)
  footerGap: 16, // 그림 아래에서 쪽 번호 줄까지
  footerH: 24, // 쪽 번호 줄 높이
  maxImageW: 1036,
  maxImageH: 996,
  radius: 16,
}

// ── 색 ─────────────────────────────────────────────────────────────────
export const COLORS = {
  outside: '#E9EFF0', // 판 바깥 (옅은 청록빛 회색)
  board: '#F9FAFB', // 판 바닥
  dot: '#DBDEE4', // 점무늬
  boardBorder: '#C5C9D0',
  paper: '#FFFFFF', // 페이지 카드와 종이
  cardBorder: '#C5C9D0',
  loadingText: '#8A93A3',
}
export const DOTS = { step: 40, size: 4 } // bu: 40마다 4×4 네모

// ── 확대·이동 ──────────────────────────────────────────────────────────────
export const ZOOM = {
  stepIn: 1.15, // 확대 버튼
  stepOut: 0.85, // 축소 버튼
  max: 15, // 최대 배율 (CSS px / bu)
  fitMax: 2, // "화면에 맞춤"의 최대 배율
  overscroll: 0.1, // 판이 화면보다 클 때, 판 바깥이 화면의 10%까지만 보이게
  wheelBase: 1.002, // Ctrl+휠: 배율 × 1.002^(-deltaY)
  badgeMs: 1500, // "NN%" 표시 시간
}
/**
 * "화면에 맞춤"의 여백(px). 떠 있는 툴바에 가리지 않게.
 * 위 56: 판 위쪽 가운데의 도구 바로가기 막대(위 10 + 높이 41)에 쪽 맨 위가 가리지 않게.
 * (자료 목록이 왼쪽에 있을 때는 판이 폭에 맞춰져 위아래가 남았는데, 자료 탭으로 바꾼 뒤 판이 높이에 맞춰지면서 가렸다)
 */
export const FIT_PADDING = {
  right: { left: 25, top: 56, right: 105, bottom: 0 },
  left: { left: 105, top: 56, right: 25, bottom: 0 },
  bottom: { left: 25, top: 56, right: 25, bottom: 80 },
}

// ── 펜 ─────────────────────────────────────────────────────────────────────
// 펜 굵기는 가는 쪽을 촘촘히, 굵은 쪽은 6까지만 (처음에는 12까지였는데 굵은 쪽은 거의 쓰지 않고 간격이 너무 벌어졌다)
export const PEN_WIDTHS = [1, 1.5, 2, 3, 4, 5, 6] // bu
export const HIGHLIGHTER_WIDTHS = [8, 10, 12, 14, 16, 18, 20] // bu
export const PEN_COLORS = ['#2E3542', '#FF508B', '#FF971E', '#FCD718', '#29B9B6', '#0A99FF', '#8873F3', '#FFFFFF']
export const DASH = { solid: 0, dotted: 1, dashed: 2 }
/** 선 모양: 굵기의 몇 배씩 [칠함, 빔, 칠함, 빔…]. null은 실선. */
export const DASH_PATTERNS = [null, [2, 2], [4, 2, 1, 2]]

export const DEFAULT_PENS = {
  pen: { width: 1.5, color: '#2E3542', dash: 0 },
  highlighter: { width: 10, color: '#FF971E', dash: 0 },
}
/** 도구 바로가기 막대의 처음 값 (굵기 3, 색 3, 선 모양 2) */
export const DEFAULT_FAVORITES = {
  pen: { widths: [1.5, 3, 5], colors: ['#2E3542', '#FF508B', '#FF971E'], dashes: [0, 1] },
  highlighter: { widths: [10, 14, 18], colors: ['#2E3542', '#FF508B', '#FF971E'], dashes: [0, 1] },
}

// ── 필기 ───────────────────────────────────────────────────────────────────
export const INK = {
  penThinning: 0.3, // 화면에 그릴 때 필압에 따른 굵기 변화: 0.7배 ~ 1.3배. 0이면 일정
  storeThinning: 0.3, // 점을 줄일 때 필압을 얼마나 중요하게 볼지 (저장용 고정값. 화면용 값과 따로 둔다)
  pressureGain: 1.3, // 기기 필압 × 이 값 (1을 넘으면 1). 교사용 탭의 최대 필압이 0.74였다
  highlighterAlpha: 0.5,
  simplifyTolPx: 0.15, // 쓰면서 점을 줄일 때 허용 오차: 쓰는 순간의 화면에서 0.15px …
  simplifyTolWidthRatio: 0.03,
  // 형광펜은 굵고 반투명해서 조금 더 줄여도 티가 나지 않는다. 조절점이 한도(maxControlPoints)에 닿아 선이 나뉘면
  // 나뉜 자리의 둥근 끝이 겹쳐 진한 점이 생기므로, 나뉘는 일을 드물게 하려고 더 많이 줄인다
  highlighterTolWidthRatio: 0.1, // … 또는 굵기의 3% …
  simplifyTolMinGu: 1, // … 또는 1 gu 중 가장 큰 것 (격자 반올림보다 작아지지 않게)
  simplifierWindow: 48,
  flattenTolGu: 0.75, // 곡선을 꺾은선으로 펼 때 허용 오차 …
  flattenTolWidthRatio: 0.01, // … 또는 굵기의 1% 중 큰 쪽
  maxControlPoints: 400, // 조절점이 이만큼 되면 선을 끝내고 같은 자리에서 새 선을 시작
  tapEraserRadiusPx: 6, // 지우개로 톡 눌렀을 때 닿는 거리 (화면 px)
  cancelKeepMs: 150, // 펜이 취소(pointercancel)됐을 때: 이보다 오래 썼거나 …
  cancelKeepPx: 8, // … 이보다 길게 그었으면 선을 살린다
}
/** 지우개: 작은 선(점 등)은 허용값 안에 들어오면 지운다. 허용값 = 굵기 × 배수 */
export function smallStrokeFactor(widthBu) {
  if (widthBu >= 12) return 0.5
  if (widthBu >= 8) return 1
  return 2
}

// ── 입력 ───────────────────────────────────────────────────────────────────
export const INPUT = {
  panSlopPx: 6, // 손가락이 이만큼 움직여야 이동 시작
  zoomSlopPx: 12, // 손가락 사이가 이만큼 달라져야 확대 시작
  penCooldownMs: 400, // 마지막 펜 이벤트 뒤 이 시간 안에 시작한 손가락은 무시 (손바닥)
  revertYoungGestureMs: 500, // 펜이 닿았을 때 이보다 짧게 한 손가락 이동은 되돌린다
  cancelThenPenWindowMs: 300, // 손가락이 취소된 뒤 이 시간 안에 펜이 오면 손바닥으로 본다
  palmSizePx: 0, // 0 = 접촉 크기로는 판단하지 않음 (실제 태블릿에서 재 본 뒤 정한다)
}

// ── 그리기 ─────────────────────────────────────────────────────────────────
export const RENDER = {
  settleMs: 200, // 확대·이동을 멈추고 이만큼 지나면 선명하게 다시 그린다
  penQuietMs: 300, // 펜을 뗀 뒤 이만큼은 PDF 그리기를 새로 시작하지 않는다
  maxSidePx: 4096, // 어떤 캔버스도 한 변이 이보다 크면 안 된다 (기기 px)
  detailMaxPixels: 6e6, // detail 캐시 한 장의 픽셀 수 (화면이 이보다 크면 화면 크기까지)
  detailMaxMargin: 0.25, // 보이는 부분 바깥으로 더 그려 두는 여백 (화면 크기의 비율)
  inkBasePxPerBu: 1, // inkBase 해상도: 늘 1920 × 1080 기기 px
  slicePoints: { start: 1500, min: 300, max: 6000 }, // 필기 캐시를 통째로 다시 그릴 때 한 프레임에 그리는 조절점 수
  sliceSlowMs: 20, // 직전 프레임 간격이 이보다 길면 절반으로
  sliceFastMs: 17, // 세 프레임 연속 이보다 짧으면 1.25배로
  dirtyMaxStrokes: 40, // 부분 다시 그리기에서 다시 그릴 선이 이보다 많으면 통째로 다시 그린다
  rebuildLogMax: 64, // 다시 그리는 동안 들어온 변경이 이보다 많으면 처음부터 다시
  neighborPages: 1, // 앞뒤 몇 페이지를 미리 그려 둘지
}

// ── PDF ────────────────────────────────────────────────────────────────────
export const PDF = {
  enableHWA: true, // pdf.js가 GPU 캔버스에 그리게 한다
  maxDetailPagePx: 6144, // detail을 그릴 때 페이지 전체로 환산한 긴 변의 상한 (기기 px). 더 확대하면 그 그림을 늘려 쓴다
  thumbWidthPx: 320, // 자료 목록의 작은 그림
}

// ── 화면(UI) 크기와 색 ─────────────────────────────────────────────────
export const UI = {
  toolbarButtonPx: 48,
  pageButtonPx: 56,
  shortcutCellPx: 48, // 도구 바로가기 한 칸 (막대 전체를 0.85배로 줄여 보여 준다)
  shortcutScale: 0.85,
  active: '#00A5A1', // 선택된 도구의 글자·테두리
  activeBg: '#E5F5F3',
  swatchBorder: '#C5C9D0',
  noticeMs: 2000,
}

export const HISTORY_LIMIT = 1000
export const MAX_STROKE_CHARS = 4000 // 조절점 400개 규칙의 최악은 3,627자
export const STORAGE_PREFIX = 'relearning:board:'

// ── 텍스트·메모 (판 위의 "물건". docs/board-design.md 15장) ─────────────────
// 크기와 거리는 모두 bu(판 단위). 글자 크기 "pt"도 펜 굵기처럼 bu다 (펜 굵기와 같은 숫자 감각)
export const OBJECTS = {
  fontFamily: "system-ui, -apple-system, 'Apple SD Gothic Neo', 'Malgun Gothic', 'Noto Sans KR', sans-serif",
  lineHeight: 1.3, // 줄 높이 = 글자 크기 × 이 값
  textSizes: [20, 30, 40, 60, 80], // 텍스트 크기 고르기 (기본 40)
  textDefaultSize: 40,
  textColors: ['#2E3542', '#FF508B', '#FF971E', '#FCD718', '#29B9B6', '#0A99FF', '#8873F3', '#FFFFFF'], // 펜 색과 같다
  textDefaultColor: '#2E3542',
  textDefaultWidth: 600, // 새 텍스트 상자의 폭. 글자가 이 폭에서 줄을 바꾼다
  textMinWidth: 80,
  memoColors: ['#FFDEE6', '#FFE9D6', '#FFF4B8', '#CCF3EA', '#D0ECFF', '#E7E3FF'], // 메모 색
  memoDefaultColor: '#FFF4B8',
  memoSize: 300, // 새 메모의 가로·세로
  memoMinSize: 120,
  memoFontSize: 28,
  memoTextColor: '#2E3542',
  memoPadding: 20, // 메모 안쪽 여백
  memoRadius: 8,
  imageMinSize: 40, // 그림의 짧은 쪽 (25장)
  imageMaxBytes: 6 * 1024 * 1024, // 이보다 큰 파일을 가리키는 그림은 받지 않는다
  maxTextChars: 1000, // 물건 하나의 글자 수 상한 (저장 글자열은 MAX_OBJECT_CHARS 이하)
  handleHitPx: 22, // 크기 조절 손잡이를 잡는 거리 (화면 CSS px)
  handleDrawPx: 14, // 손잡이 지름 (화면 CSS px)
  tapSlopPx: 6, // 이만큼도 안 움직였으면 "톡 누름"
}
export const MAX_OBJECT_CHARS = 4000

// ── 실시간 연결 (docs/board-design.md 16장) ─────────────────────────────────
/** 교사가 쓰는 중인 선을 학생에게 미리 보여 주기 (16.8). enabled를 false로 하면 끈다 */
export const LIVE = {
  enabled: true,
  startMs: 300, // 이보다 오래 긋는 선만 보낸다
  everyMs: 200, // 그 뒤로 이 간격마다 새로 확정된 점을 보낸다
  graceMs: 500, // 조각만 사라졌을 때 미리 보기를 이만큼 더 남긴다 (확정된 선이 따로 오기 때문)
}
/** 함께보기 (16.6) */
export const FOLLOW = {
  publishMs: 250, // 교사가 보기를 움직이는 동안 자리를 내보내는 간격 (멈추면 마지막 값을 한 번 더)
  maxSizedPages: 60, // 1쪽과 크기가 다른 쪽이 이보다 많으면 자료 목록에 쪽별 크기를 넣지 않는다
  maxTitleChars: 120, // 자료 목록에 넣는 제목의 길이 (목록 한 줄은 2000자까지)
}
