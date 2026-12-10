// 이 기기를 알아보기 위한 도우미.
// 주의: http 주소(같은 와이파이 테스트)는 '보안 연결'이 아니어서 크롬이 몇 가지 기능을 막는다.
//   crypto.randomUUID, navigator.clipboard, navigator.userAgentData,
//   PointerEvent.getCoalescedEvents(펜이 화면 갱신 사이에 찍은 중간 점), pointerrawupdate
// 그래서 어디서나 되는 crypto.getRandomValues 를 쓰고, 나머지는 없을 때를 대비한다.
// 펜 필기감처럼 이 기능들이 중요한 시험은 https 주소(배포한 주소)에서 한다.

const ID_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ' // 헷갈리는 0·1·I·O를 뺀 32글자

/** 무작위 짧은 문자열 (예: 'K3F9') */
export function randomId(length = 6) {
  const bytes = new Uint8Array(length)
  crypto.getRandomValues(bytes)
  return Array.from(bytes, (b) => ID_ALPHABET[b % ID_ALPHABET.length]).join('')
}

const BROWSERS = [
  [/SamsungBrowser\/(\d+)/, '삼성 인터넷'],
  [/Whale\/(\d+)/, '웨일'],
  [/Edg(?:A|iOS)?\/(\d+)/, '엣지'],
  [/(?:OPR|Opera)\/(\d+)/, '오페라'],
  [/(?:Chrome|CriOS)\/(\d+)/, '크롬'],
  [/(?:Firefox|FxiOS)\/(\d+)/, '파이어폭스'],
  [/Version\/(\d+)[\d.]* (?:Mobile\/\S+ )?Safari/, '사파리'],
]

/**
 * 브라우저가 알려 주는 정보(UA)로 기기 종류와 브라우저를 대략 알아낸다.
 * 화면용 참고 정보일 뿐이다. 태블릿·PC에 따라 화면을 바꿀 때는 UA 대신
 * navigator.maxTouchPoints 나 matchMedia('(any-pointer: coarse)') 를 쓴다.
 */
export function describeDevice(ua = navigator.userAgent) {
  const touchMac = /Macintosh/.test(ua) && navigator.maxTouchPoints > 1 // 요즘 아이패드는 맥처럼 보인다
  // 크롬은 큰 안드로이드 태블릿(10인치 이상·메모리 8GB 이상, 예: 갤럭시탭 S8·S9)에서
  // 기본으로 '데스크톱 사이트'를 요청해서 UA가 'X11; Linux x86_64'(리눅스 PC)처럼 보인다.
  const desktopModeTablet = /Linux/.test(ua) && !/Android|CrOS/.test(ua) && navigator.maxTouchPoints > 1

  let kind = '기기'
  if (/Android/.test(ua)) kind = /Mobile/.test(ua) ? '안드로이드 폰' : '안드로이드 태블릿'
  else if (/iPad/.test(ua) || touchMac) kind = '아이패드'
  else if (/iPhone/.test(ua)) kind = '아이폰'
  else if (/CrOS/.test(ua)) kind = '크롬북'
  else if (/Windows/.test(ua)) kind = '윈도우 PC'
  else if (/Macintosh/.test(ua)) kind = '맥'
  else if (desktopModeTablet) kind = '안드로이드 태블릿 (데스크톱 모드)'
  else if (/Linux/.test(ua)) kind = '리눅스 PC'

  let browser = '알 수 없는 브라우저'
  // QR을 카카오톡·네이버 앱으로 찍으면 그 앱 안의 브라우저로 열린다 (크롬과 동작이 조금 다를 수 있음)
  const inApp = /KAKAOTALK/i.test(ua)
    ? '카카오톡'
    : /NAVER\(inapp/i.test(ua)
      ? '네이버'
      : /; wv\)/.test(ua)
        ? '앱'
        : null
  if (inApp) {
    browser = `${inApp} 앱 안 브라우저`
  } else {
    for (const [pattern, name] of BROWSERS) {
      const match = ua.match(pattern)
      if (match) {
        browser = `${name} ${match[1]}`
        break
      }
    }
  }
  return { kind, browser }
}

/**
 * 기기 모델명과 운영체제 버전 (예: SM-T860, Android 12).
 * 크롬 계열만 알려 주고, 그것도 https 주소에서만 된다. 사파리·파이어폭스는 아예 알려 주지 않는다.
 * 알 수 없으면 null.
 */
export async function getModelInfo() {
  const uaData = navigator.userAgentData
  if (!uaData?.getHighEntropyValues) return null
  try {
    const values = await uaData.getHighEntropyValues(['model', 'platformVersion'])
    return {
      model: values.model || '',
      platform: uaData.platform || '',
      platformVersion: values.platformVersion || '',
    }
  } catch {
    return null
  }
}

/** 지금 열린 이 페이지(탭)의 번호와 이름. 새로고침하면 번호가 새로 정해진다. */
const { kind, browser } = describeDevice()
const id = randomId(4)
export const thisDevice = {
  id,
  kind,
  browser,
  label: `${kind} (${browser}) #${id}`,
}
