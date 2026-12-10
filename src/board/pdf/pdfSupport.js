// 이 브라우저에서 PDF를 열 수 있는지 미리 알아보는 작은 파일.
// PDF를 그리는 부품(pdf.js)은 덩치가 커서 PDF를 열 때만 내려받는다. 이 파일은 그 전에,
// 가벼운 확인만 해서 "브라우저를 업데이트해 주세요"를 보여 줄지 정하는 데 쓴다.
// 그래서 다른 파일을 하나도 가져오지 않는다.

/**
 * 이 브라우저에서 PDF를 열 수 있는가 (pdf.js legacy 빌드가 채워 주지 않는 기능 확인).
 * 크롬 119, 삼성 인터넷 25, 사파리 17.4보다 옛 브라우저에서는 false다. 화이트보드는 그래도 쓸 수 있다.
 * @returns {boolean}
 */
export function isPdfSupported() {
  return (
    typeof Promise.withResolvers === 'function' && // pdf.js가 곳곳에서 쓴다 (없으면 문서를 여는 순간 오류)
    typeof ArrayBuffer.prototype.transferToFixedLength === 'function' && // 워커가 글꼴을 풀 때 쓴다
    typeof Worker !== 'undefined' // 해석은 워커(뒤에서 도는 일꾼)가 한다
  )
}
