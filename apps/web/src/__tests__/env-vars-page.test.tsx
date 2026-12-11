import { act } from "react";
import { type Root, createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../lib/api/client.js";
import { I18nProvider } from "../lib/i18n/index.js";
import { EnvVarsPage } from "../pages/EnvVarsPage.js";

const mockPushToast = vi.fn();

vi.mock("../lib/store.js", () => ({
  useAppStore: () => ({
    pushToast: mockPushToast,
  }),
}));

describe("EnvVarsPage masked list & on-demand reveal", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    vi.restoreAllMocks();
  });

  it("displays masked value by default and fetches plaintext via revealEnvVar on demand", async () => {
    vi.spyOn(api, "listEnvVars").mockResolvedValue({
      items: [
        {
          id: "env-1",
          name: "API_TOKEN",
          value: "sec••••••999",
          masked: true,
          remark: "Account A",
          tags: ["prod"],
          enabled: true,
          sortOrder: 0,
          status: "active",
          statusMessage: "",
          createdAt: 1000,
          updatedAt: 1000,
        },
      ],
    });
    const revealSpy = vi.spyOn(api, "revealEnvVar").mockResolvedValue({
      id: "env-1",
      value: "secret_plaintext_999",
    });

    await act(async () => {
      root.render(
        <I18nProvider>
          <EnvVarsPage />
        </I18nProvider>,
      );
      await new Promise((r) => setTimeout(r, 20));
    });

    // Masked value shown by default, plaintext not present
    expect(container.textContent).toContain("sec••••••999");
    expect(container.textContent).not.toContain("secret_plaintext_999");
    expect(revealSpy).not.toHaveBeenCalled();

    // Click reveal button -> fetches plaintext via revealEnvVar
    const revealBtn = container.querySelector<HTMLButtonElement>('button[aria-label="显示明文"]');
    expect(revealBtn).not.toBeNull();
    await act(async () => {
      revealBtn?.click();
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(revealSpy).toHaveBeenCalledWith("env-1");
    expect(container.textContent).toContain("secret_plaintext_999");
  });
});
