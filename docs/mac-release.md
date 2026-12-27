# Apple Silicon용 WWG 릴리스

## 버전 번호

| 구분 | 버전과 태그 예시 | GitHub 공개 방식 |
| --- | --- | --- |
| 출시 전 정규판 | `0.9.0 → 0.10.0 → 0.11.0` · `v0.11.0` | 최신 정규 릴리스 |
| 테스트판 | `0.2.1 → 0.2.2 → … → 0.2.10` · `v0.2.10` | 사전 릴리스 |
| 첫 정식 출시 | `1.0.0` · `v1.0.0` | 최신 정규 릴리스 |

정규판은 가운데 번호를 올리고 마지막 번호를 0으로 초기화한다. 테스트판은 최신 정규판과 가운데 번호가 같아야 한다. 예를 들어 `0.2.0`의 첫 테스트는 `0.2.1`, `0.3.0`의 첫 테스트는 `0.3.1`이다. 패키지 버전, 두 macOS 버전 필드, 태그와 ZIP 이름에 같은 번호를 사용한다.

이전 규칙의 `0.0.1`부터 `0.0.6`까지는 과거 정규판으로, 이후 `0.0.x`는 기존 테스트판으로 읽는다. 새 ZIP과 릴리스에는 `0.0.x`를 사용하지 않는다. 0.2.0과 0.0.9에서 새 테스트 번호를 인식하지 못하면 먼저 [정규 업데이트](guide.md#정규테스트-업데이트)를 받는다.

## 로컬 준비

Apple Silicon Mac에서 TypeScript를 직접 읽을 수 있는 Node.js(개발 환경 26), npm, Git, GitHub CLI와 [기존 WWG 서명 키와 인증서 지문](guide.md#개발과-서명)을 사용한다. 개인 키는 로그인 키체인에 그대로 둔다. 이 절차로 서명한 앱은 Apple 공증을 받지 않는다.

1. 로컬과 원격 `stable`의 HEAD를 대조한다. 대상 버전의 태그, [기존 초안과 공개 릴리스](https://github.com/bangak684/WWG/releases), 로컬 산출물부터 확인한다. 이미 게시한 버전은 아래 **공개 결과 재검사**로 확인한다.
2. 패치 출발점마다 배포 당시의 ZIP과 `.zip.sha256` 파일을 `release/`에 준비한다. 같은 버전을 다시 빌드하면 원본과 다를 수 있다. 공개판은 GitHub의 크기와 SHA-256도 대조한다.
3. `package.json`의 `version`, `package-lock.json`의 `version`과 `packages[""].version`을 함께 갱신한다. 다운로드 링크, 변경 사항과 사용 설명서를 검토하고 다음 검사를 실행한다.

```sh
npm run typecheck
npm test
npm run test:release
git diff --check
```

배포할 변경만 커밋한다. 정규판은 `stable`에 일반 푸시하고 로컬 HEAD와 원격 브랜치가 일치하는지 확인한다. 앱에 들어가는 소스와 빌드 설정에 미커밋 변경이 없는 상태에서 다음 명령을 실행한다.

```sh
npm run release:zip
npm run release:verify
```

공개용 빌드는 서명 전에 `app.asar`의 패키지 정보에 커밋을 기록한다. 미커밋 소스, Git 이력이 없는 복사본, 앱의 Git 소스 업데이트로 만든 개인 빌드에는 이 표시가 없으므로 게시할 수 없다. 로컬 시험 빌드는 별도 폴더에서 만든다. 같은 이름의 ZIP이나 체크섬은 덮어쓰지 않는다.

앱 ID, 버전, arm64 아키텍처, 기존 인증서, 앱과 도우미 권한을 확인한다. `app.asar`의 헤더와 내부 파일은 SHA-256을 대조하고 본문에 누락되거나 겹치는 구간이 없는지 확인한다. `app.asar.unpacked`에는 패키지에 명시한 파일만 허용한다. 패키지 작성 후 서명하는 네이티브 모듈은 최종 코드 서명을 검사한다.

압축할 때 불필요한 확장 속성을 제외하고, 압축 해제 전에는 경로 중복, 링크 아래의 항목, 쓰기 권한과 로컬 설정·키 파일 이름을 검사한다. 검증이 끝나면 `release/`에 ZIP과 SHA-256 파일을 추가한다.

## 차등 업데이트

정규판에서 첫 테스트판으로, 테스트판에서 다음 테스트판으로, 정규판 또는 그 계열의 테스트판에서 다음 정규판으로 차등 패치를 만들 수 있다. 아래는 직전 정규판 0.2.0과 테스트판 0.2.2에서 다음 정규판으로 올리는 예시다. 추가 출발점이 없으면 `--patch-from`을 생략한다. 이미 패치가 있으면 생성 명령을 건너뛰고 검증만 한다.

```sh
npm run release:delta -- --from 0.2.0 --patch-from 0.2.2
npm run release:verify -- --from 0.2.0 --patch-from 0.2.2
```

배포 도구는 임시 폴더에서 이전 앱에 패치를 적용하고 새 ZIP의 서명, 파일별 SHA-256, 권한, 링크와 대조한다. 모든 출발점의 복원을 확인한 뒤 `.delta`와 체크섬을 저장한다. 게시 시 누락된 패치는 자동 생성하고 기존 패치는 다시 검증한다. 사용자는 이전 ZIP을 보관할 필요가 없다.

- 패치 작업은 [Sparkle 2.9.5 공식 압축 파일](https://github.com/sparkle-project/Sparkle/releases/tag/2.9.5)의 크기와 SHA-256을 [고정값](../scripts/mac-release/sparkle.mjs)과 대조한 뒤 임시 폴더에서만 BinaryDelta를 실행한다. 오프라인에서는 명령 끝에 `--sparkle /경로/Sparkle-2.9.5.tar.xz`를 붙인다. 같은 검사를 거친다.

## GitHub 게시와 정리

검증한 커밋에 버전 태그를 붙여 푸시한다. GitHub CLI에 `bangak684/WWG` 쓰기 권한이 있어야 초안까지 조회할 수 있다. 아래 명령은 해당 버전을 처음 배포할 때만 실행한다. `--notes-from-tag`를 쓰려면 주석 태그에 공개할 내용을 적어 둔다. 생략하면 GitHub가 릴리스 노트를 생성한다.

- **정규판**은 직전 공개 정규판을 기준으로 한다. 예를 들어 `npm run release:publish -- --from 0.2.0 --patch-from 0.2.2 --confirm v0.3.0 --notes-from-tag`는 전체 ZIP과 패치 두 개, 각각의 체크섬을 하나의 릴리스로 게시한다.
- **로컬 전환판 0.2.1 다음 배포**는 `npm run release:publish -- --from 0.2.0 --patch-from 0.2.1 --confirm v0.2.2`를 쓴다. 이때 직전 공개판은 0.2.0이고 패치 출발점은 0.2.1이다. 0.2.1도 GitHub에 공개했다면 `--from 0.2.1`만 쓴다.
- **일반 테스트판**은 직전 공개 빌드를 기준으로 한다. 예를 들어 `npm run release:publish -- --from 0.2.2 --confirm v0.2.3` 또는 `npm run release:publish -- --from 0.3.0 --confirm v0.3.1`을 사용한다.
- **정리**는 새 파일과 다운로드를 확인한 후 별도로 진행한다. 예를 들어 0.2.3 게시 후 `npm run release:cleanup -- --from 0.2.2 --confirm v0.2.2`로 직전 테스트판만 삭제한다. 전체 ZIP만 게시한 버전은 정리할 때도 `--full-only`를 쓴다. 추가 패치를 함께 올린 정규판은 게시할 때와 같은 `--patch-from`을 쓴다. 채널 간 삭제는 차단하고 태그와 로컬 ZIP은 남긴다.

게시 도구는 [전체 릴리스 목록](https://docs.github.com/en/rest/releases/releases#list-releases)에서 같은 태그의 초안이나 공개판을 먼저 찾는다. 같은 태그가 있으면 업로드를 시작하지 않는다. 업로드 전과 공개 직전에 출발 ZIP, 서명된 앱의 커밋, 로컬 HEAD와 원격 태그를 대조한다. 정규판은 원격 `stable`도 같아야 한다. 초안 파일의 이름, 상태, 크기, SHA-256이 모두 맞을 때만 공개한다. [사전 릴리스](https://docs.github.com/en/rest/releases/releases#update-a-release)는 최신 정규판 지정을 바꾸지 않는다.

### 공개 결과 재검사

공개 후 응답을 받지 못했거나 검증에 실패하면 게시를 반복하지 않는다. 먼저 태그와 초안·공개 상태를 확인한다. 아래 명령은 로컬 ZIP과 패치를 검증하고 GitHub의 해당 릴리스와 채널 최신판을 읽기 전용으로 대조한다. 서명본에 커밋이 기록되어 있으면 원격 태그가 같은 커밋을 가리키는지도 확인한다. 게시 때와 같은 출발점을 사용한다. 전체 ZIP만 게시한 경우 `--from`과 `--patch-from`을 모두 생략한다.

```sh
npm run release:verify -- --to 0.3.0 --from 0.2.0 --patch-from 0.2.2 --published
```

초안만 남았으면 공개 검사가 실패한다. 기존 초안과 이전 릴리스를 그대로 유지하고 중단 원인을 확인한다. 공개 후에는 [앱 업데이트](guide.md#wwg-앱-업데이트)에서 안내한 버전과 크기도 대조한다. 원격 파일 확인과 사용자의 앱 교체는 별개다.

앱의 정규 채널은 최신 정규 릴리스만 확인한다. 테스트 채널은 최근 릴리스 최대 100개에서 최신 정규판과 같은 계열의 가장 높은 테스트 번호를 선택한다. 새 정규판이 나오면 지난 계열의 테스트는 제외한다. 1.0.0부터는 정규판을 받는다.

## 호환 기준

[Electron 45.7.0의 autoUpdater](https://github.com/electron/electron/blob/v45.7.0/docs/api/auto-updater.md#macos)와 [고정 의존성](https://github.com/electron/electron/blob/v45.7.0/DEPS)에 맞춘다. [Squirrel.Mac의 규칙](https://github.com/Squirrel/Squirrel.Mac/blob/fffea30e4a339a7f7d69a3391314b72548d209bd/README.md#server-support)에 따라 서명 전에 그룹과 기타 사용자의 쓰기 권한을 제거한다. [BinaryDelta](https://github.com/sparkle-project/Sparkle/blob/79bc9e872948e47877e76f194cb0c8e0412b0b90/BinaryDelta/main.swift)는 호환 형식 3·4 중 `create --version 4 --compression lzma`를 쓰며 bzip2는 제외한다. 출발 앱의 `CFBundleVersion`이 다르거나 패치가 실패하면 전체 ZIP으로 진행한다.
