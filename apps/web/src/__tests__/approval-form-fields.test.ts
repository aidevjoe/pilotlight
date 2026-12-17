import type { ApprovalFieldSpec } from "@pilot/contracts";
import { describe, expect, it } from "vitest";
import {
  buildInitialFieldValues,
  validateApprovalFormFields,
} from "../components/approvals/ApprovalFormFields.js";
import { createTranslator } from "../lib/i18n/index.js";

describe("ApprovalFormFields helpers", () => {
  const t = createTranslator("en-US");

  const fields: ApprovalFieldSpec[] = [
    { id: "code", label: "Code", type: "text", required: true },
    { id: "secret", label: "Password", type: "password", required: true },
    { id: "qty", label: "Quantity", type: "number", required: true, default: 2 },
    { id: "agree", label: "Confirm Terms", type: "boolean", required: true },
    {
      id: "env",
      label: "Environment",
      type: "select",
      required: true,
      options: [
        { value: "staging", label: "Staging" },
        { value: "prod", label: "Production" },
      ],
    },
    {
      id: "regions",
      label: "Regions",
      type: "multiselect",
      required: true,
      default: ["us"],
      options: [
        { value: "us", label: "US" },
        { value: "eu", label: "EU" },
      ],
    },
  ];

  it("builds initial values from field defaults and type fallbacks", () => {
    const initial = buildInitialFieldValues(fields);
    expect(initial).toEqual({
      code: "",
      secret: "",
      qty: 2,
      agree: false,
      env: "",
      regions: ["us"],
    });
  });

  it("validates required fields including boolean, number, select, and multiselect", () => {
    const res = validateApprovalFormFields(
      fields,
      {
        code: "   ",
        secret: "",
        qty: "not-a-number",
        agree: false,
        env: "invalid-opt",
        regions: [],
      },
      t,
    );

    expect(res.valid).toBe(false);
    expect(res.errors.code).toBeTruthy();
    expect(res.errors.secret).toBeTruthy();
    expect(res.errors.qty).toBeTruthy();
    expect(res.errors.agree).toBeTruthy();
    expect(res.errors.env).toBeTruthy();
    expect(res.errors.regions).toBeTruthy();
  });

  it("normalizes valid inputs into typed payload", () => {
    const res = validateApprovalFormFields(
      fields,
      {
        code: "123456",
        secret: "s3cr3t!",
        qty: "42.5",
        agree: true,
        env: "prod",
        regions: ["us", "eu"],
      },
      t,
    );

    expect(res.valid).toBe(true);
    expect(res.errors).toEqual({});
    expect(res.normalized).toEqual({
      code: "123456",
      secret: "s3cr3t!",
      qty: 42.5,
      agree: true,
      env: "prod",
      regions: ["us", "eu"],
    });
  });

  it("treats whitespace-only number input as empty rather than 0", () => {
    const res = validateApprovalFormFields(
      [
        { id: "reqNum", label: "Required Num", type: "number", required: true },
        { id: "optNum", label: "Optional Num", type: "number" },
      ],
      { reqNum: "   ", optNum: "  " },
      t,
    );
    expect(res.valid).toBe(false);
    expect(res.errors.reqNum).toBeTruthy();
    expect(res.errors.optNum).toBeUndefined();
    expect(res.normalized).toEqual({});
  });
});
