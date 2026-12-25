import { useTheme } from '@renderer/components/theme-provider'
import { BarChart, type BarSeriesOption } from 'echarts/charts'
import {
  DataZoomComponent,
  GridComponent,
  LegendComponent,
  TooltipComponent,
  type DataZoomComponentOption,
  type GridComponentOption,
  type LegendComponentOption,
  type TooltipComponentOption
} from 'echarts/components'
import * as echarts from 'echarts/core'
import { CanvasRenderer } from 'echarts/renderers'
import React, { memo, useEffect, useMemo, useRef } from 'react'

echarts.use([
  BarChart,
  GridComponent,
  TooltipComponent,
  LegendComponent,
  DataZoomComponent,
  CanvasRenderer
])

type HBarOption = echarts.ComposeOption<
  | BarSeriesOption
  | GridComponentOption
  | TooltipComponentOption
  | LegendComponentOption
  | DataZoomComponentOption
>

interface HBarProps {
  yAxisData: string[]
  hasLabelData: number[]
  noLabelData: number[]
}

const MAX_VISIBLE_BARS = 20

const HBarInner: React.FC<HBarProps> = ({ yAxisData, hasLabelData, noLabelData }) => {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const chartRef = useRef<echarts.ECharts | null>(null)
  const { resolvedTheme } = useTheme()
  const isDark = resolvedTheme === 'dark'

  const chartHeight = useMemo(
    () => Math.max(200, Math.min(1000, yAxisData.length * 50)),
    [yAxisData.length]
  )

  const options = useMemo<HBarOption>(() => {
    const needsZoom = yAxisData.length > MAX_VISIBLE_BARS
    const textColor = isDark ? '#e5e7eb' : '#1f2937'
    const mutedAxisColor = isDark ? '#52525b' : '#d1d5db'
    const splitLineColor = isDark ? 'rgba(255, 255, 255, 0.1)' : 'rgba(0, 0, 0, 0.08)'

    return {
      backgroundColor: 'transparent',
      animation: yAxisData.length <= 50,
      textStyle: {
        color: textColor
      },
      tooltip: {
        trigger: 'axis',
        axisPointer: {
          type: 'shadow'
        },
        backgroundColor: isDark ? '#18181b' : '#ffffff',
        borderColor: isDark ? '#3f3f46' : '#e5e7eb',
        textStyle: {
          color: textColor
        }
      },
      legend: {
        textStyle: {
          color: textColor
        }
      },
      grid: {
        left: '3%',
        right: needsZoom ? '6%' : '4%',
        bottom: '3%',
        containLabel: true
      },
      dataZoom: needsZoom
        ? [
            {
              type: 'slider',
              yAxisIndex: 0,
              startValue: 0,
              endValue: MAX_VISIBLE_BARS - 1,
              borderColor: mutedAxisColor,
              textStyle: {
                color: textColor
              }
            },
            {
              type: 'inside',
              yAxisIndex: 0
            }
          ]
        : undefined,
      xAxis: {
        type: 'value',
        axisLabel: {
          color: textColor
        },
        axisLine: {
          lineStyle: {
            color: mutedAxisColor
          }
        },
        splitLine: {
          lineStyle: {
            color: splitLineColor
          }
        }
      },
      yAxis: {
        type: 'category',
        data: yAxisData,
        axisLabel: {
          color: textColor
        },
        axisLine: {
          lineStyle: {
            color: mutedAxisColor
          }
        }
      },
      series: [
        {
          name: 'Has Label',
          type: 'bar',
          stack: 'total',
          large: yAxisData.length > 100,
          label: {
            show: yAxisData.length <= 40,
            color: textColor
          },
          emphasis: {
            focus: 'series'
          },
          data: hasLabelData
        },
        {
          name: 'No Label',
          type: 'bar',
          stack: 'total',
          large: yAxisData.length > 100,
          label: {
            show: yAxisData.length <= 40,
            color: textColor
          },
          emphasis: {
            focus: 'series'
          },
          data: noLabelData
        }
      ]
    }
  }, [yAxisData, hasLabelData, noLabelData, isDark])

  const hasData = yAxisData.length > 0

  useEffect(() => {
    if (!hasData) {
      return
    }
    const container = containerRef.current
    if (!container) {
      return
    }

    const chart = echarts.init(container, undefined, { renderer: 'canvas' })
    chartRef.current = chart

    let resizeRaf: number | null = null
    const resizeObserver = new ResizeObserver(() => {
      if (resizeRaf !== null) {
        return
      }
      resizeRaf = window.requestAnimationFrame(() => {
        resizeRaf = null
        chart.resize()
      })
    })
    resizeObserver.observe(container)

    return () => {
      if (resizeRaf !== null) {
        window.cancelAnimationFrame(resizeRaf)
      }
      resizeObserver.disconnect()
      chart.dispose()
      chartRef.current = null
    }
  }, [hasData])

  useEffect(() => {
    const chart = chartRef.current
    if (!chart) {
      return
    }
    chart.setOption(options, true)
    chart.resize()
  }, [options, chartHeight])

  if (yAxisData.length === 0) {
    return (
      <div className="flex items-center justify-center h-32 text-sm text-muted-foreground">
        目前沒有子目錄標籤資料（所有圖片皆位於根目錄）
      </div>
    )
  }

  return <div ref={containerRef} style={{ height: `${chartHeight}px`, width: '100%' }} />
}

export const HBar = memo(HBarInner)
