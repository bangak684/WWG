# Apple Silicon용 WWG 릴리스

## 버전 번호

| 구분 | 버전과 태그 예시 | GitHub 공개 방식 |
| --- | --- | --- |
| 출시 전 정규판 | `0.9.0 → 0.10.0 → 0.11.0` · `v0.11.0` | 최신 정규 릴리스 |
| 테스트판 | `0.2.1 → 0.2.2 → … → 0.2.10` · `v0.2.10` | 사전 릴리스 |
| 첫 정식 출시 | `1.0.0` · `v1.0.0` | 최신 정규 릴리스 |

정규판은 가운데 번호를 올리고 마지막 번호를 0으로 초기화한다. 테스트판은 최신 정규판과 가운데 번호가 같아야 한다. 예를 들어 `0.2.0`의 첫 테스트는 `0.2.1`, `0.3.0`의 첫 테스트는 `0.3.1`이다. 패키지 버전, 두 macOS 버전 필드, 태그와 ZIP 이름에 같은 번호를 사용한다.

이전 규칙의 `0.0.1`부터 `0.0.6`까지는 과거 정규판으로, 이후 `0.0.x`는 기존 테스트판으로 읽는다. 새 ZIP과 릴리스에는 `0.0.x`를 사용하지 않는다. 기존 0.2.0과 0.0.9는 새 테스트 번호를 무시하므로 새 규칙으로 옮기는 첫 로컬 설치에는 서명된 0.2.1 ZIP을 사용한다.

## 로컬 준비

배포 담당자는 Apple Silicon Mac에서 TypeScript를 직접 읽을 수 있는 Node.js(개발 환경 26)와 [기존 서명 키와 인증서 지문](guide.md#개발과-서명)을 사용한다. 버전을 바꿀 때는 `package.json`과 `package-lock.json`의 루트 두 곳을 함께 갱신한다. 직전 공개 ZIP과 같은 이름의 `.sha256` 파일을 `release/`에 보관한다. 직전 버전을 다시 빌드하면 서명이나 내용이 달라질 수 있다.

```sh
npm run test:release
npm run release:zip
```

서명된 앱을 임시 폴더에서 빌드하고 불필요한 확장 속성과 AppleDouble 파일을 제외해 압축한다. 앱 ID, 버전, 아키텍처, 서명, 권한과 내용 검증을 통과하면 `release/`에 ZIP과 SHA-256만 남긴다. 기존 산출물은 덮어쓰지 않는다.

## 차등 업데이트

정규판에서 첫 테스트판으로, 테스트판에서 다음 테스트판으로, 정규판 또는 그 계열의 테스트판에서 다음 정규판으로 차등 패치를 만들 수 있다. 예를 들어 0.2.2의 ZIP을 만든 뒤 0.2.1에서 올리는 패치를 미리 확인하려면 아래 명령을 사용한다.

```sh
npm run release:delta -- --from 0.2.1
npm run release:verify -- --from 0.2.1
```

배포 도구는 임시 폴더에서 이전 앱에 패치를 적용하고 새 ZIP의 서명, 파일별 SHA-256, 권한, 링크와 대조한다. 성공하면 `WWG-0.2.1-to-0.2.2-mac-arm64.delta`와 체크섬을 남긴다. 게시 시 패치가 없으면 자동 생성하고, 있으면 다시 검증한다. 사용자는 이전 ZIP을 보관할 필요가 없다.

- 패치 작업은 [Sparkle 2.9.5 공식 압축 파일](https://github.com/sparkle-project/Sparkle/releases/tag/2.9.5)의 크기와 SHA-256을 [고정값](../scripts/mac-release/sparkle.mjs)과 대조한 뒤 임시 폴더에서만 BinaryDelta를 실행한다. 오프라인에서는 명령 끝에 `--sparkle /경로/Sparkle-2.9.5.tar.xz`를 붙인다. 같은 검사를 거친다.

## GitHub 게시와 정리

배포할 커밋의 태그를 미리 푸시한다. GitHub CLI로 `bangak684/WWG`에 접근할 수 있어야 한다. 아래 원격 명령은 예시이며 해당 버전을 배포할 때만 실행한다.

- **정규판**은 직전 공개 정규판을 기준으로 한다. 예를 들어 `npm run release:publish -- --from 0.2.0 --patch-from 0.2.11 --confirm v0.3.0`은 0.2.0과 0.2.11용 패치를 모두 만든다. 추가 테스트판이 없으면 `--patch-from`을 생략한다.
- **로컬 전환판 0.2.1 다음 배포**는 `npm run release:publish -- --from 0.2.0 --patch-from 0.2.1 --confirm v0.2.2`를 쓴다. 이때 직전 공개판은 0.2.0이고 패치 출발점은 0.2.1이다. 0.2.1도 GitHub에 공개했다면 `--from 0.2.1`만 쓴다.
- **일반 테스트판**은 직전 공개 빌드를 기준으로 한다. 예를 들어 `npm run release:publish -- --from 0.2.2 --confirm v0.2.3` 또는 `npm run release:publish -- --from 0.3.0 --confirm v0.3.1`을 사용한다.
- **정리**는 새 파일과 다운로드를 확인한 후 별도로 진행한다. 예를 들어 0.2.3 게시 후 `npm run release:cleanup -- --from 0.2.2 --confirm v0.2.2`로 직전 테스트판만 삭제한다. 전체 ZIP만 게시한 버전은 정리할 때도 `--full-only`를 쓴다. 추가 패치를 함께 올린 정규판은 게시할 때와 같은 `--patch-from`을 쓴다. 채널 간 삭제는 차단하고 태그와 로컬 ZIP은 남긴다.

도구가 직전 릴리스와 패치 출발 ZIP, 초안의 첨부 파일명, 업로드 상태, 크기, SHA-256을 검사한다. 테스트판을 [사전 릴리스](https://docs.github.com/en/rest/releases/releases#update-a-release)로 게시할 때는 최신 정규판 지정을 유지한다. 공개 후에는 해당 채널의 최신판과 파일을 다시 확인한다.

앱의 정규 채널은 최신 정규 릴리스만 확인한다. 테스트 채널은 최근 릴리스 최대 100개에서 최신 정규판과 같은 계열의 가장 높은 테스트 번호를 선택한다. 새 정규판이 나오면 지난 계열의 테스트는 제외한다. 1.0.0부터는 정규판을 받는다.

## 호환 기준

[Electron 45.7.0의 autoUpdater](https://github.com/electron/electron/blob/v45.7.0/docs/api/auto-updater.md#macos)와 [고정 의존성](https://github.com/electron/electron/blob/v45.7.0/DEPS)에 맞춘다. [Squirrel.Mac의 규칙](https://github.com/Squirrel/Squirrel.Mac/blob/fffea30e4a339a7f7d69a3391314b72548d209bd/README.md#server-support)에 따라 서명 전에 그룹과 기타 사용자의 쓰기 권한을 제거한다. [BinaryDelta](https://github.com/sparkle-project/Sparkle/blob/79bc9e872948e47877e76f194cb0c8e0412b0b90/BinaryDelta/main.swift)는 호환 형식 3·4 중 `create --version 4 --compression lzma`를 쓰며 bzip2는 제외한다. 출발 앱의 `CFBundleVersion`이 다르거나 패치가 실패하면 전체 ZIP으로 진행한다.
