import { registerHooks } from 'node:module'
import { existsSync, statSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
import * as path from 'node:path'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function isFile(filePath) {
  return existsSync(filePath) && statSync(filePath).isFile()
}

function resolveWithTsExtension(basePath) {
  if (isFile(basePath)) {
    return basePath
  }
  const tsCandidate = `${basePath}.ts`
  if (isFile(tsCandidate)) {
    return tsCandidate
  }
  const indexTsCandidate = path.join(basePath, 'index.ts')
  if (isFile(indexTsCandidate)) {
    return indexTsCandidate
  }
  return null
}

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('@shared/')) {
      const target = resolveWithTsExtension(
        path.join(repoRoot, 'src', 'shared', specifier.slice('@shared/'.length))
      )
      if (target) {
        return nextResolve(pathToFileURL(target).href, context)
      }
    }
    if (specifier.startsWith('@renderer/')) {
      const target = resolveWithTsExtension(
        path.join(repoRoot, 'src', 'renderer', 'src', specifier.slice('@renderer/'.length))
      )
      if (target) {
        return nextResolve(pathToFileURL(target).href, context)
      }
    }
    if (
      (specifier.startsWith('./') || specifier.startsWith('../')) &&
      !path.extname(specifier) &&
      context.parentURL
    ) {
      const parentDir = path.dirname(fileURLToPath(context.parentURL))
      const target = resolveWithTsExtension(path.resolve(parentDir, specifier))
      if (target) {
        return nextResolve(pathToFileURL(target).href, context)
      }
    }
    return nextResolve(specifier, context)
  }
})
