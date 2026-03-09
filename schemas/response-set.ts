/**
 * TypeScript types for Model Probe Response Set v1.
 * Mirrors schemas/response-set.schema.json.
 */

export interface ProbeResponse {
  promptId: string;
  title?: string;
  prompt?: string;
  response: string;
}

export interface ResponseSet {
  schemaVersion: "model-probe.response-set.v1";
  label?: string;
  sourceModel?: string;
  sourceFamilyHint?: string;
  generatedAt?: string;
  promptPackId?: string;
  responses: [ProbeResponse, ...ProbeResponse[]];
  notes?: string[];
}
