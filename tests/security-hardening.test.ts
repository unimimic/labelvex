import assert from 'node:assert/strict'
import { promises as fsPromises } from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { test } from 'vitest'

import { analyzeDirectoryAsync } from '../src/main/analysis'
import { PathAccessGuard } from '../src/main/pathAccessGuard'
import { buildReleaseDownloadUrl } from '../src/main/updateUrl'
import { computeAnalysisSummary } from '@renderer/features/analysis/analysisSlice'
import { compileSafeRegExp, MAX_FILTER_REGEXP_LENGTH } from '@renderer/features/canvas/filterLogic'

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
  const dir = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'labelvex-sec-test-'))
  try {
    await fn(dir)
  } finally {
    await fsPromises.rm(dir, { recursive: true, force: true })
  }
}

test('PathAccessGuard enforces workspace boundary, blocks traversal, non-images, and symlinks, and revokes old roots', async () => {
  await withTempDir(async (root) => {
    const ws1 = path.join(root, 'ws1')
    const ws1Sibling = path.join(root, 'ws1-sibling')
    const ws2 = path.join(root, 'ws2')
    const outside = path.join(root, 'outside')
    await Promise.all([
      fsPromises.mkdir(path.join(ws1, 'nested'), { recursive: true }),
      fsPromises.mkdir(ws1Sibling, { recursive: true }),
      fsPromises.mkdir(ws2, { recursive: true }),
      fsPromises.mkdir(outside, { recursive: true })
    ])

    const img1 = path.join(ws1, 'nested', 'frame_01.JPG')
    const txt1 = path.join(ws1, 'notes.txt')
    const siblingImg = path.join(ws1Sibling, 'other.jpg')
    const ws2Img = path.join(ws2, 'next.png')
    const secretImg = path.join(outside, 'secret.png')
    const secretJson = path.join(outside, 'secret.json')

    await Promise.all([
      fsPromises.writeFile(img1, 'jpg'),
      fsPromises.writeFile(txt1, 'secret'),
      fsPromises.writeFile(siblingImg, 'sibling'),
      fsPromises.writeFile(ws2Img, 'png'),
      fsPromises.writeFile(secretImg, 'secret'),
      fsPromises.writeFile(secretJson, '{"shapes":[]}')
    ])

    // Symlink escape attempts inside ws1 (skipped only on Windows without symlink privileges)
    const symlinkImg = path.join(ws1, 'leak.png')
    const imgWithSymlinkLabel = path.join(ws1, 'trap.png')
    const symlinkLabel = path.join(ws1, 'trap.json')
    await fsPromises.writeFile(imgWithSymlinkLabel, 'png')
    const symlinkImgCreated = await tryCreateSymlink(secretImg, symlinkImg)
    const symlinkLabelCreated = await tryCreateSymlink(secretJson, symlinkLabel)

    const guard = new PathAccessGuard()

    // Before authorizing any workspace, everything is rejected
    assert.equal(await guard.resolveAuthorizedWorkspaceImage(img1), null)

    // Authorize ws1
    await guard.setWorkspaceRoot(ws1)
    assert.ok(await guard.resolveAuthorizedWorkspaceImage(img1))

    // Reject non-image, sibling prefix trick, path traversal, null bytes, and symlinks
    assert.equal(await guard.resolveAuthorizedWorkspaceImage(txt1), null)
    assert.equal(await guard.resolveAuthorizedWorkspaceImage(siblingImg), null)
    assert.equal(
      await guard.resolveAuthorizedWorkspaceImage(path.join(ws1, '..', 'outside', 'secret.png')),
      null
    )
    assert.equal(await guard.resolveAuthorizedWorkspaceImage(`${img1}\0.png`), null)
    if (symlinkImgCreated) {
      assert.equal(await guard.resolveAuthorizedWorkspaceImage(symlinkImg), null)
    }

    // Companion label check succeeds for normal image (missing .json is allowed for read/write)
    const okLabel = await guard.resolveAuthorizedCompanionLabelPath(img1)
    assert.equal(okLabel.ok, true)

    // Companion label check rejects symlinked .json
    if (symlinkLabelCreated) {
      const badLabel = await guard.resolveAuthorizedCompanionLabelPath(imgWithSymlinkLabel)
      assert.equal(badLabel.ok, false)
    }

    // Switching workspace to ws2 revokes ws1 immediately
    await guard.setWorkspaceRoot(ws2)
    assert.equal(await guard.resolveAuthorizedWorkspaceImage(img1), null)
    assert.ok(await guard.resolveAuthorizedWorkspaceImage(ws2Img))
  })
})

test('PathAccessGuard enforces transfer target and export directory authorization', async () => {
  await withTempDir(async (root) => {
    const ws = path.join(root, 'workspace')
    const authorizedTarget = path.join(root, 'target-ok')
    const unauthorizedTarget = path.join(root, 'target-unauth')
    const exportSrc = path.join(root, 'export-src')
    const exportDst = path.join(root, 'export-dst')
    await Promise.all([
      fsPromises.mkdir(ws, { recursive: true }),
      fsPromises.mkdir(authorizedTarget, { recursive: true }),
      fsPromises.mkdir(unauthorizedTarget, { recursive: true }),
      fsPromises.mkdir(exportSrc, { recursive: true }),
      fsPromises.mkdir(exportDst, { recursive: true })
    ])

    const img = path.join(ws, 'sample.png')
    await fsPromises.writeFile(img, 'png')

    const guard = new PathAccessGuard()
    await guard.setWorkspaceRoot(ws)

    // Transfer fails until target directory is explicitly authorized
    const unauthTransfer = await guard.resolveAuthorizedTransferPair({
      src: img,
      tar: unauthorizedTarget
    })
    assert.equal(unauthTransfer.ok, false)

    await guard.authorizeTransferTargetDir(authorizedTarget)
    const okTransfer = await guard.resolveAuthorizedTransferPair({
      src: img,
      tar: authorizedTarget
    })
    assert.equal(okTransfer.ok, true)

    // Export fails until BOTH directories are explicitly authorized via Browse dialog
    assert.equal((await guard.validateAuthorizedExportDirs(exportSrc, exportDst)).ok, false)
    await guard.authorizeExportDir(exportSrc)
    assert.equal((await guard.validateAuthorizedExportDirs(exportSrc, exportDst)).ok, false)
    await guard.authorizeExportDir(exportDst)
    assert.equal((await guard.validateAuthorizedExportDirs(exportSrc, exportDst)).ok, true)
  })
})

test('analysis aggregation is immune to prototype key collisions (__proto__, constructor, toString)', async () => {
  await withTempDir(async (root) => {
    const sub = path.join(root, 'batch')
    await fsPromises.mkdir(sub, { recursive: true })
    await fsPromises.writeFile(path.join(sub, 'a.jpg'), 'a')
    await fsPromises.writeFile(
      path.join(sub, 'a.json'),
      JSON.stringify({
        shapes: [
          {
            label: '__proto__',
            shape_type: 'rectangle',
            points: [
              [0, 0],
              [1, 1]
            ],
            group_id: null,
            flags: {}
          },
          {
            label: 'constructor',
            shape_type: 'rectangle',
            points: [
              [0, 0],
              [1, 1]
            ],
            group_id: null,
            flags: {}
          },
          {
            label: 'toString',
            shape_type: 'rectangle',
            points: [
              [0, 0],
              [1, 1]
            ],
            group_id: null,
            flags: {}
          },
          {
            label: 'toString',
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

    const { summary } = await analyzeDirectoryAsync(root)
    assert.equal(Object.getOwnPropertyDescriptor(summary.classCounts, '__proto__')?.value, 1)
    assert.equal(summary.classCounts['constructor'], 1)
    assert.equal(summary.classCounts['toString'], 2)
    assert.equal(summary.classCountsByImg['toString'], 1)
    assert.equal(({} as Record<string, unknown>)['polluted'], undefined)

    const rendererSummary = computeAnalysisSummary([
      {
        fullpath: path.join(sub, 'a.jpg'),
        relativePath: 'batch/a.jpg',
        fileName: 'a.jpg',
        classes: ['__proto__', 'constructor', 'toString', 'toString'],
        tags: ['batch']
      }
    ])
    assert.equal(
      Object.getOwnPropertyDescriptor(rendererSummary.classCounts, '__proto__')?.value,
      1
    )
    assert.equal(rendererSummary.classCounts['constructor'], 1)
    assert.equal(rendererSummary.classCounts['toString'], 2)
  })
})

test('compileSafeRegExp blocks oversized and catastrophic nested-quantifier patterns while allowing normal regex', () => {
  assert.ok(compileSafeRegExp('^cam[0-9]+_.*\\.jpg$'))
  assert.ok(compileSafeRegExp('train|valid'))
  assert.equal(compileSafeRegExp('a'.repeat(MAX_FILTER_REGEXP_LENGTH + 1)), null)
  assert.equal(compileSafeRegExp('(a+)+$'), null)
  assert.equal(compileSafeRegExp('(\\w*)*foo'), null)
  assert.equal(compileSafeRegExp('(a+){2,}'), null)
})

test('buildReleaseDownloadUrl validates semver tags and rejects injection payloads', () => {
  assert.equal(
    buildReleaseDownloadUrl('0.0.7'),
    'https://github.com/unimimic/labelvex/releases/tag/v0.0.7'
  )
  assert.equal(
    buildReleaseDownloadUrl('v1.2.3-beta.1'),
    'https://github.com/unimimic/labelvex/releases/tag/v1.2.3-beta.1'
  )
  assert.equal(
    buildReleaseDownloadUrl('../evil/path?x=1'),
    'https://github.com/unimimic/labelvex/releases/latest'
  )
  assert.equal(
    buildReleaseDownloadUrl('javascript:alert(1)'),
    'https://github.com/unimimic/labelvex/releases/latest'
  )
  assert.equal(
    buildReleaseDownloadUrl(undefined),
    'https://github.com/unimimic/labelvex/releases/latest'
  )
})
