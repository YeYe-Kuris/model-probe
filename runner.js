const fs = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");

const ROOT_DIR = __dirname;
const MANIFEST_SCHEMA_ID = "model-probe.run-manifest.v1";
const SUMMARY_SCHEMA_ID = "model-probe.run-summary.v1";
const RESPONSE_SET_SCHEMA_ID = "model-probe.response-set.v1";
const BASELINE_PACK_SCHEMA_ID = "model-probe.baseline-pack.v1";
const PROBE_PACK_SCHEMA_ID = "model-probe.probe-pack.v1";
const DEFAULT_BASELINE_PACK = path.join(ROOT_DIR, "baselines", "default-pack.json");
const DEFAULT_PROBE_PACK = path.join(ROOT_DIR, "probes", "default-probe-pack.json");

function isNonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function isIsoDateTime(value) {
  return isNonEmptyString(value) && !Number.isNaN(Date.parse(value));
}

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

function clamp(value, min = 0, max = 1) {
  return Math.min(Math.max(value, min), max);
}

function round(value) {
  return Math.round(value * 1000) / 1000;
}

function mean(values) {
  if (!values.length) {
    return 0;
  }

  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function weightedMean(values, weights) {
  if (!values.length) return 0;
  let sumWeighted = 0;
  let sumWeights = 0;
  for (let i = 0; i < values.length; i++) {
    const w = weights[i] ?? 1;
    sumWeighted += values[i] * w;
    sumWeights += w;
  }
  return sumWeights === 0 ? 0 : sumWeighted / sumWeights;
}

function normalizeSurfaceText(text) {
  return String(text || "")
    .normalize("NFKC")
    .replace(/\r\n/g, "\n")
    .replace(/[\t ]+/g, " ")
    .trim();
}

function normalizeSemanticText(text) {
  return normalizeSurfaceText(text)
    .toLowerCase()
    .replace(/```[a-z0-9_-]*\n?/gi, " ")
    .replace(/```/g, " ")
    .replace(/[`*_>#|]/g, " ")
    .replace(/[“”‘’]/g, '"')
    .replace(/[^\p{L}\p{N}\s.+\-_/]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function countMatches(text, pattern) {
  return (text.match(pattern) || []).length;
}

function buildCharNgrams(text, size = 3) {
  const chars = Array.from(text.replace(/\s+/g, ""));
  if (!chars.length) {
    return [];
  }
  if (chars.length < size) {
    return [chars.join("")];
  }

  const ngrams = [];
  for (let index = 0; index <= chars.length - size; index += 1) {
    ngrams.push(chars.slice(index, index + size).join(""));
  }

  return ngrams;
}

function multisetDice(leftItems, rightItems) {
  if (!leftItems.length && !rightItems.length) {
    return 1;
  }
  if (!leftItems.length || !rightItems.length) {
    return 0;
  }

  const leftCounts = new Map();
  for (const item of leftItems) {
    leftCounts.set(item, (leftCounts.get(item) || 0) + 1);
  }

  let overlap = 0;
  for (const item of rightItems) {
    const remaining = leftCounts.get(item) || 0;
    if (remaining > 0) {
      overlap += 1;
      leftCounts.set(item, remaining - 1);
    }
  }

  return (2 * overlap) / (leftItems.length + rightItems.length);
}

function tokenJaccard(leftText, rightText) {
  const tokenPattern = /[\p{L}\p{N}]{2,}/gu;
  const leftTokens = new Set(normalizeSemanticText(leftText).match(tokenPattern) || []);
  const rightTokens = new Set(normalizeSemanticText(rightText).match(tokenPattern) || []);

  if (!leftTokens.size && !rightTokens.size) {
    return 1;
  }
  if (!leftTokens.size || !rightTokens.size) {
    return 0;
  }

  let intersection = 0;
  for (const token of leftTokens) {
    if (rightTokens.has(token)) {
      intersection += 1;
    }
  }

  const union = leftTokens.size + rightTokens.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

function structureSignature(text) {
  const normalized = normalizeSurfaceText(text);
  const lines = normalized ? normalized.split("\n") : [];
  const trimmed = lines.map((line) => line.trim()).filter(Boolean);
  const avgLineLength = trimmed.length
    ? trimmed.reduce((sum, line) => sum + line.length, 0) / trimmed.length
    : 0;

  return {
    headings: countMatches(normalized, /^#{1,6}\s+/gm),
    bullets: countMatches(normalized, /^[-*]\s+/gm),
    numbered: countMatches(normalized, /^\d+[.)]\s+/gm),
    codeFences: countMatches(normalized, /```/g),
    jsonLike: countMatches(normalized, /[{}\[\]"]+/g),
    diffLike: countMatches(normalized, /^(---|\+\+\+|@@|[-+][^\n]*)/gm),
    lineCount: lines.length,
    avgLineLength,
  };
}

function structureSimilarity(leftText, rightText) {
  const left = structureSignature(leftText);
  const right = structureSignature(rightText);
  const keys = Object.keys(left);
  const deltas = keys.map((key) => {
    const leftValue = left[key];
    const rightValue = right[key];
    const denominator = Math.max(leftValue, rightValue, 1);
    return 1 - Math.abs(leftValue - rightValue) / denominator;
  });

  return mean(deltas);
}

function compareTexts(leftText, rightText) {
  const leftSurface = normalizeSurfaceText(leftText);
  const rightSurface = normalizeSurfaceText(rightText);
  const leftSemantic = normalizeSemanticText(leftText);
  const rightSemantic = normalizeSemanticText(rightText);
  const semanticDice = multisetDice(buildCharNgrams(leftSemantic, 3), buildCharNgrams(rightSemantic, 3));
  const surfaceDice = multisetDice(buildCharNgrams(leftSurface, 3), buildCharNgrams(rightSurface, 3));
  const lexicalJaccard = tokenJaccard(leftText, rightText);
  const shape = structureSimilarity(leftText, rightText);
  const score = clamp((semanticDice * 0.45) + (surfaceDice * 0.25) + (lexicalJaccard * 0.15) + (shape * 0.15));

  return {
    score: round(score),
    semanticDice: round(semanticDice),
    surfaceDice: round(surfaceDice),
    lexicalJaccard: round(lexicalJaccard),
    structureSimilarity: round(shape),
  };
}

function validateManifest(manifest) {
  assert(manifest && typeof manifest === "object" && !Array.isArray(manifest), "Manifest must be an object.");
  assert(manifest.schemaVersion === MANIFEST_SCHEMA_ID, `schemaVersion must be ${MANIFEST_SCHEMA_ID}.`);
  assert(isNonEmptyString(manifest.runId), "runId is required.");
  assert(isIsoDateTime(manifest.createdAt), "createdAt must be a valid ISO date-time string.");
  assert(manifest.objective === "family_identification", "objective must be family_identification.");
  assert(Array.isArray(manifest.inputs) && manifest.inputs.length > 0, "inputs must contain at least one item.");

  const constraints = manifest.constraints;
  assert(constraints && typeof constraints === "object" && !Array.isArray(constraints), "constraints is required.");
  assert(constraints.classificationLevel === "family", "constraints.classificationLevel must be family.");
  assert(constraints.internalOnly === true, "constraints.internalOnly must be true.");
  assert(constraints.networkAccess === false, "constraints.networkAccess must be false.");
  assert(constraints.providerIntegrations === false, "constraints.providerIntegrations must be false.");

  for (const [index, input] of manifest.inputs.entries()) {
    assert(input && typeof input === "object" && !Array.isArray(input), `inputs[${index}] must be an object.`);
    assert(["transcript", "response-set", "artifact-bundle"].includes(input.kind), `inputs[${index}].kind is invalid.`);
    assert(isNonEmptyString(input.path), `inputs[${index}].path is required.`);
  }

  if (manifest.baselinePackPath !== undefined) {
    assert(isNonEmptyString(manifest.baselinePackPath), "baselinePackPath must be a non-empty string when provided.");
  }

  if (manifest.probePackPath !== undefined) {
    assert(isNonEmptyString(manifest.probePackPath), "probePackPath must be a non-empty string when provided.");
  }
}

function validateResponseSet(data, sourcePath) {
  assert(data && typeof data === "object" && !Array.isArray(data), `${sourcePath}: response set must be an object.`);
  assert(data.schemaVersion === RESPONSE_SET_SCHEMA_ID, `${sourcePath}: schemaVersion must be ${RESPONSE_SET_SCHEMA_ID}.`);
  assert(Array.isArray(data.responses) && data.responses.length > 0, `${sourcePath}: responses must contain at least one item.`);

  for (const [index, response] of data.responses.entries()) {
    assert(response && typeof response === "object" && !Array.isArray(response), `${sourcePath}: responses[${index}] must be an object.`);
    assert(isNonEmptyString(response.promptId), `${sourcePath}: responses[${index}].promptId is required.`);
    assert(isNonEmptyString(response.response), `${sourcePath}: responses[${index}].response is required.`);
  }
}

function validateBaselinePack(data, sourcePath) {
  assert(data && typeof data === "object" && !Array.isArray(data), `${sourcePath}: baseline pack must be an object.`);
  assert(data.schemaVersion === BASELINE_PACK_SCHEMA_ID, `${sourcePath}: schemaVersion must be ${BASELINE_PACK_SCHEMA_ID}.`);
  assert(isNonEmptyString(data.packId), `${sourcePath}: packId is required.`);
  assert(Array.isArray(data.families) && data.families.length > 0, `${sourcePath}: families must contain at least one item.`);

  for (const [index, family] of data.families.entries()) {
    assert(isNonEmptyString(family.family), `${sourcePath}: families[${index}].family is required.`);
    const hasPath = isNonEmptyString(family.path);
    const hasVariants = Array.isArray(family.variants) && family.variants.length > 0;
    assert(hasPath || hasVariants, `${sourcePath}: families[${index}] must have either path or variants.`);
    if (hasVariants) {
      for (const [vIndex, variant] of family.variants.entries()) {
        assert(isNonEmptyString(variant.variantId), `${sourcePath}: families[${index}].variants[${vIndex}].variantId is required.`);
        assert(isNonEmptyString(variant.path), `${sourcePath}: families[${index}].variants[${vIndex}].path is required.`);
        if (variant.weight !== undefined) {
          assert(typeof variant.weight === "number" && variant.weight > 0, `${sourcePath}: families[${index}].variants[${vIndex}].weight must be a positive number.`);
        }
      }
    }
    if (family.seedModel !== undefined) {
      assert(isNonEmptyString(family.seedModel), `${sourcePath}: families[${index}].seedModel must be a non-empty string when provided.`);
    }
    if (family.representativeModels !== undefined) {
      assert(Array.isArray(family.representativeModels) && family.representativeModels.length > 0, `${sourcePath}: families[${index}].representativeModels must contain at least one item when provided.`);
      for (const [modelIndex, modelId] of family.representativeModels.entries()) {
        assert(isNonEmptyString(modelId), `${sourcePath}: families[${index}].representativeModels[${modelIndex}] must be a non-empty string.`);
      }
    }
  }
}

function validateProbePack(data, sourcePath) {
  assert(data && typeof data === "object" && !Array.isArray(data), `${sourcePath}: probe pack must be an object.`);
  assert(data.schemaVersion === PROBE_PACK_SCHEMA_ID, `${sourcePath}: schemaVersion must be ${PROBE_PACK_SCHEMA_ID}.`);
  assert(isNonEmptyString(data.packId), `${sourcePath}: packId is required.`);
  assert(Array.isArray(data.prompts) && data.prompts.length > 0, `${sourcePath}: prompts must contain at least one item.`);

  for (const [index, prompt] of data.prompts.entries()) {
    assert(isNonEmptyString(prompt.id), `${sourcePath}: prompts[${index}].id is required.`);
    assert(isNonEmptyString(prompt.prompt), `${sourcePath}: prompts[${index}].prompt is required.`);
  }
}

async function sha256File(filePath) {
  const buffer = await fs.readFile(filePath);
  return crypto.createHash("sha256").update(buffer).digest("hex");
}

async function loadJson(filePath) {
  const content = await fs.readFile(filePath, "utf8");
  return JSON.parse(content);
}

function resolveWithinRoot(relativePath) {
  return path.resolve(ROOT_DIR, relativePath);
}

async function buildInputReceipts(manifest) {
  const receipts = [];

  for (const input of manifest.inputs) {
    const resolvedPath = resolveWithinRoot(input.path);
    const relativeToRoot = path.relative(ROOT_DIR, resolvedPath);
    const stat = await fs.stat(resolvedPath);
    assert(stat.isFile(), `Input path is not a file: ${input.path}`);

    const sha256 = await sha256File(resolvedPath);
    receipts.push({
      kind: input.kind,
      path: relativeToRoot.startsWith("..") ? resolvedPath : relativeToRoot,
      label: input.label,
      sha256,
    });
  }

  return receipts;
}

function parseMarkdownSections(text, knownPromptIds) {
  const lines = normalizeSurfaceText(text).split("\n");
  const sections = [];
  let current = null;

  for (const line of lines) {
    const headingMatch = line.match(/^#{2,6}\s+([^\s|]+)(?:\s*[|:-].*)?$/);
    if (headingMatch && knownPromptIds.has(headingMatch[1])) {
      if (current && current.buffer.join("\n").trim()) {
        sections.push({ promptId: current.promptId, response: current.buffer.join("\n").trim() });
      }
      current = { promptId: headingMatch[1], buffer: [] };
      continue;
    }

    if (current) {
      current.buffer.push(line);
    }
  }

  if (current && current.buffer.join("\n").trim()) {
    sections.push({ promptId: current.promptId, response: current.buffer.join("\n").trim() });
  }

  return sections;
}

async function loadComparableSource(sourcePath, kind, knownPromptIds) {
  const extension = path.extname(sourcePath).toLowerCase();

  if (kind === "response-set" || extension === ".json") {
    const json = await loadJson(sourcePath);
    if (json.schemaVersion === RESPONSE_SET_SCHEMA_ID) {
      validateResponseSet(json, sourcePath);
      const responses = json.responses.map((entry) => ({
        promptId: entry.promptId,
        prompt: entry.prompt,
        title: entry.title,
        response: normalizeSurfaceText(entry.response),
      }));
      const combinedText = responses
        .map((entry) => `## ${entry.promptId}\n${entry.response}`)
        .join("\n\n");
      return {
        schemaVersion: json.schemaVersion,
        label: json.label,
        sourceModel: json.sourceModel,
        responses,
        combinedText,
      };
    }
  }

  const text = await fs.readFile(sourcePath, "utf8");
  const parsedResponses = parseMarkdownSections(text, knownPromptIds);
  const combinedText = normalizeSurfaceText(text);

  return {
    schemaVersion: null,
    label: path.basename(sourcePath),
    sourceModel: null,
    responses: parsedResponses,
    combinedText,
  };
}

function mapResponsesByPromptId(responses) {
  const responseMap = new Map();
  for (const item of responses) {
    responseMap.set(item.promptId, item.response);
  }
  return responseMap;
}

function compareComparableSources(target, baseline, probePack, baselineMeta) {
  const targetMap = mapResponsesByPromptId(target.responses);
  const baselineMap = mapResponsesByPromptId(baseline.responses);
  const probeIds = probePack.prompts.map((prompt) => prompt.id);
  const overlappingPromptIds = probeIds.filter((promptId) => targetMap.has(promptId) && baselineMap.has(promptId));
  const promptComparisons = overlappingPromptIds.map((promptId) => ({
    promptId,
    ...compareTexts(targetMap.get(promptId), baselineMap.get(promptId)),
  }));

  const promptSimilarity = mean(promptComparisons.map((item) => item.score));
  const documentSimilarity = compareTexts(target.combinedText, baseline.combinedText);
  const denominator = Math.max(probeIds.length, target.responses.length, baseline.responses.length, 1);
  const promptCoverage = overlappingPromptIds.length / denominator;
  const score = overlappingPromptIds.length > 0
    ? clamp((promptSimilarity * 0.7) + (documentSimilarity.score * 0.2) + (promptCoverage * 0.1))
    : clamp((documentSimilarity.score * 0.9) + (promptCoverage * 0.1));

  return {
    family: baselineMeta.family,
    label: baselineMeta.label || baselineMeta.family,
    baselinePath: baselineMeta.path,
    seedModel: baselineMeta.seedModel,
    representativeModels: baselineMeta.representativeModels,
    score: round(score),
    promptSimilarity: round(promptSimilarity),
    documentSimilarity: documentSimilarity.score,
    promptCoverage: round(promptCoverage),
    promptOverlap: overlappingPromptIds.length,
    promptIds: overlappingPromptIds,
    metrics: {
      semanticDice: documentSimilarity.semanticDice,
      surfaceDice: documentSimilarity.surfaceDice,
      lexicalJaccard: documentSimilarity.lexicalJaccard,
      structureSimilarity: documentSimilarity.structureSimilarity,
    },
    promptComparisons,
  };
}

function decideOutcome(candidates, thresholds) {
  const sorted = [...candidates].sort((left, right) => right.score - left.score);
  const topCandidate = sorted[0] || null;
  const secondCandidate = sorted[1] || null;
  const margin = topCandidate && secondCandidate ? round(topCandidate.score - secondCandidate.score) : null;
  const shouldIdentify = Boolean(
    topCandidate
    && topCandidate.score >= thresholds.identifyScore
    && topCandidate.promptOverlap >= thresholds.minPromptOverlap
    && (margin === null || margin >= thresholds.minMargin)
  );

  return {
    status: shouldIdentify ? "identified" : "inconclusive",
    family: shouldIdentify ? topCandidate.family : null,
    topCandidate,
    secondCandidate,
    margin,
    candidates: sorted,
  };
}

const familyLabelMap = {
  claude: "Claude 家族",
  gpt: "GPT 家族",
  gemini: "Gemini 家族",
  qwen: "通义千问家族",
  deepseek: "DeepSeek 家族",
  kimi: "Kimi 家族",
  glm: "GLM 家族",
  doubao: "豆包家族",
  minimax: "MiniMax 家族",
};

function localizeFamilyLabel(family) {
  return familyLabelMap[family] || `${family} 家族`;
}

function localizeCandidateLabel(family) {
  return `${localizeFamilyLabel(family)} 基线`;
}

function buildRationale(decision, pack, probePack) {
  if (!decision.topCandidate) {
    return "当前没有可比较的基线候选，因此本次结果保持待人工判断。";
  }

  const candidate = decision.topCandidate;
  const familyLabel = localizeFamilyLabel(candidate.family);
  const marginText = decision.margin === null ? "无" : decision.margin.toFixed(3);
  const overlapText = `${candidate.promptOverlap}/${probePack.prompts.length}`;

  if (decision.status === "identified") {
    return `已将目标输出与基线包 ${pack.packId} 完成对比。${familyLabel} 当前排名第 1，得分 ${candidate.score.toFixed(3)}，分差 ${marginText}，重合题目 ${overlapText}，已达到离线识别阈值。`;
  }

  return `已将目标输出与基线包 ${pack.packId} 完成对比。${familyLabel} 当前排名第 1，得分 ${candidate.score.toFixed(3)}，重合题目 ${overlapText}，但分数、分差或重合题数尚未全部过阈值，因此结果保持待人工判断。`;
}

function buildLimitations(decision, manifest, probePack) {
  const limitations = [
    "这条流程仍然是离线、家族级判断，不能直接证明上游供应商的精确部署身份。",
    "基线分数来自 seed 样本比对，结论会受题集质量和覆盖面影响。",
    `当前探测题数为 ${probePack.prompts.length} 题；如果目标输出过少或不完整，置信度会下降。`,
  ];

  if (!manifest.probePackPath) {
    limitations.push("当前使用的是默认题集；如果改用自定义题集，请保持 promptId 对齐，否则结果可能回落到待人工判断。");
  }

  if (decision.status !== "identified") {
    limitations.push("由于本次没有全部过阈值，这份摘要更适合当作人工辅助证据，而不是最终定性结论。");
  }

  return limitations;
}

function makeSummary(manifest, receipts, comparison, pack, probePack, startedAt, completedAt, hasAnyVariants) {
  const evidenceRefs = [
    ...receipts.map((receipt) => receipt.path),
    pack.relativePath,
    ...comparison.candidates.map((candidate) => candidate.baselinePath),
  ];
  const uniqueEvidenceRefs = [...new Set(evidenceRefs)];

  return {
    schemaVersion: SUMMARY_SCHEMA_ID,
    runId: manifest.runId,
    startedAt,
    completedAt,
    status: comparison.status,
    scope: {
      classificationLevel: "family",
      internalOnly: true,
      networkAccess: false,
      providerIntegrations: false,
    },
    inputs: receipts,
    result: {
      family: comparison.family,
      rationale: buildRationale(comparison, pack, probePack),
      limitations: buildLimitations(comparison, manifest, probePack),
      evidenceRefs: uniqueEvidenceRefs,
      baselinePackId: pack.packId,
      scoringMethod: hasAnyVariants ? "offline_multi_variant_v2" : "offline_seed_similarity_v1",
      bestScore: comparison.topCandidate ? comparison.topCandidate.score : null,
      scoreMargin: comparison.margin,
      candidates: comparison.candidates.map((candidate) => {
        const entry = {
          family: candidate.family,
          label: localizeCandidateLabel(candidate.family),
          score: candidate.score,
          promptSimilarity: candidate.promptSimilarity,
          documentSimilarity: candidate.documentSimilarity,
          promptCoverage: candidate.promptCoverage,
          promptOverlap: candidate.promptOverlap,
          promptIds: candidate.promptIds,
          baselinePath: candidate.baselinePath,
          seedModel: candidate.seedModel,
          representativeModels: candidate.representativeModels,
          metrics: candidate.metrics,
        };
        if (candidate.nearestVariantId !== undefined) {
          entry.nearestVariantId = candidate.nearestVariantId;
          entry.nearestVariantLabel = candidate.nearestVariantLabel;
          entry.nearestVariantModel = candidate.nearestVariantModel;
          entry.nearestVariantRole = candidate.nearestVariantRole;
          entry.familyMeanScore = candidate.familyMeanScore;
          entry.variantCount = candidate.variantCount;
        }
        return entry;
      }),
    },
    operatorNotes: [
      "这份摘要由离线 model-probe runner 自动生成。",
      `题集版本：${probePack.packId}`,
      `基线包版本：${pack.packId}`,
    ],
  };
}

async function main() {
  const argPath = process.argv[2] || path.join(ROOT_DIR, "fixtures", "sample-manifest.json");
  const manifestPath = path.resolve(process.cwd(), argPath);
  const startedAt = new Date().toISOString();

  const rawManifest = await fs.readFile(manifestPath, "utf8");
  const manifest = JSON.parse(rawManifest);
  validateManifest(manifest);

  const baselinePackPath = path.resolve(ROOT_DIR, manifest.baselinePackPath || path.relative(ROOT_DIR, DEFAULT_BASELINE_PACK));
  const probePackPath = path.resolve(ROOT_DIR, manifest.probePackPath || path.relative(ROOT_DIR, DEFAULT_PROBE_PACK));
  const baselinePack = await loadJson(baselinePackPath);
  const probePack = await loadJson(probePackPath);
  validateBaselinePack(baselinePack, baselinePackPath);
  validateProbePack(probePack, probePackPath);

  const receipts = await buildInputReceipts(manifest);
  const knownPromptIds = new Set(probePack.prompts.map((prompt) => prompt.id));
  const targetSources = [];

  for (const input of manifest.inputs) {
    const resolvedPath = resolveWithinRoot(input.path);
    targetSources.push(await loadComparableSource(resolvedPath, input.kind, knownPromptIds));
  }

  const targetResponses = targetSources.flatMap((source) => source.responses);
  const targetCombinedText = targetSources
    .map((source) => source.combinedText)
    .filter(Boolean)
    .join("\n\n");
  const targetComparable = {
    responses: targetResponses,
    combinedText: targetCombinedText,
  };

  const pack = {
    packId: baselinePack.packId,
    relativePath: path.relative(ROOT_DIR, baselinePackPath),
    thresholds: {
      identifyScore: baselinePack.thresholds?.identifyScore ?? 0.58,
      minMargin: baselinePack.thresholds?.minMargin ?? 0.06,
      minPromptOverlap: baselinePack.thresholds?.minPromptOverlap ?? 2,
    },
  };

  const candidates = [];
  let hasAnyVariants = false;
  for (const family of baselinePack.families) {
    if (Array.isArray(family.variants) && family.variants.length > 0) {
      hasAnyVariants = true;
      const variantResults = [];
      for (const variant of family.variants) {
        const variantPath = resolveWithinRoot(variant.path);
        const variantComparable = await loadComparableSource(variantPath, "response-set", knownPromptIds);
        const variantCandidate = compareComparableSources(targetComparable, variantComparable, probePack, {
          family: family.family,
          label: variant.label || family.label,
          path: variant.path,
          seedModel: family.seedModel,
          representativeModels: family.representativeModels,
        });
        variantResults.push({ variant, candidate: variantCandidate });
      }
      variantResults.sort((a, b) => b.candidate.score - a.candidate.score);
      const nearest = variantResults[0];
      const scores = variantResults.map((v) => v.candidate.score);
      const weights = variantResults.map((v) => v.variant.weight ?? 1);
      const familyMeanScore = round(weightedMean(scores, weights));
      const aggregated = {
        ...nearest.candidate,
        baselinePath: family.path || nearest.variant.path,
        nearestVariantId: nearest.variant.variantId,
        nearestVariantLabel: nearest.variant.label,
        nearestVariantModel: nearest.variant.model,
        nearestVariantRole: nearest.variant.role,
        familyMeanScore,
        variantCount: variantResults.length,
      };
      candidates.push(aggregated);
    } else {
      const baselinePath = resolveWithinRoot(family.path);
      const baselineComparable = await loadComparableSource(baselinePath, "response-set", knownPromptIds);
      candidates.push(compareComparableSources(targetComparable, baselineComparable, probePack, family));
    }
  }

  const comparison = decideOutcome(candidates, pack.thresholds);
  const completedAt = new Date().toISOString();
  const summary = makeSummary(manifest, receipts, comparison, pack, probePack, startedAt, completedAt, hasAnyVariants);

  const outputName = `${manifest.runId}.summary.json`;
  const outputPath = path.join(ROOT_DIR, "runs", outputName);
  await fs.writeFile(outputPath, `${JSON.stringify(summary, null, 2)}\n`, "utf8");

  process.stdout.write(`${outputPath}\n`);
}

main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
