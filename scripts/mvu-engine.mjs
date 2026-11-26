/**
 * MVU 变量引擎（纯 Node，不跑 MVU 内核）
 *
 * 为什么可以自己算：
 *   MVU 内核本身不做任何"业务计算"。它只做三件事：
 *     1. 解析 <initvar> / [initvar] 得到初始 stat_data + schema
 *     2. 把我提交的 JSON Patch（replace/add/remove）应用到 stat_data
 *     3. 用 schema 校验结果
 *   "好感度该不该 +1" 这类判断由模型完成，不是内核。
 *   所以只要我自己做 1/2/3，就能完整复现 MVU 的变量结算。
 *
 * 这个文件提供：
 *   - 解析卡的 initvar（开场 / 世界书）
 *   - 解析模型输出的 <UpdateVariable> 块
 *   - 应用 JSON Patch
 *   - 校验 schema
 *   - 产出与 MVU 一致的 receipt（changes / status / failures）
 */

import { readFile } from 'node:fs/promises'

// ---------- JSON Pointer（RFC 6901） ----------

function unescapePointer(token) {
  return token.replace(/~1/g, '/').replace(/~0/g, '~')
}

export function parsePointer(pointer) {
  if (typeof pointer !== 'string') throw new Error('JSON Pointer 必须是字符串')
  if (pointer === '') return []
  if (!pointer.startsWith('/')) throw new Error('JSON Pointer 必须以 / 开头：' + pointer)
  return pointer.slice(1).split('/').map(unescapePointer)
}

function clone(value) {
  if (value === undefined) return undefined
  try { return structuredClone(value) } catch { return JSON.parse(JSON.stringify(value)) }
}

function getAt(root, path) {
  let node = root
  for (const key of path) {
    if (node === null || typeof node !== 'object') return undefined
    if (Array.isArray(node)) {
      const index = Number(key)
      if (!Number.isInteger(index)) return undefined
      node = node[index]
    } else {
      node = node[key]
    }
  }
  return node
}

function setAt(root, path, value) {
  if (path.length === 0) return value
  const head = path.slice(0, -1)
  const last = path[path.length - 1]
  let parent = root
  for (const key of head) {
    if (parent === null || typeof parent !== 'object') throw new Error('路径不存在：' + path.join('/'))
    if (parent[key] === undefined || parent[key] === null) parent[key] = {}
    parent = parent[key]
  }
  if (Array.isArray(parent)) {
    if (last === '-') { parent.push(value); return root }
    const index = Number(last)
    if (!Number.isInteger(index) || index < 0) throw new Error('数组下标非法：' + last)
    parent[index] = value
    return root
  }
  parent[last] = value
  return root
}

function removeAt(root, path) {
  if (path.length === 0) return { removed: root, root: undefined }
  const head = path.slice(0, -1)
  const last = path[path.length - 1]
  let parent = root
  for (const key of head) {
    if (parent === null || typeof parent !== 'object') throw new Error('路径不存在：' + path.join('/'))
    parent = parent[key]
  }
  if (Array.isArray(parent)) {
    const index = Number(last)
    if (!Number.isInteger(index) || index < 0 || index >= parent.length) throw new Error('数组下标越界：' + last)
    const [removed] = parent.splice(index, 1)
    return { removed, root }
  }
  if (parent === null || typeof parent !== 'object' || !(last in parent)) {
    throw new Error('路径不存在：' + path.join('/'))
  }
  const removed = parent[last]
  delete parent[last]
  return { removed, root }
}

// ---------- JSON Patch ----------

/**
 * 应用一组 JSON Patch 操作，返回 { data, changes }。
 * changes 的格式与 MVU receipt 一致：{ operation, path, before, after }
 */
export function applyPatch(data, operations) {
  let root = clone(data ?? {})
  const changes = []
  for (const raw of Array.isArray(operations) ? operations : []) {
    const op = String(raw?.op || '').trim()
    const path = parsePointer(String(raw?.path || ''))
    const before = getAt(root, path)
    if (op === 'add') {
      if (path.length === 0) { root = clone(raw.value); changes.push({ operation: 'add', path: '', before, after: clone(root) }); continue }
      if (before !== undefined) {
        root = setAt(root, path, clone(raw.value))
        changes.push({ operation: 'replace', path: String(raw.path), before: clone(before), after: clone(raw.value) })
      } else {
        root = setAt(root, path, clone(raw.value))
        changes.push({ operation: 'add', path: String(raw.path), before: undefined, after: clone(raw.value) })
      }
      continue
    }
    if (op === 'replace') {
      if (before === undefined) throw new Error('replace 的目标不存在：' + String(raw.path))
      root = setAt(root, path, clone(raw.value))
      changes.push({ operation: 'replace', path: String(raw.path), before: clone(before), after: clone(raw.value) })
      continue
    }
    if (op === 'remove') {
      const { root: next } = removeAt(root, path)
      root = next
      changes.push({ operation: 'remove', path: String(raw.path), before: clone(before), after: undefined })
      continue
    }
    if (op === 'move') {
      const to = parsePointer(String(raw.to || ''))
      const fromValue = getAt(root, path)
      const { root: withoutFrom } = removeAt(root, path)
      root = setAt(withoutFrom, to, clone(fromValue))
      changes.push({ operation: 'move', path: String(raw.path), before: clone(fromValue), after: clone(fromValue) })
      continue
    }
    if (op === 'copy') {
      const to = parsePointer(String(raw.to || ''))
      root = setAt(root, to, clone(getAt(root, path)))
      changes.push({ operation: 'copy', path: String(raw.path), before: undefined, after: clone(getAt(root, path)) })
      continue
    }
    if (op === 'test') {
      if (JSON.stringify(getAt(root, path)) !== JSON.stringify(raw.value)) {
        throw new Error('test 失败：' + String(raw.path))
      }
      continue
    }
    throw new Error('不支持的 JSON Patch 操作：' + op)
  }
  return { data: root, changes }
}

// ---------- initvar 解析 ----------

/** 从一段文本里抽出 <initvar>…</initvar> 的内容并 JSON.parse。 */
export function parseInitvarBlock(text) {
  const match = String(text || '').match(/<initvar>([\s\S]*?)<\/initvar>/i)
  if (!match) return null
  const body = match[1].trim()
  try {
    return JSON.parse(body)
  } catch (error) {
    // MVU 允许 YAML 风格的宽松写法时用过 yaml 包；这里只做严格 JSON，
    // 失败就把原文带回去，让上层报告"initvar 解析失败"。
    throw new Error('initvar 不是合法 JSON：' + String(error.message || error).slice(0, 200))
  }
}

/** 从卡的 raw.data 里收集所有 initvar：每个开场一份 + 世界书 [initvar] 条目。 */
export function collectInitvars(cardData) {
  const openings = []
  const first = cardData?.first_mes
  if (typeof first === 'string') {
    const parsed = tryParse(first)
    if (parsed) openings.push({ id: 'first_mes', index: 0, value: parsed })
  }
  const alternates = Array.isArray(cardData?.alternate_greetings) ? cardData.alternate_greetings : []
  alternates.forEach((text, i) => {
    const parsed = tryParse(text)
    if (parsed) openings.push({ id: 'alt[' + i + ']', index: i + 1, value: parsed })
  })

  const entries = cardData?.character_book?.entries
  const rows = Array.isArray(entries) ? entries : Object.values(entries || {})
  const lorebook = []
  for (const entry of rows) {
    const name = String(entry?.comment || entry?.name || '')
    if (!/^\s*\[initvar\]/i.test(name)) continue
    try {
      lorebook.push({ name, value: JSON.parse(String(entry.content || '')) })
    } catch (error) {
      lorebook.push({ name, error: String(error.message || error) })
    }
  }
  return { openings, lorebook }
}

function tryParse(text) {
  try { return parseInitvarBlock(text) } catch { return null }
}

// ---------- schema 校验（MVU 语义的最小实现） ----------

/**
 * schema 形如：
 *   { type:'object', properties:{...}, required:true, extensible:false, strictSet:true }
 * 校验只做 MVU 真正会用到的部分：类型、必填、strictSet（禁止出现 schema 里没有的键）。
 */
export function validateAgainstSchema(data, schema, path = []) {
  const failures = []
  if (!schema || typeof schema !== 'object') return failures
  if (schema.required === true && data === undefined) {
    failures.push('缺少必填字段：' + (path.join('/') || '(根)'))
    return failures
  }
  if (schema.type === 'object') {
    if (data === null || typeof data !== 'object' || Array.isArray(data)) {
      failures.push('类型应为 object：' + (path.join('/') || '(根)'))
      return failures
    }
    const properties = schema.properties || {}
    for (const [key, child] of Object.entries(properties)) {
      failures.push(...validateAgainstSchema(data[key], child, [...path, key]))
    }
    if (schema.strictSet === true) {
      for (const key of Object.keys(data)) {
        if (!Object.prototype.hasOwnProperty.call(properties, key)) {
          failures.push('schema 未声明但数据里出现的字段：' + [...path, key].join('/'))
        }
      }
    }
    return failures
  }
  if (schema.type === 'array') {
    if (!Array.isArray(data)) { failures.push('类型应为 array：' + path.join('/')); return failures }
    if (schema.items && Object.keys(schema.items).length) {
      data.forEach((item, i) => failures.push(...validateAgainstSchema(item, schema.items, [...path, String(i)])))
    }
    return failures
  }
  if (schema.type === 'number' && typeof data !== 'number') failures.push('类型应为 number：' + path.join('/'))
  if (schema.type === 'string' && typeof data !== 'string') failures.push('类型应为 string：' + path.join('/'))
  if (schema.type === 'boolean' && typeof data !== 'boolean') failures.push('类型应为 boolean：' + path.join('/'))
  return failures
}

/** 从 initvar 的 $meta 推出 schema（MVU 的做法：字段全必填、object 不扩展）。 */
export function deriveSchema(statData) {
  const meta = statData && statData.$meta
  const strictSet = meta && meta.strictSet === true

  // MVU 的数组用「首元素放元数据」的写法：
  //   "共同经历": [{"$arrayMeta":true,"$meta":{...}}, "第一条", "第二条"]
  // 第一个元素是 schema 占位符，不是数据。推导 schema 时要跳过它，
  // 否则会把数组误判成 object，导致"类型应为 object：共同经历/1"这类假失败。
  function isArrayMeta(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value) && value.$arrayMeta === true
  }

  function realItems(array) {
    return array.filter(item => !isArrayMeta(item))
  }

  function walk(value) {
    if (Array.isArray(value)) {
      const head = value[0]
      const itemMeta = isArrayMeta(head) ? (head.$meta || {}) : {}
      const items = realItems(value)
      return {
        type: 'array',
        items: items.length ? walk(items[0]) : {},
        extensible: itemMeta.extensible !== false,
        ...(itemMeta.recursiveExtensible !== undefined ? { recursiveExtensible: itemMeta.recursiveExtensible } : {}),
        required: true,
      }
    }
    if (value !== null && typeof value === 'object') {
      const properties = {}
      for (const [key, child] of Object.entries(value)) {
        if (key.startsWith('$')) continue
        properties[key] = walk(child)
      }
      return { type: 'object', properties, extensible: false, recursiveExtensible: false, required: true }
    }
    if (typeof value === 'number') return { type: 'number', required: true }
    if (typeof value === 'boolean') return { type: 'boolean', required: true }
    return { type: 'string', required: true }
  }

  const schema = walk(statData || {})
  if (schema.type === 'object') Object.assign(schema, { extensible: false, recursiveExtensible: false, strictSet })
  return schema
}

/**
 * 把 initvar 里的元数据占位符剥掉，得到纯数据。
 * 数组首元素是 $arrayMeta 时去掉它；对象里的 $meta / $arrayMeta 键全部丢弃。
 */
export function stripMeta(value) {
  if (Array.isArray(value)) {
    const items = value.filter(item => !(item && typeof item === 'object' && !Array.isArray(item) && item.$arrayMeta === true))
    return items.map(stripMeta)
  }
  if (value !== null && typeof value === 'object') {
    const out = {}
    for (const [key, child] of Object.entries(value)) {
      if (key.startsWith('$')) continue
      out[key] = stripMeta(child)
    }
    return out
  }
  return value
}

// ---------- 模型输出解析 ----------

/**
 * 从模型回复里抽 <UpdateVariable>…</UpdateVariable> 里的 JSON Patch。
 * 兼容几种常见写法：
 *   - 标准：<UpdateVariable><JSONPatch>[…]</JSONPatch></UpdateVariable>
 *   - 标签写坏：<JSONPatch（少个 >）、<JSONPatch> 没闭合
 *   - 直接放 JSON 对象：{"operations":[…]} 或 […]
 */
export function parseUpdateVariable(text) {
  const source = String(text || '')
  const outer = source.match(/<UpdateVariable>([\s\S]*?)(?:<\/UpdateVariable>|$)/i)
  if (!outer) return { found: false, operations: [], error: null }
  let body = outer[1].trim()

  // 抽 JSONPatch 里的内容。标签可能写成 <JSONPatch>、<JSONPatch（缺 >）、<JSONPatch 空格。
  const inner = body.match(/<JSONPatch\b[^>]*>([\s\S]*?)(?:<\/JSONPatch>|$)/i)
  if (inner && /[[{]/.test(inner[1])) {
    body = inner[1].trim()
  } else {
    // 标签写坏了（比如 <JSONPatch[ 少个 >，把 [ 吃进标签里），
    // 或者根本没有 JSONPatch 标签：直接从第一个括号开始取。
    const firstBracket = body.search(/[[{]/)
    if (firstBracket >= 0) body = body.slice(firstBracket)
  }

  body = body.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim()
  // 去掉可能的尾随说明文字：只保留到最后一个 ] 或 }
  const lastSquare = body.lastIndexOf(']')
  const lastBrace = body.lastIndexOf('}')
  const cut = Math.max(lastSquare, lastBrace)
  if (cut >= 0 && cut < body.length - 1) body = body.slice(0, cut + 1)

  let parsed
  try {
    parsed = JSON.parse(body)
  } catch (error) {
    return {
      found: true, operations: [],
      error: 'JSONPatch 不是合法 JSON：' + String(error.message || error).slice(0, 200) +
        '（原始内容前 120 字：' + JSON.stringify(body.slice(0, 120)) + '）',
    }
  }
  const operations = Array.isArray(parsed)
    ? parsed
    : Array.isArray(parsed?.operations) ? parsed.operations
      : Array.isArray(parsed?.patch) ? parsed.patch
        : []
  if (!operations.length) return { found: true, operations: [], error: null }
  return { found: true, operations, error: null }
}

// ---------- 一次完整结算 ----------

/**
 * 把「初始变量 + 模型输出」算成「新变量 + receipt」。
 * 这与 MVU 的 MESSAGE_RECEIVED → applyPatch → validate 是同一套语义，
 * 区别只在于：判断"该不该改"的工作由模型完成（本来也是模型做）。
 */
export function settleOnce({ statData, schema, replyText }) {
  const parsed = parseUpdateVariable(replyText)
  if (!parsed.found) {
    return {
      status: 'unchanged', changes: [], failures: [],
      statData: clone(statData),
      note: '回复里没有 <UpdateVariable> 标签，视为本轮无变量变更',
    }
  }
  if (parsed.error) {
    return { status: 'failed', changes: [], failures: [parsed.error], statData: clone(statData) }
  }
  let applied
  try {
    applied = applyPatch(statData, parsed.operations)
  } catch (error) {
    return { status: 'failed', changes: [], failures: [String(error.message || error)], statData: clone(statData) }
  }
  const failures = validateAgainstSchema(applied.data, schema || deriveSchema(statData))
  if (failures.length) {
    return { status: 'failed', changes: applied.changes, failures, statData: clone(statData) }
  }
  return {
    status: applied.changes.length ? 'updated' : 'unchanged',
    changes: applied.changes,
    failures: [],
    statData: applied.data,
  }
}

/** 直接读卡文件，返回解析好的初始变量与 schema。 */
export async function loadCardVariables(cardPath, openingIndex = 0) {
  const raw = JSON.parse(await readFile(cardPath, 'utf8'))
  const data = raw?.raw?.data || raw?.data || raw
  const collected = collectInitvars(data)
  const opening = collected.openings.find((item) => item.index === openingIndex) || collected.openings[0] || null
  const base = opening ? opening.value : (collected.lorebook[0]?.value || null)
  if (!base) throw new Error('这张卡没有可用的 initvar')
  // schema 必须从「带元数据」的原始值推导（元数据里写着数不数组、能不能扩展），
  // 而 stat_data 必须剥掉元数据，只留真实字段。
  const schema = deriveSchema(base)
  const statData = stripMeta(base)
  return {
    statData,
    schema,
    source: opening ? opening.id : collected.lorebook[0].name,
    allOpenings: collected.openings.map((item) => ({ id: item.id, index: item.index })),
    lorebook: collected.lorebook.map((item) => ({ name: item.name, error: item.error || null })),
  }
}
