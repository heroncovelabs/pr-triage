import { describe, expect, it } from "vitest";
import { validateWaveAssembly } from "../src/disjoint_wave_assembly_validator.js";

describe("validateWaveAssembly", () => {
  it("accepts disjoint waves", () => {
    const result = validateWaveAssembly([
      { wave: "wave-1", files: ["src/a.ts", "src/b.ts"] },
      { wave: "wave-2", files: ["src/c.ts"] },
    ]);
    expect(result).toEqual({
      ok: true,
      overlaps: [],
      waves: { "wave-1": ["src/a.ts", "src/b.ts"], "wave-2": ["src/c.ts"] },
    });
  });

  it("reports sorted paths shared by two or more waves", () => {
    const result = validateWaveAssembly([
      { wave: "wave-1", files: ["src/z.ts", "src/shared.ts", "src/a.ts"] },
      { wave: "wave-2", files: ["src/shared.ts", "src/z.ts"] },
      { wave: "wave-3", files: ["src/shared.ts", "src/only3.ts"] },
    ]);
    expect(result.ok).toBe(false);
    expect(result.overlaps).toEqual(["src/shared.ts", "src/z.ts"]);
  });

  it("sorts and deduplicates files within a wave without reporting overlaps", () => {
    const result = validateWaveAssembly([
      { wave: "wave-1", files: ["src/b.ts", "src/a.ts", "src/b.ts", "src/a.ts"] },
    ]);
    expect(result).toEqual({ ok: true, overlaps: [], waves: { "wave-1": ["src/a.ts", "src/b.ts"] } });
  });

  it("merges repeated wave entries before checking overlaps", () => {
    const result = validateWaveAssembly([
      { wave: "wave-1", files: ["src/a.ts"] },
      { wave: "wave-1", files: ["src/a.ts", "src/b.ts"] },
    ]);
    expect(result).toEqual({ ok: true, overlaps: [], waves: { "wave-1": ["src/a.ts", "src/b.ts"] } });
  });

  it("orders waves by name regardless of input order", () => {
    const changes = [
      { wave: "wave-c", files: ["c.ts"] },
      { wave: "wave-a", files: ["a.ts", "shared.ts"] },
      { wave: "wave-b", files: ["shared.ts", "b.ts"] },
    ];
    const forward = validateWaveAssembly(changes);
    const reversed = validateWaveAssembly([...changes].reverse());
    expect(Object.keys(forward.waves)).toEqual(["wave-a", "wave-b", "wave-c"]);
    expect(reversed).toEqual(forward);
    expect(JSON.stringify(reversed)).toBe(JSON.stringify(forward));
  });

  it("returns an ok empty result for no changes", () => {
    expect(validateWaveAssembly([])).toEqual({ ok: true, overlaps: [], waves: {} });
  });
});
