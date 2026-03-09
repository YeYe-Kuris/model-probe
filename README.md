# Model Probe

模型家族识别工具。给一个 API 节点（URL + Key + Model），告诉你它的输出**更像哪个模型家族**。

买了个号称是 Claude Opus 的中转节点？跑一下就知道它到底是不是了。

## 它能干什么

- 自动跑 8 道探针题，覆盖逻辑约束、代码修复、结构化输出、风格控制等维度
- 和内置的 9 大家族基线对比（Claude / GPT / Gemini / Qwen / DeepSeek / Kimi / GLM / Doubao / MiniMax）
- 输出家族级判断：更像谁、置信度多高、和第二名差多少

## 它不能干什么

- 不能精确到模型版本号（只做家族级识别）
- 不能 100% 证明后端真身（黑盒方法的天然局限）
- 不输出"某节点是骗子"这种定性结论

## 快速开始

**环境要求：** Node.js >= 18

```bash
git clone https://github.com/YOUR_ACCOUNT/model-probe.git
cd model-probe
```

### 一键探测

```bash
node probe.js --url=https://api.example.com/v1 --key=sk-xxx --model=gpt-4o
```

跑完会输出这样的报告：

```
  MODEL PROBE — 模型家族识别报告
----------------------------------------------------------------

  排名   家族             得分     最近变体
  -------------------------------------------------------
  #1     GPT              0.823    gpt-5-mini               <--
  #2     Claude           0.612    claude-sonnet-4-6
  #3     DeepSeek         0.589    deepseek-v3-2
  ...

  >>> 结论: 目标模型与 GPT 家族最为接近
      得分: 0.823  |  分差: 0.211  |  状态: identified
----------------------------------------------------------------
```

### 参数说明

| 参数 | 必填 | 说明 |
|------|------|------|
| `--url` | 是 | 目标节点 Base URL |
| `--key` | 是 | API Key |
| `--model` | 是 | 模型名称 |
| `--probe-pack` | 否 | 自定义探针题集路径 |
| `--timeout` | 否 | 单次请求超时（毫秒，默认 180000） |
| `--retries` | 否 | 最大重试次数（默认 3） |

### 离线对比

如果你已经有了模型的输出数据，可以跳过在线探测，直接跑离线对比：

1. 按 `schemas/response-set.schema.json` 格式准备目标输出
2. 创建 manifest 文件（参考 `fixtures/sample-manifest.json`）
3. 运行 `node runner.js <manifest-path>`
4. 查看 `runs/` 下生成的 summary

```bash
# 试试内置样本
npm run dry-run
```

## 工作原理

### 探针题集

内置 8 道通用技术题（`probes/default-probe-pack.json`），覆盖：

- 严格 JSON 输出控制
- 最小代码修复（Python / SQL）
- 结构化数据清洗
- 工程评审 / 事故处置
- 口语化改写 + 格式约束

这些题不是为了考谁更聪明，而是为了暴露不同家族的**行为指纹**——自纠方式、格式服从度、输出风格、结构习惯。

### 评分方法

四维混合相似度对比：

| 维度 | 权重 | 说明 |
|------|------|------|
| 语义 char-3gram Dice | 45% | 字符级语义相似 |
| 表面 char-3gram Dice | 25% | 原始文本相似 |
| 词汇 Jaccard | 15% | token 重合度 |
| 结构相似度 | 15% | markdown 结构指纹 |

最终得分加权：prompt 级对齐 70% + 全文档对比 20% + 题目覆盖率 10%。

### 判定逻辑

三个条件**全部满足**才输出 `identified`：

1. 最高分 >= 阈值（默认 0.55）
2. 和第二名分差 >= 最小 margin（默认 0.05）
3. 重合探针题数 >= 最小数（默认 4 题）

否则输出 `inconclusive`，交给你自己判断。

## 内置基线

当前已覆盖 9 个家族，每个家族含 seed + 多个 variant 基线：

| 家族 | Seed 模型 | Variants |
|------|-----------|----------|
| Claude | claude-sonnet-4.5 | opus-4.6, sonnet-4.6, haiku-4.5 |
| GPT | gpt-5.4 | gpt-5-mini |
| Gemini | gemini-3.1-pro | gemini-3-flash |
| Qwen | qwen3.5-plus | qwen3-max, qwen3.5-flash, qwen3-coder-plus |
| DeepSeek | deepseek-v3.2 | deepseek-r1-0528, deepseek-chat-v3.1 |
| Kimi | kimi-k2.5 | kimi-k2-thinking-turbo |
| GLM | glm-5 | glm-4.7, glm-4.7-flashx |
| Doubao | doubao-seed-2.0-pro | lite, mini, code |
| MiniMax | minimax-m2.5 | m2.5-lightning, m2-her |

基线数据位于 `baselines/` 目录，可以随时替换或补充。

## 目录结构

```
model-probe/
  probe.js            # 一键探测 CLI
  runner.js            # 离线对比引擎
  package.json
  baselines/           # 9 家族基线数据
  probes/              # 探针题集
  schemas/             # JSON Schema + TypeScript 类型
  fixtures/            # 离线示例
  runs/                # 运行结果（gitignore）
  outputs/             # 探测原始输出（gitignore）
  docs/                # 设计文档
```

## 自定义题集

可以编写自己的探针题集，格式参考 `probes/default-probe-pack.json`：

```json
{
  "schemaVersion": "model-probe.probe-pack.v1",
  "packId": "my-custom-pack",
  "prompts": [
    {
      "id": "my_test_1",
      "title": "描述",
      "prompt": "你的测试 prompt"
    }
  ]
}
```

然后指定 `--probe-pack=path/to/your-pack.json` 即可。

注意：自定义题集需要自行准备对应的基线数据，否则 prompt 对齐率会下降，结果可能回落到 `inconclusive`。

## 注意事项

- 这是一个辅助判断工具，不是权威认证
- 黑盒方法只能给出"更像谁"，不能给出绝对结论
- 基线数据的质量直接影响判断准确度
- 如果目标节点有 rate limit，建议调大 `--timeout`

## License

MIT
