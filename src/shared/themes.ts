// 색 테마. 화면의 모든 색은 여기서 나온다(styles.css는 변수 이름만 쓴다).
// 색은 역할로 나눈다: 바탕 3단(bg < surface < raised), 글(ink, muted), 강조(accent: 주 단추·포커스·링크), 상태(run, wait, err).
// 상태 색은 뜻이 같아야 해서 모든 테마가 같이 쓴다. 강조 색은 상태 색(초록·주황·빨강)과 헷갈리지 않는 색으로 잡는다.
export type Tokens = {
  bg: string
  surface: string // 왼쪽 목록과 오른쪽 요약
  raised: string // 입력 칸, 카드, 대화 상자
  line: string
  ink: string
  muted: string
  hover: string
  selected: string
  accent: string
  accentInk: string // 강조 색 위의 글
  accentSoft: string // 사용자 글의 바탕
  run: string
  wait: string
  waitInk: string
  idle: string
  err: string
}
type Palette = Omit<Tokens, 'run' | 'wait' | 'waitInk' | 'idle' | 'err'>
export type Theme = { id: string; name: string; light: Palette; dark: Palette }
export type Mode = 'system' | 'light' | 'dark'
export type Look = { theme: string; mode: Mode }

const STATE = {
  light: { run: '#147548', wait: '#c2700c', waitInk: '#211300', idle: '#9aa19b', err: '#c7372b' },
  dark: { run: '#3fbf7f', wait: '#f0a13a', waitInk: '#2b1a02', idle: '#6f7771', err: '#f47a6e' },
}

// 기본 모습(WWG) 하나와, 다른 프로그램의 익숙한 모습을 딴 테마들. 색 값은 각 프로그램의 공개된 화면을 보고 이 앱의 역할에 맞춰 새로 잡았다
export const THEMES: Theme[] = [
  {
    id: 'wwg',
    name: 'WWG',
    light: { bg: '#f4f5f2', surface: '#fbfcfa', raised: '#ffffff', line: '#dcdfd8', ink: '#1c201d', muted: '#5a615a', hover: '#e9ebe6', selected: '#dde2da', accent: '#1c201d', accentInk: '#f4f5f2', accentSoft: '#e3e7df' },
    dark: { bg: '#141714', surface: '#191d1a', raised: '#1f2420', line: '#2b312c', ink: '#e3e7e3', muted: '#979f99', hover: '#212622', selected: '#2b322d', accent: '#e3e7e3', accentInk: '#141714', accentSoft: '#262c27' },
  },
  {
    id: 'claude', // 크림색 바탕과 점토색 강조
    name: 'Claude',
    light: { bg: '#faf9f5', surface: '#f5f4ed', raised: '#ffffff', line: '#e3e0d5', ink: '#1f1e1d', muted: '#5e5d59', hover: '#efede4', selected: '#e8e5da', accent: '#ad4f2e', accentInk: '#ffffff', accentSoft: '#f0eee6' },
    dark: { bg: '#262624', surface: '#1f1e1d', raised: '#30302e', line: '#3f3e3b', ink: '#f3f1ea', muted: '#b0aea5', hover: '#2a2927', selected: '#353432', accent: '#e2896a', accentInk: '#1f1208', accentSoft: '#3a3835' },
  },
  {
    id: 'chatgpt', // 색 없는 흰 바탕·짙은 회색 바탕
    name: 'ChatGPT',
    light: { bg: '#ffffff', surface: '#f9f9f9', raised: '#ffffff', line: '#e5e5e5', ink: '#0d0d0d', muted: '#5d5d5d', hover: '#efefef', selected: '#e7e7e7', accent: '#0d0d0d', accentInk: '#ffffff', accentSoft: '#f4f4f4' },
    dark: { bg: '#212121', surface: '#171717', raised: '#2f2f2f', line: '#3b3b3b', ink: '#ececec', muted: '#b4b4b4', hover: '#282828', selected: '#333333', accent: '#ececec', accentInk: '#0d0d0d', accentSoft: '#303030' },
  },
  {
    id: 'gemini', // 푸른 기가 도는 옆 칸과 파란 강조
    name: 'Gemini',
    light: { bg: '#ffffff', surface: '#f0f4f9', raised: '#ffffff', line: '#dce3ec', ink: '#1f1f1f', muted: '#575b5f', hover: '#e5ebf2', selected: '#d3e3fd', accent: '#0b57d0', accentInk: '#ffffff', accentSoft: '#e9eef6' },
    dark: { bg: '#131314', surface: '#1e1f20', raised: '#282a2c', line: '#3a3d40', ink: '#e3e3e3', muted: '#a9adb2', hover: '#27292b', selected: '#1f3760', accent: '#a8c7fa', accentInk: '#062e6f', accentSoft: '#2a2d33' },
  },
  {
    id: 'cursor', // 무채색 바탕과 옅은 청록 강조
    name: 'Cursor',
    light: { bg: '#fcfcfc', surface: '#f3f3f3', raised: '#ffffff', line: '#e1e1e1', ink: '#141414', muted: '#5c5c5c', hover: '#eaeaea', selected: '#e0e0e0', accent: '#206595', accentInk: '#ffffff', accentSoft: '#ededed' },
    dark: { bg: '#181818', surface: '#141414', raised: '#222222', line: '#2e2e2e', ink: '#e4e4e4', muted: '#9a9a9a', hover: '#1f1f1f', selected: '#2a2a2a', accent: '#88c0d0', accentInk: '#0c1c21', accentSoft: '#262626' },
  },
  {
    id: 'github', // 남색 바탕과 파란 강조
    name: 'GitHub',
    light: { bg: '#ffffff', surface: '#f6f8fa', raised: '#ffffff', line: '#d1d9e0', ink: '#1f2328', muted: '#59636e', hover: '#eaeef2', selected: '#dbe9f9', accent: '#0969da', accentInk: '#ffffff', accentSoft: '#ddf4ff' },
    dark: { bg: '#0d1117', surface: '#151b23', raised: '#212830', line: '#3d444d', ink: '#f0f6fc', muted: '#9198a1', hover: '#1c232c', selected: '#1f2d40', accent: '#4493f8', accentInk: '#010409', accentSoft: '#152238' },
  },
  {
    id: 'vscode', // 편집기의 회색 바탕과 파란 강조
    name: 'VS Code',
    light: { bg: '#ffffff', surface: '#f8f8f8', raised: '#ffffff', line: '#e5e5e5', ink: '#3b3b3b', muted: '#616161', hover: '#f0f0f0', selected: '#e4e6f1', accent: '#005fb8', accentInk: '#ffffff', accentSoft: '#e8f1fb' },
    dark: { bg: '#1f1f1f', surface: '#181818', raised: '#2b2b2b', line: '#3c3c3c', ink: '#d4d4d4', muted: '#a6a6a6', hover: '#242424', selected: '#04395e', accent: '#4daafc', accentInk: '#04121f', accentSoft: '#252f3a' },
  },
]

export const MODES: Mode[] = ['system', 'light', 'dark']
export const DEFAULT_LOOK: Look = { theme: 'wwg', mode: 'system' }

export function isLook(v: unknown): v is Look {
  const l = v as Record<string, unknown> | null
  return typeof l === 'object' && l !== null && THEMES.some((t) => t.id === l.theme) && MODES.includes(l.mode as Mode)
}

// 모르는 테마는 기본 테마로 본다
export function tokensOf(theme: string, dark: boolean): Tokens {
  const t = THEMES.find((x) => x.id === theme) ?? THEMES[0]
  return dark ? { ...t.dark, ...STATE.dark } : { ...t.light, ...STATE.light }
}

const luminance = (hex: string): number => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

// WCAG 대비. #rrggbb 두 색
export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}
