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

  it("keeps edit modal and list value masked by default, reveals on demand, and preserves value when untouched", async () => {
    vi.spyOn(api, "listEnvVars").mockResolvedValue({
      items: [
        makeItem({
          id: "env-1",
          name: "API_TOKEN",
          value: "sec••••••999",
          remark: "Account A",
        }),
      ],
    });
    const revealSpy = vi.spyOn(api, "revealEnvVar").mockResolvedValue({
      id: "env-1",
      value: "secret_plaintext_999",
    });
    const updateSpy = vi.spyOn(api, "updateEnvVar").mockResolvedValue({
      item: makeItem({
        id: "env-1",
        name: "API_TOKEN",
        value: "sec••••••999",
        remark: "Account A",
      }),
    });

    await renderPage();

    // No tags -> group-by toggle hidden; no expired/invalid items -> status filter hidden
    expect(container.textContent).not.toContain("By Tag");
    expect(container.querySelector('[aria-label="Filter by credential status"]')).toBeNull();

    const editBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Edit"]');
    expect(editBtn).not.toBeNull();
    await act(async () => {
      editBtn?.click();
      await new Promise((r) => setTimeout(r, 20));
    });

    // Modal title does not duplicate the variable name, and plaintext is not fetched eagerly
    const modalTitle = document.body.querySelector(".pl-modal-title");
    expect(modalTitle?.textContent).toBe("Edit Environment Variable");
    expect(revealSpy).not.toHaveBeenCalled();

    const textarea = document.body.querySelector<HTMLTextAreaElement>("textarea");
    expect(textarea?.value).toBe("");
    expect(textarea?.placeholder).toBe("sec••••••999");

    // Clicking Reveal inside the modal fetches plaintext on demand without expanding the list row
    const modalRevealBtn = document.body.querySelector<HTMLButtonElement>(
      'button[aria-label="Reveal secret"]',
    );
    expect(modalRevealBtn).not.toBeNull();
    await act(async () => {
      modalRevealBtn?.click();
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(revealSpy).toHaveBeenCalledWith("env-1");
    expect(textarea?.value).toBe("secret_plaintext_999");

    const listTrigger = container.querySelector<HTMLButtonElement>(".pl-env-secret-trigger");
    expect(listTrigger?.textContent).toBe("sec••••••999");

    // Saving without editing the secret omits `value` so the backend keeps the saved secret
    const saveBtn = Array.from(document.body.querySelectorAll<HTMLButtonElement>("button")).find(
      (b) => b.textContent?.trim() === "Save",
    );
    await act(async () => {
      saveBtn?.click();
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(updateSpy).toHaveBeenCalledWith("env-1", {
      name: "API_TOKEN",
      remark: "Account A",
      tags: [],
      enabled: true,
    });
  });

  it("copies value directly when clicking the value trigger without opening edit modal", async () => {
    vi.spyOn(api, "listEnvVars").mockResolvedValue({
      items: [
        makeItem({
          id: "env-1",
          name: "API_TOKEN",
          value: "sec••••••999",
        }),
      ],
    });
    const revealSpy = vi.spyOn(api, "revealEnvVar").mockResolvedValue({
      id: "env-1",
      value: "secret_plaintext_999",
    });
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });

    await renderPage();

    const listTrigger = container.querySelector<HTMLButtonElement>(".pl-env-secret-trigger");
    expect(listTrigger).not.toBeNull();
    await act(async () => {
      listTrigger?.click();
      await new Promise((r) => setTimeout(r, 20));
    });

    expect(revealSpy).toHaveBeenCalledWith("env-1");
    expect(writeText).toHaveBeenCalledWith("secret_plaintext_999");
    expect(document.body.querySelector("dialog")).toBeNull();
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

    // Expired item present -> status filter shown
    expect(container.querySelector('[aria-label="Filter by credential status"]')).not.toBeNull();

    // Filter by tag chip "pt"
    const ptChip = Array.from(
      container.querySelectorAll<HTMLButtonElement>(".pl-filter-chip"),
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

    // Clear tag filter by clicking active chip again, then switch to "By Tag" group mode
    const byTagBtn = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
      (b) => b.textContent?.trim() === "By Tag",
    );
    await act(async () => {
      ptChip?.click();
      byTagBtn?.click();
    });
    const tagGroupRows = container.querySelectorAll("tr.pl-env-group-row");
    expect(tagGroupRows.length).toBe(2);
  });
});
