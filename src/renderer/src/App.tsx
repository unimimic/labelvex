import { ToggleGroup, ToggleGroupItem } from '@renderer/components/ui/toggle-group'
import { Tooltip, TooltipContent, TooltipTrigger } from '@renderer/components/ui/tooltip'
import { ArrowRightFromLine, Kanban, Minus, Scan, Settings, Square, X } from 'lucide-react'
import { type JSX, Suspense, lazy } from 'react'
import { HashRouter, Link, Route, Routes, useLocation, useNavigate } from 'react-router-dom'
import { AppLifecycle } from './components/AppLifecycle'
import { ErrorBoundary } from './components/ErrorBoundary'
import { ModeToggle } from './components/mode-toggle'
import { Button } from './components/ui/button'
import { ChangelogDialog } from './components/widgets/changelog-dialog'
import { StatusBar } from './components/widgets/status-bar'
import { UpdateNotifier } from './components/widgets/update-notifier'
import DetLabel from './pages/DetLabel'

const AnalysisPage = lazy(() => import('./pages/analysis'))
const Export = lazy(() => import('./pages/export'))

function getActiveNavValue(pathname: string): string {
  if (pathname.startsWith('/export')) {
    return 'export'
  }
  if (pathname.startsWith('/analysis')) {
    return 'analysis'
  }
  return 'detlabel'
}

function AppShell(): JSX.Element {
  const location = useLocation()
  const navigate = useNavigate()
  const activeNavValue = getActiveNavValue(location.pathname)

  const handleCloseWindow = (): void => {
    window.api.closeWindow()
  }

  const handleMaximizeWindow = (): void => {
    window.api.maximizeWindow()
  }

  const handleMinimizeWindow = (): void => {
    window.api.minimizeWindow()
  }

  const handleWindows = (): JSX.Element => {
    if (navigator.userAgent.indexOf('Mac') === -1) {
      return (
        <>
          <Button
            variant="link"
            size="sm"
            aria-label="Minimize window"
            onClick={handleMinimizeWindow}
            className="hover:bg-secondary"
          >
            <Minus className="h-5 w-5" />
          </Button>
          <Button
            variant="link"
            size="sm"
            aria-label="Maximize window"
            onClick={handleMaximizeWindow}
            className="hover:bg-secondary"
          >
            <Square className="h-5 w-5" />
          </Button>
          <Button
            variant="link"
            size="sm"
            aria-label="Close window"
            onClick={handleCloseWindow}
            className="hover:bg-secondary"
          >
            <X className="h-5 w-5" />
          </Button>
        </>
      )
    }
    return <></>
  }

  return (
    <>
      <AppLifecycle />
      <div className="flex flex-col h-screen select-none">
        {/* main */}
        <div className="flex flex-none h-8">
          <div className="draggable flex flex-1 justify-center items-center">
            <div>LabelVex</div>
          </div>
          <div className="flex justify-center items-center pr-1">{handleWindows()}</div>
        </div>
        <div className="flex-1 flex flex-row overflow-hidden">
          {/* side bar */}
          <div className="flex-none w-12 flex flex-col">
            <div className="flex-none">
              <ToggleGroup type="single" value={activeNavValue} className="flex-col">
                <Tooltip>
                  <TooltipTrigger asChild>
                    <ToggleGroupItem value="detlabel" aria-label="Label" asChild>
                      <Link to="/">
                        <Scan />
                      </Link>
                    </ToggleGroupItem>
                  </TooltipTrigger>
                  <TooltipContent side="right">
                    <p>Label</p>
                  </TooltipContent>
                </Tooltip>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <ToggleGroupItem value="export" aria-label="Export" asChild>
                      <Link to="/export">
                        <ArrowRightFromLine />
                      </Link>
                    </ToggleGroupItem>
                  </TooltipTrigger>
                  <TooltipContent side="right">
                    <p>Export</p>
                  </TooltipContent>
                </Tooltip>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <ToggleGroupItem value="analysis" aria-label="Analysis" asChild>
                      <Link to="/analysis">
                        <Kanban />
                      </Link>
                    </ToggleGroupItem>
                  </TooltipTrigger>
                  <TooltipContent side="right">
                    <p>Analysis</p>
                  </TooltipContent>
                </Tooltip>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <span tabIndex={0} className="inline-flex">
                      <ToggleGroupItem value="settings" aria-label="Settings" disabled>
                        <Settings />
                      </ToggleGroupItem>
                    </span>
                  </TooltipTrigger>
                  <TooltipContent side="right">
                    <p>Settings（即將推出）</p>
                  </TooltipContent>
                </Tooltip>
              </ToggleGroup>
            </div>
            <div className="flex-1 flex flex-col justify-end items-center gap-2 pb-2">
              <ChangelogDialog />
              <ModeToggle />
            </div>
          </div>
          {/* content */}
          <div className="flex-1 min-w-0">
            <Suspense
              fallback={
                <div className="h-full w-full flex items-center justify-center text-sm text-muted-foreground">
                  載入頁面中...
                </div>
              }
            >
              <Routes>
                <Route path="/" element={<DetLabel />} />
                <Route path="/export" element={<Export />} />
                <Route
                  path="/analysis"
                  element={<AnalysisPage onNavigateToLabeler={() => navigate('/')} />}
                />
              </Routes>
            </Suspense>
          </div>
        </div>
        {/* status bar */}
        <StatusBar />
      </div>
      <UpdateNotifier />
    </>
  )
}

function App(): JSX.Element {
  return (
    <ErrorBoundary>
      <HashRouter>
        <AppShell />
      </HashRouter>
    </ErrorBoundary>
  )
}

export default App
