import { describe, expect, it } from "vitest";
import {
  ACTION_REPOSITORY,
  DEFAULT_ACTION_MANIFEST,
  renderActionYaml,
  renderWorkflowQuickstart,
  validateActionManifest,
  validateWorkflowQuickstartOptions,
  type ActionManifest,
  type WorkflowQuickstartOptions,
} from "../src/github_action_manifest.js";

function withManifest(overrides: Partial<ActionManifest>): ActionManifest {
  return { ...DEFAULT_ACTION_MANIFEST, ...overrides };
}

describe("validateActionManifest", () => {
  it("accepts the default manifest", () => {
    expect(validateActionManifest(DEFAULT_ACTION_MANIFEST)).toEqual([]);
  });

  it("declares the inputs the action entrypoint reads", () => {
    expect(DEFAULT_ACTION_MANIFEST.inputs.map((input) => input.id)).toEqual([
      "log-path",
      "changed-files-path",
      "fail-on",
    ]);
  });

  it.each([
    ["name", ""],
    ["name", "   "],
    ["description", ""],
    ["author", "\t"],
  ] as const)("rejects an empty %s", (field, value) => {
    expect(validateActionManifest(withManifest({ [field]: value }))).toEqual([`${field} must not be empty`]);
  });

  it("rejects multi-line text fields", () => {
    expect(validateActionManifest(withManifest({ name: "PR\nTriage", description: "a\r\nb" }))).toEqual([
      "name must be a single line",
      "description must be a single line",
    ]);
  });

  it.each(["Filter", "filter icon", "", "-filter", "check-"])("rejects branding icon %j", (icon) => {
    const errors = validateActionManifest(withManifest({ branding: { icon, color: "orange" } }));
    expect(errors).toEqual([`branding.icon must be a Feather icon name, received ${JSON.stringify(icon)}`]);
  });

  it.each(["white", "black", "yellow", "blue", "green", "orange", "red", "purple", "gray-dark"])(
    "accepts branding color %s",
    (color) => {
      expect(validateActionManifest(withManifest({ branding: { icon: "check-circle", color } }))).toEqual([]);
    },
  );

  it.each(["grey", "Orange", "#ff0000", ""])("rejects branding color %j", (color) => {
    const [error] = validateActionManifest(withManifest({ branding: { icon: "filter", color } }));
    expect(error).toMatch(/^branding\.color must be one of white, black, .*gray-dark, received /);
  });

  it.each(["1-log", "log path", "log.path", "", "-x"])("rejects input id %j", (id) => {
    const errors = validateActionManifest(
      withManifest({ inputs: [{ id, description: "d", required: false }] }),
    );
    expect(errors).toEqual([`inputs[0].id is not a valid input id: ${JSON.stringify(id)}`]);
  });

  it("accepts input ids starting with an underscore", () => {
    const manifest = withManifest({ inputs: [{ id: "_internal-flag_2", description: "d", required: false }] });
    expect(validateActionManifest(manifest)).toEqual([]);
  });

  it("rejects input ids that collide once uppercased", () => {
    const manifest = withManifest({
      inputs: [
        { id: "log-path", description: "a", required: true },
        { id: "LOG-PATH", description: "b", required: false },
      ],
    });
    expect(validateActionManifest(manifest)).toEqual(['inputs[1].id duplicates an earlier input: "LOG-PATH"']);
  });

  it("rejects empty input descriptions and multi-line defaults", () => {
    const manifest = withManifest({
      inputs: [{ id: "fail-on", description: " ", required: false, default: "any\nerror" }],
    });
    expect(validateActionManifest(manifest)).toEqual([
      "inputs[0].description must not be empty",
      "inputs[0].default must be a single line",
    ]);
  });

  it.each(["node16", "node12", "composite", "docker", ""])("rejects runs.using %j", (using) => {
    const errors = validateActionManifest(withManifest({ runs: { using, main: "dist/index.js" } }));
    expect(errors).toEqual([`runs.using must be one of node20, node24, received ${JSON.stringify(using)}`]);
  });

  it.each(["/dist/index.js", "../index.js", "dist/../../x.js", "dist/my index.js", ""])(
    "rejects runs.main %j",
    (main) => {
      const errors = validateActionManifest(withManifest({ runs: { using: "node24", main } }));
      expect(errors).toEqual([`runs.main must be a relative path, received ${JSON.stringify(main)}`]);
    },
  );

  it("reports every problem at once in field order", () => {
    const manifest: ActionManifest = {
      name: "",
      description: "",
      author: "",
      branding: { icon: "X", color: "pink" },
      inputs: [{ id: "1", description: "", required: false }],
      runs: { using: "node12", main: "/abs.js" },
    };
    expect(validateActionManifest(manifest).map((error) => error.split(" ")[0])).toEqual([
      "name",
      "description",
      "author",
      "branding.icon",
      "branding.color",
      "inputs[0].id",
      "inputs[0].description",
      "runs.using",
      "runs.main",
    ]);
  });
});

describe("renderActionYaml", () => {
  it("renders the exact default action.yml", () => {
    expect(renderActionYaml()).toBe(
      [
        'name: "PR Triage"',
        'description: "Deterministically triage CI failure logs into annotated, categorized findings for pull requests."',
        'author: "heroncovelabs"',
        "branding:",
        '  icon: "filter"',
        '  color: "orange"',
        "inputs:",
        "  log-path:",
        '    description: "Path to the CI failure log to triage."',
        "    required: true",
        "  changed-files-path:",
        '    description: "Optional path to a newline-separated list of files changed by the pull request."',
        "    required: false",
        '    default: ""',
        "  fail-on:",
        '    description: "Which failures fail the step: any, error, or never."',
        "    required: false",
        '    default: "any"',
        "runs:",
        '  using: "node20"',
        '  main: "dist/index.js"',
        "",
      ].join("\n"),
    );
  });

  it("is deterministic across calls", () => {
    expect(renderActionYaml(DEFAULT_ACTION_MANIFEST)).toBe(renderActionYaml(DEFAULT_ACTION_MANIFEST));
  });

  it("quotes values that YAML would otherwise reinterpret", () => {
    const yaml = renderActionYaml(
      withManifest({
        name: "yes",
        description: 'Uses "quotes": and # hashes',
        inputs: [{ id: "retries", description: "null", required: false, default: "3" }],
      }),
    );
    expect(yaml).toContain('name: "yes"\n');
    expect(yaml).toContain('description: "Uses \\"quotes\\": and # hashes"\n');
    expect(yaml).toContain('    description: "null"\n');
    expect(yaml).toContain('    default: "3"\n');
  });

  it("omits the inputs block when there are no inputs", () => {
    const yaml = renderActionYaml(withManifest({ inputs: [] }));
    expect(yaml).not.toContain("inputs:");
    expect(yaml).toContain('  color: "orange"\nruns:\n');
  });

  it("omits default when an input has none", () => {
    const yaml = renderActionYaml(DEFAULT_ACTION_MANIFEST);
    expect(yaml).toContain("  log-path:\n    description: \"Path to the CI failure log to triage.\"\n    required: true\n  changed-files-path:");
  });

  it("throws with every validation error for an invalid manifest", () => {
    const manifest = withManifest({ name: "", branding: { icon: "filter", color: "pink" } });
    expect(() => renderActionYaml(manifest)).toThrow(
      "Invalid action manifest:\n- name must not be empty\n- branding.color must be one of",
    );
  });
});

describe("validateWorkflowQuickstartOptions", () => {
  it("accepts the defaults and fully specified options", () => {
    expect(validateWorkflowQuickstartOptions()).toEqual([]);
    expect(
      validateWorkflowQuickstartOptions({
        ref: "release/v1.2.3",
        testCommand: "pnpm vitest run",
        logPath: "logs/ci.log",
        changedFilesPath: "changed.txt",
        failOn: "error",
      }),
    ).toEqual([]);
  });

  it.each<[WorkflowQuickstartOptions, string]>([
    [{ ref: "" }, 'ref is not a valid git ref: ""'],
    [{ ref: "v1; rm -rf /" }, 'ref is not a valid git ref: "v1; rm -rf /"'],
    [{ testCommand: " " }, "testCommand must not be empty"],
    [{ testCommand: "npm ci\nnpm test" }, "testCommand must be a single line"],
    [{ logPath: "my log.txt" }, 'logPath is not a safe path: "my log.txt"'],
    [{ logPath: "$HOME/ci.log" }, 'logPath is not a safe path: "$HOME/ci.log"'],
    [{ changedFilesPath: "a b" }, 'changedFilesPath is not a safe path: "a b"'],
    [{ failOn: "sometimes" as never }, 'failOn must be one of any, error, never, received "sometimes"'],
  ])("rejects %j", (options, error) => {
    expect(validateWorkflowQuickstartOptions(options)).toEqual([error]);
  });
});

describe("renderWorkflowQuickstart", () => {
  it("renders the exact default workflow", () => {
    expect(renderWorkflowQuickstart()).toBe(
      [
        "name: PR Triage",
        "on:",
        "  pull_request:",
        "permissions:",
        "  contents: read",
        "jobs:",
        "  triage:",
        "    runs-on: ubuntu-latest",
        "    steps:",
        "      - uses: actions/checkout@v4",
        "      - name: Run tests",
        "        id: tests",
        "        continue-on-error: true",
        "        run: |",
        "          npm test 2>&1 | tee ci.log",
        "      - name: Triage failures",
        "        if: steps.tests.outcome == 'failure'",
        "        uses: heroncovelabs/pr-triage@v1",
        "        with:",
        '          log-path: "ci.log"',
        '          fail-on: "any"',
        "",
      ].join("\n"),
    );
  });

  it("applies custom options", () => {
    const workflow = renderWorkflowQuickstart({
      ref: "0123abcd",
      testCommand: "pnpm vitest run",
      logPath: "out/test.log",
      changedFilesPath: "out/changed.txt",
      failOn: "error",
    });
    expect(workflow).toContain("          pnpm vitest run 2>&1 | tee out/test.log\n");
    expect(workflow).toContain(`        uses: ${ACTION_REPOSITORY}@0123abcd\n`);
    expect(workflow.endsWith(
      [
        "        with:",
        '          log-path: "out/test.log"',
        '          changed-files-path: "out/changed.txt"',
        '          fail-on: "error"',
        "",
      ].join("\n"),
    )).toBe(true);
  });

  it("treats a null changedFilesPath like an omitted one", () => {
    expect(renderWorkflowQuickstart({ changedFilesPath: null })).toBe(renderWorkflowQuickstart());
  });

  it("only passes inputs the default manifest declares", () => {
    const declared = new Set(DEFAULT_ACTION_MANIFEST.inputs.map((input) => input.id));
    const workflow = renderWorkflowQuickstart({ changedFilesPath: "changed.txt" });
    const passed = [...workflow.matchAll(/^ {10}([a-z-]+): /gm)].map((match) => match[1]);
    expect(passed).toEqual(["log-path", "changed-files-path", "fail-on"]);
    for (const id of passed) expect(declared.has(id)).toBe(true);
  });

  it("throws for invalid options", () => {
    expect(() => renderWorkflowQuickstart({ ref: "bad ref" })).toThrow(
      'Invalid workflow quickstart options:\n- ref is not a valid git ref: "bad ref"',
    );
  });
});
