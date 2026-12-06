import { describe, expect, it } from 'vitest'
import {
  escapeHtml,
  renderStartupErrorPage
} from '../src/main/startupErrorPage'

describe('escapeHtml', () => {
  it('escapes markup delimiters', () => {
    expect(escapeHtml(`<a href="x">&'`)).toBe('&lt;a href=&quot;x&quot;&gt;&amp;&#39;')
  })
})

describe('renderStartupErrorPage', () => {
  const html = renderStartupErrorPage({
    message: 'unsupported database version 99：请升级应用',
    dataDir: '/Users/u/Library/Application Support/ItsukaComic'
  })

  it('shows the message and the data directory', () => {
    expect(html).toContain('unsupported database version 99：请升级应用')
    expect(html).toContain('数据目录：/Users/u/Library/Application Support/ItsukaComic')
    expect(html).toContain('无法启动')
  })

  it('uses the app palette and both actions', () => {
    expect(html).toContain('#F5EEE2')
    expect(html).toContain('#9F4F48')
    expect(html).toContain('href="itsuka-error://open-data-dir"')
    expect(html).toContain('href="itsuka-error://quit"')
    expect(html).toContain('打开数据目录')
    expect(html).toContain('退出')
  })

  it('is self-contained: no scripts, no external requests', () => {
    expect(html).not.toMatch(/<script/i)
    expect(html).not.toMatch(/https?:\/\//)
    expect(html).toContain("default-src 'none'; style-src 'unsafe-inline'")
  })

  it('escapes error text so it cannot inject markup', () => {
    const injected = renderStartupErrorPage({
      message: '<img src=x onerror="alert(1)">&',
      dataDir: '<b>/tmp</b>'
    })
    expect(injected).not.toContain('<img')
    expect(injected).not.toContain('<b>')
    expect(injected).toContain('&lt;img src=x onerror=&quot;alert(1)&quot;&gt;&amp;')
    expect(injected).toContain('&lt;b&gt;/tmp&lt;/b&gt;')
  })
})
