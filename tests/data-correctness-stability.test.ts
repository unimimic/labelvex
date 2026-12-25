import assert from 'node:assert/strict'
import { promises as fsPromises } from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { test, vi } from 'vitest'

import {
  areDirectoriesOverlapping,
  atomicWriteFile,
  safeMoveFile,
  transferImagesWithLabels
} from '../src/main/fileOperations'
import {
  getFullFileDetailAsync,
  getMimeTypeForImage,
  safeReadLabelFile,
  scanFilesAsync,
  SUPPORTED_IMAGE_EXTENSIONS
} from '../src/main/fileUtils'
import { getFullFileDetailForAnalysisAsync } from '../src/main/analysis'
import {
  buildUniqueOutputStem,
  collectDeterministicLabelList,
  convertShapeToYoloBox
} from '../src/main/workers/exportWorker'
import { exportDatasetAsync } from '../src/main/exportDatasetService'
import {
  buildLabelMeDocument,
  clampPolygonToImage,
  clampRectToImage,
  clampRotationToImage,
  parseLabelMeDocument,
  shouldPersistLabelDocument
} from '../src/renderer/src/components/canvas/labelSerializer'
import { applyFileFilters } from '../src/renderer/src/features/canvas/filterLogic'

async function tryCreateSymlink(target: string, linkPath: string): Promise<boolean> {
  try {
    await fsPromises.symlink(target, linkPath)
    return true
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (process.platform === 'win32' && (code === 'EPERM' || code === 'EACCES')) {
      return false
    }
    throw error
  }
}

async function withTempDir(fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'labelvex-test-'))
  try {
    await fn(dir)
  } finally {
    await fsPromises.rm(dir, { recursive: true, force: true })
  }
}

test('INV-1 & INV-3: LabelMe serialization has zero coordinate drift for rectangle/polygon/rotation and preserves unsupported shapes', () => {
  const originalDoc = {
    version: '5.1.0',
    flags: { reviewed: true },
    customTopField: 'keep-me',
    shapes: [
      {
        label: 'cat',
        points: [
          [10.25, 20.5],
          [150.75, 220.25]
        ],
        group_id: 2,
        shape_type: 'rectangle',
        flags: { difficult: true },
        description: 'cute cat'
      },
      {
        label: 'road',
        points: [
          [0, 100],
          [50, 120],
          [100, 100]
        ],
        group_id: null,
        shape_type: 'polygon',
        flags: {}
      },
      {
        label: 'ship',
        points: [
          [200, 100],
          [280, 140],
          [260, 180],
          [180, 140]
        ],
        direction: 0.4636476090008061,
        group_id: 3,
        shape_type: 'rotation',
        flags: {}
      },
      {
        label: 'wheel',
        points: [
          [300, 300],
          [350, 300]
        ],
        group_id: null,
        shape_type: 'circle',
        flags: {}
      }
    ],
    imagePath: '/Users/dev/Desktop/dataset/cat.png',
    imageData: null,
    imageWidth: 800,
    imageHeight: 600
  }

  let current = originalDoc
  for (let round = 0; round < 5; round++) {
    const parsed = parseLabelMeDocument(current)
    assert.equal(parsed.shapes.length, 3)
    assert.equal(parsed.rectangles.length, 1)
    assert.equal(parsed.preservedShapes.length, 1)
    current = buildLabelMeDocument({
      shapes: parsed.shapes,
      preservedShapes: parsed.preservedShapes,
      docMeta: parsed.docMeta,
      imagePath: '/Users/dev/Desktop/dataset/cat.png',
      imageWidth: 800,
      imageHeight: 600
    }) as typeof originalDoc
  }

  // Zero coordinate drift across 5 round-trips
  assert.deepEqual(current.shapes[0].points, [
    [10.25, 20.5],
    [150.75, 220.25]
  ])
  assert.equal(current.shapes.length, 4)
  assert.equal(current.shapes[1].shape_type, 'polygon')
  assert.deepEqual(current.shapes[1].points, [
    [0, 100],
    [50, 120],
    [100, 100]
  ])
  assert.equal(current.shapes[2].shape_type, 'rotation')
  assert.deepEqual(current.shapes[2].points, [
    [200, 100],
    [280, 140],
    [260, 180],
    [180, 140]
  ])
  assert.equal(current.shapes[2].direction, 0.4636476090008061)
  assert.equal(current.shapes[3].shape_type, 'circle')
  assert.equal(current.version, '5.1.0')
  assert.deepEqual(current.flags, { reviewed: true })
  assert.equal((current as Record<string, unknown>).customTopField, 'keep-me')
  // Relative basename only (DC-11)
  assert.equal(current.imagePath, 'cat.png')

  // Clamping helpers reject degenerate polygons/rotations and clamp out-of-bounds vertices
  assert.deepEqual(
    clampPolygonToImage(
      [
        [-10, 0],
        [100, 0],
        [100, 250]
      ],
      200,
      200
    ),
    [
      [0, 0],
      [100, 0],
      [100, 200]
    ]
  )
  assert.equal(
    clampPolygonToImage(
      [
        [10, 10],
        [50, 10],
        [90, 10]
      ],
      200,
      200
    ),
    null
  )
  assert.equal(
    clampRotationToImage(
      [
        [0, 0],
        [10, 0],
        [10, 10]
      ],
      200,
      200
    ),
    null
  )
})

test('DC-06: clampRectToImage clamps out-of-bounds negative coords to 0 instead of abs()-folding', () => {
  const clamped = clampRectToImage(-25, -10, 100, 50, 200, 200)
  assert.deepEqual(clamped, { x1: 0, y1: 0, x2: 100, y2: 50 })

  // Completely out of bounds returns null
  assert.equal(clampRectToImage(-50, -50, -10, -10, 200, 200), null)

  // Reversed corners are normalized
  assert.deepEqual(clampRectToImage(120, 80, 20, 10, 200, 200), {
    x1: 20,
    y1: 10,
    x2: 120,
    y2: 80
  })
})

test('INV-2: shouldPersistLabelDocument never writes when not dirty or empty without prior JSON', () => {
  assert.equal(
    shouldPersistLabelDocument({ isDirty: false, hasExistingJson: false, totalShapes: 0 }),
    false
  )
  assert.equal(
    shouldPersistLabelDocument({ isDirty: false, hasExistingJson: true, totalShapes: 3 }),
    false
  )
  assert.equal(
    shouldPersistLabelDocument({ isDirty: true, hasExistingJson: false, totalShapes: 0 }),
    false
  )
  assert.equal(
    shouldPersistLabelDocument({ isDirty: true, hasExistingJson: true, totalShapes: 0 }),
    true
  )
  assert.equal(
    shouldPersistLabelDocument({ isDirty: true, hasExistingJson: false, totalShapes: 1 }),
    true
  )
})

test('INV-4 & INV-6: atomicWriteFile, safeMoveFile self-move guard, unlabeled move, and conflict protection', async () => {
  await withTempDir(async (root) => {
    const srcDir = path.join(root, 'src')
    const tarDir = path.join(root, 'tar')
    await fsPromises.mkdir(srcDir, { recursive: true })
    await fsPromises.mkdir(tarDir, { recursive: true })

    // Atomic write
    const atomicTarget = path.join(srcDir, 'sample.json')
    await atomicWriteFile(atomicTarget, JSON.stringify({ shapes: [] }))
    assert.equal(await fsPromises.readFile(atomicTarget, 'utf-8'), '{"shapes":[]}')

    // DC-01: Moving a file to its own directory must NOT delete the original file!
    const img1 = path.join(srcDir, 'img1.jpg')
    await fsPromises.writeFile(img1, 'image-bytes-1')
    const selfRes = await safeMoveFile(img1, img1)
    assert.equal(selfRes, 'same')
    assert.equal(await fsPromises.readFile(img1, 'utf-8'), 'image-bytes-1')

    const selfBatch = await transferImagesWithLabels([{ src: img1, tar: srcDir }], 'move')
    assert.equal(selfBatch.skipped, 1)
    assert.equal(selfBatch.succeeded, 0)
    assert.equal(await fsPromises.readFile(img1, 'utf-8'), 'image-bytes-1')

    // DC-05: Moving unlabeled image (no .json) succeeds without ENOENT crash
    const unlabeledImg = path.join(srcDir, 'unlabeled.png')
    await fsPromises.writeFile(unlabeledImg, 'png-bytes')
    const moveRes = await transferImagesWithLabels([{ src: unlabeledImg, tar: tarDir }], 'move')
    assert.equal(moveRes.succeeded, 1)
    assert.equal(moveRes.failed.length, 0)
    assert.equal(
      await fsPromises.readFile(path.join(tarDir, 'unlabeled.png'), 'utf-8'),
      'png-bytes'
    )

    // Conflict protection: destination already exists -> skipped in conflicts, not overwritten
    const dupSrc = path.join(srcDir, 'unlabeled.png')
    await fsPromises.writeFile(dupSrc, 'different-bytes')
    const conflictRes = await transferImagesWithLabels([{ src: dupSrc, tar: tarDir }], 'copy')
    assert.equal(conflictRes.conflicts.length, 1)
    assert.equal(
      await fsPromises.readFile(path.join(tarDir, 'unlabeled.png'), 'utf-8'),
      'png-bytes'
    )

    // Directory overlap detection (ST-01)
    assert.equal(areDirectoriesOverlapping(root, srcDir), true)
    assert.equal(areDirectoriesOverlapping(srcDir, srcDir), true)
    assert.equal(areDirectoriesOverlapping(srcDir, tarDir), false)
  })
})

test('INV-5: YOLO export is deterministic, matches same-dir identically-named images, handles reversed/OOB boxes & data.yaml', async () => {
  await withTempDir(async (root) => {
    const srcRoot = path.join(root, 'dataset')
    const outRoot = path.join(root, 'yolo_out')
    await fsPromises.mkdir(path.join(srcRoot, 'train', 'cam1'), { recursive: true })
    await fsPromises.mkdir(path.join(srcRoot, 'train', 'cam2'), { recursive: true })
    await fsPromises.mkdir(path.join(srcRoot, 'train', 'a', 'b_c'), { recursive: true })
    await fsPromises.mkdir(path.join(srcRoot, 'train', 'a_b', 'c'), { recursive: true })
    await fsPromises.mkdir(outRoot, { recursive: true })

    // Two different images named 001.jpg in cam1 and cam2 (DC-07)
    await fsPromises.writeFile(path.join(srcRoot, 'train', 'cam1', '001.jpg'), 'CAM1-DATA')
    await fsPromises.writeFile(
      path.join(srcRoot, 'train', 'cam1', '001.json'),
      JSON.stringify({
        version: '4.6.0',
        flags: {},
        shapes: [
          {
            label: 'zebra',
            // Reversed points + slight out-of-bounds (DC-08)
            points: [
              [120, 60],
              [-20, 20]
            ],
            group_id: null,
            shape_type: 'rectangle',
            flags: {}
          },
          {
            label: 'ignored_poly',
            points: [
              [1, 2],
              [3, 4],
              [5, 6]
            ],
            group_id: null,
            shape_type: 'polygon',
            flags: {}
          }
        ],
        imagePath: 'C:\\Windows\\Path\\001.jpg',
        imageData: null,
        imageWidth: 100,
        imageHeight: 100
      })
    )

    await fsPromises.writeFile(path.join(srcRoot, 'train', 'cam2', '001.jpg'), 'CAM2-DATA')
    await fsPromises.writeFile(
      path.join(srcRoot, 'train', 'cam2', '001.json'),
      JSON.stringify({
        version: '4.6.0',
        flags: {},
        shapes: [
          {
            label: 'apple',
            points: [
              [10, 10],
              [50, 50]
            ],
            group_id: null,
            shape_type: 'rectangle',
            flags: {}
          }
        ],
        imagePath: '001.jpg',
        imageData: null,
        imageWidth: 100,
        imageHeight: 100
      })
    )

    // Prefix collision test: a/b_c/dup.jpg vs a_b/c/dup.jpg (DC-10)
    await fsPromises.writeFile(path.join(srcRoot, 'train', 'a', 'b_c', 'dup.JPG'), 'DUP-1')
    await fsPromises.writeFile(
      path.join(srcRoot, 'train', 'a', 'b_c', 'dup.JSON'),
      JSON.stringify({
        version: '4.6.0',
        flags: {},
        shapes: [
          {
            label: 'apple',
            points: [
              [0, 0],
              [50, 50]
            ],
            group_id: null,
            shape_type: 'rectangle',
            flags: {}
          }
        ],
        imagePath: 'dup.JPG',
        imageData: null,
        imageWidth: 100,
        imageHeight: 100
      })
    )
    await fsPromises.writeFile(path.join(srcRoot, 'train', 'a_b', 'c', 'dup.jpg'), 'DUP-2')
    await fsPromises.writeFile(
      path.join(srcRoot, 'train', 'a_b', 'c', 'dup.json'),
      JSON.stringify({
        version: '4.6.0',
        flags: {},
        shapes: [
          {
            label: 'zebra',
            points: [
              [10, 10],
              [90, 90]
            ],
            group_id: null,
            shape_type: 'rectangle',
            flags: {}
          }
        ],
        imagePath: 'dup.jpg',
        imageData: null,
        imageWidth: 100,
        imageHeight: 100
      })
    )

    // Orphan JSON without matching image must be skipped, never writing orphan .txt
    await fsPromises.writeFile(
      path.join(srcRoot, 'train', 'cam1', 'orphan.json'),
      JSON.stringify({
        version: '4.6.0',
        flags: {},
        shapes: [
          {
            label: 'apple',
            points: [
              [0, 0],
              [10, 10]
            ],
            group_id: null,
            shape_type: 'rectangle',
            flags: {}
          }
        ],
        imagePath: 'missing.jpg',
        imageData: null,
        imageWidth: 100,
        imageHeight: 100
      })
    )

    const result = await exportDatasetAsync({
      sourceDir: srcRoot,
      exportDir: outRoot,
      preferredLabels: ['zebra']
    })

    assert.equal(result.success, true)
    assert.equal(result.processedFiles, 4)
    assert.equal(result.skippedFiles, 1)
    // Deterministic class order: preferred 'zebra' first, then 'apple'
    assert.deepEqual(result.labelList, ['zebra', 'apple'])

    // Verify cam1 vs cam2 copied their OWN distinct image contents (no cross-folder mismatch!)
    assert.equal(
      await fsPromises.readFile(path.join(outRoot, 'train', 'images', 'cam1_001.jpg'), 'utf-8'),
      'CAM1-DATA'
    )
    assert.equal(
      await fsPromises.readFile(path.join(outRoot, 'train', 'images', 'cam2_001.jpg'), 'utf-8'),
      'CAM2-DATA'
    )

    // Verify clamped YOLO box for cam1_001: x in [0, 100], y in [20, 60] -> xc=0.5, yc=0.4, w=1, h=0.4
    const cam1Txt = await fsPromises.readFile(
      path.join(outRoot, 'train', 'labels', 'cam1_001.txt'),
      'utf-8'
    )
    assert.equal(cam1Txt, '0 0.5 0.4 1 0.4')

    // Verify both colliding stems survived without overwriting each other
    const exportedImages = await fsPromises.readdir(path.join(outRoot, 'train', 'images'))
    const exportedLabels = await fsPromises.readdir(path.join(outRoot, 'train', 'labels'))
    assert.equal(exportedImages.length, 4)
    assert.equal(exportedLabels.length, 4)
    assert.ok(exportedLabels.every((f) => f.endsWith('.txt')))

    // Verify data.yaml uses `train: train/images` (NOT `../train/images`) and omits nonexistent val/test
    const yamlText = await fsPromises.readFile(path.join(outRoot, 'data.yaml'), 'utf-8')
    assert.ok(yamlText.includes('train: train/images'))
    assert.ok(!yamlText.includes('../train/images'))
    assert.ok(!yamlText.includes('val:'))
    assert.ok(yamlText.includes('nc: 2'))
    assert.ok(yamlText.includes('names: ["zebra","apple"]'))
  })
})

test('INV-7 & DC-12: Directory scanning tolerates corrupt JSON, uppercase extensions, broken symlinks & root analysis has no empty tag', async () => {
  await withTempDir(async (root) => {
    await fsPromises.writeFile(path.join(root, 'root_photo.JPG'), 'jpg-bytes')
    await fsPromises.writeFile(path.join(root, 'root_photo.json'), '{broken-json')
    await fsPromises.writeFile(path.join(root, 'good.webp'), 'webp-bytes')
    await fsPromises.writeFile(
      path.join(root, 'good.json'),
      '\uFEFF' +
        JSON.stringify({
          shapes: [
            {
              label: 'dog',
              points: [
                [0, 0],
                [10, 10]
              ],
              group_id: null,
              shape_type: 'rectangle',
              flags: {}
            }
          ]
        })
    )
    await tryCreateSymlink(path.join(root, 'does-not-exist'), path.join(root, 'broken-link'))

    const scanned = await scanFilesAsync(root, SUPPORTED_IMAGE_EXTENSIONS)
    assert.equal(scanned.files.length, 2)
    assert.equal(getMimeTypeForImage('a.PNG'), 'image/png')
    assert.equal(getMimeTypeForImage('a.webp'), 'image/webp')

    const detailed = await getFullFileDetailAsync(root, scanned.files)
    assert.equal(detailed.details.length, 2)
    assert.equal(detailed.warnings.length, 1)
    const corruptEntry = detailed.details.find((d) => d.fileName === 'root_photo.JPG')
    const goodEntry = detailed.details.find((d) => d.fileName === 'good.webp')
    assert.equal(corruptEntry?.corruptedLabel, true)
    assert.deepEqual(goodEntry?.classes, ['dog'])

    // Analysis tags on root-level files must be [] (never [""])
    const analysisRes = await getFullFileDetailForAnalysisAsync(root, scanned.files)
    assert.equal(analysisRes.details.length, 2)
    for (const item of analysisRes.details) {
      assert.deepEqual(item.tags, [])
    }

    // safeReadLabelFile distinguishes missing vs corrupt
    const missing = await safeReadLabelFile(path.join(root, 'nope.json'))
    assert.equal(missing.exists, false)
    assert.equal(missing.ok, true)
  })
})

test('ST-09: applyFileFilters computes AND intersection of RegExp and Labels safely', () => {
  const files = [
    { path: '/data/cam1_001.jpg', classes: ['cat', 'dog'], show: true },
    { path: '/data/cam1_002.jpg', classes: ['bird'], show: true },
    { path: '/data/cam2_001.jpg', classes: ['cat'], show: true }
  ]

  applyFileFilters(files, ['cat'], 'cam1')
  assert.deepEqual(
    files.map((f) => f.show),
    [true, false, false]
  )

  // Invalid RegExp falls back cleanly without breaking label filter
  applyFileFilters(files, ['cat'], '[invalid-regex')
  assert.deepEqual(
    files.map((f) => f.show),
    [true, false, true]
  )

  // Unit checks for helpers
  assert.equal(
    convertShapeToYoloBox(
      { label: 'x', points: [[0, 0]], group_id: null, shape_type: 'rectangle', flags: {} },
      100,
      100
    ),
    null
  )
  const used = new Set<string>()
  const stem1 = buildUniqueOutputStem('/root/a/b_c/1.json', '/root', used)
  const stem2 = buildUniqueOutputStem('/root/a_b/c/1.json', '/root', used)
  assert.notEqual(stem1, stem2)
})

test('collectDeterministicLabelList returns identical order across repeated runs', async () => {
  await withTempDir(async (root) => {
    await fsPromises.writeFile(
      path.join(root, 'b.json'),
      JSON.stringify({
        shapes: [
          {
            label: 'beta',
            shape_type: 'rectangle',
            points: [
              [0, 0],
              [1, 1]
            ],
            group_id: null,
            flags: {}
          }
        ]
      })
    )
    await fsPromises.writeFile(
      path.join(root, 'a.json'),
      JSON.stringify({
        shapes: [
          {
            label: 'alpha',
            shape_type: 'rectangle',
            points: [
              [0, 0],
              [1, 1]
            ],
            group_id: null,
            flags: {}
          }
        ]
      })
    )
    const run1 = await collectDeterministicLabelList([root])
    const run2 = await collectDeterministicLabelList([root])
    assert.deepEqual(run1.labelList, ['alpha', 'beta'])
    assert.deepEqual(run1.labelList, run2.labelList)
  })
})

test('exportDatasetAsync rejects overlapping dirs, rejects empty datasets, and supports flat folder fallback', async () => {
  await withTempDir(async (root) => {
    const flatSrc = path.join(root, 'flat_src')
    const outDir = path.join(root, 'flat_out')
    await fsPromises.mkdir(flatSrc, { recursive: true })
    await fsPromises.mkdir(outDir, { recursive: true })

    // Overlapping dir must be rejected
    const overlapRes = await exportDatasetAsync({ sourceDir: root, exportDir: outDir })
    assert.equal(overlapRes.success, false)
    assert.ok(overlapRes.error?.includes('不可與來源目錄相同或互為子目錄'))

    // Empty source dir must fail cleanly instead of returning false success
    const emptyRes = await exportDatasetAsync({ sourceDir: flatSrc, exportDir: outDir })
    assert.equal(emptyRes.success, false)

    // Flat directory with valid image + JSON exports under train split
    await fsPromises.writeFile(path.join(flatSrc, 'pic.png'), 'png-data')
    await fsPromises.writeFile(
      path.join(flatSrc, 'pic.json'),
      JSON.stringify({
        version: '4.6.0',
        flags: {},
        shapes: [
          {
            label: 'person',
            points: [
              [20, 40],
              [60, 80]
            ],
            group_id: null,
            shape_type: 'rectangle',
            flags: {}
          }
        ],
        imagePath: 'pic.png',
        imageData: null,
        imageWidth: 100,
        imageHeight: 100
      })
    )

    const flatRes = await exportDatasetAsync({ sourceDir: flatSrc, exportDir: outDir })
    assert.equal(flatRes.success, true)
    assert.equal(flatRes.processedFiles, 1)
    assert.deepEqual(flatRes.labelList, ['person'])
    assert.equal(
      await fsPromises.readFile(path.join(outDir, 'train', 'labels', 'pic.txt'), 'utf-8'),
      '0 0.4 0.6 0.4 0.4'
    )
  })
})

test('transferImagesWithLabels moves both image and companion .json together when label exists', async () => {
  await withTempDir(async (root) => {
    const srcDir = path.join(root, 'src')
    const tarDir = path.join(root, 'tar')
    await fsPromises.mkdir(srcDir, { recursive: true })
    await fsPromises.mkdir(tarDir, { recursive: true })

    const img = path.join(srcDir, 'car.jpg')
    const json = path.join(srcDir, 'car.json')
    await fsPromises.writeFile(img, 'car-bytes')
    await fsPromises.writeFile(json, '{"shapes":[]}')

    const res = await transferImagesWithLabels([{ src: img, tar: tarDir }], 'move')
    assert.equal(res.succeeded, 1)
    assert.equal(res.failed.length, 0)
    assert.equal(await fsPromises.readFile(path.join(tarDir, 'car.jpg'), 'utf-8'), 'car-bytes')
    assert.equal(await fsPromises.readFile(path.join(tarDir, 'car.json'), 'utf-8'), '{"shapes":[]}')
    await assert.rejects(() => fsPromises.access(img))
    await assert.rejects(() => fsPromises.access(json))
  })
})

test('transferImagesWithLabels rolls back moved image when moving companion .json fails', async () => {
  await withTempDir(async (root) => {
    const srcDir = path.join(root, 'src')
    const tarDir = path.join(root, 'tar')
    await fsPromises.mkdir(srcDir, { recursive: true })
    await fsPromises.mkdir(tarDir, { recursive: true })

    const img = path.join(srcDir, 'car.jpg')
    const json = path.join(srcDir, 'car.json')
    await fsPromises.writeFile(img, 'car-bytes')
    await fsPromises.writeFile(json, '{"shapes":[]}')

    const originalRename = fsPromises.rename.bind(fsPromises)
    const renameSpy = vi
      .spyOn(fsPromises, 'rename')
      .mockImplementation(async (oldPath, newPath) => {
        if (String(oldPath).endsWith('.json')) {
          throw Object.assign(new Error('EACCES: simulated locked label'), { code: 'EACCES' })
        }
        return originalRename(oldPath, newPath)
      })

    try {
      const res = await transferImagesWithLabels([{ src: img, tar: tarDir }], 'move')
      assert.equal(res.succeeded, 0)
      assert.equal(res.failed.length, 1)
      assert.deepEqual(res.movedSrcPaths, [])
      // Image must have been rolled back to srcDir so neither file is orphaned
      assert.equal(await fsPromises.readFile(img, 'utf-8'), 'car-bytes')
      assert.equal(await fsPromises.readFile(json, 'utf-8'), '{"shapes":[]}')
      await assert.rejects(() => fsPromises.access(path.join(tarDir, 'car.jpg')))
    } finally {
      renameSpy.mockRestore()
    }
  })
})

test('exportDatasetAsync supports AbortSignal cancellation and warns on duplicate valid/val folders', async () => {
  await withTempDir(async (root) => {
    const srcDir = path.join(root, 'src')
    const validDir = path.join(srcDir, 'valid')
    const valDir = path.join(srcDir, 'val')
    const outDir = path.join(root, 'out')
    await fsPromises.mkdir(validDir, { recursive: true })
    await fsPromises.mkdir(valDir, { recursive: true })
    await fsPromises.mkdir(outDir, { recursive: true })

    await fsPromises.writeFile(path.join(validDir, 'a.png'), 'img')
    await fsPromises.writeFile(
      path.join(validDir, 'a.json'),
      JSON.stringify({
        version: '4.6.0',
        flags: {},
        shapes: [
          {
            label: 'cat',
            points: [
              [10, 10],
              [50, 50]
            ],
            group_id: null,
            shape_type: 'rectangle',
            flags: {}
          }
        ],
        imagePath: 'a.png',
        imageData: null,
        imageWidth: 100,
        imageHeight: 100
      })
    )

    // Pre-aborted signal cancels cleanly
    const controller = new AbortController()
    controller.abort()
    const canceledRes = await exportDatasetAsync({
      sourceDir: srcDir,
      exportDir: outDir,
      signal: controller.signal
    })
    assert.equal(canceledRes.success, false)
    assert.equal(canceledRes.canceled, true)
    assert.ok(canceledRes.warnings.some((w) => w.includes('val/')))

    // Normal run succeeds and retains duplicate-split warning
    const okRes = await exportDatasetAsync({ sourceDir: srcDir, exportDir: outDir })
    assert.equal(okRes.success, true)
    assert.ok(okRes.warnings.some((w) => w.includes('val/')))
  })
})
