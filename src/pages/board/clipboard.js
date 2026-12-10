// 주소 복사. 클립보드는 https(또는 localhost)에서만 쓸 수 있다.
// 태블릿에서 http://192.168…로 열면 실패하므로, 그때는 화면이 주소를 고를 수 있는 칸에 보여 준다.

/**
 * 글자를 클립보드에 복사한다.
 * @param {string} text
 * @returns {Promise<boolean>} 복사했으면 true. 안 되는 곳(http 주소, 권한 없음)이면 false
 */
export async function copyText(text) {
  try {
    if (!window.isSecureContext || !navigator.clipboard?.writeText) return false
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    return false
  }
}
