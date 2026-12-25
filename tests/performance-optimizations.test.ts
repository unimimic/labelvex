import assert from 'node:assert/strict'
import { promises as fsPromises } from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { test } from 'vitest'

import { analyzeDirectoryAsync, getFullFileDetailForAnalysisAsync } from '../src/main/analysis'
import { runWithConcurrency } from '../src/main/concurrency'
import { transferImagesWithLabels } from '../src/main/fileOperations'
import { getFullFileDetailAsync, scanDirectoryWithLabelsAsync } from '../src/main/fileUtils'
import { buildDirImageIndex, prepareExportSplits } from '../src/main/workers/exportWorker'
import {
  computeAnalysisSummary,
  loadAnalysisDirectory
} from '@renderer/features/analysis/analysisSlice'
import {
  removeWorkspaceFiles,
  selectVisibleFiles,
  setSelectedFilePath,
  setWorkspaceDirectory,
  updateFileClasses
} from '@renderer/features/workspace/workspaceSlice'
import { createAppStore } from '@renderer/store'
import type { WindowApi } from '@shared/contracts'

async function withTempDir(fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'labelvex-perf-test-'))
  try {
    await fn(dir)
  } finally {
    await fsPromises.rm(dir, { recursive: true, force: true })
  }
}

test('runWithConcurrency preserves input order under variable async latencies', async () => {
  const inputs = [5, 1, 4, 2, 3]
  const out = await runWithConcurrency(inputs, 2, async (val) => {
    await new Promise((r) => setTimeout(r, val * 2))
    return val * 10
  })
  assert.deepEqual(out, [50, 10, 40, 20, 30])
})

test('scanDirectoryWithLabelsAsync + analyzeDirectoryAsync matches full detail aggregation', async () => {
  await withTempDir(async (root) => {
    const subA = path.join(root, 'batch_1')
    const subB = path.join(root, 'batch_2')
    await fsPromises.mkdir(subA, { recursive: true })
    await fsPromises.mkdir(subB, { recursive: true })

    await fsPromises.writeFile(path.join(subA, 'img1.jpg'), 'a')
    await fsPromises.writeFile(
      path.join(subA, 'img1.json'),
      JSON.stringify({
        shapes: [
          {
            label: 'cat',
            shape_type: 'rectangle',
            points: [
              [0, 0],
              [10, 10]
            ],
            group_id: null,
            flags: {}
          },
          {
            label: 'cat',
            shape_type: 'rectangle',
            points: [
              [1, 1],
              [5, 5]
            ],
            group_id: null,
            flags: {}
          },
          {
            label: 'dog',
            shape_type: 'rectangle',
            points: [
              [2, 2],
              [8, 8]
            ],
            group_id: null,
            flags: {}
          }
        ]
      })
    )
    await fsPromises.writeFile(path.join(subA, 'img2.png'), 'b') // unlabeled
    await fsPromises.writeFile(path.join(subB, 'img3.webp'), 'c') // unlabeled

    const scanned = await scanDirectoryWithLabelsAsync(root)
    assert.equal(scanned.imageFiles.length, 3)
    assert.equal(scanned.jsonFiles.length, 1)
    assert.equal(scanned.jsonFileSet.size, 1)

    const details = await getFullFileDetailAsync(root, scanned.imageFiles, scanned.jsonFileSet)
    assert.equal(details.details.length, 3)
    const img1 = details.details.find((d) => d.fileName === 'img1.jpg')
    assert.deepEqual(img1?.classes, ['cat', 'dog'])

    const analyzed = await analyzeDirectoryAsync(root)
    const detailedForAnalysis = await getFullFileDetailForAnalysisAsync(
      root,
      scanned.imageFiles,
      scanned.jsonFileSet
    )
    const computed = computeAnalysisSummary(detailedForAnalysis.details)

    assert.deepEqual(analyzed.summary, computed)
    assert.equal(analyzed.summary.totalImages, 3)
    assert.deepEqual(analyzed.summary.classCounts, { cat: 2, dog: 1 })
    assert.deepEqual(analyzed.summary.classCountsByImg, { cat: 1, dog: 1 })
    assert.deepEqual(analyzed.summary.yAxisData, ['batch_1', 'batch_2'])
    assert.deepEqual(analyzed.summary.hasLabelData, [1, 0])
    assert.deepEqual(analyzed.summary.noLabelData, [1, 1])
  })
})

test('buildDirImageIndex provides O(1) same-dir lookup and prepareExportSplits parses once deterministically', async () => {
  await withTempDir(async (root) => {
    const sub = path.join(root, 'sub')
    await fsPromises.mkdir(sub, { recursive: true })
    await fsPromises.writeFile(path.join(sub, 'frame_01.JPG'), 'jpg')
    await fsPromises.writeFile(
      path.join(sub, 'frame_01.json'),
      JSON.stringify({
        version: '4.6.0',
        flags: {},
        shapes: [
          {
            label: 'car',
            shape_type: 'rectangle',
            points: [
              [10, 20],
              [50, 60]
            ],
            group_id: null,
            flags: {}
          }
        ],
        imagePath: 'frame_01.JPG',
        imageData: null,
        imageWidth: 100,
        imageHeight: 100
      })
    )

    const idx = buildDirImageIndex([path.join(sub, 'frame_01.JPG')])
    assert.equal(idx.get(sub)?.byStem.get('frame_01'), path.join(sub, 'frame_01.JPG'))

    const prepared = await prepareExportSplits([root], ['car'])
    assert.equal(prepared.totalEntries, 1)
    assert.deepEqual(prepared.labelList, ['car'])
    assert.equal(prepared.plans[0].entries[0].boxes.length, 1)
  })
})

test('transferImagesWithLabels handles concurrent same-basename conflicts safely and reports movedSrcPaths', async () => {
  await withTempDir(async (root) => {
    const dirA = path.join(root, 'a')
    const dirB = path.join(root, 'b')
    const tar = path.join(root, 'out')
    await fsPromises.mkdir(dirA, { recursive: true })
    await fsPromises.mkdir(dirB, { recursive: true })

    const imgA = path.join(dirA, 'dup.jpg')
    const imgB = path.join(dirB, 'dup.jpg')
    const imgUnique = path.join(dirA, 'unique.jpg')
    await fsPromises.writeFile(imgA, 'from-a')
    await fsPromises.writeFile(imgB, 'from-b')
    await fsPromises.writeFile(imgUnique, 'unique')

    const res = await transferImagesWithLabels(
      [
        { src: imgA, tar },
        { src: imgB, tar },
        { src: imgUnique, tar }
      ],
      'move'
    )

    assert.equal(res.succeeded, 2)
    assert.equal(res.conflicts.length, 1)
    assert.equal(res.movedSrcPaths?.length, 2)
    assert.ok(res.movedSrcPaths?.includes(imgUnique))
  })
})

test('workspaceSlice: updateFileClasses skips no-op mutations & removeWorkspaceFiles updates incrementally', () => {
  const store = createAppStore({ persistLabels: () => undefined })
  store.dispatch(
    setWorkspaceDirectory({
      dir: '/ds',
      files: [
        { fullpath: '/ds/a.jpg', relativePath: 'a.jpg', fileName: 'a.jpg', classes: ['cat'] },
        { fullpath: '/ds/b.jpg', relativePath: 'b.jpg', fileName: 'b.jpg', classes: ['dog'] }
      ]
    })
  )
  store.dispatch(setSelectedFilePath('/ds/a.jpg'))

  const visibleBefore = selectVisibleFiles(store.getState())
  // Same set of classes -> must not recreate workspace.files or invalidate selectVisibleFiles memoization
  store.dispatch(updateFileClasses({ path: '/ds/a.jpg', classes: ['cat', 'cat'] }))
  const visibleAfterNoop = selectVisibleFiles(store.getState())
  assert.equal(visibleBefore, visibleAfterNoop)

  // Incremental removal clears selectedFilePath if moved out
  store.dispatch(removeWorkspaceFiles(['/ds/a.jpg']))
  assert.equal(store.getState().workspace.files.length, 1)
  assert.equal(store.getState().workspace.files[0].path, '/ds/b.jpg')
  assert.equal(store.getState().workspace.selectedFilePath, '')
})

test('analysisSlice accepts compact Main-Process summary payload without raw file array', async () => {
  const store = createAppStore({ persistLabels: () => undefined })
  const globalObj = globalThis as unknown as { window?: unknown }
  const prevWindow = globalObj.window
  const mockApi: Partial<WindowApi> = {
    openAnalysisDirectory: async () => ({
      canceled: false,
      dir: '/big-ds',
      summary: {
        totalImages: 5000,
        allTagsCount: 2,
        allLabelsCount: 1,
        classCounts: { person: 12000 },
        classCountsByImg: { person: 4000 },
        yAxisData: ['t1', 't2'],
        hasLabelData: [2000, 2000],
        noLabelData: [500, 500]
      },
      warnings: []
    })
  }
  globalObj.window = { api: mockApi }
  try {
    await store.dispatch(loadAnalysisDirectory())
    assert.equal(store.getState().analysis.summary?.totalImages, 5000)
    assert.equal(store.getState().analysis.dataset.length, 0)
  } finally {
    if (prevWindow === undefined) {
      delete globalObj.window
    } else {
      globalObj.window = prevWindow
    }
  }
})
