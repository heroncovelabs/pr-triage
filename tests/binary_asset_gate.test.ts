import { describe, expect, it } from "vitest";
import { evaluateBinaryAssetGate, type AssetFinding, type BinaryAssetPolicy } from "../src/binary_asset_gate.js";

const KB = 1024;

const policy: BinaryAssetPolicy = {
  binaryExtensions: [".png", "jpg", ".zip", ".tar.gz", ".gz"],
  blockedExtensions: [".exe", ".jar"],
  maxFileBytes: 100 * KB,
  extensionMaxBytes: { ".zip": 10 * KB },
};

function codes(findings: readonly AssetFinding[]): string[] {
  return findings.map((finding) => `${finding.code}:${finding.path ?? "*"}`);
}

describe("evaluateBinaryAssetGate", () => {
  it("passes when there are no changed files", () => {
    const result = evaluateBinaryAssetGate([], policy);
    expect(result).toEqual({
      decision: "pass",
      findings: [],
      assets: [],
      totalBytes: 0,
      summary: "Binary asset gate passed: 0 assets, 0 bytes.",
    });
  });

  it("passes binary assets within budget and ignores non-binary files", () => {
    const result = evaluateBinaryAssetGate(
      [
        { path: "src/index.ts", sizeBytes: 10 * 1024 * KB },
        { path: "assets/logo.png", sizeBytes: 50 * KB, status: "added" },
        { path: "assets/photo.JPG", sizeBytes: 100 * KB },
      ],
      policy,
    );
    expect(result.decision).toBe("pass");
    expect(result.findings).toEqual([]);
    expect(result.assets).toEqual(["assets/logo.png", "assets/photo.JPG"]);
    expect(result.totalBytes).toBe(150 * KB);
    expect(result.summary).toBe(`Binary asset gate passed: 2 assets, ${150 * KB} bytes.`);
  });

  it("blocks a file over the default size limit", () => {
    const result = evaluateBinaryAssetGate([{ path: "assets/hero.png", sizeBytes: 100 * KB + 1 }], policy);
    expect(result.decision).toBe("block");
    expect(result.findings).toEqual([
      {
        code: "file-too-large",
        severity: "blocking",
        path: "assets/hero.png",
        extension: ".png",
        sizeBytes: 100 * KB + 1,
        limitBytes: 100 * KB,
        message: `assets/hero.png is ${100 * KB + 1} bytes, over the ${100 * KB}-byte limit for .png assets.`,
      },
    ]);
    expect(result.summary).toBe("Binary asset gate blocked: 1 finding in 1 asset.");
  });

  it("applies per-extension size overrides", () => {
    const result = evaluateBinaryAssetGate(
      [
        { path: "dist/bundle.zip", sizeBytes: 10 * KB + 1 },
        { path: "dist/small.zip", sizeBytes: 10 * KB },
      ],
      policy,
    );
    expect(codes(result.findings)).toEqual(["file-too-large:dist/bundle.zip"]);
    expect(result.findings[0].limitBytes).toBe(10 * KB);
  });

  it("blocks forbidden extensions regardless of size", () => {
    const result = evaluateBinaryAssetGate(
      [
        { path: "tools/setup.EXE", sizeBytes: 1 },
        { path: "lib/app.jar", sizeBytes: 0 },
      ],
      policy,
    );
    expect(result.decision).toBe("block");
    expect(codes(result.findings)).toEqual(["blocked-extension:lib/app.jar", "blocked-extension:tools/setup.EXE"]);
    expect(result.findings.map((finding) => finding.extension)).toEqual([".jar", ".exe"]);
    expect(result.findings[0].limitBytes).toBeNull();
  });

  it("reports both a blocked extension and an oversize file when an extension is in both lists", () => {
    const result = evaluateBinaryAssetGate([{ path: "a.png", sizeBytes: 200 * KB }], {
      ...policy,
      blockedExtensions: [".png"],
    });
    expect(codes(result.findings)).toEqual(["blocked-extension:a.png", "file-too-large:a.png"]);
  });

  it("enforces the total size budget with an aggregate finding sorted last", () => {
    const result = evaluateBinaryAssetGate(
      [
        { path: "b.png", sizeBytes: 60 * KB },
        { path: "a.png", sizeBytes: 60 * KB },
        { path: "c.zip", sizeBytes: 20 * KB },
      ],
      { ...policy, maxTotalBytes: 100 * KB },
    );
    expect(codes(result.findings)).toEqual(["file-too-large:c.zip", "total-too-large:*"]);
    expect(result.findings[1]).toMatchObject({
      sizeBytes: 140 * KB,
      limitBytes: 100 * KB,
      extension: null,
      message: `Changed binary assets total ${140 * KB} bytes, over the ${100 * KB}-byte budget.`,
    });
  });

  it("allows a total exactly at the budget", () => {
    const result = evaluateBinaryAssetGate([{ path: "a.png", sizeBytes: 5 }], { ...policy, maxTotalBytes: 5 });
    expect(result.decision).toBe("pass");
  });

  it("ignores removed files", () => {
    const result = evaluateBinaryAssetGate(
      [
        { path: "old/huge.png", sizeBytes: 999 * KB, status: "removed" },
        { path: "old/tool.exe", sizeBytes: 1, status: "removed" },
      ],
      { ...policy, maxTotalBytes: 0 },
    );
    expect(result.decision).toBe("pass");
    expect(result.assets).toEqual([]);
  });

  it("gates renamed files like any other change", () => {
    const result = evaluateBinaryAssetGate([{ path: "new/huge.png", sizeBytes: 999 * KB, status: "renamed" }], policy);
    expect(codes(result.findings)).toEqual(["file-too-large:new/huge.png"]);
  });

  it("exempts allowed exact paths and directory prefixes", () => {
    const result = evaluateBinaryAssetGate(
      [
        { path: "vendor/fixtures/big.png", sizeBytes: 999 * KB },
        { path: "docs/diagram.png", sizeBytes: 999 * KB },
        { path: "docs/other.png", sizeBytes: 999 * KB },
        { path: "vendor-extra/big.png", sizeBytes: 999 * KB },
      ],
      { ...policy, allowedPaths: ["./vendor/", "docs/diagram.png"] },
    );
    expect(codes(result.findings)).toEqual(["file-too-large:docs/other.png", "file-too-large:vendor-extra/big.png"]);
    expect(result.assets).toEqual(["docs/other.png", "vendor-extra/big.png"]);
  });

  it("matches the longest compound extension", () => {
    const result = evaluateBinaryAssetGate([{ path: "dist/pkg.tar.gz", sizeBytes: 200 * KB }], policy);
    expect(result.findings[0].extension).toBe(".tar.gz");
  });

  it("does not treat a bare extension-named file or a substring as a match", () => {
    const result = evaluateBinaryAssetGate(
      [
        { path: "dir/.png", sizeBytes: 999 * KB },
        { path: "dir/notpng", sizeBytes: 999 * KB },
        { path: "dir/file.png.txt", sizeBytes: 999 * KB },
      ],
      policy,
    );
    expect(result.decision).toBe("pass");
    expect(result.assets).toEqual([]);
  });

  it("normalizes path separators and leading ./ and lets later duplicates win", () => {
    const result = evaluateBinaryAssetGate(
      [
        { path: ".\\assets\\logo.png", sizeBytes: 999 * KB },
        { path: "./assets/logo.png", sizeBytes: 1 * KB },
      ],
      policy,
    );
    expect(result.decision).toBe("pass");
    expect(result.assets).toEqual(["assets/logo.png"]);
    expect(result.totalBytes).toBe(1 * KB);
  });

  it("blocks assets with invalid sizes and excludes them from the total", () => {
    const result = evaluateBinaryAssetGate(
      [
        { path: "a.png", sizeBytes: -1 },
        { path: "b.png", sizeBytes: Number.NaN },
        { path: "c.png", sizeBytes: 3 },
      ],
      policy,
    );
    expect(codes(result.findings)).toEqual(["invalid-size:a.png", "invalid-size:b.png"]);
    expect(result.findings[1].message).toBe("b.png reports an invalid size (NaN); the asset cannot be verified.");
    expect(result.totalBytes).toBe(3);
  });

  it("rejects invalid policy limits", () => {
    expect(() => evaluateBinaryAssetGate([], { ...policy, maxFileBytes: -1 })).toThrow(RangeError);
    expect(() => evaluateBinaryAssetGate([], { ...policy, maxTotalBytes: Number.POSITIVE_INFINITY })).toThrow(/maxTotalBytes/);
    expect(() => evaluateBinaryAssetGate([], { ...policy, extensionMaxBytes: { png: Number.NaN } })).toThrow(/extensionMaxBytes\[png\]/);
  });

  it("is deterministic regardless of input order and does not mutate inputs", () => {
    const files = [
      { path: "z.exe", sizeBytes: 1 },
      { path: "m.png", sizeBytes: 200 * KB },
      { path: "a.zip", sizeBytes: 20 * KB },
    ];
    const snapshot = JSON.parse(JSON.stringify(files));
    const forward = evaluateBinaryAssetGate(files, { ...policy, maxTotalBytes: 1 });
    const reversed = evaluateBinaryAssetGate([...files].reverse(), { ...policy, maxTotalBytes: 1 });
    expect(reversed).toEqual(forward);
    expect(files).toEqual(snapshot);
    expect(codes(forward.findings)).toEqual([
      "file-too-large:a.zip",
      "file-too-large:m.png",
      "blocked-extension:z.exe",
      "total-too-large:*",
    ]);
  });
});
