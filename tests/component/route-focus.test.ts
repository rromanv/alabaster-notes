import { afterEach, describe, expect, it, vi } from 'vitest'

import { focusHeading, requestHeadingFocus } from '@/lib/route-focus'

/** Late route focus never works against the musician (MR F9, A20). */
function heading(): HTMLElement {
  const element = document.createElement('h1')
  element.tabIndex = -1
  document.body.append(element)
  return element
}

afterEach(() => {
  vi.useRealTimers()
  document.body.innerHTML = ''
})

describe('route focus', () => {
  it('a heading that arrives after the read takes focus', () => {
    requestHeadingFocus('/songs/1')
    const late = heading()
    expect(focusHeading(late, '/songs/1')).toBe(true)
    expect(document.activeElement).toBe(late)
  })

  it('moving focus before the heading arrives cancels the request', () => {
    requestHeadingFocus('/songs/1')
    const button = document.createElement('button')
    document.body.append(button)
    button.focus()
    const late = heading()
    expect(focusHeading(late, '/songs/1')).toBe(false)
    expect(document.activeElement).toBe(button)
  })

  it('a heading for a screen already left never takes focus', () => {
    requestHeadingFocus('/songs/1')
    requestHeadingFocus('/library')
    expect(focusHeading(heading(), '/songs/1')).toBe(false)
  })

  it('a heading that arrives after two seconds leaves focus alone', () => {
    vi.useFakeTimers({ toFake: ['performance'] })
    requestHeadingFocus('/songs/1')
    vi.advanceTimersByTime(2001)
    const late = heading()
    expect(focusHeading(late, '/songs/1')).toBe(false)
    expect(document.activeElement).not.toBe(late)
  })

  it('takes one heading only: a second one for the same screen is left alone', () => {
    requestHeadingFocus('/songs/1')
    expect(focusHeading(heading(), '/songs/1')).toBe(true)
    const second = heading()
    expect(focusHeading(second, '/songs/1')).toBe(false)
  })
})
