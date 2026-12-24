# Apple Silicon용 WWG 릴리스

공개판은 [0.0.6](https://github.com/bangak684/WWG/releases/tag/v0.0.6)이다. 0.0.5에는 내용이 서로 다른 로컬 빌드가 있어 0.0.4 공개판과 0.0.5 모두 전체 ZIP으로 0.0.6에 업데이트한다. 다음 차등 패치의 기준은 0.0.6 공개 ZIP이다. 사용자 Mac에서는 설치된 앱의 복사본을 쓰므로 이전 ZIP이 필요 없다.

## 로컬 준비

배포 담당자는 Apple Silicon Mac에서 [기존 서명 키와 인증서 지문](guide.md#개발과-서명)을 사용한다. 버전을 바꿀 때는 `package.json`과 `package-lock.json`의 루트 두 곳을 함께 갱신한다. 직전 공개 ZIP과 같은 이름의 `.sha256` 파일을 `release/`에 보관한다. 직전 버전을 다시 빌드하면 서명이나 내용이 달라질 수 있다.
다음 버전을 0.0.7로 올린 경우 아래 순서로 준비한다.

```sh
npm run test:release
npm run release:zip
npm run release:delta -- --from 0.0.6
```

- `release:zip`은 기존 `npm run package`의 출력 폴더를 임시 경로로 지정한다. 불필요한 확장 속성과 AppleDouble 파일을 제외하고 압축한다. 서명과 압축 해제 검증을 통과하면 `release/WWG-0.0.7-mac-arm64.zip`과 `.zip.sha256`을 남긴다. 일반 개발용 `npm run package`를 따로 실행할 필요가 없다.
- `release:delta`는 두 ZIP의 해시와 앱 ID, 버전, arm64, 서명 인증서·지정 요구사항, 앱과 도우미의 권한을 확인한다. 패치를 임시 폴더에 적용한 뒤 서명과 파일별 SHA-256, 링크, 권한을 새 ZIP의 앱과 대조한다. 통과하면 `release/WWG-0.0.6-to-0.0.7-mac-arm64.delta`와 `.delta.sha256`을 남기고 바이트 수와 절감률을 출력한다.
- 기존 산출물은 덮어쓰지 않는다. `npm run release:verify`는 현재 ZIP을, `npm run release:verify -- --from 0.0.6`는 기존 패치까지 다시 검증한다. 손상됐거나 ZIP 이상 크기인 패치는 배포하지 않는다. 패치 단계가 실패해도 전체 ZIP과 체크섬은 그대로 남는다.
- 패치 작업은 [Sparkle 2.9.5 공식 압축 파일](https://github.com/sparkle-project/Sparkle/releases/tag/2.9.5)의 크기와 SHA-256을 [고정값](../scripts/mac-release/sparkle.mjs)과 대조한 뒤 임시 폴더에서만 BinaryDelta를 실행한다. 오프라인에서는 명령 끝에 `--sparkle /경로/Sparkle-2.9.5.tar.xz`를 붙인다. 같은 검사를 거친다.

## GitHub 게시와 정리

아래 명령만 원격 상태를 변경한다. 승인된 정식 태그가 이미 `bangak684/WWG`에 있고 GitHub CLI로 해당 저장소에 접근할 수 있어야 한다. `--confirm`에는 변경할 릴리스의 태그를 쓴다. 게시와 정리는 각각 따로 실행한다.

1. 0.0.7에서 직전 공개판 패치가 검증됐다면 `npm run release:publish -- --from 0.0.6 --confirm v0.0.7`으로 ZIP, 패치, 두 체크섬을 **하나의 최신 정식 릴리스**에 게시한다. 로컬 버전을 건너뛰거나 호환 패치가 없으면 `--full-only`를 붙이고 `--from`에 직전 공개판을 지정한다. 0.0.6 게시에는 `npm run release:publish -- --from 0.0.4 --confirm v0.0.6 --full-only`를 사용한다.
2. 게시 명령은 직전 최신 릴리스를 확인하고, 패치가 있으면 출발 ZIP을 공개 파일과 대조한다. 초안의 파일명·업로드 상태·크기·SHA-256을 검증한 뒤 공개하고 최신 릴리스와 다운로드 주소를 다시 확인한다. 실패하면 초안 또는 공개 상태를 확인하고 이전 릴리스를 유지한다.
3. README와 사용 설명서의 공개판 링크를 새 버전으로 바꾸고 다운로드를 확인한 뒤 정리한다. 0.0.6이 최신일 때는 `npm run release:cleanup -- --from 0.0.4 --confirm v0.0.4 --full-only`, 패치를 포함한 0.0.7이 최신일 때는 `npm run release:cleanup -- --from 0.0.6 --confirm v0.0.6`을 쓴다. 새 릴리스의 모든 첨부 파일을 로컬 검증본과 다시 대조한 뒤 지정한 직전 공개 릴리스만 삭제한다. 태그와 로컬 ZIP은 남긴다.

## 호환 기준

[Electron 45.7.0의 autoUpdater](https://github.com/electron/electron/blob/v45.7.0/docs/api/auto-updater.md#macos)와 [고정 의존성](https://github.com/electron/electron/blob/v45.7.0/DEPS)에 맞춘다. [Squirrel.Mac의 규칙](https://github.com/Squirrel/Squirrel.Mac/blob/fffea30e4a339a7f7d69a3391314b72548d209bd/README.md#server-support)에 따라 서명 전에 그룹과 기타 사용자의 쓰기 권한을 제거한다. [BinaryDelta](https://github.com/sparkle-project/Sparkle/blob/79bc9e872948e47877e76f194cb0c8e0412b0b90/BinaryDelta/main.swift)는 호환 형식 3·4 중 `create --version 4 --compression lzma`를 쓰며 bzip2는 제외한다. 출발 앱의 `CFBundleVersion`이 다르거나 패치가 실패하면 전체 ZIP으로 진행한다.
