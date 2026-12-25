import React from 'react'
import ReactDOM from 'react-dom/client'
import './assets/index.css'
import App from './App'
import { PaperProvider } from './context/PaperContext'
import { ReduxProvider } from './context/ReduxContext'
import { ThemeProvider } from '@renderer/components/theme-provider'
import { TooltipProvider } from '@renderer/components/ui/tooltip'

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
  <React.StrictMode>
    <PaperProvider>
      <ReduxProvider>
        <ThemeProvider defaultTheme="dark" storageKey="vite-ui-theme">
          <TooltipProvider>
            <App />
          </TooltipProvider>
        </ThemeProvider>
      </ReduxProvider>
    </PaperProvider>
  </React.StrictMode>
)
