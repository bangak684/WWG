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

폴더의 "+ 새 세션" 옆 "다른 에이전트"에서 Codex, Muse Code, Oh My Pi, Hermes를 고를 수 있다. ACP(Agent Client Protocol)로 붙으며, 각 에이전트는 터미널에서 먼저 설치·로그인해 둔다. Codex는 처음 쓸 때 `npx`가 ACP 어댑터(`@zed-industries/codex-acp`)를 내려받는다. 실제 대화까지는 확인하지 않았다.

명령을 고치거나 다른 ACP 에이전트를 더하려면 `~/Library/Application Support/WWG/agents.json`에 쓴다.

```json
{ "agents": [{ "id": "opencode", "name": "OpenCode", "command": "opencode", "args": ["acp"] }] }
```

## 스킬·플러그인

왼쪽 아래 "+ 스킬·플러그인 설치"로 폴더를 고르면 WWG가 그 폴더를 복사해 둔다. `SKILL.md`가 있으면 스킬, `.claude-plugin/plugin.json`이 있거나 `skills/*/SKILL.md`를 모아 둔 폴더면 플러그인이다. 설치할 때 `SKILL.md` 앞머리의 `description`(과 `when_to_use`)에서 한 줄 요약을 만든다.

에이전트에게는 이 요약 목록만 간다. Claude는 시스템 프롬프트 뒤에 목록을 받고, 필요할 때 WWG의 `load_skill` 도구로 본문을, `read_skill_file`로 딸린 파일을 불러온다. 다른 에이전트는 새 세션의 첫 글 앞에 파일 경로가 붙은 목록을 받고 직접 읽는다. 설치·삭제는 다음에 시작하는 실행부터 반영된다.

설치한 것은 `~/Library/Application Support/WWG/library/`에 있다.

## 설계

`docs/superpowers/specs/2026-12-13-wwg-design.md`
