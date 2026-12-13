/**
 * Prompt Templates Library — Reusable prompt blueprints with {{variable}} slot extraction.
 */

export interface PromptTemplate {
  id: string
  title: string
  category: 'engineering' | 'review' | 'creative' | 'custom'
  description: string
  body: string
  isBuiltIn?: boolean
}

const STORAGE_KEY = 'shiori:custom-prompt-templates:v1'

export const BUILTIN_PROMPT_TEMPLATES: PromptTemplate[] = [
  {
    id: 'builtin-root-cause',
    title: '深度根因排错',
    category: 'engineering',
    description: '定位复杂 Bug 根因、最小复现与回归测试',
    isBuiltIn: true,
    body: '我在 `{{file}}` 遇到了以下异常现象：\n\n{{symptom}}\n\n请先定位真正根因（不要只做表面规避），列出假设与排查证据，给出最小侵入的修复代码，并补充一条防止回归的单元测试。',
  },
  {
    id: 'builtin-arch-design',
    title: '架构方案与权衡评审',
    category: 'engineering',
    description: '对比 2-3 个实现路径，给出清晰数据流与边界分析',
    isBuiltIn: true,
    body: '我计划在当前项目中实现以下功能：\n\n**目标**：{{feature}}\n**约束条件**：{{constraints}}\n\n请结合现有代码库架构，给出 2 个可行设计方案的权衡对比、核心接口/数据模型草案、潜在并发/安全边界，以及分步落地清单。',
  },
  {
    id: 'builtin-refactor',
    title: '外科手术式代码重构',
    category: 'review',
    description: '保持行为等价的前提下提升可读性与可测性',
    isBuiltIn: true,
    body: '请审阅 `{{module}}` 并围绕目标「{{goal}}」设计并执行重构：\n1. 严格保持现有对外契约与边界行为兼容；\n2. 优先拆解高复杂度函数与重复逻辑；\n3. 完成后跑通类型检查和单元测试。',
  },
  {
    id: 'builtin-tests',
    title: '边界与回归测试补强',
    category: 'review',
    description: '针对核心模块补齐高价值边界用例',
    isBuiltIn: true,
    body: '请为 `{{target}}` 编写高质量单元测试，重点覆盖以下边界与异常路径：\n{{edge_cases}}\n\n请直接运行测试套件确认全部通过。',
  },
  {
    id: 'builtin-shiori-ui',
    title: '交互式 shiori-ui 原型工坊',
    category: 'creative',
    description: '用 Shiori 纸墨美学生成带双向控制的实时交互原型',
    isBuiltIn: true,
    body: '请为「{{concept}}」设计并直接渲染一个自包含的 `shiori-ui` 实时交互原型：\n- 审美基调：{{aesthetic}}\n- 提供可操作的实时参数/主题/布局控件；\n- 附带 `window.shiori.send(...)` 确认按钮，让我调完参数可直接回传给下一轮迭代。',
  },
  {
    id: 'builtin-pr-summary',
    title: 'PR 变更说明与上线风险清单',
    category: 'review',
    description: '基于当前分支与目标分支 diff 自动生成规范 PR 描述',
    isBuiltIn: true,
    body: '请对比当前分支与 `{{base_branch}}` 的完整 Git Diff，生成一份结构化的 Pull Request 说明：\n1. 背景与核心改动摘要\n2. 关键文件变动清单\n3. 验证步骤与测试结果\n4. 潜在回归风险与回滚方案',
  },
]

/** Extract unique `{{variable}}` names in order of appearance */
export function extractTemplateVariables(body: string): string[] {
  const regex = /\{\{\s*([a-zA-Z0-9_\u4e00-\u9fa5.-]+)\s*\}\}/g
  const seen = new Set<string>()
  const vars: string[] = []
  let match: RegExpExecArray | null
  while ((match = regex.exec(body)) !== null) {
    const key = match[1]!
    if (!seen.has(key)) {
      seen.add(key)
      vars.push(key)
    }
  }
  return vars
}

/** Substitute `{{variable}}` tokens with user-supplied values */
export function renderPromptTemplate(body: string, values: Record<string, string>): string {
  return body.replace(/\{\{\s*([a-zA-Z0-9_\u4e00-\u9fa5.-]+)\s*\}\}/g, (full, key: string) => {
    const v = values[key]
    return v !== undefined && v.trim() !== '' ? v.trim() : full
  })
}

export function loadCustomPromptTemplates(): PromptTemplate[] {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? (parsed as PromptTemplate[]) : []
  } catch {
    return []
  }
}

export function saveCustomPromptTemplates(templates: PromptTemplate[]): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(templates))
  } catch {
    // ignore storage quota issues
  }
}
