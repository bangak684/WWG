# WWG

폴더별로 Claude 세션을 여러 개 띄워 관리하는 개인용 macOS 앱이다. 왼쪽에 세션 목록, 가운데에 대화, 오른쪽에 선택한 세션의 요약(목표, 할 일, 변경된 파일, 정보, 하위 작업)과 실행 중인 세션들의 진행도가 보인다.

## 실행

```bash
npm install
npm run dev       # 개발 실행
npm run package   # release/mac-arm64/WWG.app 생성 (이 Mac용 임시 서명)
```

## 로그인

기본으로는 이 Mac의 Claude Code 로그인을 그대로 쓴다. 로그인이 안 되어 있으면 터미널에서 `claude`를 실행해 먼저 로그인한다.

## 프로바이더

왼쪽 아래 "프로바이더"에서 Claude 세션이 모델을 부르는 곳을 더할 수 있다. Anthropic API 키, Amazon Bedrock, Google Vertex AI, Anthropic 호환 주소(OpenRouter, LiteLLM, 로컬 게이트웨이)를 고를 수 있다. 폴더 이름 옆에서 그 폴더의 기본값을 정하고, 오른쪽 "정보"에서 쉬고 있는 세션의 프로바이더를 바꾼다. 키는 키체인으로 암호화해 이 Mac에만 둔다. Bedrock·Vertex는 터미널의 AWS·gcloud 로그인을 그대로 쓴다.

## 다른 에이전트

폴더의 "+ 새 세션" 옆 "다른 에이전트"에서 Codex, Muse Code, Oh My Pi, Hermes를 고를 수 있다. ACP(Agent Client Protocol)로 붙으며, 각 에이전트는 터미널에서 먼저 설치·로그인해 둔다. Codex는 처음 쓸 때 `npx`가 ACP 어댑터(`@zed-industries/codex-acp`)를 내려받는다. 실제 대화까지는 확인하지 않았다.

명령을 고치거나 다른 ACP 에이전트를 더하려면 `~/Library/Application Support/WWG/agents.json`에 쓴다.

```json
{ "agents": [{ "id": "opencode", "name": "OpenCode", "command": "opencode", "args": ["acp"] }] }
```

## 설계

`docs/superpowers/specs/2026-12-13-wwg-design.md`
