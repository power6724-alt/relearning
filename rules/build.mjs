// 보안 규칙의 원본 (docs/board-design.md 17.4, 수업 설계는 18.3, 모둠 수업은 22.4).
// 같은 조건이 수십 군데에 들어가므로 손으로 JSON을 쓰지 않고, 이름 붙인 조각을 조립해 database.rules.json을 만든다.
//   만들기: npm run rules   (Firebase 콘솔에는 만들어진 database.rules.json을 붙여 넣는다)
//   tests/unit/rules-built.test.js가 "저장소의 JSON이 지금 조립한 것과 같은가"를 확인한다.
//
// 규칙 말투에서 꼭 지킬 것 (에뮬레이터에서 확인한 사실):
// - 비어 있는 값과의 크기 비교(null > 숫자), .child(null)은 "거짓"이 아니라 식 전체를 실패시킨다.
//   뒤에 "또는(||)"으로 이은 가지도 가지 못한다. 그래서 크기 비교 앞에는 isNumber(), .child(값) 앞에는 isString()을 둔다.
// - null === null은 참이다. 두 값을 견주기 전에 한쪽이 있는지 먼저 본다(핀, 게스트 열쇠).
// - 한 번의 update 안에서 root는 쓰기 전, newData는 쓴 뒤다. 다른 가지의 "쓴 뒤"는 newData.parent()…로 올라가서 본다.
// - .validate는 지울 때 돌지 않는다. 지우기 조건은 .write에 쓴다.
// - 부모의 .write가 허락하면 자식 규칙은 보지 않는다. 그래서 부모에는 "통째로 지우기"만 둔다.
import { writeFileSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'

// ── 키와 값의 모양 ─────────────────────────────────────────────
const CODE = '[a-hjkmnp-z2-9]{7}' // 코드 글자(헷갈리는 i l o 0 1 없음) 7개
const CLASS_KEY = `/^c${CODE}$/`
const JOIN_KEY = `/^j${CODE}$/`
const ROOM_KEY = `/^r${CODE}$/`
const SUBJECT_KEY = `/^s${CODE}$/` // 과목 (18.2)
const LESSON_KEY = `/^l${CODE}$/` // 차시 = 수업 설계 하나 (18.2)
const BOOK_KEY = `/^b${CODE}$/` // 교재 (19.5)
const STORE_KEY = '/^[A-Za-z0-9]{32}$/' // 교재 저장소 스크립트의 열쇠 (19.5)
// 교시 시작 시각 "09:00,09:55,…" (1교시부터, 최대 10개)
const BELLS = '/^([0-2][0-9]:[0-5][0-9])(,[0-2][0-9]:[0-5][0-9]){0,9}$/'
// 반 시간표 "1:3,5;3:2" = 요일(1=월 … 7=일):교시들
const TIMETABLE = '/^[1-7]:[0-9]{1,2}(,[0-9]{1,2})*(;[1-7]:[0-9]{1,2}(,[0-9]{1,2})*)*$/'
const SID_KEY = '/^u[0-9]{3,8}$/' // 학생 키 = u + 학번
const PIN = '/^[0-9]{4}$/'
const MAT_KEY = '/^m[0-9]{1,4}$/'
const PAGE_KEY = '/^p[0-9]{3}$/'
const ID_KEY = '/^[-0-9A-Z_a-z]{20}$/'
const GROUP_KEY = '/^g[0-9]{2}$/' // 모둠 키 = g + 두 자리 (22.3)
const TEAM_KEY = `/^k${CODE}$/` // 저장한 모둠 구성 (22.3)
const GUEST_KEY = '/^g[-0-9A-Za-z_]{1,128}$/' // 게스트 키 = g + uid
const PERSON_KEY = '/^(u[0-9]{3,8}|g[-0-9A-Za-z_]{1,128})$/' // 편성의 사람: 학생 키 또는 게스트 키
// 모둠 판의 "쓴 사람" 자리: 학생 키, 게스트 키, 또는 선생님('t')
const AUTHOR_KEY = '/^(u[0-9]{3,8}|g[-0-9A-Za-z_]{1,128}|t)$/'
// 모둠 판의 [+ 화이트보드]가 쓰는 줄 (src/lib/groups.js의 EXTRA_BOARD와 같아야 한다: tests/unit/groups.test.js가 확인한다)
export const EXTRA_BOARD = '{"k":"w","t":"화이트보드 2","o":2}'
// 우선순위 글자열에 큰 값을 숨겨 넣지 못하게 모든 잎에 건다
const PLAIN = 'newData.getPriority() === null'
// 선·물건 하나의 값 (3번과 같다)
const INK_VALUE = `$id.matches(${ID_KEY}) && newData.isString() && newData.val().length <= 4000 && ${PLAIN} && (newData.val().matches(/^1[ph][-0-9A-Z_a-z]{6}[-0-4][-0-9A-Z_a-z][-0-9A-Z_a-z]+$/) || newData.val().beginsWith('O1{'))`

// 학생·게스트가 쓰는 자리: 그림(25장)은 방 주인만 넣는다. 읽는 쪽(objectCodec)도 꼭 이 글자로 시작할 때만 그림으로 본다
const NOT_IMAGE = `!newData.val().beginsWith('O1{"k":"i"')`
const all = (...parts) => parts.join(' && ')
const any = (...parts) => `(${parts.join(' || ')})`
const text = (min, max) => all('newData.isString()', ...(min > 0 ? [`newData.val().length >= ${min}`] : []), `newData.val().length <= ${max}`, PLAIN)
const leaf = (rule) => ({ '.validate': rule })
const NOTHING_ELSE = { '.validate': false }

// ── 17.2의 "말": 조건 하나에 정의 하나 ─────────────────────────────
// 인자는 그 자리에서 쓸 수 있는 변수($class, $room, $sid …)나 규칙 식이다.

/** 로그인했다. 아래의 모든 조각은 auth.uid를 쓰므로 늘 이것을 맨 앞에 둔다(로그인이 없으면 auth.uid가 식을 실패시킨다) */
const SIGNED_IN = 'auth != null'
/** 등록된 교사 (teachers/{uid}는 콘솔에서만 쓴다) */
const TEACHER = "root.child('teachers').child(auth.uid).val() === true"
/** 반 주인 */
const classOwner = (cls = '$class') => `root.child('classes').child(${cls}).child('owner').val() === auth.uid`
/** 보관하지 않은 반 (24.2). 보관한 반은 표를 못 얻고 수업도 못 연다: 학생이 읽는 길은 모두 표에 달려 있어 이것으로 학생 쪽 전체가 닫힌다 */
const IN_USE = "!root.child('classes').child($class).child('arc').exists()"
/** 방 주인 */
const roomOwner = (room = '$room') => `root.child('rooms').child(${room}).child('owner').val() === auth.uid`
/** 방의 반. 3번에서 만든 방에는 없다. .child(null)은 식을 실패시키므로 쓰기 전에 꼭 .isString()을 본다 */
const ROOM_CLASS = "root.child('rooms').child($room).child('class')"
/** 내 표 */
const ticket = (cls) => `root.child('members').child(${cls}).child(auth.uid)`
/** 표가 살아 있다: 받은 시각이 오늘 새벽 4시(한국 시각)보다 뒤. isNumber()가 앞에 없으면 표 없는 사람에게서 식이 실패한다 */
const alive = (cls) => `${ticket(cls)}.child('at').isNumber() && ${ticket(cls)}.child('at').val() > now - ((now + 18000000) % 86400000)`
/** 그 sid를 쥐고 있다: 표가 살아 있고, 표의 sid가 그것이고, 자리가 내 것 (d는 따지지 않는다: 핀 바꾸기·내 이름 읽기) */
const holds = (cls, sid) => `(${alive(cls)} && ${ticket(cls)}.child('sid').val() === ${sid} && root.child('holder').child(${cls}).child(${sid}).val() === auth.uid)`
/** 그 반의 학생이다: 표가 살아 있고, 핀을 바꾼 표(d === false)이고, 표의 sid 자리가 내 것 */
const studentOf = (cls) =>
  `(${alive(cls)} && ${ticket(cls)}.child('d').val() === false && ${ticket(cls)}.child('sid').isString() && root.child('holder').child(${cls}).child(${ticket(cls)}.child('sid').val()).val() === auth.uid)`
/** 그 방의 게스트다: 열쇠가 있고(없는 것끼리 같다고 치지 않게) 내가 적어 낸 열쇠가 지금의 열쇠와 같다 */
const guestOf = (room = '$room') =>
  `(root.child('guestkey').child(${room}).isString() && root.child('guests').child(${room}).child(auth.uid).child('k').val() === root.child('guestkey').child(${room}).val())`
/** 그 방의 반의 학생이다 */
const ROOM_STUDENT = `(${ROOM_CLASS}.isString() && ${studentOf(`${ROOM_CLASS}.val()`)})`
/**
 * 방에 들어온 사람: 방 주인 또는 방의 반의 학생 또는 그 방의 게스트 (이 순서로 쓴다).
 * 앞 가지가 "거짓"이 아니라 "실패"하면 뒤 가지로 가지 못한다. 게스트에게는 표가 없으므로 학생 가지의
 * isString()(방의 반)·isNumber()(표의 시각) 확인이 빠지면 게스트가 아무것도 읽지 못한다. 그래서 값이 없을 수 없는 주인 가지를 맨 앞에 둔다
 */
const IN_ROOM = `${SIGNED_IN} && ${any(roomOwner(), ROOM_STUDENT, guestOf())}`
/**
 * {who} 자리가 나다 (학생): 방의 반의 학생이고 표의 sid가 who.
 * ROOM_STUDENT && 표의 sid === $who 와 같은 뜻을 짧게 쓴 것이다(규칙 파일이 커지지 않게): sid가 $who이면 자리도 holder/{반}/$who로 본다.
 * 크기 비교가 있는 "표가 살아 있다"(isNumber를 먼저 본다)는 맨 뒤에 둔다
 */
const WHO_STUDENT = (() => {
  const mine = ticket(`${ROOM_CLASS}.val()`)
  return `(${ROOM_CLASS}.isString() && ${mine}.child('sid').val() === $who && root.child('holder').child(${ROOM_CLASS}.val()).child($who).val() === auth.uid && ${mine}.child('d').val() === false && ${alive(`${ROOM_CLASS}.val()`)})`
})()
/** {who} 자리가 나다 (게스트): who가 'g' + 내 uid이고 그 방의 게스트 */
const WHO_GUEST = `($who === 'g' + auth.uid && ${guestOf()})`

/** 쓴 뒤의 DB 뿌리. 자리마다 올라가는 칸 수가 다르다(시험이 잡는다) */
const after = (levels) => `newData${'.parent()'.repeat(levels)}`
/** "앞의 값 + 1 (없으면 1)". increment(1)이 이것을 만족한다 */
const plusOne = (before, next) => `((!${before}.exists() && ${next}.val() === 1) || (${before}.isNumber() && ${next}.val() === ${before}.val() + 1))`
/** 같은 쓰기에서 내 표가 그 sid로 지금 만들어진다 (표의 규칙이 핀을 확인하므로 자리·틀린 횟수 지우기는 이것으로 충분하다) */
const claimedNow = (levels, sid = '$sid') => {
  const mine = `${after(levels)}.child('members').child($class).child(auth.uid)`
  return `(${mine}.child('sid').val() === ${sid} && ${mine}.child('at').val() === now)`
}
/** 반 주인이 통째로 지우기 (부모 자리에 둔다) */
const CLASS_WIPE = `${SIGNED_IN} && ${classOwner()} && !newData.exists()`
/** 방 주인이 통째로 지우기 */
const ROOM_WIPE = `${SIGNED_IN} && ${roomOwner()} && !newData.exists()`
/** 그 ID의 찌꺼기가 없다 (남의 옛 자료를 넘겨받지 못하게) */
const clean = (trees, key) => trees.map((tree) => `!root.child('${tree}').child(${key}).exists()`).join(' && ')

// ── 자리별 규칙 ───────────────────────────────────────────────

/** 기기 점검 신호. 공개 주소가 되므로 로그인한 사람만 */
function diagnostics() {
  return {
    signal: {
      '.read': SIGNED_IN,
      '.write': `${SIGNED_IN} && newData.exists()`,
      '.validate': `newData.hasChildren(['id', 'from', 'sentAt', 'nonce']) && newData.child('sentAt').val() === now && ${PLAIN}`,
      id: leaf(text(1, 12)),
      from: leaf(text(0, 60)),
      sentAt: leaf(`newData.val() === now && ${PLAIN}`),
      nonce: leaf(text(1, 12)),
      $other: NOTHING_ELSE,
    },
  }
}

/** 교사의 것 목록(기기를 바꿔도 보이게). 등록된 교사 본인만. 값은 "쓴 뒤에 그것의 주인이 나"여야 한다 */
function mine() {
  return {
    $uid: {
      '.read': `${SIGNED_IN} && auth.uid === $uid`,
      '.write': `${SIGNED_IN} && auth.uid === $uid && ${TEACHER}`,
      '.validate': `newData.hasChildren() && ${PLAIN}`,
      join: leaf(`newData.isString() && newData.val().matches(${JOIN_KEY}) && ${PLAIN} && ${after(3)}.child('join').child(newData.val()).child('owner').val() === auth.uid`),
      classes: {
        $class: leaf(`newData.val() === true && ${PLAIN} && ${after(4)}.child('classes').child($class).child('owner').val() === auth.uid`),
      },
      // 24.2: 보관한 반 → 학년도 (보관하면 classes에서 이리로 옮긴다)
      old: {
        $class: leaf(`newData.isNumber() && ${PLAIN} && newData.val() === ${after(4)}.child('classes').child($class).child('arc').val() && ${after(4)}.child('classes').child($class).child('owner').val() === auth.uid`),
      },
      rooms: {
        $room: {
          '.validate': `newData.hasChildren(['class', 'created']) && ${PLAIN} && ${after(4)}.child('rooms').child($room).child('owner').val() === auth.uid`,
          class: leaf(`newData.isString() && newData.val().matches(${CLASS_KEY}) && ${PLAIN}`),
          created: leaf(`newData.isNumber() && ${PLAIN}`),
          $other: NOTHING_ELSE,
        },
      },
      // 18.2: 교시 시작 시각, 수업 길이(분), 과목과 단원 목록, 내 수업 설계 목록(기기를 바꿔도 보이게)
      bells: leaf(`newData.isString() && newData.val().matches(${BELLS}) && ${PLAIN}`),
      len: leaf(`newData.isNumber() && newData.val() >= 10 && newData.val() <= 240 && newData.val() % 1 === 0 && ${PLAIN}`),
      subjects: {
        $subject: {
          '.validate': `$subject.matches(${SUBJECT_KEY}) && newData.hasChildren(['name']) && ${PLAIN}`,
          name: leaf(text(1, 20)),
          units: leaf(text(0, 30000)),
          $other: NOTHING_ELSE,
        },
      },
      lessons: {
        $lesson: leaf(`newData.val() === true && ${PLAIN} && ${after(4)}.child('lessons').child($lesson).child('owner').val() === auth.uid`),
      },
      // 19.5: 교재 저장소(열쇠는 먼저 만들어 둔다: 복사한 스크립트와 나중의 연결이 같은 열쇠를 쓰게. 주소는 배포한 뒤에)
      store: {
        '.validate': `newData.hasChildren(['key']) && ${PLAIN}`,
        key: leaf(`newData.isString() && newData.val().matches(${STORE_KEY}) && ${PLAIN}`),
        url: leaf(`${text(1, 300)} && newData.val().beginsWith('https://script.google.com/') && newData.val().endsWith('/exec')`),
        $other: NOTHING_ELSE,
      },
      // 19.5: 내 교재 목록. at은 처음 쓸 때 서버 시각, 고칠 때는 그대로
      books: {
        $book: {
          '.validate': `$book.matches(${BOOK_KEY}) && newData.hasChildren(['e', 'name', 'at']) && ${PLAIN}`,
          e: leaf(text(1, 2000)),
          name: leaf(text(1, 200)),
          at: leaf(`newData.isNumber() && (newData.val() === now || newData.val() === data.val()) && ${PLAIN}`),
          th: leaf(`${text(1, 12000)} && newData.val().beginsWith('data:image/')`),
          $other: NOTHING_ELSE,
        },
      },
      $other: NOTHING_ELSE,
    },
  }
}

/** 반. 만들기: 등록된 교사가 자기 이름으로, 그 ID의 찌꺼기가 없을 때. 고치기·지우기: 주인 */
function classes() {
  const leftovers = clean(['rosters', 'pins', 'tries', 'guess', 'spent', 'members', 'holder', 'now', 'past', 'teams'], '$class')
  return {
    $class: {
      '.read': SIGNED_IN,
      '.write': `${SIGNED_IN} && ((!data.exists() && ${TEACHER} && ${leftovers}) || data.child('owner').val() === auth.uid)`,
      '.validate': `$class.matches(${CLASS_KEY}) && newData.hasChildren(['owner', 'name', 'p', 'o']) && ${PLAIN}`,
      // 만들 때도 고칠 때도 쓰는 사람은 주인이므로 "주인 = 나" 하나로 "주인은 그대로"까지 지킨다
      owner: leaf(`newData.isString() && newData.val() === auth.uid && ${PLAIN}`),
      name: leaf(text(1, 20)),
      p: leaf(`newData.isString() && newData.val().matches(/^[0-9]{0,6}$/) && ${PLAIN}`),
      o: leaf(`newData.isNumber() && ${PLAIN}`),
      // 18.2: 반의 과목(키 모양만 본다), 반 시간표. 둘 다 없어도 된다
      subject: leaf(`newData.isString() && newData.val().matches(${SUBJECT_KEY}) && ${PLAIN}`),
      tt: leaf(`newData.isString() && newData.val().length <= 80 && newData.val().matches(${TIMETABLE}) && ${PLAIN}`),
      // 24.2: 보관한 반이면 그 학년도. 수업이 열려 있는 반은 보관하지 못한다
      arc: leaf(`newData.isNumber() && newData.val() >= 2000 && newData.val() <= 2100 && newData.val() % 1 === 0 && ${PLAIN} && !${after(3)}.child('now').child($class).exists()`),
      $other: NOTHING_ELSE,
    },
  }
}

/**
 * 수업 설계(차시). 주인만 읽고 쓴다(학생·게스트는 못 읽는다: 대기 화면에 필요한 것은 meta/{방}/info로 간다).
 * 만들기: 등록된 교사가 owner를 자기로. 배정한 반(classes/{반})은 쓴 뒤에 그 반의 주인이 나여야 한다.
 * 키가 반 ID가 아니라 차시 ID라서 반처럼 "찌꺼기 없음"을 볼 까닭이 없다
 */
function lessons() {
  return {
    $lesson: {
      '.read': `${SIGNED_IN} && data.child('owner').val() === auth.uid`,
      '.write': `${SIGNED_IN} && ((!data.exists() && ${TEACHER}) || data.child('owner').val() === auth.uid)`,
      '.validate': `$lesson.matches(${LESSON_KEY}) && newData.hasChildren(['owner', 'no', 'title', 'created']) && ${PLAIN}`,
      owner: leaf(`newData.isString() && newData.val() === auth.uid && ${PLAIN}`),
      s: leaf(`newData.isString() && newData.val().matches(${SUBJECT_KEY}) && ${PLAIN}`),
      no: leaf(`newData.isNumber() && newData.val() >= 1 && newData.val() <= 999 && newData.val() % 1 === 0 && ${PLAIN}`),
      u: leaf(text(0, 300)),
      title: leaf(text(1, 100)),
      topic: leaf(text(0, 200)),
      notice: leaf(text(0, 1000)),
      // 처음 만들 때는 서버 시각, 고칠 때는 그대로 (data는 그 칸의 쓰기 전 값이다. 처음에는 null이라 now와만 맞는다)
      created: leaf(`newData.isNumber() && (newData.val() === now || newData.val() === data.val()) && ${PLAIN}`),
      mats: {
        $mat: leaf(`$mat.matches(${MAT_KEY}) && ${text(0, 2000)}`),
      },
      classes: {
        $class: {
          '.validate': `$class.matches(${CLASS_KEY}) && newData.hasChildren(['at']) && ${PLAIN} && ${after(4)}.child('classes').child($class).child('owner').val() === auth.uid`,
          at: leaf(`newData.isNumber() && ${PLAIN}`),
          room: leaf(`newData.isString() && newData.val().matches(${ROOM_KEY}) && ${PLAIN}`),
          done: leaf(`newData.val() === true && ${PLAIN}`),
          $other: NOTHING_ELSE,
        },
      },
      $other: NOTHING_ELSE,
    },
  }
}

/** 입장 코드(QR에 들어간다). 반은 "쓴 뒤에 그 반의 주인이 나"일 때만 넣는다 */
function join() {
  return {
    $code: {
      '.read': SIGNED_IN,
      '.write': `${SIGNED_IN} && ((!data.exists() && ${TEACHER}) || data.child('owner').val() === auth.uid)`,
      '.validate': `$code.matches(${JOIN_KEY}) && newData.hasChildren(['owner']) && ${PLAIN}`,
      owner: leaf(`newData.isString() && newData.val() === auth.uid && ${PLAIN}`),
      classes: {
        $class: leaf(`newData.val() === true && ${PLAIN} && ${after(4)}.child('classes').child($class).child('owner').val() === auth.uid`),
      },
      $other: NOTHING_ELSE,
    },
  }
}

/**
 * 명단. 핀을 정한 그 반의 학생은 반 전체를 읽는다(20.3 복습의 "누구의 필기" 목록). 핀을 정하기 전(d: true)에는 자기 이름만.
 * 명단과 핀은 늘 같이 쓴다(핀 없는 학생은 핀 없이 들어올 수 있게 되므로)
 */
function rosters() {
  return {
    $class: {
      '.read': `${SIGNED_IN} && ${any(classOwner(), studentOf('$class'))}`,
      '.write': CLASS_WIPE,
      $sid: {
        '.read': `${SIGNED_IN} && ${holds('$class', '$sid')}`,
        '.write': `${SIGNED_IN} && ${classOwner()}`,
        '.validate': `$sid.matches(${SID_KEY}) && ${text(1, 40)} && ${after(3)}.child('pins').child($class).child($sid).isString()`,
      },
    },
  }
}

/** 핀. 아무도 읽지 못한다(교사도). 교사는 0000으로만, 학생은 지금 값이 0000일 때만 한 번 정한다 */
function pins() {
  const byOwner = `(${classOwner()} && (!newData.exists() || newData.val() === '0000'))`
  const byStudent = `(${holds('$class', '$sid')} && data.val() === '0000' && newData.isString() && newData.val() !== '0000')`
  return {
    $class: {
      '.write': CLASS_WIPE,
      $sid: {
        '.write': `${SIGNED_IN} && ${any(byOwner, byStudent)}`,
        '.validate': `$sid.matches(${SID_KEY}) && newData.isString() && newData.val().matches(${PIN}) && ${PLAIN} && ${after(3)}.child('rosters').child($class).child($sid).exists()`,
      },
    },
  }
}

/** 틀린 횟수. 누구나 읽는다(숫자 하나). 늘리기 = 17.2의 1번, 지우기 = 2번 또는 반 주인 */
function tries() {
  const myGuess = `${after(3)}.child('guess').child($class).child($sid).child(auth.uid)`
  const mySpent = `${after(3)}.child('spent').child($class).child(auth.uid)`
  const attempt = all(
    'newData.isNumber()', // 아래 크기 비교의 앞에 둔다
    'newData.val() <= 10', // 10번이 차면 잠긴다
    plusOne('data', 'newData'),
    IN_USE,
    "root.child('rosters').child($class).child($sid).exists()",
    "root.child('pins').child($class).child($sid).isString()",
    `${myGuess}.child('at').val() === now`, // 내 답과 함께
    // 내 기기 한도와 함께. 한도 칸은 "누구에 대한 시도인가(s)"를 적으므로, 한 번의 쓰기로 여러 학생의 횟수를 한꺼번에 올릴 수 없다
    `${mySpent}.child('s').val() === $sid`,
    plusOne("root.child('spent').child($class).child(auth.uid).child('n')", `${mySpent}.child('n')`),
  )
  return {
    $class: {
      '.read': `${SIGNED_IN} && ${classOwner()}`,
      '.write': CLASS_WIPE,
      $sid: {
        '.read': SIGNED_IN,
        '.write': `${SIGNED_IN} && ((!newData.exists() && ${any(classOwner(), claimedNow(3))}) || (${attempt}))`,
        '.validate': `$sid.matches(${SID_KEY}) && newData.isNumber() && ${PLAIN}`,
      },
    },
  }
}

/** 적어 낸 답. 아무도 읽지 못한다. 틀린 횟수가 1 느는 쓰기와 함께일 때만 쓸 수 있다(시도 없이 답만 바꿀 수 없다) */
function guess() {
  const counted = plusOne("root.child('tries').child($class).child($sid)", `${after(4)}.child('tries').child($class).child($sid)`)
  return {
    $class: {
      '.write': CLASS_WIPE,
      $sid: {
        '.write': CLASS_WIPE,
        '.validate': `$sid.matches(${SID_KEY})`,
        $uid: {
          '.write': `${SIGNED_IN} && auth.uid === $uid && (!newData.exists() || ${counted})`,
          '.validate': `newData.hasChildren(['p', 'at']) && ${PLAIN}`,
          p: leaf(`newData.isString() && newData.val().matches(${PIN}) && ${PLAIN}`),
          at: leaf(`newData.val() === now && ${PLAIN}`),
          $other: NOTHING_ELSE,
        },
      },
    },
  }
}

/**
 * 이 기기가 다음 수업을 열 때까지 쓴 시도 수 { n, s }. n은 1씩만 늘고 20을 넘지 못한다. s는 이번 시도가 누구에 대한 것인가(학생 키).
 * 혼자서는 쓸 수 없다: 같은 쓰기가 그 학생(s)의 틀린 횟수를 1 올릴 때만 된다.
 * (20.2: 집에서도 들어오므로 "수업이 열려 있을 때만"은 뺐다. 한도는 수업을 열 때 지워진다)
 * (이 조건이 없으면 아무나 아무 이름으로 이 자리를 채워 무료 저장 공간을 바닥낼 수 있다.)
 * 본인은 표를 얻는 같은 쓰기에서만 지운다(맞게 들어온 기기의 한도를 되돌린다: 집에서 매일 들어오는 학생이 20번에 막히지 않게). 그 밖에는 교사가 푼다
 */
function spent() {
  const student = "newData.child('s').val()"
  const counted = plusOne(`root.child('tries').child($class).child(${student})`, `${after(3)}.child('tries').child($class).child(${student})`)
  const write = all(
    SIGNED_IN,
    'auth.uid === $uid',
    `$class.matches(${CLASS_KEY})`,
    "newData.child('n').isNumber()", // 아래 크기 비교의 앞에 둔다
    "newData.child('n').val() <= 20",
    plusOne("data.child('n')", "newData.child('n')"),
    `newData.child('s').isString() && ${student}.matches(${SID_KEY})`, // 아래에서 경로로 쓰기 전에 모양을 본다
    counted,
  )
  // 같은 쓰기에서 내 표가 지금 만들어진다(표의 규칙이 핀을 확인한다)
  const claimed = `${after(3)}.child('members').child($class).child(auth.uid).child('at').val() === now`
  return {
    $class: {
      '.write': CLASS_WIPE,
      $uid: {
        '.read': `${SIGNED_IN} && auth.uid === $uid`,
        '.write': `(${SIGNED_IN} && auth.uid === $uid && !newData.exists() && ${claimed}) || (${write})`,
        '.validate': `newData.hasChildren(['n', 's']) && ${PLAIN}`,
        n: leaf(`newData.isNumber() && ${PLAIN}`),
        s: leaf(`newData.isString() && newData.val().matches(${SID_KEY}) && ${PLAIN}`),
        $other: NOTHING_ELSE,
      },
    },
  }
}

/** 표 = "이 브라우저는 이 학생이다" (17.2의 2번). 내가 방금 적은 답이 핀과 같을 때만 얻는다 */
function members() {
  const sid = "newData.child('sid').val()"
  const pin = `root.child('pins').child($class).child(${sid})`
  const myGuess = `root.child('guess').child($class).child(${sid}).child(auth.uid)`
  const claim = all(
    'auth.uid === $uid',
    IN_USE,
    `newData.child('sid').isString() && ${sid}.matches(${SID_KEY})`, // 아래에서 경로로 쓰기 전에 모양을 본다
    `root.child('rosters').child($class).child(${sid}).exists()`,
    `${pin}.isString()`, // 핀이 없는 학생(없는 것끼리는 같다)으로 들어오지 못하게
    `${myGuess}.child('at').isNumber() && ${myGuess}.child('at').val() > now - 60000`, // 남이 남긴 답이 아니라 내가 1분 안에 적은 답
    `${myGuess}.child('p').val() === ${pin}.val()`,
    "newData.child('at').val() === now",
    `newData.child('d').val() === (${pin}.val() === '0000')`, // 0000으로 들어왔으면 핀을 바꿔야 하는 표
    // 0000(핀을 아직 정하지 않은 학생)으로는 수업이 열려 있을 때만 들어온다(20.2). 밤에 남이 0000으로 들어와 이름을 보고 핀을 정해 버리지 못하게.
    // 핀을 정한 학생(d: false)은 언제든 들어온다
    "(newData.child('d').val() === false || root.child('now').child($class).exists())",
  )
  return {
    $class: {
      '.read': `${SIGNED_IN} && ${classOwner()}`,
      '.write': CLASS_WIPE,
      $uid: {
        '.read': `${SIGNED_IN} && auth.uid === $uid`,
        '.write': `${SIGNED_IN} && ((!newData.exists() && (auth.uid === $uid || ${classOwner()})) || (${claim}))`,
        '.validate': `newData.hasChildren(['sid', 'at', 'd']) && ${PLAIN}`,
        sid: leaf(`newData.isString() && newData.val().matches(${SID_KEY}) && ${PLAIN}`),
        at: leaf(`newData.isNumber() && ${PLAIN}`),
        d: leaf(`newData.isBoolean() && ${PLAIN}`),
        $other: NOTHING_ELSE,
      },
    },
  }
}

/** 자리 = "이 학생으로 지금 들어와 있는 브라우저". 표를 얻는 쓰기와 함께일 때만 가져간다 */
function holder() {
  return {
    $class: {
      '.read': `${SIGNED_IN} && ${classOwner()}`,
      '.write': CLASS_WIPE,
      $sid: {
        // 밀려난 기기가 까닭을 알 수 있게, 표의 sid가 그것이면(살아 있지 않아도) 읽는다
        '.read': `${SIGNED_IN} && ${ticket('$class')}.child('sid').val() === $sid`,
        '.write': `${SIGNED_IN} && ((!newData.exists() && (${classOwner()} || data.val() === auth.uid)) || (newData.val() === auth.uid && ${claimedNow(3)}))`,
        '.validate': `$sid.matches(${SID_KEY}) && newData.isString() && ${PLAIN}`,
      },
    },
  }
}

/** 열려 있는 수업. 없을 때만 만들 수 있고 고칠 수 없다(동시에 두 번 열면 하나만 된다) */
function now() {
  const room = `${after(3)}.child('rooms').child(newData.val())`
  return {
    $class: {
      '.read': SIGNED_IN,
      '.write': `${SIGNED_IN} && ${classOwner()} && ((!data.exists() && ${IN_USE}) || !newData.exists())`,
      '.validate': `newData.hasChildren(['room', 'at']) && ${PLAIN}`,
      room: leaf(`newData.isString() && newData.val().matches(${ROOM_KEY}) && ${PLAIN} && ${room}.child('owner').val() === auth.uid && ${room}.child('class').val() === $class`),
      at: leaf(`newData.val() === now && ${PLAIN}`),
      $other: NOTHING_ELSE,
    },
  }
}

/** 방 = 수업 한 번. 만들기: 등록된 교사가 자기 반으로, 그 코드의 찌꺼기가 없을 때. 지우기: 주인. 고치기는 없다 */
function rooms() {
  const leftovers = clean(['ink', 'meta', 'live', 'wet', 'presence', 'guests', 'guestkey', 'group', 'gink', 'gcur'], '$room')
  // 지운 뒤에 "열린 수업"이 이 방을 가리키고 있으면 안 된다(그 반은 끝낼 수도 새로 열 수도 없게 된다).
  // 지우는 쪽은 now를 같은 쓰기에서 함께 지운다. 그 사이 다른 기기가 이 방을 다시 열었으면 거절되고, 다시 읽어서 한다
  const notOpen = `(!data.child('class').isString() || ${after(2)}.child('now').child(data.child('class').val()).child('room').val() !== $room)`
  return {
    $room: {
      '.read': SIGNED_IN,
      '.write': `${SIGNED_IN} && ((!data.exists() && newData.exists() && ${TEACHER} && ${leftovers}) || (data.exists() && !newData.exists() && data.child('owner').val() === auth.uid && ${notOpen}))`,
      '.validate': `$room.matches(${ROOM_KEY}) && newData.hasChildren(['owner', 'created', 'class']) && ${PLAIN}`,
      owner: leaf(`newData.isString() && newData.val() === auth.uid && ${PLAIN}`),
      created: leaf(`newData.isNumber() && newData.val() === now && ${PLAIN}`),
      class: leaf(`newData.isString() && newData.val().matches(${CLASS_KEY}) && ${PLAIN} && ${after(3)}.child('classes').child(newData.val()).child('owner').val() === auth.uid`),
      // 18.2: 이 방이 어느 차시의 수업인가(빈 수업은 없다). 방은 고칠 수 없으므로 만들 때만 들어간다
      lesson: leaf(`newData.isString() && newData.val().matches(${LESSON_KEY}) && ${PLAIN} && ${after(3)}.child('lessons').child(newData.val()).child('owner').val() === auth.uid`),
      $other: NOTHING_ELSE,
    },
  }
}

/**
 * 지난 수업 목록(20.3). 학생은 lessons·mine을 읽지 못하므로 반마다 한 줄씩 둔다: JSON 글자열 2000자 이하.
 * 쓰기: 반 주인이고 방 주인이고 방의 반이 이 반. 지우기: 반 주인, 또는 방 주인(방의 반이 이 반: 방 지우기와 같은 쓰기에서).
 * 부모는 반 주인의 통째로 지우기만. 읽기: 반 주인, 그 반의 학생
 */
function past() {
  const roomOfClass = `${roomOwner()} && ${ROOM_CLASS}.isString() && ${ROOM_CLASS}.val() === $class`
  return {
    $class: {
      '.read': `${SIGNED_IN} && ${any(classOwner(), studentOf('$class'))}`,
      '.write': CLASS_WIPE,
      $room: {
        '.write': `${SIGNED_IN} && ((!newData.exists() && (${classOwner()} || (${roomOfClass}))) || (${classOwner()} && ${roomOfClass}))`,
        '.validate': `$class.matches(${CLASS_KEY}) && $room.matches(${ROOM_KEY}) && ${text(1, 2000)}`,
      },
    },
  }
}

/**
 * 게스트 열쇠(없으면 게스트 입장 꺼짐). 방 주인만 읽고 쓴다. 게스트는 주소로 받은 열쇠를 적어 내고 규칙이 견준다.
 * 보관한 반(24.2)의 수업에서는 열쇠를 만들지 못한다(지우기는 된다): 보관하면 게스트를 포함해 학생 쪽이 모두 닫힌다
 */
function guestkey() {
  const archived = `(${ROOM_CLASS}.isString() && root.child('classes').child(${ROOM_CLASS}.val()).child('arc').exists())`
  return {
    $room: {
      '.read': `${SIGNED_IN} && ${roomOwner()}`,
      '.write': `${SIGNED_IN} && ${roomOwner()} && (!newData.exists() || !${archived})`,
      '.validate': text(8, 40),
    },
  }
}

/** 게스트. 본인이 지금의 열쇠와 같은 열쇠를 적어 낼 때만 들어온다. 지우기: 본인, 방 주인(내보내기) */
function guests() {
  const key = "root.child('guestkey').child($room)"
  return {
    $room: {
      '.read': `${SIGNED_IN} && ${roomOwner()}`,
      '.write': ROOM_WIPE,
      $uid: {
        '.read': `${SIGNED_IN} && auth.uid === $uid`,
        '.write': `${SIGNED_IN} && ((!newData.exists() && (auth.uid === $uid || ${roomOwner()})) || (auth.uid === $uid && ${key}.isString() && newData.child('k').val() === ${key}.val()))`,
        '.validate': `newData.hasChildren(['name', 'k']) && ${PLAIN}`,
        name: leaf(text(1, 20)),
        k: leaf(text(1, 40)),
        $other: NOTHING_ELSE,
      },
    },
  }
}

/** 접속 현황. 지우기는 본인이면 조건 없이(표가 없어진 뒤에도 끊길 때 서버가 지울 수 있게), 그리고 방 주인. 읽기는 방 주인과 본인(자기 기록만) */
function presence() {
  return {
    $room: {
      '.read': `${SIGNED_IN} && ${roomOwner()}`,
      '.write': ROOM_WIPE,
      $who: {
        $uid: {
          '.read': `${SIGNED_IN} && auth.uid === $uid`,
          '.write': `${SIGNED_IN} && ((!newData.exists() && (auth.uid === $uid || ${roomOwner()})) || (auth.uid === $uid && ${any(WHO_STUDENT, WHO_GUEST)}))`,
          '.validate': `newData.hasChildren(['at', 'away']) && ${PLAIN}`,
          at: leaf(`newData.val() === now && ${PLAIN}`),
          away: leaf(`newData.isBoolean() && ${PLAIN}`),
          // 21.3: 학생이 보고 있는 자료·쪽 "m2-p003". 없어도 된다(옛 화면). 정규식에 빗금을 쓰지 않으려고 줄표로 잇는다
          v: leaf(`newData.isString() && newData.val().matches(/^m[0-9]{1,4}-p[0-9]{3}$/) && ${PLAIN}`),
          $other: NOTHING_ELSE,
        },
      },
    },
  }
}

/** 자료 목록 */
function meta() {
  return {
    $room: {
      '.write': ROOM_WIPE,
      mats: {
        '.read': IN_ROOM,
        $mat: {
          '.write': `${SIGNED_IN} && ${roomOwner()}`,
          '.validate': `$mat.matches(${MAT_KEY}) && ${text(0, 2000)}`,
        },
      },
      // 18.2: 대기 화면에 보이는 것(수업명·차시·학습주제·공지·시작 시각)을 JSON 글자열 하나로
      info: {
        '.read': IN_ROOM,
        '.write': `${SIGNED_IN} && ${roomOwner()}`,
        '.validate': text(0, 2000),
      },
    },
  }
}

/** 수업의 작은 값들: 교사가 보는 곳, 함께보기, 필기 허용, 학생 쓰기 마감, 진행하는 교사 화면의 번호(host) */
function live() {
  return {
    $room: {
      '.read': IN_ROOM,
      '.write': `${SIGNED_IN} && ${roomOwner()}`,
      '.validate': `newData.hasChildren() && ${PLAIN}`,
      at: leaf(text(0, 80)),
      follow: leaf(`newData.isBoolean() && ${PLAIN}`),
      allowInk: leaf(`newData.isBoolean() && ${PLAIN}`),
      until: leaf(`newData.isNumber() && newData.val() <= now + 86400000 && ${PLAIN}`),
      host: leaf(text(1, 20)),
      started: leaf(`newData.isBoolean() && ${PLAIN}`), // 18.2: false면 대기 화면. 없으면 시작한 것으로 본다
      group: leaf(`newData.isString() && newData.val().matches(${MAT_KEY}) && ${PLAIN}`), // 22.3: 모둠 활동(진행 중·공유 중)인 자료의 키
      // 23.2 수업 도구: 타이머, 초시계, 집중벨(켠 시각), 함께 보는 뽑기·섞기, 섞기에서 열린 카드
      timer: leaf(text(1, 60)),
      watch: leaf(text(1, 60)),
      bell: leaf(`newData.isNumber() && newData.val() <= now && ${PLAIN}`),
      pick: leaf(text(1, 4000)),
      open: leaf(text(1, 60)),
      $other: NOTHING_ELSE,
    },
  }
}

/** 교사가 쓰는 중인 선의 조각 */
function wet() {
  return {
    $room: {
      '.read': IN_ROOM,
      '.write': `${SIGNED_IN} && ${roomOwner()}`,
      '.validate': `newData.hasChildren() && ${PLAIN}`,
      t: {
        '.validate': `newData.hasChildren() && ${PLAIN}`,
        $chunk: leaf(`$chunk.matches(/^c[0-9]{3}$/) && ${text(0, 4200)}`),
      },
      $other: NOTHING_ELSE,
    },
  }
}

/** 필기. t = 교사 층, s = 학생·게스트 층({who}), f = 첨삭 층({who}, 21.4), pr = 페이지 회전 */
function ink() {
  const ownerWrites = `${SIGNED_IN} && ${roomOwner()}`
  const live = "root.child('live').child($room)"
  // 내 층에 쓰기: 아는 자료에, 필기 허용이고, 마감(until: 숫자인지 먼저 본다) 전일 때.
  // 학생은 여기에 더해 지금 열린 수업이 이 방일 때만(끝난 수업에는 못 쓴다)
  const layerWrite = all(
    SIGNED_IN,
    "root.child('meta').child($room).child('mats').child($mat).exists()",
    `${live}.child('allowInk').val() === true`,
    `${live}.child('until').isNumber() && ${live}.child('until').val() > now`,
    any(`(${WHO_STUDENT} && root.child('now').child(${ROOM_CLASS}.val()).child('room').val() === $room)`, WHO_GUEST),
    // 첨삭 층(f)에 있는 ID로는 쓰지 못한다: 화면은 같은 ID 중 먼저 온 것만 보여 주므로(학생 층이 먼저 온다), 첨삭을 가릴 수 있다. 지우기는 그대로
    "(!newData.exists() || !root.child('ink').child($room).child('f').child($mat).child($page).child($who).child($id).exists())",
  )
  // 복습(20.3): 그 반의 학생은 반 친구(학생 키)의 층을 본다. 이 방이 지금 열린 수업이 아닐 때만. 게스트 층은 보지 않는다.
  // (ROOM_STUDENT가 방의 반이 글자열인지 먼저 보므로 .child()가 안전하다. now가 없으면 null !== 방 → 참)
  // 자기 층(WHO_STUDENT)과 복습의 반 친구는 둘 다 "방의 반의 학생"이 앞에 붙는다. 규칙 파일이 커지지 않게 그 조건을 한 번만 쓴다:
  // (학생 && 내 층) || 게스트 || (학생 && 복습) 과 같은 뜻이다 (ROOM_STUDENT는 실패하지 않고 거짓이 된다)
  const ownOrClassmate = `(${ROOM_STUDENT} && (${ticket(`${ROOM_CLASS}.val()`)}.child('sid').val() === $who || (root.child('now').child(${ROOM_CLASS}.val()).child('room').val() !== $room && $who.matches(${SID_KEY}))))`
  return {
    $room: {
      '.write': ROOM_WIPE,
      t: {
        '.read': IN_ROOM,
        $mat: {
          '.validate': `$mat.matches(${MAT_KEY})`,
          $page: {
            '.validate': `$page.matches(${PAGE_KEY})`,
            $id: { '.write': ownerWrites, '.validate': INK_VALUE },
          },
        },
      },
      s: {
        $mat: {
          '.validate': `$mat.matches(${MAT_KEY})`,
          $page: {
            '.read': `${SIGNED_IN} && ${roomOwner()}`, // 2단계 모니터링 (쪽의 층 전체는 주인만)
            '.validate': `$page.matches(${PAGE_KEY})`,
            $who: {
              // 자기 층, 그리고 복습(20.3)의 반 친구
              '.read': `${SIGNED_IN} && ${any(ownOrClassmate, WHO_GUEST)}`,
              $id: { '.write': layerWrite, '.validate': `${INK_VALUE} && ${NOT_IMAGE}` },
            },
          },
        },
      },
      // 21.4 첨삭 층: 선생님(방 주인)이 그 학생({who})에게 써 준 것. 쓰기는 방 주인만(학생은 지울 수 없다).
      // 읽기는 s와 같다: 본인·주인, 그리고 복습 때 반 친구(학생 키 층만). 쪽 전체는 주인만(모니터링)
      f: {
        $mat: {
          '.validate': `$mat.matches(${MAT_KEY})`,
          $page: {
            '.read': `${SIGNED_IN} && ${roomOwner()}`,
            '.validate': `$page.matches(${PAGE_KEY})`,
            $who: {
              '.read': `${SIGNED_IN} && ${any(roomOwner(), ownOrClassmate, WHO_GUEST)}`,
              '.validate': `$who.matches(${SID_KEY}) || $who.matches(/^g[-0-9A-Za-z_]{1,128}$/)`,
              $id: { '.write': ownerWrites, '.validate': INK_VALUE },
            },
          },
        },
      },
      pr: {
        '.read': IN_ROOM,
        $mat: {
          '.validate': `$mat.matches(${MAT_KEY})`,
          $page: {
            '.validate': `$page.matches(${PAGE_KEY})`,
            rot: {
              '.write': ownerWrites,
              '.validate': `newData.isNumber() && (newData.val() === 0 || newData.val() === 90 || newData.val() === 180 || newData.val() === 270) && ${PLAIN}`,
            },
            $other: NOTHING_ELSE,
          },
        },
      },
    },
  }
}

// ── 모둠 수업 (22.3, 22.4) ─────────────────────────────────────────
// 모둠 판 = 작은 방. 필기는 쓴 사람마다 층 하나(gink/…/{쪽}/{사람}/{ID})라서, 규칙이 "남의 글은 못 지운다"를 지킨다.

/** 그 모둠 수업 (group/{방}/{자료}) */
const GRP = "root.child('group').child($room).child($act)"
/** 표의 학생 키. ROOM_STUDENT가 참일 때만 쓴다(그때는 글자열이라 .child()가 안전하다) */
const MY_SID = `${ticket(`${ROOM_CLASS}.val()`)}.child('sid').val()`
/**
 * 내가 그 모둠(g: 규칙 식)의 모둠원이다 — {사람} 자리가 없는 곳에서 쓴다.
 * 학생 가지는 ROOM_STUDENT가 먼저 표가 있는지 본다(표가 없으면 "실패"가 아니라 "거짓"이 되어 게스트 가지로 간다)
 */
const memberOf = (g) =>
  any(`(${ROOM_STUDENT} && ${GRP}.child('who').child(${MY_SID}).val() === ${g})`, `(${guestOf()} && ${GRP}.child('who').child('g' + auth.uid).val() === ${g})`)
/** {사람}($who) 자리가 나다 (학생 또는 게스트) */
const WHO_ME = any(WHO_STUDENT, WHO_GUEST)
/** 그 모둠($g)이 공유 중이다 */
const SHARING = `${GRP}.child('share').val() === $g`
/** {사람}($who)이 그 모둠($g)의 모둠원이다 (WHO_ME와 함께 써서 "내가 모둠원"이 된다) */
const WHO_IN_GROUP = `${GRP}.child('who').child($who).val() === $g`

/**
 * 모둠 판 읽기: 방 주인 / 모둠원 / 공유 중이면 방에 들어온 사람 / (필기만) 복습 — 그 반의 학생이고 이 방이 지금 열린 수업이 아닐 때.
 * 주인 가지를 맨 앞에 둔다(값이 없을 수 없다)
 */
function groupReads(withReview) {
  // 규칙 파일이 커지지 않게 학생·게스트 조건은 가지마다 한 번만 쓴다
  const student = [`${GRP}.child('who').child(${MY_SID}).val() === $g`, SHARING]
  if (withReview) student.push(`root.child('now').child(${ROOM_CLASS}.val()).child('room').val() !== $room`)
  const guest = `(${guestOf()} && (${GRP}.child('who').child('g' + auth.uid).val() === $g || ${SHARING}))`
  return `${SIGNED_IN} && ${any(roomOwner(), `(${ROOM_STUDENT} && ${any(...student)})`, guest)}`
}

/**
 * 모둠 수업 하나. 방에 들어온 사람이 읽고, 방 주인이 쓴다(칸마다 모양 검사, 모르는 칸 거절).
 * 그 밖의 쓰는 사람: authors(본인이 자기를 올린다), mats/{g}/m2(모둠원이 진행 중에 한 번만 화이트보드를 더한다)
 */
function group() {
  return {
    $room: {
      // 방 주인이 방의 모둠 수업 전체를 읽는다 (deleteRoom이 새 규칙인지 알아보는 데 쓴다)
      '.read': `${SIGNED_IN} && ${roomOwner()}`,
      '.write': ROOM_WIPE,
      $act: {
        '.read': IN_ROOM,
        '.write': `${SIGNED_IN} && ${roomOwner()}`,
        '.validate': `$act.matches(${MAT_KEY}) && newData.hasChildren(['cfg', 'state']) && ${PLAIN}`,
        cfg: leaf(text(1, 2000)),
        // 공유(share)가 남은 채로는 종료 말고 다른 상태가 되지 못한다 (이어하기는 같은 쓰기에서 share를 지운다)
        state: leaf(`newData.isString() && newData.val().matches(/^(ready|run|done)$/) && (newData.val() === 'done' || !newData.parent().child('share').exists()) && ${PLAIN}`),
        t0: leaf(`newData.isNumber() && ${PLAIN}`),
        who: {
          $who: leaf(`$who.matches(${PERSON_KEY}) && newData.isString() && newData.val().matches(${GROUP_KEY}) && ${PLAIN}`),
        },
        nick: {
          $who: leaf(`$who.matches(${GUEST_KEY}) && ${text(1, 20)}`),
        },
        mats: {
          $g: {
            '.validate': `$g.matches(${GROUP_KEY})`,
            $mat: {
              // 모둠원: 진행 중에, 아직 없을 때만, 정해진 화이트보드 줄 하나만 (모둠 판의 [+ 화이트보드]. 다른 줄로 버튼을 막지 못하게)
              '.write': `${SIGNED_IN} && $mat === 'm2' && !data.exists() && ${GRP}.child('state').val() === 'run' && ${memberOf('$g')} && newData.val() === '${EXTRA_BOARD}'`,
              '.validate': `$mat.matches(${MAT_KEY}) && ${text(0, 2000)}`,
            },
          },
        },
        live: {
          $g: {
            '.validate': `$g.matches(${GROUP_KEY}) && newData.hasChildren() && ${PLAIN}`,
            at: leaf(text(0, 80)),
            follow: leaf(`newData.isBoolean() && ${PLAIN}`),
            allowInk: leaf(`newData.isBoolean() && ${PLAIN}`),
            until: leaf(`newData.isNumber() && newData.val() <= now + 86400000 && ${PLAIN}`),
            $other: NOTHING_ELSE,
          },
        },
        authors: {
          $g: {
            '.validate': `$g.matches(${GROUP_KEY})`,
            $who: {
              // 본인이 자기를 올린다: 모둠원이거나 그 모둠이 공유 중일 때. 지우기는 주인만
              '.write': `${SIGNED_IN} && newData.exists() && ${WHO_ME} && (${WHO_IN_GROUP} || ${SHARING})`,
              '.validate': `$who.matches(${AUTHOR_KEY}) && newData.val() === true && ${PLAIN}`,
            },
          },
        },
        // 공유는 종료 상태에서만 (같은 쓰기에서 종료로 바꾸는 것도 된다: newData는 쓴 뒤의 값)
        share: leaf(`newData.isString() && newData.val().matches(${GROUP_KEY}) && newData.parent().child('state').val() === 'done' && ${PLAIN}`),
        shareInk: leaf(`newData.isBoolean() && ${PLAIN}`),
        $other: NOTHING_ELSE,
      },
    },
  }
}

/**
 * 모둠 판의 필기 gink/{방}/{자료}/{모둠}/{판 자료}/{쪽}/{사람}/{ID}. 쓰기: 방 주인(누구의 층이든: 선생님은 학생 글씨를 지운다),
 * 또는 {사람}이 나이고 쓸 수 있을 때 — (진행 중이고 모둠원이고 쓰기 멈춤이 아님) 또는 (공유 중이고 학생 드로잉 허용).
 * 학생은 여기에 더해 지금 열린 수업이 이 방일 때만(끝난 수업에는 못 쓴다). 학생·게스트 모두 그 모둠의 until 전이고, 그 판 자료(mats/{g}/{자료})가 있을 때만
 */
function gink() {
  const writable = any(
    `(${GRP}.child('state').val() === 'run' && ${WHO_IN_GROUP} && ${GRP}.child('live').child($g).child('allowInk').val() !== false)`,
    `(${SHARING} && ${GRP}.child('shareInk').val() === true)`,
  )
  const live = `${GRP}.child('live').child($g)`
  const person = all(
    any(`(${WHO_STUDENT} && root.child('now').child(${ROOM_CLASS}.val()).child('room').val() === $room)`, WHO_GUEST),
    writable,
    // 학생 쓰기 마감(until: 숫자인지 먼저 본다)과, 그 모둠 판에 있는 자료에만
    `${live}.child('until').isNumber() && ${live}.child('until').val() > now`,
    `${GRP}.child('mats').child($g).child($mat).exists()`,
  )
  return {
    $room: {
      '.write': ROOM_WIPE,
      $act: {
        '.validate': `$act.matches(${MAT_KEY})`,
        $g: {
          '.read': groupReads(true),
          '.validate': `$g.matches(${GROUP_KEY})`,
          $mat: {
            '.validate': `$mat.matches(${MAT_KEY})`,
            $page: {
              '.validate': `$page.matches(${PAGE_KEY})`,
              $who: {
                '.validate': `$who.matches(${AUTHOR_KEY})`,
                $id: { '.write': `${SIGNED_IN} && ${any(roomOwner(), `(${person})`)}`, '.validate': `${INK_VALUE} && (${roomOwner()} || ${NOT_IMAGE})` },
              },
            },
          },
        },
      },
    },
  }
}

/**
 * 모둠 판의 커서 "m1-p003 x,y". 읽기는 모둠 판과 같다(복습은 빼고). 쓰기: 방 주인, 또는 본인이 모둠원이거나 공유 중일 때.
 * 지우기: 주인, 또는 본인 — 표가 살아 있지 않아도 된다(끊길 때 서버가 지우는 커서가 남지 않게): 게스트는 $who가 'g' + 내 uid,
 * 학생은 내 표(members/{반}/{내 uid})의 sid가 $who
 */
function gcur() {
  const ownDelete = `(!newData.exists() && ($who === 'g' + auth.uid || (${ROOM_CLASS}.isString() && ${MY_SID} === $who)))`
  return {
    $room: {
      '.write': ROOM_WIPE,
      $act: {
        '.validate': `$act.matches(${MAT_KEY})`,
        $g: {
          '.read': groupReads(false),
          '.validate': `$g.matches(${GROUP_KEY})`,
          $who: {
            '.write': `${SIGNED_IN} && ${any(roomOwner(), ownDelete, `(${WHO_ME} && (${WHO_IN_GROUP} || ${SHARING}))`)}`,
            '.validate': `$who.matches(${AUTHOR_KEY}) && ${text(1, 60)}`,
          },
        },
      },
    },
  }
}

/** 저장한 모둠 구성 teams/{반}/{구성}. 반 주인만 읽고 쓴다. 부모(반)에는 통째로 지우기만 둔다 */
function teams() {
  return {
    $class: {
      '.read': `${SIGNED_IN} && ${classOwner()}`,
      '.write': CLASS_WIPE,
      $team: {
        '.write': `${SIGNED_IN} && ${classOwner()}`,
        '.validate': `$class.matches(${CLASS_KEY}) && $team.matches(${TEAM_KEY}) && newData.hasChildren(['name', 'n', 'at']) && ${PLAIN}`,
        name: leaf(text(1, 30)),
        n: leaf(`newData.isNumber() && newData.val() >= 1 && newData.val() <= 40 && newData.val() % 1 === 0 && ${PLAIN}`),
        who: {
          '.validate': `newData.hasChildren() && ${PLAIN}`,
          $sid: leaf(`$sid.matches(${SID_KEY}) && newData.isString() && newData.val().matches(${GROUP_KEY}) && ${PLAIN}`),
        },
        at: leaf(`newData.isNumber() && ${PLAIN}`),
        $other: NOTHING_ELSE,
      },
    },
  }
}

/**
 * 보안 규칙 전체를 조립한다.
 * @returns {{ rules: object }} database.rules.json에 그대로 적는 객체
 */
export function buildRules() {
  return {
    rules: {
      '.read': false,
      '.write': false,
      diagnostics: diagnostics(),
      teachers: { $uid: { '.read': `${SIGNED_IN} && auth.uid === $uid` } }, // 쓰기는 콘솔에서만
      mine: mine(),
      classes: classes(),
      join: join(),
      lessons: lessons(),
      rosters: rosters(),
      pins: pins(),
      tries: tries(),
      guess: guess(),
      spent: spent(),
      members: members(),
      holder: holder(),
      now: now(),
      rooms: rooms(),
      past: past(),
      guestkey: guestkey(),
      guests: guests(),
      presence: presence(),
      meta: meta(),
      live: live(),
      wet: wet(),
      ink: ink(),
      group: group(),
      gink: gink(),
      gcur: gcur(),
      teams: teams(),
    },
  }
}

// 바로 실행하면(node rules/build.mjs) 저장소의 database.rules.json을 새로 쓴다.
// 들여쓰기 없이 한 줄로 쓴다: 콘솔에 붙여 넣는 데는 모양이 상관없고, 파일이 작아진다 (읽을 때는 이 파일을 본다)
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const file = fileURLToPath(new URL('../database.rules.json', import.meta.url))
  const json = `${JSON.stringify(buildRules())}\n`
  writeFileSync(file, json)
  console.log(`database.rules.json을 새로 썼어요 (${(json.length / 1024).toFixed(1)} KB)`)
}
