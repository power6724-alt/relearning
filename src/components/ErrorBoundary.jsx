import { Component } from 'react'
import styles from './ErrorBoundary.module.css'

/**
 * 화면을 그리다 오류가 나도 하얀 화면이 되지 않게, 안내와 [새로고침]을 보여 준다 (docs/board-design.md 17.10).
 * 새 버전을 올린 직후에 열려 있던 화면이 옛 파일을 받지 못했을 때도 여기로 온다.
 */
export default class ErrorBoundary extends Component {
  constructor(props) {
    super(props)
    this.state = { failed: false }
  }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  componentDidCatch(error) {
    console.error('[화면 오류]', error)
  }

  render() {
    if (!this.state.failed) return this.props.children
    return (
      <div className={styles.page} role="alert" data-error-screen="">
        <h1 className={styles.title}>화면을 보여 주지 못했어요</h1>
        <p>새로고침하면 대부분 다시 됩니다. 계속 이러면 선생님께 알려 주세요.</p>
        <button type="button" className={styles.button} onClick={() => window.location.reload()}>
          새로고침
        </button>
      </div>
    )
  }
}
