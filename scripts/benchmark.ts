import { promises as fsPromises } from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { monitorEventLoopDelay, performance } from 'node:perf_hooks'
import * as zlib from 'node:zlib'

import * as analysisModule from '../src/main/analysis.ts'
import { exportDatasetAsync } from '../src/main/exportDatasetService.ts'
import { transferImagesWithLabels } from '../src/main/fileOperations.ts'
import * as fileUtilsModule from '../src/main/fileUtils.ts'
import {
  selectVisibleFiles,
  setFilterByRegExp,
  setWorkspaceDirectory,
  toggleFilterLabel,
  updateFileClasses
} from '../src/renderer/src/features/workspace/workspaceSlice.ts'
import { createAppStore } from '../src/renderer/src/store/index.ts'

interface BenchmarkOptions {
  count: number
  labeledRatio: number
  subfolders: number
  moveCount: number
  savePath?: string
  comparePath?: string
}

interface BundleMetrics {
  entryJsBytes: number
  entryJsGzipBytes: number
  initialRouteJsBytes: number
  initialRouteJsGzipBytes: number
  totalJsBytes: number
  totalJsGzipBytes: number
  jsChunkCount: number
  cssBytes: number
}

interface TimingMetric {
  durationMs: number
  eventLoopMaxMs: number
  eventLoopP99Ms: number
  extra?: Record<string, number>
}

interface BenchmarkSnapshot {
  timestamp: string
  options: {
    count: number
    labeledRatio: number
    subfolders: number
    moveCount: number
  }
  bundle: BundleMetrics | null
  scanAndDetail: TimingMetric
  analysis: TimingMetric
  exportFlat: TimingMetric
  moveBatch: TimingMetric
  rendererFilter: TimingMetric
}

function parseArgs(argv: string[]): BenchmarkOptions {
  const opts: BenchmarkOptions = {
    count: 3000,
    labeledRatio: 0.5,
    subfolders: 20,
    moveCount: 50
  }

  for (const arg of argv) {
    if (arg.startsWith('--count=')) {
      const n = Number(arg.slice('--count='.length))
      if (Number.isFinite(n) && n > 0) opts.count = Math.floor(n)
    } else if (arg.startsWith('--labeled-ratio=')) {
      const r = Number(arg.slice('--labeled-ratio='.length))
      if (Number.isFinite(r) && r >= 0 && r <= 1) opts.labeledRatio = r
    } else if (arg.startsWith('--subfolders=')) {
      const s = Number(arg.slice('--subfolders='.length))
      if (Number.isFinite(s) && s >= 1) opts.subfolders = Math.floor(s)
    } else if (arg.startsWith('--move-count=')) {
      const m = Number(arg.slice('--move-count='.length))
      if (Number.isFinite(m) && m >= 1) opts.moveCount = Math.floor(m)
    } else if (arg.startsWith('--save=')) {
      opts.savePath = arg.slice('--save='.length)
    } else if (arg.startsWith('--compare=')) {
      opts.comparePath = arg.slice('--compare='.length)
    }
  }

  return opts
}

function createSeededRng(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (1664525 * state + 1013904223) >>> 0
    return state / 0xffffffff
  }
}

// Minimal valid 1x1 PNG binary (67 bytes) for fast, realistic file I/O
const TINY_PNG = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
  'hex'
)

const SAMPLE_LABELS = ['person', 'car', 'bicycle', 'dog', 'cat', 'bus', 'truck', 'sign']

function buildLabelJson(fileName: string, rng: () => number): string {
  const shapeCount = 1 + Math.floor(rng() * 5)
  const shapes = Array.from({ length: shapeCount }, () => {
    const x1 = Math.floor(rng() * 1400)
    const y1 = Math.floor(rng() * 700)
    const x2 = x1 + 40 + Math.floor(rng() * 400)
    const y2 = y1 + 40 + Math.floor(rng() * 300)
    const label = SAMPLE_LABELS[Math.floor(rng() * SAMPLE_LABELS.length)]
    return {
      label,
      points: [
        [x1, y1],
        [x2, y2]
      ],
      group_id: null,
      shape_type: 'rectangle',
      flags: {}
    }
  })

  return JSON.stringify({
    version: '4.6.0',
    flags: {},
    shapes,
    imagePath: fileName,
    imageData: null,
    imageWidth: 1920,
    imageHeight: 1080
  })
}

async function runWithConcurrency<T>(
  items: T[],
  limit: number,
  worker: (item: T, index: number) => Promise<void>
): Promise<void> {
  let cursor = 0
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const idx = cursor++
      await worker(items[idx], idx)
    }
  })
  await Promise.all(runners)
}

async function generateSyntheticDataset(
  rootDir: string,
  count: number,
  labeledRatio: number,
  subfolders: number,
  seed: number
): Promise<{ imagePaths: string[]; labeledCount: number }> {
  const rng = createSeededRng(seed)
  const dirs: string[] = []
  if (subfolders <= 1) {
    await fsPromises.mkdir(rootDir, { recursive: true })
    dirs.push(rootDir)
  } else {
    for (let i = 0; i < subfolders; i++) {
      const subDir = path.join(rootDir, `batch_${String(i).padStart(3, '0')}`)
      await fsPromises.mkdir(subDir, { recursive: true })
      dirs.push(subDir)
    }
  }

  const tasks: { imgPath: string; jsonPath?: string; jsonContent?: string }[] = []
  let labeledCount = 0

  for (let i = 0; i < count; i++) {
    const dir = dirs[i % dirs.length]
    const ext = i % 5 === 0 ? '.png' : '.jpg'
    const baseName = `img_${String(i).padStart(6, '0')}`
    const fileName = `${baseName}${ext}`
    const imgPath = path.join(dir, fileName)
    const isLabeled = rng() < labeledRatio
    if (isLabeled) {
      labeledCount++
      tasks.push({
        imgPath,
        jsonPath: path.join(dir, `${baseName}.json`),
        jsonContent: buildLabelJson(fileName, rng)
      })
    } else {
      tasks.push({ imgPath })
    }
  }

  await runWithConcurrency(tasks, 64, async (task) => {
    await fsPromises.writeFile(task.imgPath, TINY_PNG)
    if (task.jsonPath && task.jsonContent) {
      await fsPromises.writeFile(task.jsonPath, task.jsonContent, 'utf-8')
    }
  })

  return { imagePaths: tasks.map((t) => t.imgPath), labeledCount }
}

async function measureAsync<T>(fn: () => Promise<T>): Promise<{ result: T; metric: TimingMetric }> {
  const hist = monitorEventLoopDelay({ resolution: 10 })
  hist.enable()
  const t0 = performance.now()
  const result = await fn()
  const durationMs = performance.now() - t0
  hist.disable()
  return {
    result,
    metric: {
      durationMs: Number(durationMs.toFixed(2)),
      eventLoopMaxMs: Number((hist.max / 1e6).toFixed(2)),
      eventLoopP99Ms: Number((hist.percentile(99) / 1e6).toFixed(2))
    }
  }
}

async function inspectBundle(repoRoot: string): Promise<BundleMetrics | null> {
  const rendererDir = path.join(repoRoot, 'out', 'renderer')
  const assetsDir = path.join(rendererDir, 'assets')
  try {
    const indexHtml = await fsPromises.readFile(path.join(rendererDir, 'index.html'), 'utf-8')
    const entryMatch = indexHtml.match(/src="\.\/assets\/([^"]+\.js)"/)
    const entryFile = entryMatch?.[1]
    const preloadMatches = Array.from(
      indexHtml.matchAll(/href="\.\/assets\/([^"]+\.js)"/g),
      (m) => m[1]
    )
    const initialRouteFiles = new Set<string>([
      ...(entryFile ? [entryFile] : []),
      ...preloadMatches
    ])

    const entries = await fsPromises.readdir(assetsDir)
    let entryJsBytes = 0
    let entryJsGzipBytes = 0
    let initialRouteJsBytes = 0
    let initialRouteJsGzipBytes = 0
    let totalJsBytes = 0
    let totalJsGzipBytes = 0
    let jsChunkCount = 0
    let cssBytes = 0

    for (const file of entries) {
      const full = path.join(assetsDir, file)
      const buf = await fsPromises.readFile(full)
      if (file.endsWith('.js')) {
        jsChunkCount++
        const gz = zlib.gzipSync(buf).length
        totalJsBytes += buf.length
        totalJsGzipBytes += gz
        if (file === entryFile || (!entryFile && file.startsWith('index-'))) {
          entryJsBytes = buf.length
          entryJsGzipBytes = gz
        }
        if (initialRouteFiles.has(file) || (!entryFile && file.startsWith('index-'))) {
          initialRouteJsBytes += buf.length
          initialRouteJsGzipBytes += gz
        }
      } else if (file.endsWith('.css')) {
        cssBytes += buf.length
      }
    }

    return {
      entryJsBytes,
      entryJsGzipBytes,
      initialRouteJsBytes,
      initialRouteJsGzipBytes,
      totalJsBytes,
      totalJsGzipBytes,
      jsChunkCount,
      cssBytes
    }
  } catch {
    return null
  }
}

function formatKB(bytes: number): string {
  return `${(bytes / 1024).toFixed(1)} KB`
}

function formatDelta(before: number, after: number, lowerIsBetter = true): string {
  if (before === 0) return 'n/a'
  const pct = ((after - before) / before) * 100
  const sign = pct > 0 ? '+' : ''
  const improved = lowerIsBetter ? after < before : after > before
  const badge = improved ? 'IMPROVED' : after === before ? 'SAME' : 'REGRESSED'
  return `${sign}${pct.toFixed(1)}% (${badge})`
}

async function main(): Promise<void> {
  const opts = parseArgs(process.argv.slice(2))
  const repoRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..')

  console.log(`\n=== LabelVex Performance Benchmark ===`)
  console.log(
    `Dataset size: ${opts.count} images (${Math.round(opts.labeledRatio * 100)}% labeled), ` +
      `${opts.subfolders} subfolders (nested) + flat train/ export, move batch: ${opts.moveCount}\n`
  )

  const bundle = await inspectBundle(repoRoot)
  if (bundle) {
    console.log(
      `[Bundle] Initial Route JS: ${formatKB(bundle.initialRouteJsBytes)} (gzip ${formatKB(
        bundle.initialRouteJsGzipBytes
      )}) | ` +
        `Entry JS: ${formatKB(bundle.entryJsBytes)} | ` +
        `Total JS (${bundle.jsChunkCount} chunks): ${formatKB(
          bundle.totalJsBytes
        )} (gzip ${formatKB(bundle.totalJsGzipBytes)}) | ` +
        `CSS: ${formatKB(bundle.cssBytes)}`
    )
  } else {
    console.log(
      '[Bundle] out/renderer not found (run `npm run build` first to capture bundle size)'
    )
  }

  const tempRoot = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'labelvex-bench-'))
  try {
    const nestedDir = path.join(tempRoot, 'nested-dataset')
    const flatSourceDir = path.join(tempRoot, 'flat-export-source')
    const flatTrainDir = path.join(flatSourceDir, 'train')
    const flatOutDir = path.join(tempRoot, 'flat-export-out')
    const moveTargetDir = path.join(tempRoot, 'move-target')

    await fsPromises.mkdir(flatOutDir, { recursive: true })
    await fsPromises.mkdir(moveTargetDir, { recursive: true })

    console.log('Generating synthetic datasets...')
    const genStart = performance.now()
    const [nestedDataset, flatDataset] = await Promise.all([
      generateSyntheticDataset(nestedDir, opts.count, opts.labeledRatio, opts.subfolders, 42),
      generateSyntheticDataset(flatTrainDir, opts.count, opts.labeledRatio, 1, 99)
    ])
    console.log(
      `Generated ${nestedDataset.imagePaths.length} nested (${nestedDataset.labeledCount} labeled) ` +
        `and ${flatDataset.imagePaths.length} flat (${flatDataset.labeledCount} labeled) in ${(
          performance.now() - genStart
        ).toFixed(0)} ms\n`
    )

    // 1. Directory scan + full file detail
    const { result: scanResult, metric: scanAndDetail } = await measureAsync(async () => {
      const scanWithJson = (
        fileUtilsModule as unknown as {
          scanDirectoryWithLabelsAsync?: (
            dir: string
          ) => Promise<{ imageFiles: string[]; jsonFileSet: Set<string>; warnings: string[] }>
        }
      ).scanDirectoryWithLabelsAsync
      if (typeof scanWithJson === 'function') {
        const scanned = await scanWithJson(nestedDir)
        const detailed = await (
          fileUtilsModule.getFullFileDetailAsync as (
            dir: string,
            files: string[],
            jsonFileSet?: ReadonlySet<string>
          ) => Promise<{
            details: fileUtilsModule.SafeLabelReadResult[] | unknown[]
            warnings: string[]
          }>
        )(nestedDir, scanned.imageFiles, scanned.jsonFileSet)
        return detailed.details
      }
      const scanned = await fileUtilsModule.scanFilesAsync(
        nestedDir,
        fileUtilsModule.SUPPORTED_IMAGE_EXTENSIONS
      )
      const detailed = await fileUtilsModule.getFullFileDetailAsync(nestedDir, scanned.files)
      return detailed.details
    })
    scanAndDetail.extra = { fileCount: scanResult.length }
    console.log(
      `[1. Scan + Label Detail] ${scanAndDetail.durationMs} ms ` +
        `(EL p99=${scanAndDetail.eventLoopP99Ms} ms, max=${scanAndDetail.eventLoopMaxMs} ms, files=${scanResult.length})`
    )

    // 2. Analysis scan + aggregation + IPC payload estimate
    const { result: analysisPayloadBytes, metric: analysis } = await measureAsync(async () => {
      const analyzeFast = (
        analysisModule as unknown as {
          analyzeDirectoryAsync?: (dir: string) => Promise<{ summary: unknown; warnings: string[] }>
        }
      ).analyzeDirectoryAsync
      if (typeof analyzeFast === 'function') {
        const res = await analyzeFast(nestedDir)
        return Buffer.byteLength(JSON.stringify(res), 'utf-8')
      }
      const scanned = await analysisModule.getAnalysisFilesAsync(nestedDir)
      const detailed = await analysisModule.getFullFileDetailForAnalysisAsync(
        nestedDir,
        scanned.files
      )
      return Buffer.byteLength(JSON.stringify(detailed), 'utf-8')
    })
    analysis.extra = { ipcPayloadBytes: analysisPayloadBytes }
    console.log(
      `[2. Analysis Scan + IPC] ${analysis.durationMs} ms ` +
        `(EL p99=${analysis.eventLoopP99Ms} ms, max=${
          analysis.eventLoopMaxMs
        } ms, IPC payload=${formatKB(analysisPayloadBytes)})`
    )

    // 3. Flat directory YOLO export (stress tests same-dir matching & Pass 1/Pass 2 I/O)
    const { result: exportRes, metric: exportFlat } = await measureAsync(async () => {
      return exportDatasetAsync({
        sourceDir: flatSourceDir,
        exportDir: flatOutDir,
        preferredLabels: SAMPLE_LABELS
      })
    })
    exportFlat.extra = {
      processedFiles: exportRes.processedFiles,
      skippedFiles: exportRes.skippedFiles
    }
    console.log(
      `[3. YOLO Export (Flat)]  ${exportFlat.durationMs} ms ` +
        `(EL p99=${exportFlat.eventLoopP99Ms} ms, max=${exportFlat.eventLoopMaxMs} ms, processed=${exportRes.processedFiles})`
    )

    // 4. Batch move (50 files)
    const movePairs = nestedDataset.imagePaths.slice(0, opts.moveCount).map((src) => ({
      src,
      tar: moveTargetDir
    }))
    const { result: moveSummary, metric: moveBatch } = await measureAsync(async () => {
      return transferImagesWithLabels(movePairs, 'move')
    })
    moveBatch.extra = { movedFiles: moveSummary.succeeded }
    console.log(
      `[4. Move Batch (${opts.moveCount})]     ${moveBatch.durationMs} ms ` +
        `(EL p99=${moveBatch.eventLoopP99Ms} ms, max=${moveBatch.eventLoopMaxMs} ms, moved=${moveSummary.succeeded})`
    )

    // 5. Renderer Redux filter & updateFileClasses stress test
    const { result: visibleTotal, metric: rendererFilter } = await measureAsync(async () => {
      const store = createAppStore({ persistLabels: () => undefined })
      const details = scanResult as {
        fullpath: string
        classes: string[]
        relativePath: string
        fileName: string
      }[]
      store.dispatch(setWorkspaceDirectory({ dir: nestedDir, files: details }))

      const patterns = ['batch_00', 'batch_001', 'img_000', 'img_001', 'batch_01[0-5]', '']
      let checksum = 0

      // Simulate 50 rapid filter keystrokes + label filter toggles
      for (let i = 0; i < 50; i++) {
        store.dispatch(setFilterByRegExp(patterns[i % patterns.length]))
        if (i % 10 === 0) {
          store.dispatch(
            toggleFilterLabel({
              label: SAMPLE_LABELS[i % SAMPLE_LABELS.length],
              status: i % 20 === 0
            })
          )
        }
        checksum += selectVisibleFiles(store.getState()).length
      }

      // Simulate 50 autosave updateFileClasses calls (half unchanged classes, half changed)
      for (let i = 0; i < 50; i++) {
        const target = details[i % details.length]
        const nextClasses = i % 2 === 0 ? [...target.classes] : [...target.classes, 'person', 'car']
        store.dispatch(updateFileClasses({ path: target.fullpath, classes: nextClasses }))
        checksum += selectVisibleFiles(store.getState()).length
      }

      return checksum
    })
    rendererFilter.extra = { checksum: visibleTotal }
    console.log(
      `[5. Renderer Filter/Save] ${rendererFilter.durationMs} ms ` +
        `(100 state transitions over ${opts.count} files)`
    )

    const snapshot: BenchmarkSnapshot = {
      timestamp: new Date().toISOString(),
      options: {
        count: opts.count,
        labeledRatio: opts.labeledRatio,
        subfolders: opts.subfolders,
        moveCount: opts.moveCount
      },
      bundle,
      scanAndDetail,
      analysis,
      exportFlat,
      moveBatch,
      rendererFilter
    }

    if (opts.savePath) {
      await fsPromises.mkdir(path.dirname(path.resolve(opts.savePath)), { recursive: true })
      await fsPromises.writeFile(opts.savePath, JSON.stringify(snapshot, null, 2), 'utf-8')
      console.log(`\nSaved benchmark snapshot to ${opts.savePath}`)
    }

    if (opts.comparePath) {
      const baselineRaw = await fsPromises.readFile(opts.comparePath, 'utf-8')
      const base = JSON.parse(baselineRaw) as BenchmarkSnapshot
      console.log(`\n=== Comparison vs ${opts.comparePath} ===`)
      if (base.bundle && snapshot.bundle) {
        const baseInitial = base.bundle.initialRouteJsBytes ?? base.bundle.entryJsBytes
        const baseInitialGz = base.bundle.initialRouteJsGzipBytes ?? base.bundle.entryJsGzipBytes
        console.log(
          `Initial Route JS: ${formatKB(baseInitial)} -> ${formatKB(
            snapshot.bundle.initialRouteJsBytes
          )}  ${formatDelta(baseInitial, snapshot.bundle.initialRouteJsBytes)}`
        )
        console.log(
          `Initial JS Gzip:  ${formatKB(baseInitialGz)} -> ${formatKB(
            snapshot.bundle.initialRouteJsGzipBytes
          )}  ${formatDelta(baseInitialGz, snapshot.bundle.initialRouteJsGzipBytes)}`
        )
        console.log(
          `Total JS:         ${formatKB(base.bundle.totalJsBytes)} -> ${formatKB(
            snapshot.bundle.totalJsBytes
          )}  ${formatDelta(base.bundle.totalJsBytes, snapshot.bundle.totalJsBytes)}`
        )
      }
      console.log(
        `Scan + Detail:  ${base.scanAndDetail.durationMs} ms -> ${
          snapshot.scanAndDetail.durationMs
        } ms  ${formatDelta(base.scanAndDetail.durationMs, snapshot.scanAndDetail.durationMs)}`
      )
      console.log(
        `Analysis Time:  ${base.analysis.durationMs} ms -> ${
          snapshot.analysis.durationMs
        } ms  ${formatDelta(base.analysis.durationMs, snapshot.analysis.durationMs)}`
      )
      const basePayload = base.analysis.extra?.ipcPayloadBytes ?? 0
      const currPayload = snapshot.analysis.extra?.ipcPayloadBytes ?? 0
      if (basePayload > 0) {
        console.log(
          `Analysis IPC:   ${formatKB(basePayload)} -> ${formatKB(currPayload)}  ${formatDelta(
            basePayload,
            currPayload
          )}`
        )
      }
      console.log(
        `YOLO Export:    ${base.exportFlat.durationMs} ms -> ${
          snapshot.exportFlat.durationMs
        } ms  ${formatDelta(base.exportFlat.durationMs, snapshot.exportFlat.durationMs)}`
      )
      console.log(
        `Move Batch:     ${base.moveBatch.durationMs} ms -> ${
          snapshot.moveBatch.durationMs
        } ms  ${formatDelta(base.moveBatch.durationMs, snapshot.moveBatch.durationMs)}`
      )
      console.log(
        `Filter + Save:  ${base.rendererFilter.durationMs} ms -> ${
          snapshot.rendererFilter.durationMs
        } ms  ${formatDelta(base.rendererFilter.durationMs, snapshot.rendererFilter.durationMs)}`
      )
    }
  } finally {
    await fsPromises.rm(tempRoot, { recursive: true, force: true })
  }
}

void main()
