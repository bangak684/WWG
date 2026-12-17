import { textCounter } from './token-counter'

// 토크나이저의 사전 로드와 연산은 대화 화면과 별도 스레드에서만 실행한다.
const count = textCounter()
self.onmessage = (event) => {
  try { self.postMessage(count(event.data)) }
  catch { self.postMessage(null) }
}
