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
});
