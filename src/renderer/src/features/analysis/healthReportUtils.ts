import type {
  AnnotationHealthReport,
  HealthIssueItem,
  HealthIssueRuleId,
  HealthIssueSeverity
} from '@shared/contracts'

export type HealthRuleCategory = 'integrity' | 'geometry' | 'labels'

export interface HealthRuleMeta {
  id: HealthIssueRuleId
  label: string
  category: HealthRuleCategory
  defaultSeverity: HealthIssueSeverity
}

export const HEALTH_RULE_META: Record<HealthIssueRuleId, HealthRuleMeta> = {
  corrupted_json: {
    id: 'corrupted_json',
    label: 'JSON 檔損壞',
    category: 'integrity',
    defaultSeverity: 'error'
  },
  invalid_image_dimensions: {
    id: 'invalid_image_dimensions',
    label: '影像尺寸異常',
    category: 'integrity',
    defaultSeverity: 'error'
  },
  orphan_json: {
    id: 'orphan_json',
    label: '孤兒標註檔',
    category: 'integrity',
    defaultSeverity: 'warning'
  },
  empty_label_file: {
    id: 'empty_label_file',
    label: '空標註檔',
    category: 'integrity',
    defaultSeverity: 'info'
  },
  invalid_geometry: {
    id: 'invalid_geometry',
    label: '退化／無效幾何',
    category: 'geometry',
    defaultSeverity: 'error'
  },
  out_of_bounds: {
    id: 'out_of_bounds',
    label: '座標超出邊界',
    category: 'geometry',
    defaultSeverity: 'error'
  },
  tiny_box: {
    id: 'tiny_box',
    label: '極小雜訊框',
    category: 'geometry',
    defaultSeverity: 'warning'
  },
  extreme_aspect_ratio: {
    id: 'extreme_aspect_ratio',
    label: '異常長寬比',
    category: 'geometry',
    defaultSeverity: 'warning'
  },
  duplicate_overlap: {
    id: 'duplicate_overlap',
    label: '高重疊重複框',
    category: 'geometry',
    defaultSeverity: 'warning'
  },
  unexpected_shape_type: {
    id: 'unexpected_shape_type',
    label: '非預期形狀類型',
    category: 'geometry',
    defaultSeverity: 'info'
  },
  empty_or_whitespace_label: {
    id: 'empty_or_whitespace_label',
    label: '空標籤／含空白',
    category: 'labels',
    defaultSeverity: 'error'
  },
  unknown_label: {
    id: 'unknown_label',
    label: '未定義類別',
    category: 'labels',
    defaultSeverity: 'warning'
  },
  case_conflict: {
    id: 'case_conflict',
    label: '大小寫衝突',
    category: 'labels',
    defaultSeverity: 'warning'
  },
  suspected_typo: {
    id: 'suspected_typo',
    label: '疑似拼字錯誤',
    category: 'labels',
    defaultSeverity: 'info'
  }
}

export const SEVERITY_LABEL: Record<HealthIssueSeverity, string> = {
  error: '嚴重錯誤',
  warning: '警告',
  info: '提示'
}

export function getHealthRuleLabel(ruleId: HealthIssueRuleId): string {
  return HEALTH_RULE_META[ruleId]?.label ?? ruleId
}

/**
 * Computes an intuitive 0–100 dataset health score based on the ratio of errors/warnings
 * relative to the scanned dataset size.
 */
export function computeHealthScore(report: AnnotationHealthReport): number {
  const denom = Math.max(1, report.scannedImages)
  const errorPenalty = Math.min(60, (report.errorCount / denom) * 120)
  const warningPenalty = Math.min(30, (report.warningCount / denom) * 45)
  const infoPenalty = Math.min(10, (report.infoCount / denom) * 10)
  return Math.max(0, Math.round(100 - errorPenalty - warningPenalty - infoPenalty))
}

const CSV_FORMULA_PREFIX_RE = /^[=+\-@\t\r]/

function escapeCsvCell(value: string | number | undefined): string {
  const raw = value === undefined ? '' : String(value)
  const text = typeof value === 'string' && CSV_FORMULA_PREFIX_RE.test(raw) ? `'${raw}` : raw
  if (/[",\r\n]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`
  }
  return text
}

export function formatHealthReportCsv(issues: readonly HealthIssueItem[]): string {
  const headers = ['嚴重度', '異常類型', '相對路徑', '檔名', '標註序號', '類別', '詳細說明']
  const lines = [headers.map(escapeCsvCell).join(',')]
  for (let i = 0; i < issues.length; i++) {
    const issue = issues[i]
    lines.push(
      [
        SEVERITY_LABEL[issue.severity],
        getHealthRuleLabel(issue.ruleId),
        issue.relativePath,
        issue.fileName,
        issue.shapeIndex !== undefined ? issue.shapeIndex + 1 : '',
        issue.label ?? '',
        issue.message
      ]
        .map(escapeCsvCell)
        .join(',')
    )
  }
  return lines.join('\n')
}
