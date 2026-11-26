---
name: test-mvu-card
description: "测试 MVU 人物卡的变量结算。改完卡的 <initvar>、[mvu_update] 规则或状态栏之后，用它验证：卡结构对不对、变量会不会按规则变、变化值合不合理。不测正文文笔，不测页面显示。用 node 直接跑，不需要开浏览器，不需要酒馆页面在场。"
metadata:
  tavern:
    purpose: "card"
---

# 测试 MVU 卡的变量结算

交付：一份结构化报告，说清这张卡的变量层有没有问题、问题在哪一层。

## 什么时候用

- 改完 `<initvar>` 或世界书 `[initvar]` 条目之后
- 改完 `[mvu_update]` 状态更新规则之后
- 改完状态栏模板、变量字段名之后
- 用户问「这张卡变量对不对」「为什么好感度不涨」时

**不适用**：正文文笔、正则美化、iframe 显示。那些要开浏览器看。

## 工具在哪

```
<工具目录>/scripts/mvu-test-node.mjs
```

`<工具目录>` 是解压后的位置。底层库 `mvu-engine.mjs` 在同目录，不要改它。

运行前先确认：

```bash
node <工具目录>/scripts/mvu-test-node.mjs --help
```

能看到帮助就说明环境正常。

## 三种用法

### 1. 静态检查（先做这个，零成本，不调模型）

```bash
node <工具目录>/scripts/mvu-test-node.mjs --validate-only --card "<卡名>" --out <报告文件>
```

查四件事：initvar 能否解析、初始值符不符合自身 schema、空改动往返是否零变化、有没有 `[mvu_update]` 规则条目。

**判读**：看 `summary.withProblems`。大于 0 就先修卡，别往下跑。

### 2. 全库扫描

```bash
node <工具目录>/scripts/mvu-test-node.mjs --validate-only --all --out <报告文件>
```

一次扫完卡库里所有卡，看哪些含 MVU、哪些有问题。

### 3. 真模型多轮测试（会消耗模型额度）

```bash
node <工具目录>/scripts/mvu-test-node.mjs --card "<卡名>" --steps <步骤文件> --out <报告文件>
```

步骤文件是字符串数组：

```json
["（她坐在窗边看书，我把咖啡放到她手边。）\"尝尝看。\"", "（下楼时台阶滑，我伸手扶住她。）\"小心。\""]
```

可选参数：
- `--opening N`：用第 N 个开场（默认 0）
- `--model <名字>`：指定模型
- `--timeout N`：单轮秒数上限（默认 180）

**输入怎么写**：按真实玩家的说法写，不要写成指令。
- 好：`（她报到完已经坐在窗边看了半小时书。）`
- 差：`请展示她的傲娇性格并提升好感度`

## 怎么读报告

```json
{
  "ok": true,
  "opening": "first_mes",
  "initialState": { "好感度": 12, "阶段": "眼熟" },
  "finalState": { "好感度": 16, "阶段": "眼熟" },
  "variableSummary": { "rounds": 3, "updated": 3, "unchanged": 0, "failed": 0 },
  "rounds": [
    {
      "round": 1,
      "verdict": "variable-updated",
      "prose": "（正文）",
      "changes": [{ "operation": "replace", "path": "/好感度", "before": 12, "after": 14 }],
      "failures": []
    }
  ]
}
```

### 判读顺序

1. **`ok`** — false 时看对应 round 的 `reason`
2. **`variableSummary.failed`** — 大于 0 说明有轮次校验没过，看 `failures`
3. **逐轮 `verdict`**：
   - `variable-updated`：有真实变化，看 `changes` 合不合理
   - `variable-unchanged`：本轮无变化。**可能正常**（剧情没到），也可能规则太模糊
   - `variable-failed`：校验没过，看 `failures`
4. **`changes`** — 每项带 `before`/`after`，直接看对不对
5. **`initialState` vs `finalState`** — 整体对照

### 关键区分

| 现象 | 含义 | 处理 |
|---|---|---|
| 连续多轮 `unchanged` | 规则没驱动模型改 | 检查 `[mvu_update]` 是否写清了「什么剧情事实触发什么变化」 |
| `failures: schema 未声明但数据里出现的字段` | 模型写了不存在的字段 | 补进 `<initvar>`，或在规则里禁止 |
| `failures: 类型应为 number` | 数字被写成字符串 | 规则里补「数值写最终数字，不加引号」 |
| `failures: JSONPatch 不是合法 JSON` | 输出格式坏了 | 规则里强调「块内不要注释、不要代码围栏」 |
| `ok: false, reason: HTTP 4xx` | 模型服务问题 | 稍后重试或换模型 |

## 结果会波动，这点很重要

**同样的输入跑两次，变量变化可能不同。** 模型有随机性——规则里写的是「真心动的瞬间才加分」，每次判断未必一致。

所以：

- **单次结果不能当铁证**。判断规则好坏，跑 3 轮看趋势。
- **`unchanged` 不等于卡坏了**。可能这轮剧情确实没触发变化。
- **连续三轮 `updated` 且数值合理**，才能说这条规则写通了。

## 改卡决策表

| 症状 | 该改哪里 |
|---|---|
| 静态检查报 initvar 解析失败 | 卡的开场字段或 `[initvar]` 条目 |
| 静态检查报「初始值不符合自身 schema」 | `<initvar>` 里的 `$meta` 和实际字段对不上 |
| 静态检查报「没有 [mvu_update] 规则条目」 | 加一条世界书条目，名字以 `[mvu_update]` 开头 |
| 多轮都 `unchanged` | `[mvu_update]` 规则写得太模糊 |
| 变化了但值不合理 | `<initvar>` 的初值或规则里的区间 |
| `failed` 报 schema 违规 | 规则没约束住的字段，或 schema 该放宽 |

## 已知边界

- **只测变量层**。正文好坏要人工看，工具只把正文原样放进 `prose`
- **提示词是精简版**。真实酒馆还有世界书选条、正则、预设。怀疑「测的和玩的不一样」时，用浏览器方案复核
- **不写存档**。全程在内存里算，不碰任何真实会话
- **一轮 2–5 秒**，比浏览器方案快一个数量级，适合改卡时反复跑

## 配置

如果工具报「找不到卡」或「没有 API key」：

- 卡库位置：加 `--cards-dir "路径"`，或设环境变量 `DSH_TAVERN_CARDS`
- 模型：在工具目录 `scripts/` 下建 `config.json`（参考 `config.json.example`），或设 `MVU_API_KEY` / `MVU_BASE_URL` / `MVU_MODEL`

具体见工具目录的 `README.md`。
