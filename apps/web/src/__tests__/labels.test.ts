import { describe, expect, it } from "vitest";
import { formatActiveRunLabel } from "../lib/labels.js";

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

  it("falls back to trimmed lease owner label when activeRun is absent", () => {
    expect(formatActiveRunLabel(null, "  Manual Check  ")).toBe("Manual Check");
    expect(formatActiveRunLabel(undefined, "Morning Routine")).toBe("Morning Routine");
    expect(formatActiveRunLabel(null, null)).toBeNull();
  });
});
