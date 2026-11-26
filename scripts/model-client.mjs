/**
 * 模型调用（OpenAI 兼容接口，可换任意服务商）
 *
 * 设计：不绑定某一家。只要服务商支持 OpenAI 的 /chat/completions 协议，
 * 填 baseURL + key + model 就能用。
 *
 * 配置来源（优先级从高到低）：
 *   1. 命令行参数 --base-url / --api-key / --model
 *   2. 环境变量 MVU_BASE_URL / MVU_API_KEY / MVU_MODEL
 *   3. 同目录下的 config.json
 *
 * config.json 示例：
 *   {
 *     "baseURL": "https://api.deepseek.com",
 *     "apiKey": "sk-...",
 *     "model": "deepseek-chat"
 *   }
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const HOME = process.env.USERPROFILE || process.env.HOME || os.homedir()

/**
 * 从本机 DeepSeek Harness 的凭据里找一个可用的 key（作为最后的兜底）。
 * 只在用户已经装了 DSH 且没另行配置时才会用到；找不到就返回 null，
 * 由上层提示用户去配 config.json 或环境变量。
 */

/** 读同目录的 config.json（不存在就返回空对象）。 */
function readConfigFile(directory) {
  const p = path.join(directory, 'config.json')
  if (!fs.existsSync(p)) return {}
  try { return JSON.parse(fs.readFileSync(p, 'utf8')) } catch { return {} }
}

/**
 * 解析出这次要用的接口配置。
 * @param {object} args 命令行参数
 * @param {string} directory 脚本所在目录（用于找 config.json）
 */
export function resolveModelConfig(args = {}, directory = process.cwd()) {
  const file = readConfigFile(directory)
  const baseURL =
    args.baseUrl ||
    process.env.MVU_BASE_URL ||
    file.baseURL ||
    'https://api.deepseek.com'
  const apiKey =
    args.apiKey ||
    process.env.MVU_API_KEY ||
    file.apiKey ||
    null
  const model =
    args.model ||
    process.env.MVU_MODEL ||
    file.model ||
    null
  const source = args.apiKey ? '命令行' : (process.env.MVU_API_KEY ? '环境变量' : (file.apiKey ? 'config.json' : '未配置'))
  return {
    baseURL: String(baseURL).replace(/\/+$/, ''),
    apiKey: apiKey || null,
    model: model || null,
    source,
  }
}

function chatURL(baseURL) {
  // 允许用户填 https://api.deepseek.com 或 https://api.deepseek.com/v1
  if (/\/chat\/completions\/?$/.test(baseURL)) return baseURL.replace(/\/+$/, '')
  if (/\/v\d+\/?$/.test(baseURL)) return baseURL.replace(/\/+$/, '') + '/chat/completions'
  return baseURL.replace(/\/+$/, '') + '/v1/chat/completions'
}

function modelsURL(baseURL) {
  if (/\/v\d+\/?$/.test(baseURL)) return baseURL.replace(/\/+$/, '') + '/models'
  return baseURL.replace(/\/+$/, '') + '/v1/models'
}

/** 发一次对话请求，返回文本。 */
export async function chat(messages, { config, timeoutSec = 180, temperature = 0.9, maxTokens = 4000 }) {
  if (!config.apiKey) {
    throw new Error(
      '没有可用的 API key。三种给法：\n' +
      '  1. 命令行：--api-key sk-xxx（配合 --base-url、--model）\n' +
      '  2. 环境变量：MVU_API_KEY / MVU_BASE_URL / MVU_MODEL\n' +
      '  3. 脚本目录下建 config.json：{"baseURL":"...","apiKey":"...","model":"..."}'
    )
  }
  if (!config.model) throw new Error('没有指定模型。用 --model、环境变量 MVU_MODEL，或在 config.json 里写 model。')

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutSec * 1000)
  try {
    const res = await fetch(chatURL(config.baseURL), {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + config.apiKey },
      body: JSON.stringify({ model: config.model, messages, temperature, max_tokens: maxTokens }),
      signal: controller.signal,
    })
    const text = await res.text()
    let json
    try { json = JSON.parse(text) } catch { throw new Error('服务端返回的不是 JSON：' + text.slice(0, 300)) }
    if (!res.ok) {
      const msg = json?.error?.message || json?.message || JSON.stringify(json).slice(0, 300)
      throw new Error('HTTP ' + res.status + '：' + msg)
    }
    return json.choices?.[0]?.message?.content || ''
  } catch (error) {
    if (error.name === 'AbortError') throw new Error('请求超时（' + timeoutSec + ' 秒）')
    throw error
  } finally { clearTimeout(timer) }
}

/** 列出服务端可用模型（用于自动挑一个）。拿不到就返回空数组。 */
export async function listModels(config) {
  if (!config.apiKey) return []
  try {
    const res = await fetch(modelsURL(config.baseURL), { headers: { authorization: 'Bearer ' + config.apiKey } })
    if (!res.ok) return []
    const json = await res.json()
    return (json.data || []).map(x => x.id)
  } catch { return [] }
}
