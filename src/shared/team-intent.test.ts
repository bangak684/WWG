import { expect, test } from 'vitest'
import { inspectionOnly, outsideQuotes, singleLookup } from './team-intent'

test('한 파일의 조회는 직접 처리하고, 여러 범위의 조회는 조사를 허용하되 수정 인계는 하지 않는다',()=>{
  for (const query of [
    '이 파일에 있는 함수 이름을 읽어 줘.', '이 파일의 변수명을 보여 주세요.',
    '현재 설정값을 읽어봐.', '이 파일의 내용을 확인해 줘.', '이 파일의 함수명을 나열해 주세요.',
    'Please list the function names in this file.', 'Read this file.', 'Can you show me the version?',
  ]) {
    expect(inspectionOnly(query),query).toBe(true)
    expect(singleLookup(query),query).toBe(true)
  }
  for (const query of [
    '두 파일의 함수 이름을 읽어 줘.', '여러 파일에서 모델 이름을 찾아봐.', '각 폴더에 있는 설정값을 알려줘.',
    '시작 기록과 종료 기록의 오류 원인을 확인해줘.', 'src/a.ts와 src/b.ts에서 함수 이름을 읽어 줘.',
    'List function names in both files.', 'Please read both folders and list function names.',
    '“모두 수정해”는 로그에 남은 문구야. 두 파일의 마지막 로그를 읽어 줘.',
  ]) {
    expect(inspectionOnly(query),query).toBe(true)
    expect(singleLookup(outsideQuotes(query).trim()),query).toBe(false)
  }
})

test('실제 변경과 그 결과의 확인은 조회 전용으로 바꾸지 않는다',()=>{
  for(const query of [
    '함수 이름을 고치고 확인해 줘.', '첫 파일에 옵션을 추가해. 다음 파일을 읽어 줘.',
    '이 파일에서 함수명을 읽어 보고 둘 다 바꿔줘.', '함수 이름을 바꾼 뒤 목록을 생성해 줘.',
    '로그를 지워 주고 두 파일의 이름을 보여 줘.', '상태를 추가하고 결과를 보여줘.',
    'Read the config and update both files.', 'List both files, then change the function names.',
    'Read the logs. Please fix the error.', 'Read both files and then implement the fix.',
  ]) {
    expect(inspectionOnly(query),query).toBe(false)
    expect(singleLookup(query),query).toBe(false)
  }
})
