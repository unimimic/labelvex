import { Button } from '@renderer/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@renderer/components/ui/dialog'
import { ScrollArea } from '@renderer/components/ui/scroll-area'
import { Tooltip, TooltipContent, TooltipTrigger } from '@renderer/components/ui/tooltip'
import {
  checkVersionUpdate,
  getAppVersion,
  getRawChangelog,
  markVersionSeen,
  parseChangelog,
  RELEASES_PAGE_URL,
  tokenizeInlineCode
} from '@renderer/lib/changelog'
import { ExternalLink, Loader2, RefreshCw, ScrollText, Sparkles } from 'lucide-react'
import { type JSX, useCallback, useMemo, useState } from 'react'

interface ChangelogDialogProps {
  currentVersion?: string
  rawChangelog?: string
}

function getSectionBadgeClass(title: string): string {
  const normalized = title.toLowerCase()
  if (normalized.includes('新增') || normalized.includes('added')) {
    return 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30'
  }
  if (normalized.includes('修復') || normalized.includes('fix')) {
    return 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30'
  }
  if (normalized.includes('說明') || normalized.includes('封存') || normalized.includes('note')) {
    return 'bg-muted text-muted-foreground border-border'
  }
  return 'bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-500/30'
}

function formatReleaseHeading(version: string, isUnreleased: boolean): string {
  if (isUnreleased || !/^\d/.test(version)) {
    return version
  }
  return `v${version}`
}

function InlineFormattedText({ text }: { text: string }): JSX.Element {
  const tokens = useMemo(() => tokenizeInlineCode(text), [text])
  return (
    <>
      {tokens.map((token, idx) =>
        token.type === 'code' ? (
          <code
            key={idx}
            className="mx-0.5 rounded bg-muted px-1 py-0.5 font-mono text-[11px] text-foreground"
          >
            {token.value}
          </code>
        ) : (
          <span key={idx}>{token.value}</span>
        )
      )}
    </>
  )
}

export function ChangelogDialog({
  currentVersion = getAppVersion(),
  rawChangelog = getRawChangelog()
}: ChangelogDialogProps): JSX.Element {
  const [initialUpdateCheck] = useState(() => checkVersionUpdate(currentVersion))
  const [open, setOpen] = useState(initialUpdateCheck.hasNewVersion)
  const [hasUnreadUpdate, setHasUnreadUpdate] = useState(initialUpdateCheck.hasNewVersion)
  const upgradedFromVersion = initialUpdateCheck.previousVersion
  const [isCheckingUpdate, setIsCheckingUpdate] = useState(false)
  const [checkFeedback, setCheckFeedback] = useState<string | null>(null)

  const releases = useMemo(() => parseChangelog(rawChangelog), [rawChangelog])
  const canCheckForUpdates =
    typeof window !== 'undefined' && typeof window.api?.checkForUpdates === 'function'

  const handleOpenChange = useCallback(
    (nextOpen: boolean) => {
      setOpen(nextOpen)
      if (!nextOpen && hasUnreadUpdate) {
        markVersionSeen(currentVersion)
        setHasUnreadUpdate(false)
      }
    },
    [currentVersion, hasUnreadUpdate]
  )

  const handleTriggerClick = useCallback(() => {
    setCheckFeedback(null)
    setOpen(true)
  }, [])

  const handleCheckForUpdates = useCallback(async () => {
    if (isCheckingUpdate || typeof window.api?.checkForUpdates !== 'function') {
      return
    }
    setIsCheckingUpdate(true)
    setCheckFeedback(null)
    try {
      const result = await window.api.checkForUpdates()
      if (!result?.ok) {
        setCheckFeedback(result?.error || '檢查更新失敗')
      } else if (result.state?.status === 'available') {
        const nextVer = result.state.availableVersion
          ? `v${result.state.availableVersion}`
          : '最新版本'
        setCheckFeedback(`發現新版本 ${nextVer}（關閉視窗即可於右下角更新）`)
      } else if (result.state?.status === 'downloading') {
        setCheckFeedback('正在背景下載更新中...')
      } else if (result.state?.status === 'downloaded') {
        setCheckFeedback('新版本已下載完成（關閉視窗即可重啟更新）')
      } else if (result.state?.status === 'not-available') {
        setCheckFeedback('目前已是最新版本')
      }
    } catch {
      setCheckFeedback('檢查更新失敗，請稍後再試')
    } finally {
      setIsCheckingUpdate(false)
    }
  }, [isCheckingUpdate])

  return (
    <>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant="outline"
            size="icon"
            aria-label="更新日誌"
            onClick={handleTriggerClick}
            className="relative"
          >
            <ScrollText className="h-[1.15rem] w-[1.15rem]" />
            {hasUnreadUpdate && (
              <span
                aria-label="有新版更新內容"
                className="absolute -right-0.5 -top-0.5 h-2.5 w-2.5 rounded-full bg-primary ring-2 ring-background"
              />
            )}
          </Button>
        </TooltipTrigger>
        <TooltipContent side="right">
          <p>
            {hasUnreadUpdate
              ? `已更新至 v${currentVersion} — 查看更新日誌`
              : `更新日誌 (v${currentVersion})`}
          </p>
        </TooltipContent>
      </Tooltip>

      <Dialog open={open} onOpenChange={handleOpenChange}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <ScrollText className="h-5 w-5 text-primary" />
              <span>LabelVex 更新日誌</span>
              <span className="rounded-md border bg-muted px-2 py-0.5 font-mono text-xs font-medium text-muted-foreground">
                v{currentVersion}
              </span>
            </DialogTitle>
            <DialogDescription>檢視各版本的新增功能、最佳化與安全性改進紀錄。</DialogDescription>
          </DialogHeader>

          {upgradedFromVersion && (
            <div className="flex items-center gap-2 rounded-md border border-primary/30 bg-primary/10 px-3 py-2 text-sm text-foreground">
              <Sparkles className="h-4 w-4 shrink-0 text-primary" />
              <span>
                已從 <code className="font-mono text-xs">v{upgradedFromVersion}</code> 更新至{' '}
                <code className="font-mono text-xs font-semibold">v{currentVersion}</code>
              </span>
            </div>
          )}

          <ScrollArea className="max-h-[55vh] pr-4">
            {releases.length === 0 ? (
              <p className="py-6 text-center text-sm text-muted-foreground">
                目前尚無更新日誌內容。
              </p>
            ) : (
              <div className="space-y-5">
                {releases.map((release) => {
                  const isCurrent = release.version === currentVersion
                  return (
                    <section
                      key={`${release.version}-${release.date ?? ''}`}
                      className="rounded-lg border bg-card/50 p-4"
                    >
                      <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b pb-2">
                        <div className="flex items-center gap-2">
                          <h3 className="font-mono text-sm font-semibold">
                            {formatReleaseHeading(release.version, release.isUnreleased)}
                          </h3>
                          {isCurrent && (
                            <span className="rounded-full bg-primary/15 px-2 py-0.5 text-[11px] font-medium text-primary">
                              目前版本
                            </span>
                          )}
                        </div>
                        {release.date && (
                          <span className="font-mono text-xs text-muted-foreground">
                            {release.date}
                          </span>
                        )}
                      </div>

                      <div className="space-y-3">
                        {release.sections.map((section) => (
                          <div key={section.title} className="space-y-1.5">
                            <span
                              className={`inline-block rounded border px-2 py-0.5 text-[11px] font-medium ${getSectionBadgeClass(section.title)}`}
                            >
                              {section.title}
                            </span>
                            <ul className="list-disc space-y-1.5 pl-5 text-sm leading-relaxed text-muted-foreground">
                              {section.items.map((item, idx) => (
                                <li key={idx}>
                                  <InlineFormattedText text={item} />
                                </li>
                              ))}
                            </ul>
                          </div>
                        ))}
                      </div>
                    </section>
                  )
                })}
              </div>
            )}
          </ScrollArea>

          <DialogFooter className="items-center sm:justify-between">
            <div className="flex flex-wrap items-center gap-3">
              <a
                href={RELEASES_PAGE_URL}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1.5 text-xs text-muted-foreground transition-colors hover:text-foreground"
              >
                <ExternalLink className="h-3.5 w-3.5" />
                <span>在 GitHub Releases 查看全部版本</span>
              </a>
              {canCheckForUpdates && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={isCheckingUpdate}
                  onClick={() => void handleCheckForUpdates()}
                  className="h-7 gap-1.5 text-xs"
                >
                  {isCheckingUpdate ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <RefreshCw className="h-3.5 w-3.5" />
                  )}
                  <span>{isCheckingUpdate ? '檢查中...' : '檢查更新'}</span>
                </Button>
              )}
              {checkFeedback && (
                <span className="text-xs text-muted-foreground">{checkFeedback}</span>
              )}
            </div>
            <Button type="button" onClick={() => handleOpenChange(false)}>
              {hasUnreadUpdate ? '我知道了' : '關閉'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
