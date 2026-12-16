export type FailureEcosystem = "pytest" | "vitest" | "jest" | "tsc" | "eslint" | "unknown";

export interface FailureFinding {
  ecosystem: FailureEcosystem;
  file: string | null;
  line: number | null;
  testName: string | null;
  summary: string;
}

export interface TriageReport {
  schemaVersion: "0.1";
  ecosystem: FailureEcosystem;
  findings: FailureFinding[];
  suggestedVerifyCommand: string | null;
}
