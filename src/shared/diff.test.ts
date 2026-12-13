import { expect, test } from 'vitest'
import { parseDiff } from './diff'

const OUT = `diff --git a/a.txt b/a.txt
index 1111111..2222222 100644
--- a/a.txt
+++ b/a.txt
@@ -1,3 +1,3 @@ 함수
 하나
-둘
+2
 셋
@@ -10,2 +10,3 @@
 열
+열하나
 열둘
\\ No newline at end of file
`

test('머리말을 건너뛰고 줄 번호를 매긴다', () => {
  const { binary, lines, truncated } = parseDiff(OUT)
  expect(binary).toBe(false)
  expect(truncated).toBe(false)
  expect(lines.map((l) => [l.kind, l.text, l.oldNo, l.newNo])).toEqual([
    ['hunk', '@@ -1,3 +1,3 @@ 함수', null, null],
    ['ctx', '하나', 1, 1],
    ['del', '둘', 2, null],
    ['add', '2', null, 2],
    ['ctx', '셋', 3, 3],
    ['hunk', '@@ -10,2 +10,3 @@', null, null],
    ['ctx', '열', 10, 10],
    ['add', '열하나', null, 11],
    ['ctx', '열둘', 11, 12],
    ['note', '\\ No newline at end of file', null, null],
  ])
})

test('머리말의 ---, +++ 줄을 바뀐 줄로 읽지 않는다', () => {
  const { lines } = parseDiff('--- /dev/null\n+++ b/new.txt\n@@ -0,0 +1 @@\n+--- 내용\n')
  expect(lines.map((l) => [l.kind, l.text])).toEqual([['hunk', '@@ -0,0 +1 @@'], ['add', '--- 내용']])
})

test('바이너리 파일을 알아본다', () => {
  expect(parseDiff('diff --git a/i.png b/i.png\nindex 1..2 100644\nBinary files a/i.png and b/i.png differ\n')).toEqual({ binary: true, lines: [], truncated: false })
})

test('줄 수 한도를 넘으면 자른다', () => {
  const out = '@@ -0,0 +1,5 @@\n' + ['a', 'b', 'c', 'd', 'e'].map((x) => `+${x}`).join('\n') + '\n'
  const { lines, truncated } = parseDiff(out, 3)
  expect(truncated).toBe(true)
  expect(lines).toHaveLength(3)
  expect(parseDiff(out, 6).truncated).toBe(false)
})

test('빈 출력', () => {
  expect(parseDiff('')).toEqual({ binary: false, lines: [], truncated: false })
})
