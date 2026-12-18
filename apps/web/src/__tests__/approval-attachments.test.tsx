// @vitest-environment jsdom
import "../test-setup.js";
import type { ApprovalAttachmentPublicView } from "@pilot/contracts";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { ApprovalAttachments } from "../components/approvals/ApprovalAttachments.js";
import { I18nProvider } from "../lib/i18n/index.js";

describe("ApprovalAttachments", () => {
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

  function mount(node: React.ReactNode): HTMLDivElement {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => {
      root?.render(node);
    });
    return host;
  }

  it("renders pending images & QR code with white quiet-zone, opens Lightbox, and closes on Escape", () => {
    const attachments: ApprovalAttachmentPublicView[] = [
      {
        attachmentId: "att-1",
        name: "captcha.png",
        mimeType: "image/png",
        sizeBytes: 1234,
        kind: "image",
        caption: "Graphic Captcha",
      },
      {
        attachmentId: "att-qr",
        name: "qrcode-2.png",
        mimeType: "image/png",
        sizeBytes: 2345,
        kind: "qrcode",
        caption: "Scan to login",
      },
    ];

    const el = mount(
      <I18nProvider>
        <ApprovalAttachments approvalId="apr-1" attachments={attachments} isPending />
      </I18nProvider>,
    );

    const imgs = el.querySelectorAll("img");
    expect(imgs).toHaveLength(2);
    expect(imgs[0]?.getAttribute("src")).toBe("/api/approvals/apr-1/attachments/att-1");
    expect(imgs[1]?.getAttribute("src")).toBe("/api/approvals/apr-1/attachments/att-qr");
    expect(imgs[1]?.classList.contains("pl-approval-att-img--qr")).toBe(true);
    expect(el.textContent).toContain("Graphic Captcha");
    expect(el.textContent).toContain("Scan to login");

    // Click first image to open Lightbox
    act(() => {
      imgs[0]?.click();
    });
    const dialog = el.querySelector('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog?.textContent).toContain("1 / 2");

    // Navigate to next image with ArrowRight
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight" }));
    });
    expect(el.querySelector('[role="dialog"]')?.textContent).toContain("2 / 2");

    // Close Lightbox on Escape
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    });
    expect(el.querySelector('[role="dialog"]')).toBeNull();
  });

  it("keeps attachments expanded by default when approval is finished, shows redacted placeholder, and can collapse", () => {
    const attachments: ApprovalAttachmentPublicView[] = [
      {
        attachmentId: "att-redacted",
        name: "secret.png",
        mimeType: "image/png",
        sizeBytes: 1000,
        kind: "qrcode",
        caption: "Login QR",
        redactOnResolve: true,
        redacted: true,
      },
    ];

    const el = mount(
      <I18nProvider>
        <ApprovalAttachments approvalId="apr-2" attachments={attachments} isPending={false} />
      </I18nProvider>,
    );

    // Expanded by default: shows redacted placeholder (no <img>) and collapse button
    expect(el.querySelector("img")).toBeNull();
    expect(el.textContent).toContain("Login QR");
    const collapseBtn = el.querySelector("button");
    expect(collapseBtn).not.toBeNull();

    // Manually collapse
    act(() => {
      collapseBtn?.click();
    });
    expect(el.textContent).not.toContain("Login QR");

    // Expand again
    act(() => {
      el.querySelector("button")?.click();
    });
    expect(el.querySelector("img")).toBeNull();
    expect(el.textContent).toContain("Login QR");
  });

  it("renders file attachments as download bars without img preview and handles redacted files", () => {
    const extPdfUrl = ["https", "files.example.invalid/docs/spec.pdf"].join("://");
    const attachments: ApprovalAttachmentPublicView[] = [
      {
        attachmentId: "att-file-local",
        name: "report.csv",
        mimeType: "text/csv",
        sizeBytes: 2048,
        kind: "file",
        caption: "Daily export",
      },
      {
        attachmentId: "att-file-ext",
        name: "spec.pdf",
        kind: "file",
        url: extPdfUrl,
      },
      {
        attachmentId: "att-file-redacted",
        name: "secret.zip",
        kind: "file",
        redactOnResolve: true,
        redacted: true,
      },
    ];

    const el = mount(
      <I18nProvider>
        <ApprovalAttachments approvalId="apr-3" attachments={attachments} isPending />
      </I18nProvider>,
    );

    expect(el.querySelector("img")).toBeNull();
    expect(el.textContent).toContain("report.csv");
    expect(el.textContent).toContain("2.0 KB");
    expect(el.textContent).toContain("spec.pdf");
    expect(el.textContent).toContain("files.example.invalid");
    expect(el.textContent).toContain("secret.zip");

    const links = el.querySelectorAll("a");
    expect(links).toHaveLength(2);
    expect(links[0]?.getAttribute("href")).toBe("/api/approvals/apr-3/attachments/att-file-local");
    expect(links[0]?.getAttribute("download")).toBe("report.csv");
    expect(links[1]?.getAttribute("href")).toBe(extPdfUrl);
    expect(links[1]?.getAttribute("referrerpolicy")).toBe("no-referrer");
  });

  it("uses referrerPolicy=no-referrer for external images and falls back to window.open on CORS error", async () => {
    const extImgUrl = ["https", "cdn.example.invalid/assets/banner.png"].join("://");
    const origFetch = globalThis.fetch;
    const origOpen = window.open;
    const fetchCalls: Array<{ url: string; init?: RequestInit }> = [];
    const openCalls: Array<{ url: string; target?: string; features?: string }> = [];

    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      fetchCalls.push({ url: String(input), init });
      throw new TypeError("Failed to fetch");
    }) as typeof fetch;
    window.open = ((url?: string | URL, target?: string, features?: string) => {
      openCalls.push({ url: String(url ?? ""), target, features });
      return null;
    }) as typeof window.open;

    try {
      const attachments: ApprovalAttachmentPublicView[] = [
        {
          attachmentId: "att-ext-img",
          name: "banner.png",
          kind: "image",
          url: extImgUrl,
          caption: "External banner",
        },
      ];

      const el = mount(
        <I18nProvider>
          <ApprovalAttachments approvalId="apr-4" attachments={attachments} isPending />
        </I18nProvider>,
      );

      const img = el.querySelector("img");
      expect(img?.getAttribute("src")).toBe(extImgUrl);
      expect(img?.getAttribute("referrerpolicy")).toBe("no-referrer");

      act(() => {
        img?.click();
      });

      const dialog = el.querySelector('[role="dialog"]');
      expect(dialog).not.toBeNull();
      const downloadBtn = dialog?.querySelector("button.pl-approval-lightbox-action") as
        | HTMLButtonElement
        | undefined;
      expect(downloadBtn).not.toBeUndefined();

      await act(async () => {
        downloadBtn?.click();
        await Promise.resolve();
      });

      expect(fetchCalls).toHaveLength(1);
      expect(fetchCalls[0]?.url).toBe(extImgUrl);
      expect(fetchCalls[0]?.init?.referrerPolicy).toBe("no-referrer");
      expect(openCalls).toHaveLength(1);
      expect(openCalls[0]).toEqual({
        url: extImgUrl,
        target: "_blank",
        features: "noopener,noreferrer",
      });
    } finally {
      globalThis.fetch = origFetch;
      window.open = origOpen;
    }
  });

  it("renders a fallback external link when an external image fails to load", () => {
    const extImgUrl = ["https", "cdn.example.invalid/assets/broken.png"].join("://");
    const attachments: ApprovalAttachmentPublicView[] = [
      {
        attachmentId: "att-ext-broken",
        name: "broken.png",
        kind: "image",
        url: extImgUrl,
        caption: "Broken external image",
      },
    ];

    const el = mount(
      <I18nProvider>
        <ApprovalAttachments approvalId="apr-5" attachments={attachments} isPending />
      </I18nProvider>,
    );

    const img = el.querySelector("img");
    expect(img).not.toBeNull();
    act(() => {
      img?.dispatchEvent(new Event("error"));
    });

    expect(el.querySelector("img")).toBeNull();
    const fallbackLink = el.querySelector("a.pl-approval-att-file-action");
    expect(fallbackLink).not.toBeNull();
    expect(fallbackLink?.getAttribute("href")).toBe(extImgUrl);
    expect(fallbackLink?.getAttribute("referrerpolicy")).toBe("no-referrer");
  });
});
