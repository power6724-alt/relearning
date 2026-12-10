// 링크 자료 (18.2): 유튜브 주소 → 영상 ID, 웹 주소 검사, 자료 목록 한 줄
import test from 'node:test'
import assert from 'node:assert/strict'
import { youtubeId, youtubeUrl, youtubeEmbed, youtubeThumb, checkWebUrl, linkEntry, siteName } from '../../src/lib/links.js'

const eq = assert.deepStrictEqual
const ID = 'dQw4w9WgXcQ'

test('1. 유튜브 주소 모양들에서 영상 ID를 뽑는다', () => {
  const forms = [
    `https://www.youtube.com/watch?v=${ID}`,
    `https://youtu.be/${ID}?si=abcDEF123`,
    `https://www.youtube.com/shorts/${ID}`,
    `https://www.youtube.com/live/${ID}?feature=share`,
    `https://www.youtube.com/embed/${ID}`,
    `https://m.youtube.com/watch?app=desktop&v=${ID}&t=42s`,
    `youtube.com/watch?v=${ID}&list=PL123`, // https:// 없이
    `  https://www.youtube-nocookie.com/embed/${ID}  `,
  ]
  eq(forms.map(youtubeId), forms.map(() => ID))
  eq([youtubeUrl(ID), youtubeEmbed(ID), youtubeThumb(ID)], [
    `https://www.youtube.com/watch?v=${ID}`,
    `https://www.youtube-nocookie.com/embed/${ID}`,
    `https://i.ytimg.com/vi/${ID}/mqdefault.jpg`,
  ])
})

test('2. 유튜브 영상 주소가 아니면 null', () => {
  const bad = [
    '',
    null,
    42,
    'https://www.youtube.com/',
    'https://www.youtube.com/watch?v=short',
    `https://www.youtube.com/channel/${ID}`,
    `https://example.com/watch?v=${ID}`,
    `https://youtu.be/${ID}x`,
    `http://www.youtube.com/watch?v=${ID}`, // https만
    `javascript:alert(1)//youtu.be/${ID}`,
  ]
  eq(bad.map(youtubeId), bad.map(() => null))
})

test('3. 웹 주소: https만, 500자까지, 앞의 https://는 붙여 준다', () => {
  eq(checkWebUrl('https://www.history.go.kr/main.do?a=1'), { ok: true, url: 'https://www.history.go.kr/main.do?a=1' })
  eq(checkWebUrl('  encykorea.aks.ac.kr '), { ok: true, url: 'https://encykorea.aks.ac.kr/' })
  eq(checkWebUrl('example.com:8080/x'), { ok: true, url: 'https://example.com:8080/x' })
  const msg = (text) => checkWebUrl(text).message
  eq(msg(''), '주소를 적어 주세요.')
  eq(msg('http://example.com'), 'https://로 시작하는 주소만 쓸 수 있어요.')
  eq(msg('javascript:alert(1)'), 'https://로 시작하는 주소만 쓸 수 있어요.')
  eq(msg('ftp://example.com'), 'https://로 시작하는 주소만 쓸 수 있어요.')
  eq(msg('그냥 글자'), '주소를 다시 확인해 주세요. 예: https://www.example.com')
  eq(msg('https://localhost'), '주소를 다시 확인해 주세요. 예: https://www.example.com')
  eq(msg(`https://example.com/${'a'.repeat(490)}`), '주소가 너무 길어요. 500자까지 쓸 수 있어요.')
  assert.equal(checkWebUrl(`https://example.com/${'a'.repeat(480)}`).ok, true)
})

test('4. 자료 목록 한 줄: 유튜브는 표준 주소로, 제목을 비우면 대신 쓰는 이름', () => {
  eq(JSON.parse(linkEntry({ kind: 'youtube', title: '', url: `https://youtu.be/${ID}?t=3`, order: 3 })), { k: 'y', t: '유튜브 영상', u: youtubeUrl(ID), o: 3 })
  eq(JSON.parse(linkEntry({ kind: 'youtube', title: ' 3·1 운동 ', url: `https://www.youtube.com/shorts/${ID}` })), { k: 'y', t: '3·1 운동', u: youtubeUrl(ID), o: 0 })
  eq(JSON.parse(linkEntry({ kind: 'link', title: '', url: 'www.history.go.kr', order: 2 })), { k: 'u', t: 'history.go.kr', u: 'https://www.history.go.kr/', o: 2 })
  eq(JSON.parse(linkEntry({ kind: 'link', title: 'x'.repeat(150), url: 'https://a.kr' })).t.length, 100)
  eq(siteName('잘못'), '웹 주소')
  assert.throws(() => linkEntry({ kind: 'youtube', url: 'https://example.com' }), (e) => e.code === 'bad-input' && /유튜브/.test(e.message))
  assert.throws(() => linkEntry({ kind: 'link', url: 'http://a.kr' }), (e) => e.code === 'bad-input' && e.message === 'https://로 시작하는 주소만 쓸 수 있어요.')
  assert.throws(() => linkEntry({ kind: 'pdf', url: 'https://a.kr' }), (e) => e.code === 'bad-input')
})

test("재생목록 틀 주소의 'videoseries'는 영상 ID가 아니다 (독립 검토)", () => {
  assert.equal(youtubeId('https://www.youtube.com/embed/videoseries?list=PL123'), null)
})
