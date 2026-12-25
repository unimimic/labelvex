// @vitest-environment happy-dom
import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'

import { TooltipProvider } from '@renderer/components/ui/tooltip'
import { ChangelogDialog } from '@renderer/components/widgets/changelog-dialog'
import {
  CHANGELOG_LAST_SEEN_KEY,
  checkVersionUpdate,
  getAppVersion,
  getRawChangelog,
  markVersionSeen,
  parseChangelog,
  tokenizeInlineCode
} from '@renderer/lib/changelog'

beforeEach(() => {
  window.localStorage.clear()
})

afterEach(() => {
  cleanup()
  window.localStorage.clear()
})

describe('changelog parser and version tracking', () => {
  test('parses releases, skips empty unreleased sections, and parses real bundled CHANGELOG.md', () => {
    const sample = [
      '# 更新日誌',
      '',
      '## [未發布]',
      '',
      '## [0.1.0] - 2026-12-21',
      '',
      '### 新增',
      '- 支援多邊形（`P`）標註工具。',
      '',
      '### 修復',
      '- 修正偶發的快捷鍵衝突。',
      '',
      '## [0.0.6] - 2024-12-01',
      '- 無分類的舊版紀錄項目。'
    ].join('\n')

    const parsed = parseChangelog(sample)
    expect(parsed).toHaveLength(2)
    expect(parsed[0]).toEqual({
      version: '0.1.0',
      date: '2026-12-21',
      isUnreleased: false,
      sections: [
        { title: '新增', items: ['支援多邊形（`P`）標註工具。'] },
        { title: '修復', items: ['修正偶發的快捷鍵衝突。'] }
      ]
    })
    expect(parsed[1].sections[0]).toEqual({
      title: '變更',
      items: ['無分類的舊版紀錄項目。']
    })

    // Also verify build-time injected globals from package.json and CHANGELOG.md
    expect(getAppVersion()).toMatch(/^\d+\.\d+\.\d+/)
    const bundledReleases = parseChangelog(getRawChangelog())
    expect(bundledReleases.length).toBeGreaterThan(0)
    expect(bundledReleases.some((release) => release.version === getAppVersion())).toBe(true)
  })

  test('tokenizes inline code spans safely and preserves unbalanced backticks as plain text', () => {
    expect(tokenizeInlineCode('使用 `P` 或 `O` 標註')).toEqual([
      { type: 'text', value: '使用 ' },
      { type: 'code', value: 'P' },
      { type: 'text', value: ' 或 ' },
      { type: 'code', value: 'O' },
      { type: 'text', value: ' 標註' }
    ])
    expect(tokenizeInlineCode('未成對的 `反引號')).toEqual([
      { type: 'text', value: '未成對的 `反引號' }
    ])
    expect(tokenizeInlineCode('純文字內容')).toEqual([{ type: 'text', value: '純文字內容' }])
  })

  test('records baseline on first run and detects upgrades cleanly', () => {
    const first = checkVersionUpdate('0.1.0', window.localStorage)
    expect(first).toEqual({ hasNewVersion: false, previousVersion: null })
    expect(window.localStorage.getItem(CHANGELOG_LAST_SEEN_KEY)).toBe('0.1.0')

    const same = checkVersionUpdate('0.1.0', window.localStorage)
    expect(same).toEqual({ hasNewVersion: false, previousVersion: null })

    const upgraded = checkVersionUpdate('0.2.0', window.localStorage)
    expect(upgraded).toEqual({ hasNewVersion: true, previousVersion: '0.1.0' })

    markVersionSeen('0.2.0', window.localStorage)
    expect(window.localStorage.getItem(CHANGELOG_LAST_SEEN_KEY)).toBe('0.2.0')
    expect(checkVersionUpdate('0.2.0', null)).toEqual({
      hasNewVersion: false,
      previousVersion: null
    })
  })
})

describe('ChangelogDialog UI', () => {
  const sampleMarkdown = [
    '# 更新日誌',
    '',
    '## [0.1.0] - 2026-12-21',
    '### 新增',
    '- 內建 `CHANGELOG.md` 檢視器。',
    '### 修復',
    '- 修正畫布縮放問題。',
    '',
    '## [封存版（0.0.6 及以前）]',
    '### 說明',
    '- 早期版本已封存。'
  ].join('\n')

  test('stays closed on fresh install and opens when clicking the sidebar button', () => {
    render(
      <TooltipProvider>
        <ChangelogDialog currentVersion="0.1.0" rawChangelog={sampleMarkdown} />
      </TooltipProvider>
    )

    expect(screen.queryByText('LabelVex 更新日誌')).not.toBeInTheDocument()
    expect(window.localStorage.getItem(CHANGELOG_LAST_SEEN_KEY)).toBe('0.1.0')

    fireEvent.click(screen.getByRole('button', { name: '更新日誌' }))

    expect(screen.getByText('LabelVex 更新日誌')).toBeInTheDocument()
    expect(screen.getByText('目前版本')).toBeInTheDocument()
    expect(screen.getByText('CHANGELOG.md')).toBeInTheDocument()
    expect(screen.getByText('封存版（0.0.6 及以前）')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '關閉' })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '關閉' }))
    expect(screen.queryByText('LabelVex 更新日誌')).not.toBeInTheDocument()
  })

  test('auto-opens with upgrade banner when upgrading from an older version and clears unread state on close', () => {
    window.localStorage.setItem(CHANGELOG_LAST_SEEN_KEY, '0.0.6')

    render(
      <TooltipProvider>
        <ChangelogDialog currentVersion="0.1.0" rawChangelog={sampleMarkdown} />
      </TooltipProvider>
    )

    expect(screen.getByText('LabelVex 更新日誌')).toBeInTheDocument()
    expect(screen.getByText('v0.0.6')).toBeInTheDocument()
    expect(screen.getByLabelText('有新版更新內容')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '我知道了' }))

    expect(screen.queryByText('LabelVex 更新日誌')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('有新版更新內容')).not.toBeInTheDocument()
    expect(window.localStorage.getItem(CHANGELOG_LAST_SEEN_KEY)).toBe('0.1.0')
  })

  test('renders fallback message when changelog content is empty', () => {
    render(
      <TooltipProvider>
        <ChangelogDialog currentVersion="0.1.0" rawChangelog="" />
      </TooltipProvider>
    )

    fireEvent.click(screen.getByRole('button', { name: '更新日誌' }))
    expect(screen.getByText('目前尚無更新日誌內容。')).toBeInTheDocument()
  })
})
