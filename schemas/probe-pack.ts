/**
 * TypeScript types for Model Probe Probe Pack v1.
 * Mirrors schemas/probe-pack.schema.json.
 */

export interface ProbeDefinition {
  id: string;
  title?: string;
  prompt: string;
  expectation?: string;
}

export interface ProbePack {
  schemaVersion: "model-probe.probe-pack.v1";
  packId: string;
  description?: string;
  prompts: [ProbeDefinition, ...ProbeDefinition[]];
  notes?: string[];
}
