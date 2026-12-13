import { describe, expect, it } from "vitest";
import { formatActiveRunLabel, normalizeRunLabel } from "../lib/labels.js";

describe("normalizeRunLabel", () => {
  it("strips legacy Script: prefix and outer whitespace", () => {
    expect(normalizeRunLabel("Script: Demo Suite · Daily Check-in")).toBe(
      "Demo Suite · Daily Check-in",
    );
    expect(normalizeRunLabel("  Script:   Quick Sync  ")).toBe("Quick Sync");
    expect(normalizeRunLabel("Morning Routine")).toBe("Morning Routine");
  });

  it("returns empty string for nullish or blank input", () => {
    expect(normalizeRunLabel(null)).toBe("");
    expect(normalizeRunLabel(undefined)).toBe("");
    expect(normalizeRunLabel("   ")).toBe("");
  });
});

describe("formatActiveRunLabel", () => {
  it("deduplicates single-script runs whose run label matches step label", () => {
    expect(
      formatActiveRunLabel({
        label: "Demo Suite · Daily Check-in",
        currentStepIndex: 0,
        steps: [{ label: "Demo Suite · Daily Check-in", status: "running" }],
      }),
    ).toBe("Demo Suite · Daily Check-in");
  });

  it("strips legacy Script: prefix from single-script runs", () => {
    expect(
      formatActiveRunLabel({
        label: "Script: Demo Suite · Daily Check-in",
        currentStepIndex: 0,
        steps: [{ label: "Demo Suite · Daily Check-in", status: "running" }],
      }),
    ).toBe("Demo Suite · Daily Check-in");
  });

  it("avoids repeating schedule name when step label already starts with it", () => {
    expect(
      formatActiveRunLabel({
        label: "Demo App",
        currentStepIndex: 0,
        steps: [{ label: "Demo App · Task Suite · Check-in", status: "running" }],
      }),
    ).toBe("Demo App · Task Suite · Check-in");

    expect(
      formatActiveRunLabel({
        label: "Demo App",
        currentStepIndex: 0,
        steps: [{ label: "Demo App·Check-in", status: "running" }],
      }),
    ).toBe("Demo App·Check-in");
  });

  it("combines schedule label and active step label when distinct", () => {
    expect(
      formatActiveRunLabel({
        label: "Morning Routine",
        currentStepIndex: 0,
        steps: [
          { label: "Warm Up", status: "success" },
          { label: "Sync Feed", status: "running" },
        ],
      }),
    ).toBe("Morning Routine · Sync Feed");
  });

  it("falls back to currentStepIndex when no step has running status", () => {
    expect(
      formatActiveRunLabel({
        label: "Nightly Batch",
        currentStepIndex: 1,
        steps: [
          { label: "Step A", status: "success" },
          { label: "Step B", status: "queued" },
        ],
      }),
    ).toBe("Nightly Batch · Step B");
  });

  it("falls back to normalized lease owner label when activeRun is absent", () => {
    expect(formatActiveRunLabel(null, "Script: Manual Check")).toBe("Manual Check");
    expect(formatActiveRunLabel(undefined, "Morning Routine")).toBe("Morning Routine");
    expect(formatActiveRunLabel(null, null)).toBeNull();
  });
});
