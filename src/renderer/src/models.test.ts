import { expect, test } from 'vitest'
import { changeHidden, hiddenModels, modelGroups, modelOptions, visibleModels } from './models'

const model = (value: string, displayName = value) => ({ value, displayName, supportsAutoMode: false })
const opus = model('opus[1m]', 'Opus')
const one = model('a/one', '첫 모델')
const two = model('b/two')
const three = model('a/more/three')
const models = [one, two, opus, three]

test('선택값이 같으면 한 줄에서 모든 이름을 검색하고 원래 모델 정보와 순서를 보존한다', () => {
  const original = { ...one, supportsAutoMode: true, resolvedModel: 'resolved' }
  const result = modelOptions([original, two, model(one.value, '다른 별명'), { ...one }])
  expect(result).toEqual([{ ...original, displayName: '첫 모델 · 다른 별명' }, two])
  expect(modelGroups(result, '다른 별명')[0].matches[0].value).toBe(one.value)
  expect(original.displayName).toBe('첫 모델')
  expect(modelOptions(models)).toBe(models)
})

test('같은 한글 이름을 쓰는 DeepSeek 제공자마다 실제 선택값과 숨김 상태를 구분한다', () => {
  const a = model('["a","r1"]', '추론')
  const b = model('["b","r1"]', '추론'.normalize('NFD'))
  const result = modelOptions([a, b])
  expect(result.map(m => m.displayName)).toEqual(['추론 · a / r1', '추론 · b / r1'])
  expect(result.map(m => m.value)).toEqual([a.value, b.value])
  expect(visibleModels(result, [a.value], undefined)).toEqual([result[1]])
})

test('같은 모델 값도 사용 CLI와 Claude 연결마다 따로 숨긴다', () => {
  const settings = { hidden: { 'claude:p-1': [opus.value], opencode: [one.value] } }
  expect(hiddenModels(settings, 'claude:p-1')).toEqual([opus.value])
  expect(hiddenModels(settings, 'claude:login')).toEqual([])
  expect(hiddenModels(settings, 'opencode')).toEqual([one.value])
  expect(hiddenModels(settings, 'constructor')).toEqual([])
})

test('켠 모델과 지금 쓰는 모델만 남기고 새 모델은 기본으로 보인다', () => {
  const hidden = [one.value, opus.value, two.value]
  expect(visibleModels(models, hidden, { ...opus })).toEqual([opus, three])
  expect(visibleModels(models, hidden, undefined)).toEqual([three])
  expect(visibleModels(models, models.map((m) => m.value), two)).toEqual([two])
})

test('첫 빗금 앞을 묶음으로 쓰고 이름이나 값으로 찾아도 묶음 전체를 기억한다', () => {
  expect(modelGroups(models, '').map(({ name, all }) => [name, all])).toEqual([['a', [one, three]], ['b', [two]], ['', [opus]]])
  expect(modelGroups(models, ' 첫 ')).toEqual([{ name: 'a', all: [one, three], matches: [one] }])
  expect(modelGroups(models, 'THREE')[0].matches).toEqual([three])
  expect(modelGroups(models, '첫'.normalize('NFD'))[0].matches).toEqual([one])
  expect(modelGroups(models, '없음')).toEqual([])
})

test('찾는 중에도 전체와 묶음을 각각 한 번에 켜고 끈다', () => {
  const group = modelGroups(models, '첫')[0]
  const off = changeHidden([], models, false)
  expect(off).toEqual(models.map((m) => m.value))
  expect(changeHidden(off, group.all, true)).toEqual([two.value, opus.value])
  expect(changeHidden([two.value, one.value], group.all, false)).toEqual([two.value, one.value, three.value])
  expect(changeHidden(off, models, true)).toEqual([])
})
