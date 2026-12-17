import { createElement, isValidElement, type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test, vi } from 'vitest'
import { Recover } from './Recover'
import { Prose } from './Chat'

vi.mock('./Settings', () => ({}))

test('마크다운 그림은 대체 글이나 이미지라는 이름의 링크로 보인다', () => {
  const html = renderToStaticMarkup(createElement(Prose, { text: '![도표](https://example.com/a) ![](http://example.com/b) ![위험](javascript:bad)' }))
  expect(html).not.toContain('<img')
  expect(html).toContain('<a href="https://example.com/a" target="_blank" rel="noreferrer">도표</a>')
  expect(html).toContain('<a href="http://example.com/b" target="_blank" rel="noreferrer">이미지</a>')
  expect(html).not.toContain('javascript:')
})

test('칸 오류는 원인과 다시 시도를 보이고 전체 오류는 화면을 다시 불러온다', () => {
  const pane = new Recover({ title: '이 대화를 그리지 못했습니다', children: '대화' })
  expect(pane.render()).toBe('대화')
  pane.state = Recover.getDerivedStateFromError(new Error('잘못된 글'))
  const fallback = pane.render()
  const html = renderToStaticMarkup(fallback)
  expect(html).toContain('이 대화를 그리지 못했습니다')
  expect(html).toContain('잘못된 글')
  expect(html).toContain('다시 시도')
  const reset = vi.spyOn(pane, 'setState').mockImplementation(() => {})
  if (!isValidElement<{ children: ReactElement<{ onClick: () => void }>[] }>(fallback)) throw new Error('오류 화면이 없습니다')
  fallback.props.children.at(-1)!.props.onClick()
  expect(reset).toHaveBeenCalledWith({ error: null })
  const app = new Recover({ children: '앱' })
  app.state = pane.state
  expect(renderToStaticMarkup(app.render())).toContain('화면 다시 불러오기')
})
