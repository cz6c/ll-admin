/**
 * stop：本回合若改过业务源码，则自动追问注释交付清单（仅 loop_count===0 追问一次）。
 * 只追问「记录过且当前仍与 HEAD 有差异」的文件；追问后即清空记录，避免同一文件每回合重复追问。
 * stdin: { status, loop_count }
 * stdout: {} | { followup_message }
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const STATE_PATH = path.join(__dirname, 'state', 'edited-sources.json')
const REPO_ROOT = path.resolve(__dirname, '..', '..')

function readStdin() {
  try {
    return fs.readFileSync(0, 'utf8')
  }
  catch {
    return '{}'
  }
}

function loadFiles() {
  try {
    const raw = fs.readFileSync(STATE_PATH, 'utf8')
    const data = JSON.parse(raw)
    return Array.isArray(data.files) ? data.files : []
  }
  catch {
    return []
  }
}

function clearState() {
  try {
    fs.mkdirSync(path.dirname(STATE_PATH), { recursive: true })
    fs.writeFileSync(STATE_PATH, JSON.stringify({ files: [] }, null, 2), 'utf8')
  }
  catch {
    // ignore
  }
}

/** 统一为小写正斜杠绝对路径；Windows 盘符与分隔符大小写不一，直接比较会漏匹配 */
function normalizeKey(p) {
  return path.resolve(p).replace(/\\/g, '/').toLowerCase()
}

/**
 * 读取工作区相对 HEAD 有差异的文件（已修改 / 暂存 / 未跟踪）
 * @returns 归一化绝对路径集合；git 不可用时返回 null，由调用方退回不过滤
 * @note 用 -z 避免中文路径被 core.quotepath 转义；重命名条目后紧跟一条原路径，需跳过
 */
function loadChangedFiles() {
  let out
  try {
    out = execFileSync('git', ['status', '--porcelain', '-z', '--untracked-files=all'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 8000,
    })
  }
  catch {
    return null
  }
  const changed = new Set()
  const entries = out.split('\0')
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]
    if (entry.length < 4)
      continue
    const status = entry.slice(0, 2)
    changed.add(normalizeKey(path.join(REPO_ROOT, entry.slice(3))))
    if (status[0] === 'R' || status[0] === 'C')
      i++
  }
  return changed
}

function toRel(p) {
  const lower = p.replace(/\\/g, '/').toLowerCase()
  const appsIdx = lower.lastIndexOf('/apps/')
  if (appsIdx >= 0)
    return p.replace(/\\/g, '/').slice(appsIdx + 1)
  const pkgIdx = lower.lastIndexOf('/packages/')
  if (pkgIdx >= 0)
    return p.replace(/\\/g, '/').slice(pkgIdx + 1)
  return path.basename(p)
}

function main() {
  let payload = {}
  try {
    payload = JSON.parse(readStdin() || '{}')
  }
  catch {
    process.stdout.write('{}\n')
    return
  }

  const status = payload.status
  const loopCount = Number(payload.loop_count ?? 0)

  // 中断/错误或已追问过：不再打扰
  if (status !== 'completed' || loopCount >= 1) {
    if (loopCount >= 1)
      clearState()
    process.stdout.write('{}\n')
    return
  }

  const recorded = loadFiles()
  // 改后又还原（git restore）或已提交的文件不再追问；git 不可用时 fail open，按记录全部追问
  const changed = loadChangedFiles()
  const files = changed ? recorded.filter(f => changed.has(normalizeKey(f))) : recorded
  // 追问只发一次：无论是否有待查文件都清空，否则残留记录会让之后每个回合都被追问
  clearState()

  if (!files.length) {
    process.stdout.write('{}\n')
    return
  }

  const listed = files.slice(0, 12).map(f => `- ${toRel(f)}`).join('\n')
  const more = files.length > 12 ? `\n- …共 ${files.length} 个文件` : ''

  const followup_message = [
    '【注释交付门禁】本回合改过业务源码，请对照 `.cursor/rules/comment-standards.mdc` 硬门禁自检并补齐后再结束：',
    '',
    '改动文件：',
    listed + more,
    '',
    '必查：',
    '1. 新文件/复杂页是否有文件头或 script 顶职责说明？',
    '2. 导出函数、Store action、Composable 是否有 JSDoc？',
    '3. 导出类型/枚举非自解释字段是否有注释？',
    '4. 复杂规则/坑点是否有 why 块注释且与实现一致？',
    '5. 有无废话或过时注释？',
    '',
    '若已齐全，简短回复「注释已自检通过」即可；若有缺漏请直接补代码注释，不要只口头承诺。',
  ].join('\n')

  process.stdout.write(`${JSON.stringify({ followup_message })}\n`)
}

main()
