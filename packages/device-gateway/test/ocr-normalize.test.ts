import { describe, expect, it } from "vitest";
import { normalizeOcrResponse, normalizePlainText, normalizeScore } from "../src/ocr/normalize.js";

describe("@pilot/device-gateway OCR normalization", () => {
  it("parses PaddleOCR Hub Serving results with text_region", () => {
    const result = normalizeOcrResponse({
      msg: "",
      status: "000",
      results: [
        [
          {
            text: "Submit Now",
            confidence: 0.93,
            text_region: [
              [10, 20],
              [60, 20],
              [60, 50],
              [10, 50],
            ],
          },
        ],
      ],
    });
    expect(result.structure).toBe("entry-list");
    expect(result.nodes).toHaveLength(1);
    expect(result.nodes[0]).toMatchObject({ text: "Submit Now", score: 0.93 });
    expect(result.nodes[0]?.bounds).toEqual([10, 20, 60, 50]);
  });

  it("parses PaddleX / PP-Structure parallel arrays", () => {
    const result = normalizeOcrResponse({
      result: {
        rec_texts: ["Home", "Profile"],
        rec_scores: [0.99, 0.88],
        rec_polys: [
          [
            [0, 0],
            [10, 0],
            [10, 10],
            [0, 10],
          ],
          [
            [20, 20],
            [30, 20],
            [30, 30],
            [20, 30],
          ],
        ],
      },
    });
    expect(result.structure).toBe("parallel-arrays");
    expect(result.nodes.map((n) => n.text)).toEqual(["Home", "Profile"]);
    expect(result.nodes[1]?.bounds).toEqual([20, 20, 30, 30]);
    expect(result.nodes[1]?.score).toBeCloseTo(0.88);
  });

  it("parses RapidOCR compact tuples [box, text, score]", () => {
    const result = normalizeOcrResponse({
      result: [
        [
          [
            [5, 5],
            [25, 5],
            [25, 15],
            [5, 15],
          ],
          "Quick Match",
          0.77,
        ],
      ],
    });
    expect(result.structure).toBe("compact-tuple");
    expect(result.nodes[0]).toMatchObject({ text: "Quick Match", score: 0.77 });
    expect(result.nodes[0]?.bounds).toEqual([5, 5, 25, 15]);
  });

  it("parses Umi-OCR data[].box and easyocr bbox", () => {
    const umi = normalizeOcrResponse({
      code: 100,
      data: [
        {
          text: "Umi",
          box: [
            [1, 1],
            [11, 1],
            [11, 11],
            [1, 11],
          ],
          score: 0.9,
        },
      ],
    });
    expect(umi.nodes[0]?.text).toBe("Umi");
    expect(umi.nodes[0]?.bounds).toEqual([1, 1, 11, 11]);

    const easy = normalizeOcrResponse({
      result: [
        {
          text: "easy",
          confidence: 0.7,
          bbox: [
            [0, 0],
            [20, 0],
            [20, 10],
            [0, 10],
          ],
        },
      ],
    });
    expect(easy.nodes[0]?.text).toBe("easy");
    expect(easy.nodes[0]?.bounds).toEqual([0, 0, 20, 10]);
  });

  it("parses Baidu-style words_result with location objects", () => {
    const result = normalizeOcrResponse({
      words_result: [
        { words: "Provider Style", location: { left: 10, top: 20, width: 30, height: 15 } },
      ],
      words_result_num: 1,
    });
    expect(result.nodes[0]?.text).toBe("Provider Style");
    expect(result.nodes[0]?.bounds).toEqual([10, 20, 40, 35]);
  });

  it("keeps text without coordinates as unpositioned and warns", () => {
    const result = normalizeOcrResponse({ data: ["Line One", "Line Two"] });
    expect(result.nodes).toHaveLength(0);
    expect(result.unpositioned.map((l) => l.text)).toEqual(["Line One", "Line Two"]);
    expect(result.warnings.map((w) => w.code)).toContain("NO_COORDINATES");
  });

  it("scales normalized 0-1 coordinates to screenshot pixels", () => {
    const result = normalizeOcrResponse(
      { nodes: [{ text: "Normalized", bounds: [0.1, 0.2, 0.5, 0.3], score: 1 }] },
      { imageSize: { width: 1000, height: 2000 } },
    );
    expect(result.nodes[0]?.bounds).toEqual([100, 400, 500, 600]);
  });

  it("normalizes 0-100 confidence and clamps out-of-range coordinates", () => {
    expect(normalizeScore(93)).toBeCloseTo(0.93);
    expect(normalizeScore(1)).toBe(1);
    expect(normalizeScore(undefined)).toBeUndefined();

    const result = normalizeOcrResponse(
      { nodes: [{ text: "OutOfBounds", bounds: [10, 20, 5000, 40], score: 88 }] },
      { imageSize: { width: 1000, height: 2000 } },
    );
    expect(result.nodes[0]?.bounds).toEqual([10, 20, 1000, 40]);
    expect(result.nodes[0]?.score).toBeCloseTo(0.88);
    expect(result.warnings.map((w) => w.code)).toContain("COORD_CLAMPED");
  });

  it("counts entries without text as skipped and reports unknown structure", () => {
    const result = normalizeOcrResponse({ nodes: [{ bounds: [0, 0, 10, 10] }] });
    expect(result.skipped).toBe(1);
    expect(result.nodes).toHaveLength(0);
    expect(result.warnings.map((w) => w.code)).toContain("UNKNOWN_STRUCTURE");
  });

  it("falls back to plain text with an explicit warning", () => {
    const result = normalizePlainText("Line One\n\nLine Two");
    expect(result.structure).toBe("plain-text");
    expect(result.unpositioned.map((l) => l.text)).toEqual(["Line One", "Line Two"]);
    expect(result.warnings.map((w) => w.code)).toEqual(
      expect.arrayContaining(["PLAIN_TEXT_FALLBACK", "NO_COORDINATES"]),
    );
  });

  it("marks partial coordinate loss when only some lines have bounds", () => {
    const result = normalizeOcrResponse({
      nodes: [
        { text: "Positioned", bounds: [0, 0, 10, 10], score: 1 },
        { text: "Unpositioned", score: 0.9 },
      ],
    });
    expect(result.nodes.map((n) => n.text)).toEqual(["Positioned"]);
    expect(result.unpositioned.map((l) => l.text)).toEqual(["Unpositioned"]);
    expect(result.warnings.map((w) => w.code)).toContain("PARTIAL_COORDINATES");
  });
});
