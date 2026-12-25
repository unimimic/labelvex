import React from 'react'
import { logRendererEvent } from '@renderer/lib/logger'

interface ErrorBoundaryProps {
  children: React.ReactNode
}

interface ErrorBoundaryState {
  hasError: boolean
  errorMessage: string
}

export class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props)
    this.state = {
      hasError: false,
      errorMessage: ''
    }
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error?.message || String(error)
    }
  }

  componentDidCatch(error: Error, errorInfo: React.ErrorInfo): void {
    const detail = [
      error.stack || error.message,
      errorInfo.componentStack ? `Component stack:${errorInfo.componentStack}` : ''
    ]
      .filter(Boolean)
      .join('\n')
    logRendererEvent('error', 'ErrorBoundary', 'Uncaught render error', detail)
  }

  private handleReset = (): void => {
    this.setState({ hasError: false, errorMessage: '' })
  }

  render(): React.ReactNode {
    if (this.state.hasError) {
      return (
        <div className="flex flex-col items-center justify-center h-screen p-6 text-center bg-background text-foreground">
          <h2 className="text-xl font-semibold mb-2">發生未預期的介面錯誤</h2>
          <p className="text-sm text-muted-foreground mb-4 max-w-lg break-words">
            {this.state.errorMessage || 'Unknown error'}
          </p>
          <div className="flex gap-3">
            <button
              type="button"
              onClick={this.handleReset}
              className="px-4 py-2 text-sm rounded-md bg-primary text-primary-foreground hover:opacity-90"
            >
              嘗試恢復
            </button>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="px-4 py-2 text-sm rounded-md border border-input bg-background hover:bg-accent"
            >
              重新載入視窗
            </button>
          </div>
        </div>
      )
    }

    return this.props.children
  }
}
