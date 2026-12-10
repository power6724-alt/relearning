// 리러닝 교재 저장소 (Google Apps Script 웹 앱). 설계: docs/board-design.md 19.3, 설치: docs/store-setup.md
//
// 선생님 구글 계정에서 돈다. 하는 일:
//   - 리러닝이 조각으로 올려 보내는 PPT·PDF를 내 드라이브의 "리러닝 교재" 폴더에 넣는다
//   - PPT는 구글 슬라이드로 바꾼 뒤 PDF로 내보낸다
//   - 폴더 안의 PDF를 조각으로 내준다 (학생 기기가 받는다)
// 올리기·지우기는 아래 열쇠를 아는 요청(리러닝에 로그인한 선생님)만 할 수 있다.
// 이 파일은 리러닝 설정 화면의 [스크립트 복사]가 열쇠를 넣어 통째로 복사해 준다. 직접 고치지 않는다.

const KEY = '__KEY__' // 올리기·지우기 열쇠 (영숫자 32자)
const VERSION = 1 // 리러닝이 연결 확인 때 읽는다
const FOLDER_NAME = '리러닝 교재'
const PART = 3 * 1024 * 1024 // 내줄 때의 조각 크기 (3의 배수라 조각마다 base64가 딱 떨어진다)
const CHUNK_MAX = 4 * 1024 * 1024 // 올릴 때 한 번에 받는 크기
const CHUNK_UNIT = 256 * 1024 // 드라이브 이어 올리기: 마지막이 아닌 조각은 이 크기의 배수
const MAX_BYTES = 100 * 1024 * 1024
const ID_SHAPE = /^[A-Za-z0-9_-]{10,100}$/
const SLIDES = 'application/vnd.google-apps.presentation'
const UPLOAD_HOME = 'https://www.googleapis.com/upload/drive/'
const API_HOME = 'https://www.googleapis.com/drive/v3/'
const CONVERTING = '리러닝 변환 중 ' // 바꾸는 동안의 슬라이드 이름 (남으면 ping이 치운다)
const SLIDES_WAIT_MS = 200 * 1000 // 슬라이드 사본의 답을 못 받았을 때 finish_ 시작부터 이만큼까지 찾아본다
const EXPORT_WAIT_MS = 270 * 1000 // 이만큼 지나면 PDF 내보내기의 다음 길을 해 보지 않는다 (스크립트 한도 6분)

/** 편집기에서 한 번 실행한다: 권한을 승인하고, 폴더를 만들고, Drive API가 켜졌는지 본다 */
function setup() {
  const folder = folder_()
  const res = UrlFetchApp.fetch(API_HOME + 'about?fields=user(displayName)', { headers: auth_(), muteHttpExceptions: true })
  if (res.getResponseCode() !== 200) throw new Error(driveHint_(res))
  Logger.log('준비 끝: 폴더 "' + folder.getName() + '". 이제 [배포] → [새 배포]로 웹 앱을 만드세요.')
}

function doGet(e) {
  try {
    const q = (e && e.parameter) || {}
    if (!q.f) return text_('리러닝 교재 저장소가 켜져 있어요. (버전 ' + VERSION + ')')
    return text_(readPart_(String(q.f), Number(q.p || 0)))
  } catch (err) {
    return text_('!error ' + message_(err))
  }
}

function doPost(e) {
  let where = 'read'
  try {
    const body = JSON.parse(e.postData.contents)
    if (KEY.length !== 32 || body.key !== KEY) return json_({ ok: false, where: 'key', error: '열쇠가 맞지 않아요' })
    where = String(body.op)
    if (body.op === 'ping') {
      const folder = folder_()
      sweep_(folder)
      return json_({ ok: true, v: VERSION, folder: folder.getName() })
    }
    if (body.op === 'begin') return json_(begin_(body))
    if (body.op === 'chunk') return json_(chunk_(body))
    if (body.op === 'status') return json_(status_(body))
    if (body.op === 'finish') return json_(finish_(body))
    if (body.op === 'delete') return json_(delete_(body))
    return json_({ ok: false, where: 'op', error: '모르는 요청이에요' })
  } catch (err) {
    return json_({ ok: false, where: where, error: message_(err) })
  }
}

// ── 올리기 ──────────────────────────────────────────────

/** 드라이브 "이어 올리기"를 연다. 돌려주는 주소로 조각을 차례로 보낸다 */
function begin_(body) {
  const kind = body.kind === 'ppt' ? 'ppt' : 'pdf'
  const name = cleanName_(body.name)
  const size = Number(body.size)
  if (!(size >= 1 && size <= MAX_BYTES && Math.floor(size) === size)) throw new Error('파일 크기가 맞지 않아요 (100MB까지)')
  const mime = kind === 'pdf' ? 'application/pdf' : /\.ppt$/i.test(name) ? 'application/vnd.ms-powerpoint' : 'application/vnd.openxmlformats-officedocument.presentationml.presentation'
  const headers = auth_()
  headers['X-Upload-Content-Type'] = mime
  headers['X-Upload-Content-Length'] = String(size)
  const res = UrlFetchApp.fetch(UPLOAD_HOME + 'v3/files?uploadType=resumable', {
    method: 'post',
    contentType: 'application/json; charset=UTF-8',
    headers: headers,
    payload: JSON.stringify({ name: name, mimeType: mime, parents: [folder_().getId()] }),
    muteHttpExceptions: true,
  })
  if (res.getResponseCode() !== 200) throw new Error(driveHint_(res))
  const up = header_(res, 'Location')
  if (!up || up.indexOf(UPLOAD_HOME) !== 0) throw new Error('올리기 주소를 받지 못했어요')
  return { ok: true, up: up }
}

/** 조각 하나를 드라이브에 올린다 */
function chunk_(body) {
  const up = String(body.up || '')
  if (up.indexOf(UPLOAD_HOME) !== 0) throw new Error('올리기 주소가 맞지 않아요')
  const bytes = Utilities.base64Decode(String(body.data || ''))
  const from = Number(body.from)
  const total = Number(body.total)
  const end = from + bytes.length // 이 조각 다음 위치
  if (!(from >= 0 && bytes.length >= 1 && bytes.length <= CHUNK_MAX && end <= total && total <= MAX_BYTES)) throw new Error('조각의 범위가 맞지 않아요')
  if (end < total && bytes.length % CHUNK_UNIT !== 0) throw new Error('조각의 크기가 맞지 않아요')
  const res = UrlFetchApp.fetch(up, {
    method: 'put',
    headers: { 'Content-Range': 'bytes ' + from + '-' + (end - 1) + '/' + total },
    payload: bytes,
    muteHttpExceptions: true,
    followRedirects: false, // 308은 "더 보내라"는 뜻이지 다른 주소로 가라는 뜻이 아니다
  })
  const code = res.getResponseCode()
  if (code === 308) {
    // 아직 덜 올렸다. 드라이브가 받은 마지막 위치를 알려 준다 (Range: bytes=0-1234)
    const m = /-(\d+)$/.exec(header_(res, 'Range') || '')
    return { ok: true, next: m ? Number(m[1]) + 1 : 0 }
  }
  if (code === 200 || code === 201) return { ok: true, id: JSON.parse(res.getContentText()).id }
  throw new Error(driveHint_(res))
}

/**
 * 드라이브가 지금까지 받은 위치를 묻는다 (빈 PUT에 Content-Range "bytes 별표/전체 크기"를 붙여 보낸다).
 * 조각을 보냈는데 답을 못 받았을 때 리러닝이 부른다: 드라이브가 이미 받았을 수 있어서, 옛 위치에서 다시 보내지 않고 여기서 알려 준 곳부터 보낸다
 */
function status_(body) {
  const up = String(body.up || '')
  if (up.indexOf(UPLOAD_HOME) !== 0) throw new Error('올리기 주소가 맞지 않아요')
  const total = Number(body.total)
  if (!(total >= 1 && total <= MAX_BYTES && Math.floor(total) === total)) throw new Error('파일 크기가 맞지 않아요')
  const res = UrlFetchApp.fetch(up, {
    method: 'put',
    headers: { 'Content-Range': 'bytes */' + total },
    payload: '', // 빈 몸통 (Content-Length: 0)
    muteHttpExceptions: true,
    followRedirects: false,
  })
  const code = res.getResponseCode()
  if (code === 308) {
    // Range가 없으면 아직 아무것도 받지 않았다
    const m = /-(\d+)$/.exec(header_(res, 'Range') || '')
    return { ok: true, next: m ? Number(m[1]) + 1 : 0 }
  }
  if (code === 200 || code === 201) return { ok: true, id: JSON.parse(res.getContentText()).id }
  throw new Error(driveHint_(res))
}

/** 다 올린 파일을 마무리한다. PPT면 PDF로 바꾼다 */
function finish_(body) {
  const started = Date.now() // 스크립트 한 번은 6분까지만 돈다: 단계마다 남은 시간을 본다
  const file = fileInFolder_(String(body.id || ''))
  if (!file) throw new Error('올린 파일을 찾지 못했어요')
  if (body.kind !== 'ppt') return { ok: true, f: file.id, b: file.size }

  const base = cleanName_(body.name).replace(/\.pptx?$/i, '') || '교재'
  try {
    const slidesId = toSlides_(file.id, started)
    let pdf = null
    try {
      pdf = exportPdf_(slidesId, started).setName(base + '.pdf')
    } finally {
      trash_(slidesId)
    }
    const out = folder_().createFile(pdf)
    return { ok: true, f: out.getId(), b: out.getSize() }
  } finally {
    trash_(file.id) // 올린 PPT는 바꾸기에 실패해도 휴지통으로 (원본은 선생님 PC에 있다. 폴더에 쌓이지 않게)
  }
}

/** 드라이브의 PPT 파일을 구글 슬라이드로 바꾼다 (사본을 슬라이드 형식으로 만든다). started: finish_를 시작한 시각 */
function toSlides_(id, started) {
  const name = CONVERTING + Utilities.getUuid() // 답을 못 받았을 때 이름으로 찾는다
  let failure = ''
  let refused = false // 드라이브가 분명히 거절했다 (기다려도 생기지 않는다)
  try {
    const res = UrlFetchApp.fetch(API_HOME + 'files/' + id + '/copy?fields=id', {
      method: 'post',
      contentType: 'application/json; charset=UTF-8',
      headers: auth_(),
      payload: JSON.stringify({ name: name, mimeType: SLIDES }),
      muteHttpExceptions: true,
    })
    if (res.getResponseCode() === 200) return JSON.parse(res.getContentText()).id
    failure = driveHint_(res)
    refused = res.getResponseCode() < 500
  } catch (err) {
    failure = message_(err) // 시간이 너무 걸려 답을 못 받았을 수 있다: 아래에서 기다려 본다
  }
  if (refused) {
    // 사본으로 바꾸는 길이 막혔다: 파일을 다시 올리며 바꾸는 길로 한 번 더 (50MB까지)
    const other = toSlidesByUpload_(id, name)
    if (other) return other
    throw new Error('슬라이드로 바꾸지 못했어요: ' + failure)
  }
  // 답을 못 받았다: 드라이브는 아직 바꾸는 중일 수 있다. finish_를 시작하고 200초쯤까지 이름으로 찾아본다
  while (Date.now() - started < SLIDES_WAIT_MS) {
    Utilities.sleep(5000)
    const found = DriveApp.getFilesByName(name)
    if (found.hasNext()) return found.next().getId()
  }
  throw new Error('슬라이드로 바꾸지 못했어요: ' + failure)
}

/** 편집기의 [서비스]에 더한 Drive API로, 파일을 다시 올리며 슬라이드로 바꾼다. 안 되면 null */
function toSlidesByUpload_(id, name) {
  try {
    if (typeof Drive === 'undefined' || !Drive.Files) return null
    const blob = DriveApp.getFileById(id).getBlob()
    const made = Drive.Files.create
      ? Drive.Files.create({ name: name, mimeType: SLIDES }, blob) // Drive API v3
      : Drive.Files.insert({ title: name, mimeType: SLIDES }, blob, { convert: true }) // v2
    return (made && made.id) || null
  } catch (err) {
    return null
  }
}

/**
 * 구글 슬라이드를 PDF로 내보낸다. 세 가지 길을 차례로 해 본다:
 * 내보내기 주소(10MB 제한이 없다) → 문서 주소의 export/pdf → DriveApp의 getAs
 */
function exportPdf_(slidesId, started) {
  // 6분 한도에 걸려 답 없이 끊기지 않게, 270초쯤 지나면 다음 길을 해 보지 않고 알린다
  const late = () => {
    if (Date.now() - started > EXPORT_WAIT_MS) throw new Error('PDF로 바꾸는 데 시간이 너무 오래 걸려요')
  }
  const urls = []
  try {
    const meta = UrlFetchApp.fetch(API_HOME + 'files/' + slidesId + '?fields=exportLinks', { headers: auth_(), muteHttpExceptions: true })
    const link = meta.getResponseCode() === 200 ? (JSON.parse(meta.getContentText()).exportLinks || {})['application/pdf'] : ''
    if (link && link.indexOf('https://docs.google.com/') === 0) urls.push(link)
  } catch (err) {
    // 다음 길로
  }
  urls.push('https://docs.google.com/presentation/d/' + slidesId + '/export/pdf')
  for (let i = 0; i < urls.length; i += 1) {
    late()
    try {
      const res = UrlFetchApp.fetch(urls[i], { headers: auth_(), muteHttpExceptions: true })
      if (res.getResponseCode() === 200) {
        const blob = res.getBlob()
        if (isPdf_(blob)) return blob
      }
    } catch (err) {
      // 다음 길로
    }
  }
  late()
  const blob = DriveApp.getFileById(slidesId).getAs('application/pdf')
  if (!isPdf_(blob)) throw new Error('PDF로 내보내지 못했어요')
  return blob
}

function delete_(body) {
  const file = fileInFolder_(String(body.f || ''))
  if (file) DriveApp.getFileById(file.id).setTrashed(true) // 폴더 안의 파일임을 확인한 뒤에만
  return { ok: true }
}

// ── 내주기 ──────────────────────────────────────────────

/** 폴더 안 파일의 p번째 조각: 첫 줄 "ok p 조각수 전체바이트", 다음 줄 base64 */
function readPart_(id, p) {
  const file = fileInFolder_(id)
  if (!file) return '!notfound'
  const total = file.size
  const count = Math.max(1, Math.ceil(total / PART))
  if (!(p >= 0 && p < count && Math.floor(p) === p)) return '!notfound'
  const from = p * PART
  const end = Math.min(total, from + PART)
  let bytes = null
  const res = UrlFetchApp.fetch(API_HOME + 'files/' + file.id + '?alt=media', {
    headers: Object.assign(auth_(), { Range: 'bytes=' + from + '-' + (end - 1) }),
    muteHttpExceptions: true,
  })
  if (res.getResponseCode() === 206) bytes = res.getContent()
  else if (res.getResponseCode() === 200) bytes = res.getContent().slice(from, end) // 범위를 무시하고 통째로 준 경우
  else throw new Error(driveHint_(res)) // 받는 쪽이 다시 묻는다 (!error)
  if (bytes.length !== end - from) throw new Error('조각을 읽지 못했어요')
  return 'ok ' + p + ' ' + count + ' ' + total + '\n' + Utilities.base64Encode(bytes)
}

// ── 도구 ──────────────────────────────────────────────

/** "리러닝 교재" 폴더. 없으면 만든다 (번호를 스크립트 속성에 적어 둔다) */
function folder_() {
  const props = PropertiesService.getScriptProperties()
  const known = props.getProperty('folder')
  if (known) {
    try {
      const folder = DriveApp.getFolderById(known)
      if (!folder.isTrashed()) return folder
    } catch (err) {
      // 지워졌다: 아래에서 다시 만든다
    }
  }
  const lock = LockService.getScriptLock()
  lock.waitLock(20000)
  try {
    const again = props.getProperty('folder')
    if (again && again !== known) return DriveApp.getFolderById(again) // 그 사이 다른 요청이 만들었다
    const made = DriveApp.createFolder(FOLDER_NAME)
    props.setProperty('folder', made.getId())
    return made
  } finally {
    lock.releaseLock()
  }
}

/**
 * 폴더 안에 있고 휴지통에 없는 파일만 돌려준다 (이 스크립트로 내 드라이브의 다른 파일을 읽지 못하게).
 * 드라이브에 한 번 묻는다. 없는 파일(404)만 null이고, 드라이브가 잠깐 탈이 난 것은 오류로 던진다
 * ("선생님이 지웠어요"로 잘못 알리지 않게. 받는 쪽은 !error를 보고 다시 묻는다)
 * @returns {{ id: string, size: number, mimeType: string } | null}
 */
function fileInFolder_(id) {
  if (!ID_SHAPE.test(id)) return null
  const want = PropertiesService.getScriptProperties().getProperty('folder')
  if (!want) return null
  const res = UrlFetchApp.fetch(API_HOME + 'files/' + id + '?fields=id,size,trashed,parents,mimeType', { headers: auth_(), muteHttpExceptions: true })
  const code = res.getResponseCode()
  if (code === 404) return null
  if (code !== 200) throw new Error(driveHint_(res))
  const meta = JSON.parse(res.getContentText())
  if (meta.trashed || (meta.parents || []).indexOf(want) < 0) return null
  return { id: String(meta.id), size: Number(meta.size || 0), mimeType: String(meta.mimeType || '') }
}

/** 폴더에 남은 "리러닝 변환 중" 슬라이드(30분 넘은 것)를 휴지통으로. 실패해도 넘어간다 */
function sweep_(folder) {
  try {
    const old = Date.now() - 30 * 60 * 1000
    const found = folder.searchFiles('title contains "' + CONVERTING + '" and trashed = false')
    while (found.hasNext()) {
      const file = found.next()
      if (file.getName().indexOf(CONVERTING) === 0 && file.getDateCreated().getTime() < old) file.setTrashed(true)
    }
  } catch (err) {
    // 다음 ping 때 다시 한다
  }
}

function trash_(id) {
  try {
    DriveApp.getFileById(id).setTrashed(true)
  } catch (err) {
    // 못 지워도 넘어간다 (선생님이 드라이브에서 지울 수 있다)
  }
}

function auth_() {
  return { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() }
}

/** 응답 머리글 하나 (대소문자를 가리지 않는다) */
function header_(res, name) {
  const headers = res.getHeaders()
  const want = name.toLowerCase()
  for (const key in headers) if (key.toLowerCase() === want) return String(headers[key])
  return ''
}

/** PDF인가: 형식 글자로 본다 (getBytes()는 50MB PDF를 숫자 배열로 바꿔 메모리를 다 쓴다) */
function isPdf_(blob) {
  return /pdf/i.test(String(blob.getContentType()))
}

/** 파일 이름에서 폴더 구분 글자를 빼고 200자로 */
function cleanName_(name) {
  const text = String(name || '').replace(/[\\/\u0000-\u001f]/g, ' ').trim().slice(0, 200)
  return text || '교재'
}

/** 드라이브가 준 오류를 사람이 읽을 글로. Drive API를 켜지 않았으면 그렇게 알려 준다 */
function driveHint_(res) {
  const text = String(res.getContentText() || '').slice(0, 300)
  if (/has not been used|is disabled|accessNotConfigured/i.test(text)) return '편집기 왼쪽 [서비스]에 Drive API를 더해 주세요'
  return '드라이브 오류 ' + res.getResponseCode() + ': ' + text
}

function message_(err) {
  return String((err && err.message) || err).slice(0, 300)
}

function text_(text) {
  return ContentService.createTextOutput(text).setMimeType(ContentService.MimeType.TEXT)
}

function json_(value) {
  return text_(JSON.stringify(value))
}
