import { useCallback, useSyncExternalStore } from 'react'

const noop = () => {}
const noSubscribe = () => noop

/**
 * 엔진 상태의 한 조각만 읽는 훅. 그 조각이 바뀔 때만 다시 그린다.
 * selector는 상태 안의 값(또는 그 하위 객체)을 그대로 돌려줘야 한다. 새 객체를 만들어 돌려주면 끝없이 다시 그린다.
 * @param {object | null} engine
 * @param {(state: object) => any} selector
 * @returns {any} 엔진이 없으면 undefined
 */
export function useBoardState(engine, selector) {
  const subscribe = useCallback((fn) => (engine ? engine.subscribe(fn) : noop), [engine])
  const getSnapshot = () => (engine ? selector(engine.getState()) : undefined)
  return useSyncExternalStore(engine ? subscribe : noSubscribe, getSnapshot, getSnapshot)
}
