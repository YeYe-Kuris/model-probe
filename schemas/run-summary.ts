/**
 * TypeScript types for Model Probe Run Summary v1.
 * Mirrors schemas/run-summary.schema.json.
 */

import type { InputKind } from "./run-manifest";

export type RunStatus = "identified" | "inconclusive" | "failed";

export interface InputReceipt {
  kind: InputKind;
  path: string;
  label?: string;
  /** hex-encoded SHA-256 */
  sha256?: string;
}

export interface RunScope {
  classificationLevel: "family";
  internalOnly: true;
  networkAccess: false;
  providerIntegrations: false;
}

export interface RunCandidate {
  family: string;
  label?: string;
  score: number;
  promptSimilarity: number;
  documentSimilarity: number;
  promptCoverage: number;
  promptOverlap: number;
  promptIds?: string[];
  baselinePath: string;
  seedModel?: string;
  representativeModels?: string[];
  nearestVariantId?: string;
  nearestVariantLabel?: string;
  nearestVariantModel?: string;
  nearestVariantRole?: string;
  familyMeanScore?: number;
  variantCount?: number;
  metrics?: {
    semanticDice: number;
    surfaceDice: number;
    lexicalJaccard: number;
    structureSimilarity: number;
  };
}

export interface RunResult {
  family: string | null;
  rationale: string;
  limitations: [string, ...string[]];
  evidenceRefs?: string[];
  baselinePackId?: string;
  scoringMethod?: string;
  bestScore?: number | null;
  scoreMargin?: number | null;
  candidates?: RunCandidate[];
}

export interface RunSummary {
  schemaVersion: "model-probe.run-summary.v1";
  runId: string;
  startedAt: string;
  completedAt: string;
  status: RunStatus;
  scope: RunScope;
  inputs: [InputReceipt, ...InputReceipt[]];
  result: RunResult;
  operatorNotes?: string[];
}
