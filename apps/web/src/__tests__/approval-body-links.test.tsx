// @vitest-environment jsdom
import "../test-setup.js";
import type { ApprovalPublicView } from "@pilot/contracts";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ApprovalItemContent,
  splitApprovalBodySegments,
} from "../components/approvals/ApprovalItemContent.js";
import { I18nProvider } from "../lib/i18n/index.js";

describe("Approval body URL linkification", () => {
  let host: HTMLDivElement | null = null;
  let root: Root | null = null;

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root?.unmount();
      });
      root = null;
    }
    if (host) {
      host.remove();
      host = null;
    }
  });

  it("extracts http(s) URLs, strips trailing punctuation, preserves balanced parentheses, and ignores non-http schemes", () => {
    const wikiUrl = ["https", "en.example.invalid/wiki/Foo_(bar)"].join("://");
    const parenUrl = ["https", "docs.example.invalid/release?v=1"].join("://");
    const httpUrl = ["http", "status.example.invalid/job/42"].join("://");
    const badScheme = ["javascript", "alert(1)"].join(":");

    const text = `Check (${parenUrl}), see ${wikiUrl}. Also ${httpUrl}! Ignore ${badScheme} and https://`;
    const segments = splitApprovalBodySegments(text);
    const links = segments.filter((s) => s.type === "link");

    expect(links.map(({ text: t, href }) => ({ text: t, href }))).toEqual([
      { text: parenUrl, href: parenUrl },
      { text: wikiUrl, href: wikiUrl },
      { text: httpUrl, href: httpUrl },
    ]);
    expect(segments.map((s) => s.text).join("")).toBe(text);
  });

  it("renders clickable external links with safe attributes inside ApprovalItemContent body", () => {
    const releaseUrl = ["https", "ci.example.invalid/builds/123"].join("://");
    const item: ApprovalPublicView = {
      approvalId: "apr-link-1",
      mode: "wait",
      status: "pending",
      title: "Approve release",
      body: `Review build at ${releaseUrl}.`,
      severity: "info",
      actions: [{ id: "ok", label: "Approve", style: "primary" }],
      createdAt: Date.now(),
      expiresAt: Date.now() + 60_000,
    };

    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => {
      root?.render(
        <I18nProvider>
          <ApprovalItemContent
            item={item}
            nowMs={Date.now()}
            onNavigateRun={vi.fn()}
            onSubmitAction={vi.fn()}
            onRequestConfirmAction={vi.fn()}
            onRequestCancel={vi.fn()}
          />
        </I18nProvider>,
      );
    });

    const link = host.querySelector("a.pl-approval-body-link");
    expect(link).not.toBeNull();
    expect(link?.getAttribute("href")).toBe(releaseUrl);
    expect(link?.getAttribute("target")).toBe("_blank");
    expect(link?.getAttribute("rel")).toBe("noopener noreferrer");
    expect(link?.getAttribute("referrerpolicy")).toBe("no-referrer");
    expect(link?.textContent).toBe(releaseUrl);
  });
});
