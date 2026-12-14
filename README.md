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

목록 아래 "+ 새 세션" 옆 "다른 CLI"나 오른쪽 "정보"의 "사용 CLI"에서 Codex, Muse Code, Oh My Pi, Hermes, Antigravity, OpenCode를 고를 수 있다. ACP(Agent Client Protocol)로 붙으며, 각 에이전트는 터미널에서 먼저 설치·로그인해 둔다. Codex는 처음 쓸 때 `npx`가 ACP 어댑터(`@agentclientprotocol/codex-acp`)를 내려받는다. Antigravity는 Antigravity CLI의 `agy acp`로 붙는다. 터미널에서 `agy`를 한 번 실행하거나 `agy acp --login`으로 먼저 로그인해 둔다. OpenCode는 `opencode acp`로 붙는다. OpenCode Go·Zen 같은 구독은 터미널에서 `opencode auth login`으로 연결해 두면 오른쪽 "정보"의 모델 목록에 나오고, 거기서 고른다. 실제 대화까지는 확인하지 않았다.

### Antigravity 권한 자동 허용

Antigravity는 묻는 일이 많아서 WWG가 대신 답한다. 목록에 "Antigravity · 자동 허용"으로 보인다.

- **직접 쓸 때:** 아래 "물어볼 기준"에 걸리는 요청만 권한 카드로 묻고, 나머지는 "이번 한 번 허용"으로 답한다.
- **Claude의 하위 에이전트로 쓸 때:** Claude 세션에 `mcp__antigravity__delegate` 도구가 생긴다. 읽기·검사·작업 폴더 안 편집은 바로 허용하고, 물어볼 기준은 바로 묻고, 그 사이(규칙에 없는 명령, 폴더 안 지우기, 웹 읽기 등)는 Claude(haiku)가 검토해 허용하거나 묻는다. 묻는 카드는 부른 Claude 세션에 "Antigravity · Bash"처럼 뜬다.
- **물어볼 기준:** 작업 폴더 밖 지우기·쓰기·파일 바꾸기, `git push`, 되돌리기 어려운 git 동작(`reset --hard`, `clean -f`, `branch -D` 등), 배포·공개(`npm publish`, `gh pr merge` 등), 내려받아 바로 실행(`curl … | sh`), 네트워크로 데이터 보내기, 원격 접속(`ssh`, `scp` 등), 자격 정보(`.env`, `~/.ssh`, 키체인 등), `sudo`, 시스템 변경. 규칙은 `src/main/approval.ts`에 있다.
- **확인:** 대신 답한 요청은 대화의 도구 결과 앞에 `[자동 허용: …]`, `[AI 검토 후 허용: …]`로 보이고, `~/Library/Application Support/WWG/auto-approvals.jsonl`에 한 줄씩 남는다. 하위 에이전트의 결과에는 허용·확인 목록이 붙는다.
- **끄기:** `agents.json`에 같은 id로 적는다. `approval`을 빼거나 `"ask"`로 하면 모두 묻고, `"subagent": false`면 하위 에이전트 도구를 붙이지 않는다.

```json
{ "agents": [{ "id": "antigravity", "name": "Antigravity", "command": "agy", "args": ["acp"], "approval": "ask", "subagent": false }] }
```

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
