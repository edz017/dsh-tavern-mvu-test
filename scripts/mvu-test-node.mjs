/**
 * MVU 卡变量测试器（纯 Node 版）
 *
 * 不打开浏览器、不跑 MVU 内核、不需要酒馆在运行。
 * 做法：读卡里的初始变量 → 拼提示词调模型 → 自己按 JSON Patch 规则算新变量 → 校验。
 *
 * 前提：Node.js 18 以上（用到内置 fetch）。
 *
 * 用法：
 *   node mvu-test-node.mjs --list
 *   node mvu-test-node.mjs --validate-only --card "卡名"
 *   node mvu-test-node.mjs --validate-only --all
 *   node mvu-test-node.mjs --card "卡名" --steps steps.json --out report.json
 *
 * 模型配置（三种任选）：
 *   1. 命令行：--base-url https://api.deepseek.com --api-key sk-xxx --model deepseek-chat
 *   2. 环境变量：MVU_BASE_URL / MVU_API_KEY / MVU_MODEL
 *   3. 同目录 config.json：{"baseURL":"...","apiKey":"...","model":"..."}
 *
 * 卡库位置（两种任选）：
 *   1. 命令行：--cards-dir "路径"
 *   2. 环境变量：DSH_TAVERN_CARDS
 *   默认：~/.dsh/profile-data/tavern/data/resources/cards
 */

import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath } from 'node:url'
import {
  loadCardVariables, settleOnce, collectInitvars,
  deriveSchema, validateAgainstSchema, applyPatch, stripMeta,
} from './mvu-engine.mjs'
import { resolveModelConfig, chat, listModels } from './model-client.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const HOME = process.env.USERPROFILE || process.env.HOME || os.homedir()

// ---------- 参数 ----------

function parseArgs(argv) {
  const out = { inputs: [], timeoutSec: 180 }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    const take = () => argv[++i]
    if (a === '--card') out.card = take()
    else if (a === '--input') { while (argv[i + 1] && !argv[i + 1].startsWith('--')) out.inputs.push(take()) }
    else if (a === '--steps') out.stepsFile = take()
    else if (a === '--out') out.out = take()
    else if (a === '--model') out.model = take()
    else if (a === '--base-url') out.baseUrl = take()
    else if (a === '--api-key') out.apiKey = take()
    else if (a === '--cards-dir') out.cardsDir = take()
    else if (a === '--timeout') out.timeoutSec = Number(take()) || 180
    else if (a === '--opening') out.opening = Number(take()) || 0
    else if (a === '--list') out.list = true
    else if (a === '--validate-only') out.validateOnly = true
    else if (a === '--all') out.all = true
    else if (a === '--help' || a === '-h') out.help = true
  }
  return out
}

const HELP = `
MVU 卡变量测试器

  --list                  列出卡库里所有卡，标出哪些含 MVU
  --validate-only         只做静态检查，不调模型（零成本）
      --card "卡名"       只查这一张
      --all               查全部（--validate-only 时可省略 --card）
  --card "卡名"           指定要测的卡
      --steps 文件        步骤文件（字符串数组）
      --input "..." ...   直接给输入，可多条
      --out 文件          报告输出路径
  --opening N             用第 N 个开场（默认 0）
  --model / --base-url / --api-key
                          模型配置
  --cards-dir 路径        卡库位置
  --timeout 秒            单轮超时（默认 180）
`


// ---------- 卡库位置 ----------

function resolveCardsDir(args) {
  const dir = args.cardsDir || process.env.DSH_TAVERN_CARDS
    || path.join(HOME, '.dsh/profile-data/tavern/data/resources/cards')
  return path.resolve(dir)
}

// ---------- 提示词 ----------

function readCard(cardsDir, cardFile) {
  const raw = JSON.parse(fs.readFileSync(path.join(cardsDir, cardFile), 'utf8'))
  return raw?.raw?.data || raw?.data || raw
}

function worldbookEntry(cardData, pattern) {
  const entries = cardData?.character_book?.entries
  const rows = Array.isArray(entries) ? entries : Object.values(entries || {})
  for (const e of rows) {
    const name = String(e?.comment || e?.name || '')
    if (pattern.test(name)) return String(e.content || '')
  }
  return ''
}

function buildSystemPrompt(cardData, statData, schema) {
  const parts = []
  parts.push('# 角色\n' + String(cardData.description || '').trim())
  if (cardData.personality) parts.push('# 性格\n' + String(cardData.personality).trim())
  if (cardData.scenario) parts.push('# 场景\n' + String(cardData.scenario).trim())
  if (cardData.mes_example) parts.push('# 对话示例\n' + String(cardData.mes_example).trim())

  const rules = worldbookEntry(cardData, /^\s*\[mvu_update\]/i)
  if (rules) parts.push('# 变量更新规则\n' + rules)

  parts.push('# 当前变量快照（stat_data）\n```json\n' + JSON.stringify(statData, null, 2) + '\n```')
  parts.push('# 变量 schema（写入必须符合，strictSet = ' + (schema.strictSet === true) + '）\n```json\n' + JSON.stringify(schema, null, 2) + '\n```')

  parts.push([
    '# 输出格式（必须严格遵守，缺一不可）',
    '',
    '你的回复由两部分组成，顺序固定：',
    '',
    '第一部分：正文。正常写剧情，不要提及变量、JSON 或任何系统内容。',
    '',
    '第二部分：紧接正文之后，**必须**输出一个 <UpdateVariable> 块。这是强制要求，每一轮都要有。',
    '',
    '<UpdateVariable>',
    '<JSONPatch>',
    '[{"op":"replace","path":"/好感度","value":13}]',
    '</JSONPatch>',
    '</UpdateVariable>',
    '',
    '规则：',
    '- path 相对 stat_data，用 JSON Pointer：/好感度、/恋爱进度/牵手、/初体验/口。',
    '- 只写本轮真正发生变化的字段。',
    '- 数值写最终值（13），不要写算式（12+1）。',
    '- **如果本轮确实没有任何字段变化，也必须输出块，内容为空数组**：',
    '',
    '<UpdateVariable>',
    '<JSONPatch>',
    '[]',
    '</JSONPatch>',
    '</UpdateVariable>',
    '',
    '- <UpdateVariable> 块内不要出现注释、说明文字、Markdown 代码围栏。',
    '- 不要在 <UpdateVariable> 之外输出任何 JSON。',
  ].join('\n'))

  return parts.join('\n\n')
}

// ---------- 主流程 ----------

async function main() {
  const args = parseArgs(process.argv.slice(2))
  if (args.help) { console.log(HELP); return }
  if (args.stepsFile) {
    const parsed = JSON.parse(fs.readFileSync(args.stepsFile, 'utf8'))
    // 只有一个字符串时，很多工具（比如 PowerShell 的 ConvertTo-Json）不会包成数组，
    // 会写成 "只要一轮"。这里统一收成数组，否则会被当成字符串按字符逐轮跑。
    if (typeof parsed === 'string') args.inputs = [parsed]
    else if (Array.isArray(parsed)) args.inputs = parsed.map(String)
    else throw new Error('步骤文件必须是字符串数组，或单个字符串。当前是：' + typeof parsed)
    if (!args.inputs.length) throw new Error('步骤文件是空数组，没有可跑的内容')
  }

  const CARDS = resolveCardsDir(args)
  if (!fs.existsSync(CARDS)) {
    throw new Error(
      '卡库目录不存在：' + CARDS + '\n' +
      '用 --cards-dir "你的卡库路径" 指定，或设环境变量 DSH_TAVERN_CARDS。'
    )
  }

  if (args.list) {
    const files = fs.readdirSync(CARDS).filter(f => f.endsWith('.json'))
    const rows = []
    for (const f of files) {
      try {
        const d = readCard(CARDS, f)
        const { openings, lorebook } = collectInitvars(d)
        rows.push({ file: f, name: d.name || f, mvu: openings.length > 0 || lorebook.length > 0, openings: openings.length, initvar: lorebook.length })
      } catch { rows.push({ file: f, name: f, mvu: false, error: '解析失败' }) }
    }
    console.log(JSON.stringify({ cardsDir: CARDS, cards: rows }, null, 2))
    return
  }

  if (!args.card && !args.validateOnly) throw new Error('需要 --card "卡名"、--list 或 --validate-only')

  // 找到卡文件
  const files = fs.readdirSync(CARDS).filter(f => f.endsWith('.json'))
  let cardFile = files.find(f => f.replace(/\.json$/, '') === args.card)
  if (!cardFile && args.card) {
    cardFile = files.find(f => {
      try { return readCard(CARDS, f).name === args.card } catch { return false }
    })
  }

  // ---- 静态检查模式：不调模型，零成本 ----
  if (args.validateOnly) {
    const targets = args.card
      ? (cardFile ? [{ file: cardFile }] : (() => { throw new Error('找不到卡：' + args.card) })())
      : files.map(f => ({ file: f }))
    const out = []
    for (const t of targets) {
      const d = readCard(CARDS, t.file)
      const name = d?.name || t.file
      const collected = collectInitvars(d)
      const item = { file: t.file, name, mvu: collected.openings.length > 0 || collected.lorebook.length > 0, openings: [], lorebook: [], problems: [] }
      if (!item.mvu) { out.push(item); continue }

      for (const opening of collected.openings) {
        const withMeta = structuredClone(opening.value)
        const stat = stripMeta(withMeta)
        const schema = deriveSchema(withMeta)
        const fails = validateAgainstSchema(stat, schema)
        const roundTrip = applyPatch(stat, [])
        const o = {
          id: opening.id,
          fields: Object.keys(stat).length,
          topKeys: Object.keys(stat),
          strictSet: schema.strictSet === true,
          selfConsistent: fails.length === 0,
          emptyRoundTrip: roundTrip.changes.length === 0,
          failures: fails,
        }
        if (!o.selfConsistent) item.problems.push(opening.id + ': 初始值不符合自身 schema — ' + fails.slice(0, 3).join('; '))
        item.openings.push(o)
      }

      for (const l of collected.lorebook) {
        item.lorebook.push({ name: l.name, ok: !l.error, error: l.error || null })
        if (l.error) item.problems.push('[initvar] 条目解析失败: ' + l.name + ' — ' + l.error)
      }

      const rules = worldbookEntry(d, /^\s*\[mvu_update\]/i)
      item.hasUpdateRules = rules.length > 0
      if (item.mvu && !item.hasUpdateRules) item.problems.push('没有 [mvu_update] 规则条目，模型不知道该怎么改变量')

      out.push(item)
    }

    const mvuOnly = out.filter(x => x.mvu)
    const summary = {
      cards: out.length,
      mvuCards: mvuOnly.length,
      openings: mvuOnly.reduce((n, x) => n + x.openings.length, 0),
      withProblems: out.filter(x => x.problems.length).length,
    }
    if (args.out) {
      fs.writeFileSync(args.out, JSON.stringify({ summary, cards: out }, null, 2), 'utf8')
      console.log('报告: ' + args.out)
    } else {
      console.log(JSON.stringify({ summary, cards: out }, null, 2))
    }
    return
  }

  if (!cardFile) throw new Error('找不到卡：' + args.card)
  if (!args.inputs.length) throw new Error('需要至少一条 --input（或步骤文件）')

  const cardData = readCard(CARDS, cardFile)
  const loaded = await loadCardVariables(path.join(CARDS, cardFile), args.opening || 0)

  const report = {
    card: args.card, file: cardFile, engine: 'pure-node',
    startedAt: new Date().toISOString(),
    opening: loaded.source,
    initialState: loaded.statData,
    schema: loaded.schema,
    rounds: [],
  }

  let statData = loaded.statData
  const schema = loaded.schema
  const history = []

  // 模型配置：命令行 > 环境变量 > config.json
  const modelConfig = resolveModelConfig({ model: args.model, baseUrl: args.baseUrl, apiKey: args.apiKey }, HERE)

  // 先确认有 key，再决定模型 —— 没 key 时提示应该指向配置，而不是指向 model。
  if (!modelConfig.apiKey) {
    throw new Error(
      '没有可用的 API key。三种给法：\n' +
      '  1. 在 ' + path.join(HERE, 'config.json') + ' 里写 "apiKey"（参考 config.json.example）\n' +
      '  2. 设环境变量 MVU_API_KEY\n' +
      '  3. 命令行加 --api-key sk-xxx\n' +
      '（baseURL 和 model 同理，可用 MVU_BASE_URL / MVU_MODEL 或 config.json 指定）'
    )
  }

  if (!modelConfig.model) {
    const available = await listModels(modelConfig)
    modelConfig.model = available[0] || null
    if (!modelConfig.model) {
      throw new Error(
        '没有指定模型，且无法从服务端自动获取。\n' +
        '请加 --model <模型名>，或在 config.json 里写 "model"。'
      )
    }
  }
  report.model = modelConfig.model
  report.modelSource = modelConfig.source
  report.baseURL = modelConfig.baseURL

  for (let i = 0; i < args.inputs.length; i++) {
    const input = args.inputs[i]
    const messages = [
      { role: 'system', content: buildSystemPrompt(cardData, statData, schema) },
      ...history,
      { role: 'user', content: input },
    ]

    const t0 = Date.now()
    let reply = ''
    let callError = null
    try {
      reply = await chat(messages, { config: modelConfig, timeoutSec: args.timeoutSec })
    } catch (e) { callError = String(e.message || e) }
    const ms = Date.now() - t0

    if (callError) {
      report.rounds.push({ round: i + 1, input, ok: false, reason: callError, ms })
      break
    }

    const settled = settleOnce({ statData, schema, replyText: reply })
    const prose = reply.replace(/<UpdateVariable>[\s\S]*?<\/UpdateVariable>/i, '').trim()

    report.rounds.push({
      round: i + 1,
      input,
      ms,
      ok: settled.status !== 'failed',
      prose,
      verdict: settled.status === 'failed' ? 'variable-failed'
        : settled.changes.length ? 'variable-updated' : 'variable-unchanged',
      changes: settled.changes,
      failures: settled.failures,
      before: statData,
      after: settled.statData,
    })

    if (settled.status === 'failed') break

    statData = settled.statData
    history.push({ role: 'user', content: input })
    history.push({ role: 'assistant', content: reply })
  }

  report.finalState = statData
  report.finishedAt = new Date().toISOString()
  const graded = report.rounds.filter(r => r.ok)
  report.variableSummary = {
    rounds: report.rounds.length,
    updated: report.rounds.filter(r => r.verdict === 'variable-updated').length,
    unchanged: report.rounds.filter(r => r.verdict === 'variable-unchanged').length,
    failed: report.rounds.filter(r => r.verdict === 'variable-failed').length,
  }
  report.ok = report.rounds.length === args.inputs.length && report.rounds.every(r => r.ok)

  const json = JSON.stringify(report, null, 2)
  if (args.out) { fs.writeFileSync(args.out, json, 'utf8'); console.log('报告: ' + args.out) }
  else console.log(json)
}

main().catch(e => { console.error('FAILED: ' + (e && e.stack || e)); process.exit(1) })

