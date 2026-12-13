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

## 다른 에이전트

폴더의 "+ 새 세션" 옆 "다른 에이전트"에서 Codex, Muse Code, Oh My Pi, Hermes, Antigravity를 고를 수 있다. ACP(Agent Client Protocol)로 붙으며, 각 에이전트는 터미널에서 먼저 설치·로그인해 둔다. Codex는 처음 쓸 때 `npx`가 ACP 어댑터(`@zed-industries/codex-acp`)를 내려받는다. Antigravity는 Antigravity CLI의 `agy acp`로 붙는다. 터미널에서 `agy`를 한 번 실행하거나 `agy acp --login`으로 먼저 로그인해 둔다. 실제 대화까지는 확인하지 않았다.

명령을 고치거나 다른 ACP 에이전트를 더하려면 `~/Library/Application Support/WWG/agents.json`에 쓴다.

```json
{ "agents": [{ "id": "opencode", "name": "OpenCode", "command": "opencode", "args": ["acp"] }] }
```

## 설계

`docs/superpowers/specs/2026-12-13-wwg-design.md`
