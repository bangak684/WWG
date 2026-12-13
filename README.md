# WWG

폴더별로 Claude 세션을 여러 개 띄워 관리하는 개인용 macOS 앱이다. 왼쪽에 세션 목록, 가운데에 대화, 오른쪽에 선택한 세션의 요약(목표, 할 일, 변경된 파일, 정보, 하위 작업)과 실행 중인 세션들의 진행도가 보인다.

## 실행

```bash
npm install
npm run dev       # 개발 실행
npm run package   # release/mac-arm64/WWG.app 생성 (이 Mac용 임시 서명)
```

## 로그인

WWG는 자격 정보를 읽거나 저장하지 않고, 이 Mac의 Claude Code 로그인을 그대로 쓴다. 로그인이 안 되어 있으면 터미널에서 `claude`를 실행해 먼저 로그인한다.

## 설계

`docs/superpowers/specs/2026-12-13-wwg-design.md`
