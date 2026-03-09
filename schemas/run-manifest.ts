/**
 * TypeScript types for Model Probe Run Manifest v1.
 * Mirrors schemas/run-manifest.schema.json.
 */

export type InputKind = "transcript" | "response-set" | "artifact-bundle";

export interface InputRef {
  kind: InputKind;
  path: string;
  label?: string;
  description?: string;
  /** hex-encoded SHA-256 */
  sha256?: string;
}

export interface RunManifestConstraints {
  classificationLevel: "family";
  internalOnly: true;
  networkAccess: false;
  providerIntegrations: false;
  maxSamples?: number;
}

export interface RunManifest {
  schemaVersion: "model-probe.run-manifest.v1";
  runId: string;
  createdAt: string;
  objective: "family_identification";
  requestedBy?: string;
  inputs: [InputRef, ...InputRef[]];
  baselinePackPath?: string;
  probePackPath?: string;
  constraints: RunManifestConstraints;
  notes?: string[];
}
