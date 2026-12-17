import type { WindowReading } from './context-window'
import type { TurnTokens } from './turn-tokens'

export type ImageUsage = { turn: TurnTokens; context: WindowReading }
export const IMAGE = '@image'
export const IMAGE_TITLE = 'GPT 이미지'
export const RATIOS = ['auto', 'square', 'wide', 'tall'] as const
export type Ratio = typeof RATIOS[number]
export const RATIO_NAMES: Record<Ratio, string> = { auto: '자동', square: '정사각형', wide: '가로', tall: '세로' }
export type GenerationRequest = {
  type: 'generateImage'
  thread?: string
  prompt: string
  ratio: Ratio
  reference?: { job: string; file: string } | { name: string; bytes: Uint8Array }
}
export type ImageStatus = { ready: boolean; message: string }
