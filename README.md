# MVU 卡变量测试器

给酒馆（dsh-tavern）的 MVU 改卡助手做变量层自动测试。

**不需要开浏览器，不需要酒馆在运行。** 一条命令跑完，几秒钟出结果。

---

## 这东西解决什么问题

目前 DSH 酒馆的改卡助手**测不了 MVU 卡**——内置的 `tavern_test_response` 碰到带 `<initvar>` 的卡会直接报错打回，而且没有开关能绕过去。

结果就是：写卡、改卡、测卡这条路断在最后一步。每次改完都得手动开一局，玩几轮看看变量到底生不生效，费时又费神。

**这个工具把最后一步接上了。** 写卡、测卡、改卡一气呵成，全部交给改卡助手，不用再手动开局验证。

---

## 适合谁

**大批量写卡的人**
用一堆资料让助手批量生成人物卡。以前每张卡生成完只能靠肉眼扫一遍，现在可以一次性全测完，哪张的变量规则有问题立刻知道。

**从老酒馆迁移过来的人**
把原来的 SillyTavern 卡批量搬到 DSH 酒馆。搬完之后要给老卡补 MVU 结构，补得对不对，用这个工具批量验一遍。

**想调 MVU 数值的人**
觉得好感度涨太快、太慢，或者某个阶段的转换时机不对。改完 `[mvu_update]` 规则，几秒钟就能看到效果，不用开局试。

**要做 MVU 卡模板或规范的人**
手上有十几张卡要统一结构，想确认每张的 `<initvar>` 和 schema 都合规。

---

## 不适合谁

**只想测正文文笔的人**
这个工具不评价写得好不好。正文会给出来，但好不好得你自己看。

**要测正则美化、状态栏显示、iframe 效果的人**
那些是渲染层的事，纯 Node 环境看不到。得开浏览器截图，用另一条路。

**没有模型 API 的人**
工具要调模型来判断「这轮该不该加好感度」。没有 API key 就只能跑静态检查（那也有用，但测不了变量变化）。

**期待「跑一次就得到确定答案」的人**
模型有随机性，同样输入跑两次可能结果不同。这工具帮你快速迭代，但不能给你盖章式的结论。

**想测非 MVU 卡的人**
普通文本卡用酒馆内置的 `tavern_test_response` 就够了，不需要这个。

---

## 它能干什么

测试一张 MVU 卡的变量结算对不对：

- 卡的 `<initvar>` 写得对不对（能不能解析、结构自不自洽）
- 变量会不会按 `[mvu_update]` 规则变化
- 变化的值合不合理

**不能干什么**：不测正文文笔、不测正则美化、不测状态栏显示效果。那些要开浏览器看。

---

## 为什么能自己算

MVU 内核本身不做任何业务判断，它只做三件事：

1. 从卡的 `<initvar>` 里读出初始值
2. 把模型给的修改指令（JSON Patch）应用到初始值上
3. 用 schema 检查结果对不对

**"好感度该不该 +1" 是模型判断的，内核不参与。**

所以这三件事自己做就行，结果等价。与真实游玩的唯一差别是**页面渲染**——而渲染跟变量结算无关。

---

## 安装

需要 **Node.js 18 或更新**（用到内置 fetch）。

```bash
# 解压后进入目录
cd dsh-tavern-mvu-test

# 看看能不能跑
node scripts/mvu-test-node.mjs --help
```

不需要 `npm install`，零依赖。

---

## 配置

### 1. 卡库位置

默认读 `~/.dsh/profile-data/tavern/data/resources/cards`。
不在那儿就指定：

```bash
# 方式一：命令行
node scripts/mvu-test-node.mjs --cards-dir "D:/我的卡库/cards" --list

# 方式二：环境变量
set DSH_TAVERN_CARDS=D:\我的卡库\cards    # Windows
export DSH_TAVERN_CARDS=/path/to/cards    # macOS/Linux
```

### 2. 模型接口

只要服务商支持 OpenAI 的 `/chat/completions` 协议，都能用（DeepSeek、OpenAI、通义、本地 Ollama 等）。

三种配置方式，任选一种：

**方式一：配置文件（推荐）**

在 `scripts/` 目录下建 `config.json`：

```json
{
  "baseURL": "https://api.deepseek.com",
  "apiKey": "sk-你的密钥",
  "model": "deepseek-chat"
}
```

**方式二：环境变量**

```bash
set MVU_BASE_URL=https://api.deepseek.com
set MVU_API_KEY=sk-你的密钥
set MVU_MODEL=deepseek-chat
```

**方式三：命令行**

```bash
node scripts/mvu-test-node.mjs --base-url https://api.deepseek.com --api-key sk-xxx --model deepseek-chat --card "卡名"
```

> `baseURL` 填到域名就行（`https://api.deepseek.com`），脚本会自己补 `/v1/chat/completions`。
> 也可以填完整路径，两种都认。

---

## 三种用法

### 一、列卡：看有哪些卡、哪些是 MVU 卡

```bash
node scripts/mvu-test-node.mjs --list
```

输出里 `mvu: true` 的就是 MVU 卡，`openings` 是开场数。

### 二、静态检查：不花一分钱，改完卡先跑这个

```bash
# 查一张
node scripts/mvu-test-node.mjs --validate-only --card "卡名"

# 查全部
node scripts/mvu-test-node.mjs --validate-only --all --out 报告.json
```

检查四条：

| 检查项 | 不合格意味着 |
|---|---|
| initvar 能否解析 | 卡的 JSON 写坏了 |
| 初始值符不符合自身 schema | `$meta` 声明和实际字段对不上 |
| 空改动往返是否零变化 | 数据结构有问题 |
| 有没有 `[mvu_update]` 条目 | 模型不知道该按什么规则改变量 |

**这一步不调模型，零成本，可以反复跑。**

### 三、真模型测试：看变量到底会不会变

先写一个步骤文件（就是个字符串数组）：

```json
[
  "（她报到完坐在窗边看书，我把一杯热咖啡放到她手边的桌角上。）\"尝尝看。\"",
  "（下楼的时候台阶有点滑，我伸手牵住了她。）\"小心。\""
]
```

然后跑：

```bash
node scripts/mvu-test-node.mjs --card "卡名" --steps 步骤.json --out 报告.json
```

也可以不用文件，直接给输入：

```bash
node scripts/mvu-test-node.mjs --card "卡名" --input "第一句" "第二句"
```

**输入怎么写**：按真实玩家的说法写，不要写成指令。

- 好：`（她坐在窗边看书，我把咖啡放到她手边。）"尝尝看。"`
- 差：`请展示她的傲娇性格并提升好感度`

每轮 2–5 秒。

---

## 怎么读报告

```json
{
  "ok": true,
  "card": "卡名",
  "initialState": { "好感度": 12, "阶段": "眼熟" },
  "finalState":   { "好感度": 16, "阶段": "眼熟" },
  "variableSummary": { "rounds": 3, "updated": 3, "unchanged": 0, "failed": 0 },
  "rounds": [
    {
      "round": 1,
      "ok": true,
      "verdict": "variable-updated",
      "prose": "（这里是模型写的正文）",
      "changes": [
        { "operation": "replace", "path": "/好感度", "before": 12, "after": 14 }
      ],
      "failures": []
    }
  ]
}
```

### 判读顺序

**第一步：看 `ok`**
`false` 时看对应轮次的 `reason`。

**第二步：看 `variableSummary.failed`**
大于 0 说明有轮次校验没过，去看 `failures`。

**第三步：逐轮看 `verdict`**

| verdict | 含义 | 怎么办 |
|---|---|---|
| `variable-updated` | 有真实变化 | 看 `changes` 合不合理 |
| `variable-unchanged` | 本轮无变化 | **可能是正常的**（剧情没到），也可能规则写太模糊 |
| `variable-failed` | 校验没过 | 看 `failures` 具体报什么 |

**第四步：看 `changes`**
每项都带 `before` / `after`，直接判断变化对不对。

**第五步：对着 `initialState` 和 `finalState` 看整体**

---

## 卡有问题时改哪里

| 报告说什么 | 改卡的哪里 |
|---|---|
| `initvar 不是合法 JSON` | 开场字段或 `[initvar]` 世界书条目 |
| `初始值不符合自身 schema` | `<initvar>` 里的 `$meta` 和实际字段不一致 |
| `没有 [mvu_update] 规则条目` | 加一条世界书条目，名字以 `[mvu_update]` 开头 |
| 多轮都是 `variable-unchanged` | `[mvu_update]` 规则写得太模糊，补「什么剧情事实触发什么变化」 |
| 变化了但值不合理 | 检查 `<initvar>` 初值、规则里的数值区间 |
| `failures: schema 未声明但数据里出现的字段` | 要么把字段补进 `<initvar>`，要么在规则里禁止 |
| `failures: 类型应为 number` | 规则里补一句「数值写最终数字，不加引号」 |
| `failures: JSONPatch 不是合法 JSON` | 规则里强调「块内不要注释、不要代码围栏」 |

---

## 关于结果的波动

**同样的输入，跑两次可能得到不同的变量变化。**

这是正常的——模型有随机性，`[mvu_update]` 规则里写的是「真心动的瞬间才加分」，模型每次判断可能不同。

实测数据（同一张卡、同一条输入，连跑 5 次）：5 次全部判为「无变化」。

所以：

- **单次结果不能当铁证**。要判断规则好不好，跑 3 轮看趋势。
- **`unchanged` 不等于卡坏了**。可能这轮剧情确实没触发变化，也可能是模型的判断标准变了。
- **连续三轮 `updated` 且数值合理**，才能说这条规则写通了。
- **换个模型可能得到不同结论**。规则越模糊，模型之间的差异越大。如果换了模型结果差别很大，说明 `[mvu_update]` 该写得更具体。

---

## 常见报错

| 报错 | 原因 | 怎么办 |
|---|---|---|
| `卡库目录不存在` | 默认路径没找到卡 | 用 `--cards-dir` 指定 |
| `没有可用的 API key` | 没配置 | 见上面「配置」一节 |
| `没有指定模型` | 没写 model | 加 `--model` 或在 config.json 里写 |
| `HTTP 401` | 密钥不对 | 检查 key |
| `HTTP 404` | 接口地址不对 | 检查 `baseURL`，注意要不要 `/v1` |
| `请求超时` | 模型太慢 | 加 `--timeout 300` |
| `找不到卡：xxx` | 卡名不对 | 先跑 `--list` 看准确名字 |

---

## 附带的两个东西

### `scripts/scan-all.mjs`

全库静态扫描的独立版本，输出更详细（每个开场的字段、结构检查结果）。

```bash
node scripts/scan-all.mjs
```

### `scripts/mvu-strip-for-test.py`

生成「剥离版测试副本」。把 MVU 结构剥掉，做出一张能被酒馆内置 `tavern_test_response` 放行的卡。

```bash
python scripts/mvu-strip-for-test.py "原卡.json" --out "测试副本.json"
```

**什么时候用**：只想测正文人设、不在乎变量时，用副本走酒馆内置工具更省事。

---

## 和浏览器方案的分工

还有另一条路线：用无头浏览器打开真实酒馆页面，走完整游玩链路。

| | 本工具（纯 Node） | 浏览器方案 |
|---|---|---|
| 一轮耗时 | 2–5 秒 | 40 秒以上 |
| 需要酒馆开着 | 不要 | 要 |
| 需要浏览器 | 不要 | 要（Playwright） |
| 一次测几张卡 | 全部 | 一张 |
| 测变量规则 | ✅ 主力 | ✅ 可 |
| 测页面显示/正则 | ❌ | ✅ 主力 |

**建议**：改卡时用本工具快速迭代，交付前用浏览器方案确认页面表现。

---

## 边界

- **不写存档**。全程在内存里算，不碰任何真实游戏会话。
- **提示词是精简版**。真实酒馆还有世界书选条、预设、正则处理、上下文排序。如果怀疑「测的和玩的不一样」，用浏览器方案复核。
- **只测第一个开场**（默认）。多开场的卡可以用 `--opening N` 指定第几个。
- **不判断内容合规性**，也不评价文学质量——正文原样放进报告的 `prose` 字段，自己看。

---

## 目录结构

```
dsh-tavern-mvu-test/
├── README.md                      ← 你在这里
├── LICENSE                        非商业使用许可
├── scripts/
│   ├── mvu-test-node.mjs          主程序
│   ├── mvu-engine.mjs             变量引擎（核心库）
│   ├── model-client.mjs           模型调用（多家兼容）
│   ├── mvu-strip-for-test.py      剥离脚本
│   ├── config.json.example        配置模板
│   └── _test_parser.mjs           解析器自测（可选）
├── skill/
│   └── SKILL.md                   给酒馆卡片助手用的技能说明
└── examples/
    ├── steps/                     步骤文件示例
    └── reports/                   报告示例
```

---

## 许可

**非商业使用许可。** 个人使用、学习、修改、分发、自用部署都随便，保留署名即可。

**不能商用**——出售、打包进付费产品、用来提供收费服务，这些需要单独授权。

完整条款见 [LICENSE](LICENSE)。
