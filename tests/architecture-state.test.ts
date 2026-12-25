import assert from 'node:assert/strict'
import { test } from 'vitest'

import { IPC_EVENT_CHANNELS, IPC_INVOKE_CHANNELS, IPC_SEND_CHANNELS } from '@shared/channels'
import type { WindowApi } from '@shared/contracts'
import { loadAnalysisDirectory } from '@renderer/features/analysis/analysisSlice'
import {
  runExportDataset,
  setExportProgressText,
  setExportSourceDir,
  setExportTargetDir
} from '@renderer/features/export/exportSlice'
import {
  addLabel,
  initLabelList,
  removeLabel,
  setActiveLabel
} from '@renderer/features/settings/settingsSlice'
import {
  addTargetDirs,
  assignFileTargetDir,
  clearFileTargetDir,
  replaceWorkspaceFiles,
  selectTransferPairs,
  selectVisibleFiles,
  setFilterByRegExp,
  setSelectedFilePath,
  setSelectedTargetDirPath,
  setWorkspaceDirectory,
  toggleFilterLabel,
  updateFileClasses
} from '@renderer/features/workspace/workspaceSlice'
import {
  clearBeforeCloseHooks,
  registerBeforeCloseHook,
  runBeforeCloseHooks
} from '@renderer/lib/appCloseRegistry'
import { createAppStore } from '@renderer/store'

function withMockWindowApi(partialApi: Partial<WindowApi>, fn: () => Promise<void>): Promise<void> {
  const globalObj = globalThis as unknown as { window?: unknown }
  const prevWindow = globalObj.window
  globalObj.window = { api: partialApi }
  return fn().finally(() => {
    if (prevWindow === undefined) {
      delete globalObj.window
    } else {
      globalObj.window = prevWindow
    }
  })
}

test('settingsSlice + listenerMiddleware: hydrates without disk write, persists real mutations including empty list, and syncs workspace label filters', async () => {
  const savedSnapshots: string[][] = []
  const store = createAppStore({
    persistLabels: (labels) => {
      savedSnapshots.push([...labels])
    }
  })

  // Before hydration, mutations should not trigger persistence
  store.dispatch(addLabel('early'))
  assert.equal(savedSnapshots.length, 0)

  // Hydration should NOT write back to disk
  store.dispatch(initLabelList([' cat ', 'dog', 'cat', '']))
  assert.deepEqual(store.getState().settings.labelList, ['cat', 'dog'])
  assert.equal(store.getState().settings.activeLabel, 'cat')
  assert.equal(savedSnapshots.length, 0)

  // Adding a duplicate or blank should not trigger redundant persistence
  store.dispatch(addLabel('cat'))
  store.dispatch(addLabel('   '))
  assert.equal(savedSnapshots.length, 0)

  // Adding a new label persists once
  store.dispatch(addLabel('bird'))
  assert.deepEqual(savedSnapshots, [['cat', 'dog', 'bird']])

  // Removing a label also removes it from workspace.filterByLabels automatically
  store.dispatch(toggleFilterLabel({ label: 'cat', status: true }))
  store.dispatch(toggleFilterLabel({ label: 'dog', status: true }))
  store.dispatch(setActiveLabel('cat'))
  store.dispatch(removeLabel('cat'))
  assert.deepEqual(store.getState().settings.labelList, ['dog', 'bird'])
  assert.equal(store.getState().settings.activeLabel, 'dog')
  assert.deepEqual(store.getState().workspace.filterByLabels, ['dog'])
  assert.deepEqual(savedSnapshots[savedSnapshots.length - 1], ['dog', 'bird'])

  // Removing all remaining labels persists empty array []
  store.dispatch(removeLabel('dog'))
  store.dispatch(removeLabel('bird'))
  assert.deepEqual(store.getState().settings.labelList, [])
  assert.equal(store.getState().settings.activeLabel, '')
  assert.deepEqual(savedSnapshots[savedSnapshots.length - 1], [])
})

test('workspaceSlice + memoized selectors: path-based assignment, AND filters, memoization, and state retention across reloads', () => {
  const store = createAppStore({ persistLabels: () => undefined })

  store.dispatch(
    setWorkspaceDirectory({
      dir: '/dataset',
      files: [
        {
          fullpath: '/dataset/cam1_01.jpg',
          relativePath: 'cam1_01.jpg',
          fileName: 'cam1_01.jpg',
          classes: ['cat']
        },
        {
          fullpath: '/dataset/cam1_02.jpg',
          relativePath: 'cam1_02.jpg',
          fileName: 'cam1_02.jpg',
          classes: ['dog']
        },
        {
          fullpath: '/dataset/cam2_01.jpg',
          relativePath: 'cam2_01.jpg',
          fileName: 'cam2_01.jpg',
          classes: ['cat']
        }
      ]
    })
  )

  store.dispatch(setSelectedFilePath('/dataset/cam1_02.jpg'))
  store.dispatch(addTargetDirs(['/out/dirA', '/out/dirB', '/out/dirA']))
  assert.equal(store.getState().workspace.targetDirs.length, 2)

  store.dispatch(setSelectedTargetDirPath('/out/dirB'))
  assert.equal(store.getState().workspace.selectedTargetDirPath, '/out/dirB')

  // Assign target folder by stable filePath while filtered
  store.dispatch(setFilterByRegExp('cam1'))
  store.dispatch(toggleFilterLabel({ label: 'cat', status: true }))

  const visible1 = selectVisibleFiles(store.getState())
  const visible2 = selectVisibleFiles(store.getState())
  assert.equal(visible1, visible2, 'selectVisibleFiles should be memoized for identical state')
  assert.deepEqual(
    visible1.map((f) => f.path),
    ['/dataset/cam1_01.jpg']
  )

  store.dispatch(
    assignFileTargetDir({ filePath: '/dataset/cam1_01.jpg', targetDirPath: '/out/dirB' })
  )
  const visibleAfterAssign = selectVisibleFiles(store.getState())
  assert.equal(visibleAfterAssign[0].color, store.getState().workspace.targetDirs[1].color)
  assert.deepEqual(selectTransferPairs(store.getState()), [
    { src: '/dataset/cam1_01.jpg', tar: '/out/dirB' }
  ])

  // Invalid RegExp gracefully falls back while preserving label filter
  store.dispatch(setFilterByRegExp('[broken-regex'))
  assert.deepEqual(
    selectVisibleFiles(store.getState()).map((f) => f.path),
    ['/dataset/cam1_01.jpg', '/dataset/cam2_01.jpg']
  )

  // Updating file classes updates derived visibility automatically
  store.dispatch(updateFileClasses({ path: '/dataset/cam1_02.jpg', classes: ['cat', 'dog'] }))
  assert.equal(selectVisibleFiles(store.getState()).length, 3)

  // Clear assignment
  store.dispatch(clearFileTargetDir('/dataset/cam1_01.jpg'))
  assert.deepEqual(selectTransferPairs(store.getState()), [])

  // replaceWorkspaceFiles preserves selectedFilePath when still present, clears when removed
  store.dispatch(
    replaceWorkspaceFiles([
      {
        fullpath: '/dataset/cam1_02.jpg',
        relativePath: 'cam1_02.jpg',
        fileName: 'cam1_02.jpg',
        classes: ['cat']
      }
    ])
  )
  assert.equal(store.getState().workspace.selectedFilePath, '/dataset/cam1_02.jpg')

  store.dispatch(
    replaceWorkspaceFiles([
      {
        fullpath: '/dataset/cam2_01.jpg',
        relativePath: 'cam2_01.jpg',
        fileName: 'cam2_01.jpg',
        classes: ['cat']
      }
    ])
  )
  assert.equal(store.getState().workspace.selectedFilePath, '')
})

test('exportSlice & analysisSlice thunks persist state in store across route switches', async () => {
  const store = createAppStore({ persistLabels: () => undefined })
  store.dispatch(initLabelList(['person', 'car']))
  store.dispatch(setExportSourceDir('/src'))
  store.dispatch(setExportTargetDir('/dst'))
  store.dispatch(setExportProgressText('處理中... 1/2'))

  let capturedPreferred: string[] | undefined

  await withMockWindowApi(
    {
      exportDataset: async (req) => {
        capturedPreferred = req.preferredLabels
        return {
          success: true,
          message: '成功導出 2 個文件（共 2 個類別）',
          processedFiles: 2,
          warnings: []
        }
      },
      openAnalysisDirectory: async () => ({
        canceled: false,
        dir: '/analysis-dir',
        files: [
          {
            fullpath: '/analysis-dir/sub/a.jpg',
            relativePath: 'sub/a.jpg',
            fileName: 'a.jpg',
            classes: ['person'],
            tags: ['sub']
          }
        ],
        warnings: []
      })
    },
    async () => {
      await store.dispatch(runExportDataset())
      assert.deepEqual(capturedPreferred, ['person', 'car'])
      assert.equal(store.getState().export.isExporting, false)
      assert.equal(store.getState().export.exportSuccess, true)
      assert.ok(store.getState().export.exportResult.includes('成功導出 2 個文件'))

      await store.dispatch(loadAnalysisDirectory())
      assert.equal(store.getState().analysis.selectedDir, '/analysis-dir')
      assert.equal(store.getState().analysis.dataset.length, 1)
      assert.equal(store.getState().analysis.isLoading, false)
    }
  )
})

test('appCloseRegistry runs registered hooks cleanly and resolves immediately when none are registered', async () => {
  clearBeforeCloseHooks()

  // Simulates closing window while on /export or /analysis (no DetLabel hook registered)
  await runBeforeCloseHooks()

  const events: string[] = []
  const unregisterOk = registerBeforeCloseHook(async () => {
    await new Promise((resolve) => setTimeout(resolve, 10))
    events.push('flushed')
  })
  const unregisterFail = registerBeforeCloseHook(() => {
    throw new Error('simulated error')
  })

  await runBeforeCloseHooks()
  assert.deepEqual(events, ['flushed'])

  unregisterOk()
  unregisterFail()

  events.length = 0
  await runBeforeCloseHooks()
  assert.deepEqual(events, [])
})

test('shared IPC channel constants contain no duplicate values', () => {
  const allChannels = [
    ...Object.values(IPC_INVOKE_CHANNELS),
    ...Object.values(IPC_SEND_CHANNELS),
    ...Object.values(IPC_EVENT_CHANNELS)
  ]
  assert.equal(new Set(allChannels).size, allChannels.length)
})
