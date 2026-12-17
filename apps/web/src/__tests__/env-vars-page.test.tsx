import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../lib/api/client.js";
import type { EnvVarItem } from "../lib/api/types.js";
import { I18nProvider } from "../lib/i18n/index.js";
import { EnvVarsPage } from "../pages/EnvVarsPage.js";

const mockPushToast = vi.fn();

vi.mock("../lib/store.js", () => ({
  useAppStore: () => ({
    pushToast: mockPushToast,
  }),
}));

function makeItem(overrides: Partial<EnvVarItem> & { id: string; name: string }): EnvVarItem {
  return {
    value: "val••••••999",
    masked: true,
    remark: "",
    tags: [],
    enabled: true,
    sortOrder: 0,
    status: "active",
    statusMessage: "",
    createdAt: 1000,
    updatedAt: 1000,
    ...overrides,
  };
}

describe("EnvVarsPage", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    vi.spyOn(api, "listCookieSyncSources").mockResolvedValue({ items: [] });
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    vi.restoreAllMocks();
  });

  const renderPage = async () => {
    await act(async () => {
      root.render(
        <I18nProvider>
          <EnvVarsPage />
        </I18nProvider>,
      );
      await new Promise((r) => setTimeout(r, 20));
    });
  };

  it("displays masked value by default and fetches plaintext via revealEnvVar on demand", async () => {
    vi.spyOn(api, "listEnvVars").mockResolvedValue({
      items: [
        makeItem({
          id: "env-1",
          name: "API_TOKEN",
          value: "sec••••••999",
          remark: "Account A",
          tags: ["prod"],
        }),
      ],
    });
    const revealSpy = vi.spyOn(api, "revealEnvVar").mockResolvedValue({
      id: "env-1",
      value: "secret_plaintext_999",
    });

    await renderPage();

    // Masked value shown by default, plaintext not present
    expect(container.textContent).toContain("sec••••••999");
    expect(container.textContent).not.toContain("secret_plaintext_999");
    expect(revealSpy).not.toHaveBeenCalled();

    // Click reveal button -> fetches plaintext via revealEnvVar
    const revealBtn = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Reveal value"]',
    );
    expect(revealBtn).not.toBeNull();
    await act(async () => {
      revealBtn?.click();
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(revealSpy).toHaveBeenCalledWith("env-1");
    expect(container.textContent).toContain("secret_plaintext_999");
  });

  it("flattens single-entry variables, keeps multi-entry groups, and bubbles expired items to top", async () => {
    vi.spyOn(api, "listEnvVars").mockResolvedValue({
      items: [
        makeItem({ id: "a1", name: "AI_API_KEY", remark: "Key 1", tags: ["ai"] }),
        makeItem({ id: "m1", name: "SHOP_COOKIE", remark: "Main", tags: ["shop"] }),
        makeItem({ id: "m2", name: "SHOP_COOKIE", remark: "Alt", tags: ["shop"], sortOrder: 1 }),
        makeItem({
          id: "e1",
          name: "SITE_TOKEN",
          remark: "Site Token",
          tags: ["pt"],
          status: "expired",
          statusMessage: "Token expired, please refresh auth",
        }),
      ],
    });

    await renderPage();

    // Only the multi-entry SHOP_COOKIE renders a group header row
    const groupRows = container.querySelectorAll("tr.pl-env-group-row");
    expect(groupRows.length).toBe(1);
    expect(groupRows[0]?.textContent).toContain("SHOP_COOKIE");

    // Expired SITE_TOKEN is bubbled to the first data row
    const entryRows = container.querySelectorAll("tr.pl-env-tr");
    expect(entryRows.length).toBe(4);
    expect(entryRows[0]?.textContent).toContain("SITE_TOKEN");

    // Status message is rendered in the primary column button, not inside the narrow status badge cell
    const msgBtn = entryRows[0]?.querySelector<HTMLButtonElement>(".pl-env-status-msg");
    expect(msgBtn?.textContent).toContain("Token expired, please refresh auth");
    const statusCell = entryRows[0]?.querySelector("td.pl-env-status-cell");
    expect(statusCell?.textContent).not.toContain("Token expired");
  });

  it("supports tag filtering, group-by-tag view, and batch reset/toggle actions", async () => {
    vi.spyOn(api, "listEnvVars").mockResolvedValue({
      items: [
        makeItem({
          id: "p1",
          name: "SITE_A_COOKIE",
          remark: "Site A",
          tags: ["pt", "keepalive"],
          status: "expired",
          statusMessage: "Expired",
        }),
        makeItem({ id: "a1", name: "AI_API_KEY", remark: "AI", tags: ["ai"] }),
      ],
    });
    const batchToggleSpy = vi.spyOn(api, "batchToggleEnvVars").mockResolvedValue({ updated: 1 });
    const resetSpy = vi.spyOn(api, "resetEnvVarStatus").mockResolvedValue({ updated: 1 });

    await renderPage();

    // Filter by tag chip "pt"
    const ptChip = Array.from(
      container.querySelectorAll<HTMLButtonElement>(".pl-env-tag-chip"),
    ).find((btn) => btn.textContent?.includes("pt"));
    expect(ptChip).toBeDefined();
    await act(async () => {
      ptChip?.click();
    });
    expect(container.querySelectorAll("tr.pl-env-tr").length).toBe(1);
    expect(container.textContent).toContain("SITE_A_COOKIE");
    expect(container.textContent).not.toContain("AI_API_KEY");

    // Select the visible row and trigger batch disable + reset status
    const rowCheckbox = container.querySelector<HTMLInputElement>(
      "input[aria-label=\"Select variable 'SITE_A_COOKIE'\"]",
    );
    expect(rowCheckbox).not.toBeNull();
    await act(async () => {
      rowCheckbox?.click();
    });
    const batchBar = container.querySelector(".pl-env-batch-bar");
    expect(batchBar?.textContent).toContain("1 selected");

    const disableBtn = Array.from(
      batchBar?.querySelectorAll<HTMLButtonElement>("button") ?? [],
    ).find((b) => b.textContent?.trim() === "Disable");
    await act(async () => {
      disableBtn?.click();
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(batchToggleSpy).toHaveBeenCalledWith(["p1"], false);

    const resetBtn = Array.from(batchBar?.querySelectorAll<HTMLButtonElement>("button") ?? []).find(
      (b) => b.textContent?.includes("Reset status"),
    );
    await act(async () => {
      resetBtn?.click();
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(resetSpy).toHaveBeenCalledWith(["p1"]);

    // Clear tag filter and switch to "按标签" group mode
    const allChip = Array.from(
      container.querySelectorAll<HTMLButtonElement>(".pl-env-tag-chip"),
    ).find((btn) => btn.textContent?.trim() === "All");
    const byTagBtn = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
      (b) => b.textContent?.trim() === "By Tag",
    );
    await act(async () => {
      allChip?.click();
      byTagBtn?.click();
    });
    const tagGroupRows = container.querySelectorAll("tr.pl-env-group-row");
    expect(tagGroupRows.length).toBe(2);
  });
});
