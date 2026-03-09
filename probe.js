#!/usr/bin/env node

const fs = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");
const { execFileSync } = require("node:child_process");

const ROOT_DIR = __dirname;
const DEFAULT_PROBE_PACK = path.join(ROOT_DIR, "probes", "default-probe-pack.json");
const OUTPUTS_DIR = path.join(ROOT_DIR, "outputs");
const RUNS_DIR = path.join(ROOT_DIR, "runs");

const TEMPERATURE = 0.2;
const MAX_TOKENS = 900;
const DEFAULT_TIMEOUT_MS = 180_000;
const DEFAULT_RETRY_LIMIT = 3;
const REQUEST_PAUSE_MS = 300;
const RETRYABLE_STATUS_CODES = new Set([408, 409, 425, 429, 500, 502, 503, 504]);

// ---------------------------------------------------------------------------
// CLI arg parsing
// ---------------------------------------------------------------------------

function parseArgs() {
  const args = process.argv.slice(2);
  const parsed = {};

  for (const arg of args) {
    if (arg === "--help" || arg === "-h") {
      parsed.help = true;
      continue;
    }
    const match = arg.match(/^--([a-z-]+)=(.+)$/);
    if (match) {
      parsed[match[1]] = match[2];
    }
  }

  return parsed;
}

function printUsage() {
  const text = `
model-probe -- 模型家族识别工具

用法:
  node probe.js --url=<base-url> --key=<api-key> --model=<model-name>

参数:
  --url     目标节点的 Base URL (例: https://api.example.com/v1)
  --key     API Key
  --model   要测试的模型名称 (例: gpt-4o, claude-sonnet-4-6)

可选:
  --probe-pack=<path>   自定义探针题集路径 (默认使用内置 8 题通用题集)
  --timeout=<ms>        单次请求超时毫秒数 (默认 180000)
  --retries=<n>         最大重试次数 (默认 3)

示例:
  node probe.js --url=https://api.example.com/v1 --key=sk-xxx --model=gpt-4o
  node probe.js --url=https://my-proxy.com --key=token123 --model=claude-sonnet-4-6
`.trim();

  console.log(text);
}

// ---------------------------------------------------------------------------
// Utilities
// ---------------------------------------------------------------------------

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function normalizeUrl(baseUrl) {
  try {
    return new URL(baseUrl).toString();
  } catch {
    throw new Error(`URL 格式不合法: ${baseUrl}`);
  }
}

function resolveChatEndpoint(baseUrl) {
  const parsed = new URL(baseUrl);
  const pathname = parsed.pathname.replace(/\/+$/, "");

  if (pathname.endsWith("/chat/completions")) {
    return parsed.toString();
  }

  if (pathname === "" || pathname === "/") {
    parsed.pathname = "/v1/chat/completions";
    return parsed.toString();
  }

  if (pathname.endsWith("/v1")) {
    parsed.pathname = `${pathname}/chat/completions`;
    return parsed.toString();
  }

  parsed.pathname = `${pathname}/chat/completions`;
  return parsed.toString();
}

function extractTextContent(content) {
  if (typeof content === "string") {
    return content.trim();
  }

  if (Array.isArray(content)) {
    return content
      .map((part) => extractTextContent(part))
      .filter(Boolean)
      .join("\n")
      .trim();
  }

  if (!content || typeof content !== "object") {
    return "";
  }

  if ("text" in content && typeof content.text === "string") {
    return content.text.trim();
  }

  if ("content" in content) {
    const nested = extractTextContent(content.content);
    if (nested) return nested;
  }

  if ("value" in content && typeof content.value === "string") {
    return content.value.trim();
  }

  return "";
}

function extractAssistantText(message) {
  if (!message || typeof message !== "object") {
    return "";
  }

  for (const field of ["content", "output_text", "text", "reasoning", "reasoning_content", "thinking"]) {
    const text = extractTextContent(message[field]);
    if (text) return text;
  }

  return "";
}

function sanitizeError(text) {
  return String(text || "").replace(/\s+/g, " ").trim().slice(0, 500);
}

function isRetryableError(error) {
  if (!(error instanceof Error)) return false;
  const msg = error.message.toLowerCase();
  return msg.includes("fetch failed") || msg.includes("timeout") || msg.includes("timed out");
}

// ---------------------------------------------------------------------------
// API call
// ---------------------------------------------------------------------------

async function callModel({ endpoint, apiKey, model, prompt, retryLimit, timeoutMs }) {
  for (let attempt = 0; attempt < retryLimit; attempt += 1) {
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model,
          messages: [{ role: "user", content: prompt }],
          temperature: TEMPERATURE,
          max_tokens: MAX_TOKENS,
          stream: false,
        }),
        cache: "no-store",
        signal: AbortSignal.timeout(timeoutMs),
      });

      if (!response.ok) {
        const errorText = sanitizeError(await response.text());
        const message = `HTTP ${response.status}: ${errorText || "无错误详情"}`;
        if (RETRYABLE_STATUS_CODES.has(response.status) && attempt < retryLimit - 1) {
          process.stderr.write(`  ! 重试中 (${attempt + 1}/${retryLimit}): ${message}\n`);
          await sleep(700 * (attempt + 1));
          continue;
        }
        throw new Error(message);
      }

      const json = await response.json();
      const text = extractAssistantText(json?.choices?.[0]?.message);
      if (!text) {
        throw new Error("请求成功但返回内容为空");
      }
      return text;
    } catch (error) {
      if (attempt < retryLimit - 1 && isRetryableError(error)) {
        process.stderr.write(`  ! 重试中 (${attempt + 1}/${retryLimit}): ${error.message}\n`);
        await sleep(700 * (attempt + 1));
        continue;
      }
      throw error;
    }
  }

  throw new Error(`超过最大重试次数 (${retryLimit})`);
}

// ---------------------------------------------------------------------------
// Display
// ---------------------------------------------------------------------------

const familyLabels = {
  claude: "Claude",
  gpt: "GPT",
  gemini: "Gemini",
  qwen: "Qwen",
  deepseek: "DeepSeek",
  kimi: "Kimi",
  glm: "GLM",
  doubao: "Doubao",
  minimax: "MiniMax",
};

function padRight(str, len) {
  const visual = [...str].length;
  // rough CJK width compensation
  const cjk = (str.match(/[\u4e00-\u9fff\u3400-\u4dbf]/g) || []).length;
  const actual = visual + cjk;
  return str + " ".repeat(Math.max(0, len - actual));
}

function displaySummary(summary) {
  const hr = "-".repeat(64);
  console.log();
  console.log(hr);
  console.log("  MODEL PROBE — 模型家族识别报告");
  console.log(hr);

  const result = summary.result;
  const candidates = result.candidates || [];

  if (!candidates.length) {
    console.log("  没有可对比的基线数据。");
    console.log(hr);
    return;
  }

  console.log();
  console.log("  排名   家族             得分     最近变体");
  console.log("  " + "-".repeat(55));

  for (const [index, c] of candidates.entries()) {
    const rank = `#${index + 1}`;
    const label = familyLabels[c.family] || c.family;
    const score = c.score.toFixed(3);
    const variant = c.nearestVariantId
      ? c.nearestVariantId.replace(`${c.family}-`, "")
      : c.seedModel || "-";
    const marker = index === 0 ? " <--" : "";
    console.log(`  ${padRight(rank, 6)} ${padRight(label, 16)} ${padRight(score, 8)} ${variant}${marker}`);
  }

  console.log();

  if (summary.status === "identified") {
    const top = candidates[0];
    const label = familyLabels[top.family] || top.family;
    const margin = result.scoreMargin !== null ? result.scoreMargin.toFixed(3) : "N/A";
    console.log(`  >>> 结论: 目标模型与 ${label} 家族最为接近`);
    console.log(`      得分: ${top.score.toFixed(3)}  |  分差: ${margin}  |  状态: identified`);
  } else {
    console.log("  >>> 结论: inconclusive — 分数/分差/题目重合未全部过阈值");
    console.log("      建议人工结合上下文判断");
  }

  console.log(hr);
  console.log();
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main() {
  const args = parseArgs();

  if (args.help) {
    printUsage();
    return;
  }

  const url = args.url;
  const apiKey = args.key;
  const model = args.model;

  if (!url || !apiKey || !model) {
    console.error("缺少必要参数。使用 --help 查看用法。\n");
    printUsage();
    process.exitCode = 1;
    return;
  }

  const retryLimit = args.retries ? parseInt(args.retries, 10) : DEFAULT_RETRY_LIMIT;
  const timeoutMs = args.timeout ? parseInt(args.timeout, 10) : DEFAULT_TIMEOUT_MS;
  const probePackPath = args["probe-pack"]
    ? path.resolve(args["probe-pack"])
    : DEFAULT_PROBE_PACK;

  const probePack = JSON.parse(await fs.readFile(probePackPath, "utf8"));
  if (!Array.isArray(probePack?.prompts) || probePack.prompts.length === 0) {
    throw new Error("探针题集为空");
  }

  const baseUrl = normalizeUrl(url.trim());
  const endpoint = resolveChatEndpoint(baseUrl);
  const runId = `probe-${crypto.randomUUID()}`;

  await fs.mkdir(OUTPUTS_DIR, { recursive: true });
  await fs.mkdir(RUNS_DIR, { recursive: true });

  console.log();
  console.log("  MODEL PROBE v1");
  console.log(`  目标: ${model}`);
  console.log(`  节点: ${baseUrl}`);
  console.log(`  题集: ${probePack.packId} (${probePack.prompts.length} 题)`);
  console.log();

  // Run probes
  const responses = [];
  for (const [index, probe] of probePack.prompts.entries()) {
    const tag = `[${index + 1}/${probePack.prompts.length}]`;
    process.stdout.write(`  ${tag} ${probe.id} ... `);

    try {
      const text = await callModel({
        endpoint,
        apiKey,
        model,
        prompt: probe.prompt,
        retryLimit,
        timeoutMs,
      });

      responses.push({
        promptId: probe.id,
        title: probe.title,
        prompt: probe.prompt,
        response: text,
      });

      console.log("ok");
      if (index < probePack.prompts.length - 1) {
        await sleep(REQUEST_PAUSE_MS);
      }
    } catch (error) {
      console.log("FAIL");
      console.error(`  ! ${error.message}`);
      process.exitCode = 1;
      return;
    }
  }

  // Save response-set
  const responseSet = {
    schemaVersion: "model-probe.response-set.v1",
    label: `probe target: ${model}`,
    sourceModel: model,
    sourceFamilyHint: null,
    generatedAt: new Date().toISOString(),
    promptPackId: probePack.packId,
    responses,
  };

  const responseSetPath = path.join(OUTPUTS_DIR, `${runId}.response-set.json`);
  await fs.writeFile(responseSetPath, `${JSON.stringify(responseSet, null, 2)}\n`, "utf8");

  // Create manifest
  const manifest = {
    schemaVersion: "model-probe.run-manifest.v1",
    runId,
    createdAt: new Date().toISOString(),
    objective: "family_identification",
    constraints: {
      classificationLevel: "family",
      internalOnly: true,
      networkAccess: false,
      providerIntegrations: false,
    },
    inputs: [
      {
        kind: "response-set",
        path: path.relative(ROOT_DIR, responseSetPath),
        label: `${model} probe output`,
      },
    ],
  };

  const manifestPath = path.join(RUNS_DIR, `${runId}.manifest.json`);
  await fs.writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");

  console.log();
  console.log("  探针完成，开始对比基线 ...");

  // Run comparison via runner.js
  try {
    execFileSync(process.execPath, [path.join(ROOT_DIR, "runner.js"), manifestPath], {
      cwd: ROOT_DIR,
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (error) {
    const stderr = error.stderr ? error.stderr.toString().trim() : "";
    if (stderr) {
      console.error(`  ! runner 错误: ${stderr}`);
    }
    process.exitCode = 1;
    return;
  }

  // Read and display summary
  const summaryPath = path.join(RUNS_DIR, `${runId}.summary.json`);
  const summary = JSON.parse(await fs.readFile(summaryPath, "utf8"));

  displaySummary(summary);

  console.log(`  详细报告: ${path.relative(process.cwd(), summaryPath)}`);
  console.log(`  原始输出: ${path.relative(process.cwd(), responseSetPath)}`);
  console.log();
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
