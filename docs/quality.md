# WWG 자동 협업 검사

Apple Silicon Mac에서 프로젝트의 의존성을 설치한 다음 저장소 루트에서 실행한다. 기본 검사는 로컬 테스트용 CLI를 쓴다. 실제 CLI 연동 검사는 설치된 실행 파일에 별도의 임시 홈과 로컬 모의 응답 서버를 연결한다. 계정으로 실제 모델에 질의하는 절차는 포함하지 않는다.

## 새 변경 확인

```sh
npm run typecheck
npm test
npm run test:desktop -- --screenshots
npm run test:soak -- 0
npm run test:teams -- 24 0 400
```

| 명령 | 확인하는 범위 |
| --- | --- |
| `typecheck` | 메인·프리로드와 렌더러의 타입 호환성 |
| `test` | 일반 응답과 위임 구분, 경로와 선행 관계, 중단과 승인, 기록·파일 복원, 사용량과 화면 등의 단위 및 통합 검사 |
| `test:desktop` | 별도 프로필의 Electron 창에서 메시지 전송, 담당자 대화와 승인, 지난 기록, 재연결, 좁은 화면과 다크 모드 |
| `test:soak` | 네 세션에서 전송과 대기열을 반복하면서 이미지·승인·강제 종료·복구를 검사한다. 첫 인수는 분, 두 번째는 반복 간격(초)이다. 0분이면 짧게 정해진 횟수를 돈다. |
| `test:teams` | 자동 배정, 조사, 구현, 독립 검증, 중단, 거절, 대기열과 재연결을 반복한다. 인수는 반복 횟수, 간격(초), 요청에 추가할 글자 수다. |

장시간 검사에서는 마지막 JSON 행에서 종료 상태와 자식 프로세스 수를 확인한다. 실행 중인 세션에는 연결된 자식 프로세스가 있을 수 있다. 담당자 수, 종료 후 남은 연결 수, 저장량과 [성능 측정 조건](performance.md)을 함께 비교한다. 검사 시작 후 수정한 코드는 다음 실행부터 반영된다.

## 설치 CLI 연동

`codex`, `codex-acp`, `dsh`, `claude` 실행 파일을 PATH에서 찾을 수 있어야 한다. CLI 또는 운영체제의 업데이트로 도구 이름과 프로토콜이 달라질 수 있다.

```sh
npm run test:installed -- codex deepseek claude \
  team team-deepseek team-claude native native-deepseek native-claude \
  build build-deepseek build-claude guarded guarded-deny readonly \
  blocked blocked-claude blocked-deepseek
```

- 앱이 실행한 실제 CLI에 로컬에서 정한 모델 응답을 보낸다. 이미지 전달, 실시간 출력 이벤트와 최종 집계, 본문 및 도구를 이용한 위임, 승인·거절, 읽기 전용 조사와 쓰기 차단을 확인한다.
- 조회 검사에서는 같은 CLI 세션에서 수정 금지, 한 파일의 함수명 확인, 두 파일의 함수명 확인을 연속 전송한다. 이전 배정 번호가 재사용되지 않고, 여러 파일을 읽을 때 모델이 제안한 수정 작업이 거절되는지 검증한다.
- 구현 검사에서는 임시 프로젝트의 파일 두 개를 바꾸고 검토자가 지목한 담당자에게만 수정을 요청한다. 변경 파일 복원·재적용과 세션을 다시 열었을 때 원본 작업 연결도 검사한다.
- 이 검사는 모델 제공사의 속도나 요금, 자연어 요청을 분담할 확률을 측정하지 않는다. 테스트의 정해진 토큰 수와 초당 출력량을 실제 모델 성능으로 사용하지 않는다.

## 패키지 확인

```sh
npm run package
npm run test:packaged -- release/mac-arm64/WWG.app --screenshots --repeat=31
/usr/bin/codesign --verify --deep --strict --verbose=2 release/mac-arm64/WWG.app
```

`test:packaged`는 프로젝트의 Electron으로 빌드한 `app.asar`를 연다. 기존 앱과 분리된 임시 프로필에서 메인, 프리로드, 실제 채팅 화면과 테스트용 CLI를 연결한다. 첫 질문은 일반 답변으로 끝나고 두 번째 질문은 Enter 한 번으로 두 담당자에게 넘어가야 한다. 승인 버튼이 보이는지, 이전 대화를 읽고 있을 때 창 크기를 바꿔도 위치가 유지되는지, 담당자 패널에서 승인해도 원래 대화에 결과가 남는지 확인한다. 손상된 파일과 HTML 응답을 구분하고 정상 이미지가 현재 CLI에 한 번만 전달되는지, 기본 설정에서 WWG의 기록 저장이 키체인에 접근하지 않는지도 확인한다. `--screenshots`를 지정하면 `release/desktop-screenshots/`에 검사 화면을 기록한다.

`--repeat=31`은 같은 질문에 대한 팀 배정을 31회 더 실행한다. 총 32번의 협업에서 각 승인과 출력 합계가 올바른 작업과 연결되고, 연속 전송 중에도 완료된 담당자 화면을 정리하고, 첫 번째 담당자 원본을 새 모델 요청 없이 열 수 있어야 한다. 이 옵션을 생략하면 한 번만 확인한다.

코드 서명 검증과 앱 내부 흐름 검사는 별개다. 패키지 검사는 배포 서버 게시, 실제 계정의 연동 상태, 다른 Mac에서의 첫 실행이나 공증을 검사하지 않는다.
