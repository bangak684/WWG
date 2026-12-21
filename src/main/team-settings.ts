import { z } from 'zod'
import { MAX_WORKERS } from '../shared/desk'

const name = z.string().trim().max(180).regex(/^[^\0\r\n]*$/)
export const roleKey = z.string().regex(/^[a-z0-9-]{1,64}$/)
export const rolePlan = z.strictObject({
  id: roleKey, name: name.min(1).max(48), instructions: z.string().trim().min(1).max(4000),
  agent: name.min(1), model: name, effort: name.max(32),
})
const slot = rolePlan.optional()
export const chatTeams = z.strictObject({
  parallel: z.number().int().min(1).max(MAX_WORKERS), limit: z.number().int().min(0).max(2),
  advisor: z.boolean(), backup: z.boolean(),
  overrides: z.strictObject({ build: slot, front: slot, heavy: slot, writer: slot, review: slot, test: slot, advisor: slot, fallback: slot }),
})
