import { useTheme } from '@renderer/components/theme-provider'
import type {
  CompositeKeyEntry,
  HeatmapCellData,
  ImbalanceMetric
} from '@renderer/features/analysis/imbalanceLogic'
import { HeatmapChart, type HeatmapSeriesOption } from 'echarts/charts'
import {
  DataZoomComponent,
  GridComponent,
  TooltipComponent,
  VisualMapComponent,
  type DataZoomComponentOption,
  type GridComponentOption,
  type TooltipComponentOption,
  type VisualMapComponentOption
} from 'echarts/components'
import * as echarts from 'echarts/core'
import { CanvasRenderer } from 'echarts/renderers'
import React, { memo, useEffect, useMemo, useRef } from 'react'

echarts.use([
  HeatmapChart,
  GridComponent,
  TooltipComponent,
  VisualMapComponent,
  DataZoomComponent,
  CanvasRenderer
])

type HeatmapOption = echarts.ComposeOption<
  | HeatmapSeriesOption
  | GridComponentOption
  | TooltipComponentOption
  | VisualMapComponentOption
  | DataZoomComponentOption
>

export interface ImbalanceHeatmapProps {
  xKeys: readonly CompositeKeyEntry[]
  yKeys: readonly CompositeKeyEntry[]
  cells: readonly HeatmapCellData[]
  metric: ImbalanceMetric
  xAxisTitle: string
  yAxisTitle: string
  selectedCellKey?: string | null
  onSelectCell: (cell: HeatmapCellData) => void
}

const MAX_VISIBLE_X = 16
const MAX_VISIBLE_Y = 14

function getMetricUnitLabel(metric: ImbalanceMetric): string {
  switch (metric) {
    case 'objectCount':
      return '個物件'
    case 'hasLabelCount':
      return '張已標註'
    case 'noLabelCount':
      return '張未標註'
    case 'labeledRate':
      return '%'
    case 'imageCount':
    default:
      return '張'
  }
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

const ImbalanceHeatmapInner: React.FC<ImbalanceHeatmapProps> = ({
  xKeys,
  yKeys,
  cells,
  metric,
  xAxisTitle,
  yAxisTitle,
  selectedCellKey,
  onSelectCell
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const chartRef = useRef<echarts.ECharts | null>(null)
  const onSelectCellRef = useRef(onSelectCell)

  const { resolvedTheme } = useTheme()
  const isDark = resolvedTheme === 'dark'

  const cellLookupRef = useRef<Map<string, HeatmapCellData>>(new Map())
  const cellLookup = useMemo(() => {
    const map = new Map<string, HeatmapCellData>()
    for (let i = 0; i < cells.length; i++) {
      const c = cells[i]
      map.set(`${c.xIndex}:${c.yIndex}`, c)
    }
    return map
  }, [cells])

  useEffect(() => {
    onSelectCellRef.current = onSelectCell
    cellLookupRef.current = cellLookup
  }, [onSelectCell, cellLookup])

  const hasMatrix = xKeys.length > 0 && yKeys.length > 0

  const chartHeight = useMemo(() => {
    const visibleRows = Math.min(yKeys.length, MAX_VISIBLE_Y)
    return Math.max(320, Math.min(640, visibleRows * 42 + 120))
  }, [yKeys.length])

  const options = useMemo<HeatmapOption>(() => {
    const textColor = isDark ? '#e5e7eb' : '#1f2937'
    const mutedColor = isDark ? '#a1a1aa' : '#6b7280'
    const borderColor = isDark ? '#27272a' : '#e4e4e7'
    const zeroBg = isDark ? '#3b1520' : '#fee2e2'
    const zeroText = isDark ? '#fda4af' : '#b91c1c'
    const selectedBorder = isDark ? '#38bdf8' : '#0284c7'

    const needsXZoom = xKeys.length > MAX_VISIBLE_X
    const needsYZoom = yKeys.length > MAX_VISIBLE_Y
    const showCellLabels = xKeys.length <= 24 && yKeys.length <= 24

    let maxVal = 0
    for (let i = 0; i < cells.length; i++) {
      if (cells[i].value > maxVal) {
        maxVal = cells[i].value
      }
    }
    const visualMax = metric === 'labeledRate' ? 100 : Math.max(1, maxVal)
    const unit = getMetricUnitLabel(metric)

    const seriesData = cells.map((cell) => {
      const isZero = metric === 'labeledRate' ? cell.imageCount === 0 : cell.value === 0
      const cellKey = `${cell.xKey}\u0001${cell.yKey}`
      const isSelected = Boolean(selectedCellKey && selectedCellKey === cellKey)

      return {
        value: [cell.xIndex, cell.yIndex, cell.value],
        itemStyle: {
          ...(isZero ? { color: zeroBg } : {}),
          borderColor: isSelected ? selectedBorder : borderColor,
          borderWidth: isSelected ? 2 : 1
        },
        label: isZero
          ? {
              color: zeroText,
              fontWeight: 600 as const
            }
          : undefined
      }
    })

    const dataZoom: DataZoomComponentOption[] = []
    if (needsXZoom) {
      dataZoom.push(
        {
          type: 'slider',
          xAxisIndex: 0,
          startValue: 0,
          endValue: MAX_VISIBLE_X - 1,
          bottom: 42,
          height: 16,
          borderColor,
          textStyle: { color: mutedColor }
        },
        {
          type: 'inside',
          xAxisIndex: 0
        }
      )
    }
    if (needsYZoom) {
      dataZoom.push(
        {
          type: 'slider',
          yAxisIndex: 0,
          startValue: 0,
          endValue: MAX_VISIBLE_Y - 1,
          right: 6,
          width: 16,
          borderColor,
          textStyle: { color: mutedColor }
        },
        {
          type: 'inside',
          yAxisIndex: 0
        }
      )
    }

    return {
      backgroundColor: 'transparent',
      animation: cells.length <= 400,
      textStyle: { color: textColor },
      tooltip: {
        position: 'top',
        backgroundColor: isDark ? '#18181b' : '#ffffff',
        borderColor: isDark ? '#3f3f46' : '#e5e7eb',
        textStyle: { color: textColor, fontSize: 12 },
        formatter: (params: unknown) => {
          const item = params as { value?: unknown }
          if (!Array.isArray(item?.value) || item.value.length < 3) {
            return ''
          }
          const xi = Number(item.value[0])
          const yi = Number(item.value[1])
          const cell = cellLookup.get(`${xi}:${yi}`)
          if (!cell) {
            return ''
          }
          const zeroBadge =
            cell.imageCount === 0
              ? `<span style="color:${zeroText};font-weight:600;">（零樣本缺口）</span>`
              : ''
          return [
            `<div style="font-weight:600;margin-bottom:4px;">${escapeHtml(cell.xKey)} × ${escapeHtml(cell.yKey)} ${zeroBadge}</div>`,
            `<div>圖片數：<b>${cell.imageCount}</b> 張</div>`,
            `<div>已標註 / 未標註：<b>${cell.hasLabelCount}</b> / <b>${cell.noLabelCount}</b>（${cell.labeledRate}%）</div>`,
            `<div>標註物件數：<b>${cell.objectCount}</b> 個</div>`,
            `<div style="margin-top:4px;color:${mutedColor};font-size:11px;">點擊此格可下鑽檢視詳細圖片</div>`
          ].join('')
        }
      },
      grid: {
        top: 24,
        left: 16,
        right: needsYZoom ? 40 : 18,
        bottom: needsXZoom ? 96 : 64,
        containLabel: true
      },
      dataZoom: dataZoom.length > 0 ? dataZoom : undefined,
      xAxis: {
        type: 'category',
        name: xAxisTitle,
        nameLocation: 'middle',
        nameGap: 36,
        nameTextStyle: { color: mutedColor, fontSize: 11 },
        data: xKeys.map((item) => item.key),
        splitArea: { show: false },
        axisLabel: {
          color: textColor,
          interval: 0,
          rotate: xKeys.length > 8 ? 30 : 0,
          width: 110,
          overflow: 'truncate'
        },
        axisLine: { lineStyle: { color: borderColor } }
      },
      yAxis: {
        type: 'category',
        name: yAxisTitle,
        nameTextStyle: { color: mutedColor, fontSize: 11 },
        data: yKeys.map((item) => item.key),
        splitArea: { show: false },
        axisLabel: {
          color: textColor,
          width: 130,
          overflow: 'truncate'
        },
        axisLine: { lineStyle: { color: borderColor } }
      },
      visualMap: {
        type: 'continuous',
        min: metric === 'labeledRate' ? 0 : 1,
        max: visualMax,
        calculable: false,
        orient: 'horizontal',
        left: 'center',
        bottom: 6,
        itemHeight: 140,
        itemWidth: 12,
        text: [`高 (${visualMax}${unit})`, metric === 'labeledRate' ? '低 (0%)' : '低 (1)'],
        textStyle: { color: mutedColor, fontSize: 11 },
        inRange: {
          color: isDark
            ? ['#1e3a5f', '#0284c7', '#14b8a6', '#eab308', '#f97316']
            : ['#dbeafe', '#60a5fa', '#2dd4bf', '#facc15', '#f97316']
        },
        outOfRange: {
          color: [zeroBg]
        }
      },
      series: [
        {
          name: '複合鍵分布',
          type: 'heatmap',
          data: seriesData,
          cursor: 'pointer',
          label: {
            show: showCellLabels,
            color: textColor,
            fontSize: 11,
            formatter: (params: unknown) => {
              const item = params as { value?: unknown }
              if (!Array.isArray(item?.value) || item.value.length < 3) {
                return ''
              }
              const xi = Number(item.value[0])
              const yi = Number(item.value[1])
              const cell = cellLookup.get(`${xi}:${yi}`)
              if (!cell) {
                return ''
              }
              if (metric === 'labeledRate') {
                return cell.imageCount === 0 ? '0' : `${Math.round(cell.labeledRate)}%`
              }
              return String(cell.value)
            }
          },
          emphasis: {
            itemStyle: {
              shadowBlur: 8,
              shadowColor: isDark ? 'rgba(56, 189, 248, 0.45)' : 'rgba(2, 132, 199, 0.35)'
            }
          }
        }
      ]
    }
  }, [xKeys, yKeys, cells, metric, xAxisTitle, yAxisTitle, selectedCellKey, isDark, cellLookup])

  useEffect(() => {
    if (!hasMatrix) {
      return
    }
    const container = containerRef.current
    if (!container) {
      return
    }

    const chart = echarts.init(container, undefined, { renderer: 'canvas' })
    chartRef.current = chart

    const handleClick = (params: unknown): void => {
      const event = params as { value?: unknown }
      if (!Array.isArray(event?.value) || event.value.length < 2) {
        return
      }
      const xi = Number(event.value[0])
      const yi = Number(event.value[1])
      const cell = cellLookupRef.current.get(`${xi}:${yi}`)
      if (cell) {
        onSelectCellRef.current(cell)
      }
    }

    if (typeof chart.on === 'function') {
      chart.on('click', handleClick)
    }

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
      if (typeof chart.off === 'function') {
        chart.off('click', handleClick)
      }
      chart.dispose()
      chartRef.current = null
    }
  }, [hasMatrix])

  useEffect(() => {
    const chart = chartRef.current
    if (!chart) {
      return
    }
    chart.setOption(options, true)
    chart.resize()
  }, [options, chartHeight])

  if (!hasMatrix) {
    return (
      <div className="flex flex-col items-center justify-center h-64 text-sm text-muted-foreground gap-1 text-center px-4">
        <p>目前選擇的維度沒有可繪製的複合鍵資料</p>
        <p className="text-xs">請確認 X 軸與 Y 軸皆已選擇至少一個資料夾階層或維度</p>
      </div>
    )
  }

  return (
    <div
      ref={containerRef}
      data-testid="imbalance-heatmap-chart"
      style={{ height: `${chartHeight}px`, width: '100%' }}
    />
  )
}

export const ImbalanceHeatmap = memo(ImbalanceHeatmapInner)
