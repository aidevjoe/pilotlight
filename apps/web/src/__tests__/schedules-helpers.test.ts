import { describe, expect, it } from "vitest";
import {
  addMinutesHHMM,
  parseMinutesHHMM,
  suggestNextTime,
  suggestNextWindow,
} from "../pages/schedules/helpers.js";

describe("schedules/helpers time arithmetic and suggestion", () => {
  it("parses valid HH:MM strings with trimming and rejects invalid inputs", () => {
    expect(parseMinutesHHMM("00:00")).toBe(0);
    expect(parseMinutesHHMM(" 09:30 ")).toBe(570);
    expect(parseMinutesHHMM("23:59")).toBe(1439);
    expect(parseMinutesHHMM("24:00")).toBeNull();
    expect(parseMinutesHHMM("9:30")).toBeNull();
    expect(parseMinutesHHMM("12:60")).toBeNull();
  });

  it("adds positive and negative minutes with 24h wraparound", () => {
    expect(addMinutesHHMM("09:00", 30)).toBe("09:30");
    expect(addMinutesHHMM("23:45", 30)).toBe("00:15");
    expect(addMinutesHHMM("00:15", -30)).toBe("23:45");
    expect(addMinutesHHMM("invalid", 30)).toBe("09:30");
  });

  it("suggests sensible next times following step cadence and avoids collisions", () => {
    expect(suggestNextTime([])).toBe("09:00");
    expect(suggestNextTime(["09:00"])).toBe("21:00");
    expect(suggestNextTime([" 09:00 "])).toBe("21:00");
    expect(suggestNextTime(["08:00", "10:00"])).toBe("12:00");

    // Collides on diff (60m -> 10:00), 240m (13:00), 60m (10:00), 30m (09:30) -> scans forward to 10:30
    expect(suggestNextTime(["08:00", "09:30", "10:00", "13:00", "09:00"])).toBe("10:30");
  });

  it("suggests next time window preserving previous window duration", () => {
    expect(suggestNextWindow([])).toEqual({ start: "09:00", end: "09:30" });
    expect(suggestNextWindow([{ start: "09:00", end: "09:45" }])).toEqual({
      start: "21:00",
      end: "21:45",
    });
    expect(
      suggestNextWindow([
        { start: "08:00", end: "09:00" },
        { start: "10:00", end: "11:00" },
      ]),
    ).toEqual({
      start: "12:00",
      end: "13:00",
    });
  });
});
