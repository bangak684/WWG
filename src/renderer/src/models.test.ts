import { expect, test } from 'vitest'
import { changeHidden, hiddenModels, modelGroups, visibleModels } from './models'

const model = (value: string, displayName = value) => ({ value, displayName, supportsAutoMode: false })
const opus = model('opus[1m]', 'Opus')
const one = model('a/one', '첫 모델')
const two = model('b/two')
const three = model('a/more/three')
const models = [one, two, opus, three]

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
