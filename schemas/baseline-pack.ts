/**
 * TypeScript types for Model Probe Baseline Pack v1.
 * Mirrors schemas/baseline-pack.schema.json.
 */

export interface BaselineVariantEntry {
  variantId: string;
  label?: string;
  path: string;
  model?: string;
  role?: string;
  weight?: number;
  description?: string;
}

export interface BaselineFamilyEntry {
  family: string;
  label?: string;
  path?: string;
  seedModel?: string;
  representativeModels?: string[];
  variants?: [BaselineVariantEntry, ...BaselineVariantEntry[]];
  description?: string;
}

export interface BaselineThresholds {
  identifyScore: number;
  minMargin: number;
  minPromptOverlap: number;
}

export interface BaselinePack {
  schemaVersion: "model-probe.baseline-pack.v1";
  packId: string;
  createdAt?: string;
  description?: string;
  thresholds?: BaselineThresholds;
  families: [BaselineFamilyEntry, ...BaselineFamilyEntry[]];
  notes?: string[];
}
