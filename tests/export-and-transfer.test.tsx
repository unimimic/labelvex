// @vitest-environment happy-dom
import '@testing-library/jest-dom/vitest'
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor
} from '@testing-library/react'
import React from 'react'
import { Provider } from 'react-redux'
import { afterEach, describe, expect, test, vi } from 'vitest'

import { setExportProgressDetail } from '@renderer/features/export/exportSlice'
import { setWorkspaceDirectory } from '@renderer/features/workspace/workspaceSlice'
import { formatTransferNotice, useFileTransfer } from '@renderer/hooks/useFileTransfer'
import Export from '@renderer/pages/export'
import { createAppStore } from '@renderer/store'
import type { ExportDatasetResponse, WindowApi } from '@shared/contracts'

function createMockApi(overrides?: Partial<WindowApi>): WindowApi {
  return {
    selectDirectory: vi.fn(async () => null),
    selectDirectories: vi.fn(async () => null),
    openFilesDirectory: vi.fn(async () => ({ canceled: true, dir: '', files: [], warnings: [] })),
    openAnalysisDirectory: vi.fn(async () => ({ canceled: true, dir: '', warnings: [] })),
    queryAnalysisDrilldown: vi.fn(async () => ({
      ok: true,
      files: [],
      totalMatched: 0,
      truncated: false
    })),
    openAnalysisDrilldownInWorkspace: vi.fn(async () => ({ ok: true, dir: '', files: [] })),
    runAnalysisHealthCheck: vi.fn(async () => ({
      ok: true,
      scannedImages: 0,
      scannedJsonFiles: 0,
      affectedImagesCount: 0,
      errorCount: 0,
      warningCount: 0,
      infoCount: 0,
      countsByRule: {},
      consistencyFindings: [],
      issues: [],
      totalIssues: 0,
      truncated: false
    })),
    openAnalysisFilesInWorkspace: vi.fn(async () => ({ ok: true, dir: '', files: [] })),
    getLabel: vi.fn(async () => ({ ok: true })),
    saveLabel: vi.fn(async () => ({ ok: true })),
    copyImg: vi.fn(async () => ({
      summary: { succeeded: 0, skipped: 0, conflicts: [], failed: [] }
    })),
    moveImg: vi.fn(async () => ({
      summary: { succeeded: 0, skipped: 0, conflicts: [], failed: [], movedSrcPaths: [] },
      movedSrcPaths: []
    })),
    getSaveSetting: vi.fn(async () => []),
    saveSetting: vi.fn(async () => ({ ok: true })),
    getAppPreferences: vi.fn(async () => ({ autoSaveEmptyLabel: false })),
    saveAppPreferences: vi.fn(async () => ({ ok: true })),
    exportDataset: vi.fn(async () => ({ success: true, message: '成功導出 2 個文件' })),
    cancelExport: vi.fn(async () => ({ canceled: true })),
    onExportProgress: vi.fn(() => () => undefined),
    getUpdateState: vi.fn(async () => ({
      status: 'idle' as const,
      canAutoUpdate: false,
      currentVersion: '0.1.0'
    })),
    checkForUpdates: vi.fn(async () => ({ ok: true })),
    downloadUpdate: vi.fn(async () => ({ ok: true })),
    installUpdate: vi.fn(async () => ({ ok: true })),
    openUpdateReleasePage: vi.fn(async () => ({ ok: true })),
    onUpdateStateChanged: vi.fn(() => () => undefined),
    onBeforeAppClose: vi.fn(() => () => undefined),
    confirmAppCloseReady: vi.fn(),
    closeWindow: vi.fn(),
    maximizeWindow: vi.fn(),
    minimizeWindow: vi.fn(),
    reportLog: vi.fn(),
    ...overrides
  }
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('Export page UI & exportSlice cancel handling', () => {
  test('selects directories, displays YOLO rectangle hint, tracks progress, and completes export', async () => {
    let resolveExport!: (res: ExportDatasetResponse) => void
    const exportDataset = vi.fn(
      () =>
        new Promise<ExportDatasetResponse>((resolve) => {
          resolveExport = resolve
        })
    )
    const selectDirectory = vi
      .fn<() => Promise<string | null>>()
      .mockResolvedValueOnce('/data/src')
      .mockResolvedValueOnce('/data/out')

    Object.defineProperty(window, 'api', {
      value: createMockApi({ selectDirectory, exportDataset }),
      configurable: true
    })

    const store = createAppStore({ persistLabels: () => undefined })
    render(
      <Provider store={store}>
        <Export />
      </Provider>
    )

    expect(screen.getByText(/僅匯出矩形框/)).toBeInTheDocument()

    const browseButtons = screen.getAllByRole('button', { name: 'Browse' })
    fireEvent.click(browseButtons[0])
    await waitFor(() => {
      expect(screen.getByDisplayValue('/data/src')).toBeInTheDocument()
    })

    fireEvent.click(browseButtons[1])
    await waitFor(() => {
      expect(screen.getByDisplayValue('/data/out')).toBeInTheDocument()
    })

    fireEvent.click(screen.getByRole('button', { name: /Export Dataset/i }))
    await waitFor(() => {
      expect(screen.getByRole('progressbar', { name: 'Export progress' })).toBeInTheDocument()
    })

    act(() => {
      store.dispatch(
        setExportProgressDetail({
          stage: 'processing',
          totalFiles: 4,
          processedFiles: 2,
          currentFile: 'img_02.json',
          message: '處理中... 2/4'
        })
      )
    })

    expect(screen.getByText('50%')).toBeInTheDocument()
    expect(screen.getByText('目前檔案：img_02.json')).toBeInTheDocument()

    act(() => {
      resolveExport({
        success: true,
        message: '成功導出 4 個文件（共 2 個類別）',
        processedFiles: 4,
        warnings: ['已略過非矩形標註']
      })
    })

    await waitFor(() => {
      expect(screen.getByText(/成功導出 4 個文件/)).toBeInTheDocument()
      expect(screen.getByText(/警告 1 項/)).toBeInTheDocument()
    })
  })

  test('handles cancelExport returning canceled=false cleanly and surfaces export failure', async () => {
    let resolveExport!: (res: ExportDatasetResponse) => void
    const exportDataset = vi.fn(
      () =>
        new Promise<ExportDatasetResponse>((resolve) => {
          resolveExport = resolve
        })
    )
    const cancelExport = vi
      .fn<() => Promise<{ canceled: boolean }>>()
      .mockResolvedValueOnce({ canceled: false })
      .mockResolvedValueOnce({ canceled: true })

    const selectDirectory = vi
      .fn<() => Promise<string | null>>()
      .mockResolvedValueOnce('/data/src')
      .mockResolvedValueOnce('/data/out')

    Object.defineProperty(window, 'api', {
      value: createMockApi({ selectDirectory, exportDataset, cancelExport }),
      configurable: true
    })

    const store = createAppStore({ persistLabels: () => undefined })
    render(
      <Provider store={store}>
        <Export />
      </Provider>
    )

    fireEvent.click(screen.getByPlaceholderText('Click Browse to select source directory'))
    await waitFor(() => expect(screen.getByDisplayValue('/data/src')).toBeInTheDocument())
    fireEvent.click(screen.getByPlaceholderText('Click Browse to select export destination'))
    await waitFor(() => expect(screen.getByDisplayValue('/data/out')).toBeInTheDocument())

    fireEvent.click(screen.getByRole('button', { name: /Export Dataset/i }))
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /取消匯出/ })).toBeInTheDocument()
    })

    // First cancel returns canceled=false -> isCanceling resets so user can retry canceling
    fireEvent.click(screen.getByRole('button', { name: /取消匯出/ }))
    await waitFor(() => {
      expect(cancelExport).toHaveBeenCalledTimes(1)
      expect(store.getState().export.isCanceling).toBe(false)
    })

    // Second cancel succeeds
    fireEvent.click(screen.getByRole('button', { name: /取消匯出/ }))
    await waitFor(() => {
      expect(cancelExport).toHaveBeenCalledTimes(2)
      expect(store.getState().export.isCanceling).toBe(true)
    })

    act(() => {
      resolveExport({
        success: false,
        canceled: true,
        processedFiles: 1,
        error: '已取消匯出'
      })
    })

    await waitFor(() => {
      expect(screen.getByText('匯出已取消（已完成 1 個文件）')).toBeInTheDocument()
    })
  })
})

describe('useFileTransfer hook & formatTransferNotice', () => {
  test('formatTransferNotice includes skipped, conflicts, and failures', () => {
    expect(
      formatTransferNotice('複製', {
        succeeded: 2,
        skipped: 1,
        conflicts: ['/dst/a.jpg'],
        failed: [{ src: '/src/b.jpg', error: '權限不足' }]
      })
    ).toBe('複製完成：成功 2 筆、跳過（同目錄）1 筆、同名衝突跳過 1 筆、失敗 1 筆（權限不足）')
  })

  test('handles empty pairs, copy warnings, move active image cleanup, and error recovery', async () => {
    const copyImg = vi.fn(async () => ({
      summary: {
        succeeded: 1,
        skipped: 0,
        conflicts: ['/dst/dup.jpg'],
        failed: []
      }
    }))
    const moveImg = vi.fn(async () => ({
      summary: {
        succeeded: 1,
        skipped: 0,
        conflicts: [],
        failed: [],
        movedSrcPaths: ['/ws/a.jpg']
      },
      movedSrcPaths: ['/ws/a.jpg']
    }))

    Object.defineProperty(window, 'api', {
      value: createMockApi({ copyImg, moveImg }),
      configurable: true
    })

    const store = createAppStore({ persistLabels: () => undefined })
    store.dispatch(
      setWorkspaceDirectory({
        dir: '/ws',
        files: [
          { fullpath: '/ws/a.jpg', relativePath: 'a.jpg', fileName: 'a.jpg', classes: [] },
          { fullpath: '/ws/b.jpg', relativePath: 'b.jpg', fileName: 'b.jpg', classes: [] }
        ]
      })
    )

    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <Provider store={store}>{children}</Provider>
    )

    const onStatusMessage = vi.fn()
    const clearCanvasObjects = vi.fn()
    const resetActiveDocumentRefs = vi.fn()
    const flushSave = vi.fn(async () => true)
    const currentImgPathRef = { current: '/ws/a.jpg' }

    // 1) Empty pairs -> prompts user without opening dialog
    const emptyHook = renderHook(
      () =>
        useFileTransfer({
          transferPairs: [],
          currentDir: '/ws',
          currentImgPathRef,
          flushSave,
          clearCanvasObjects,
          resetActiveDocumentRefs,
          onStatusMessage
        }),
      { wrapper }
    )
    act(() => {
      emptyHook.result.current.handleRequestTransfer('copy')
    })
    expect(emptyHook.result.current.pendingTransfer).toBeNull()
    expect(onStatusMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'info', text: expect.stringContaining('複製') })
    )

    // 2) Copy with conflict -> warning notice
    const hook = renderHook(
      () =>
        useFileTransfer({
          transferPairs: [{ src: '/ws/a.jpg', tar: '/dst' }],
          currentDir: '/ws',
          currentImgPathRef,
          flushSave,
          clearCanvasObjects,
          resetActiveDocumentRefs,
          onStatusMessage
        }),
      { wrapper }
    )

    act(() => {
      hook.result.current.handleRequestTransfer('copy')
    })
    expect(hook.result.current.pendingTransfer?.mode).toBe('copy')

    await act(async () => {
      await hook.result.current.handleConfirmTransfer()
    })
    expect(copyImg).toHaveBeenCalledTimes(1)
    expect(onStatusMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({
        type: 'warning',
        text: expect.stringContaining('同名衝突跳過 1 筆')
      })
    )

    // 3) Move active image -> clears canvas, resets refs, removes file from workspace
    act(() => {
      hook.result.current.handleRequestTransfer('move')
    })
    await act(async () => {
      await hook.result.current.handleConfirmTransfer()
    })
    expect(moveImg).toHaveBeenCalledTimes(1)
    expect(clearCanvasObjects).toHaveBeenCalledTimes(1)
    expect(resetActiveDocumentRefs).toHaveBeenCalledTimes(1)
    expect(store.getState().workspace.files.map((f) => f.path)).toEqual(['/ws/b.jpg'])

    // 4) Move IPC error -> surfaces error notice and clears dialog
    moveImg.mockRejectedValueOnce(new Error('磁碟空間不足'))
    act(() => {
      hook.result.current.handleRequestTransfer('move')
    })
    await act(async () => {
      await hook.result.current.handleConfirmTransfer()
    })
    expect(onStatusMessage).toHaveBeenLastCalledWith({
      type: 'error',
      text: '移動失敗：磁碟空間不足'
    })
    expect(hook.result.current.isTransferring).toBe(false)
    expect(hook.result.current.pendingTransfer).toBeNull()
  })
})
