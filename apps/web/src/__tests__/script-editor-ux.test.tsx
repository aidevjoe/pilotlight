// @vitest-environment jsdom
import "../test-setup.js";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { detectUsedPermissionsFromFiles } from "../components/scripts/codeEditorExtensions.js";
import { EditorFileSidebar } from "../components/scripts/editor/EditorFileSidebar.js";
import { EditorPermissionsTab } from "../components/scripts/editor/EditorPermissionsTab.js";
import {
  parseErrorLocation,
  readEditorSidebarPref,
  readEditorWordWrap,
} from "../components/scripts/editor/helpers.js";
import {
  ScriptEditorModal,
  type ScriptEditorModalProps,
} from "../components/scripts/ScriptEditorModal.js";
import { api } from "../lib/api/client.js";
import { I18nProvider } from "../lib/i18n/index.js";

const mockStore = {
  isHeadlessMode: false,
  devices: [],
  activeDeviceId: null,
  pushToast: vi.fn(),
};

vi.mock("../lib/store.js", () => ({
  useAppStore: () => mockStore,
}));

vi.mock("../components/scripts/CodeEditor.js", () => ({
  default: () => <div data-testid="mock-code-editor" />,
}));

function makeBaseProps(overrides?: Partial<ScriptEditorModalProps>): ScriptEditorModalProps {
  return {
    open: true,
    onClose: vi.fn(),
    editingExisting: true,
    loadingFiles: false,
    saving: false,
    canDryRun: true,
    editorError: null,
    scriptId: "custom.demo",
    onScriptIdChange: vi.fn(),
    scriptName: "Demo Script",
    onScriptNameChange: vi.fn(),
    version: "1.0.0",
    onVersionChange: vi.fn(),
    onBumpVersion: vi.fn(),
    minPilotVersion: "",
    onMinPilotVersionChange: vi.fn(),
    scriptLang: "ts",
    onScriptLangChange: vi.fn(),
    entryPath: "index.ts",
    files: [{ path: "index.ts", content: "export default {};\n" }],
    activeFilePath: "index.ts",
    onSelectFile: vi.fn(),
    onUpdateFileContent: vi.fn(),
    onAddFile: vi.fn(() => null),
    onDeleteFile: vi.fn(),
    assets: [],
    description: "",
    onDescriptionChange: vi.fn(),
    timeoutMs: "30000",
    onTimeoutMsChange: vi.fn(),
    author: "dev",
    onAuthorChange: vi.fn(),
    authorUrl: "",
    onAuthorUrlChange: vi.fn(),
    repository: "",
    onRepositoryChange: vi.fn(),
    targetAppName: "",
    onTargetAppNameChange: vi.fn(),
    targetAppPkg: "",
    onTargetAppPkgChange: vi.fn(),
    targetAppIosBundleId: "",
    onTargetAppIosBundleIdChange: vi.fn(),
    triggerMode: "standard",
    onTriggerModeChange: vi.fn(),
    defaultInQueue: false,
    onDefaultInQueueChange: vi.fn(),
    platforms: ["android"],
    onPlatformsChange: vi.fn(),
    permissions: ["device.read"],
    onPermissionsChange: vi.fn(),
    accountEnv: "",
    onAccountEnvChange: vi.fn(),
    allowedEnvText: "",
    onAllowedEnvTextChange: vi.fn(),
    permissionOptions: [],
    paramsJson: "",
    onParamsJsonChange: vi.fn(),
    onFormatParamsJson: vi.fn(),
    onSave: vi.fn(),
    ...overrides,
  };
}

describe("ScriptEditorModal Batch 1 UI/UX improvements", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem("pilotlight:locale", "en-US");
    Object.defineProperty(window, "innerWidth", { value: 1440, configurable: true });
    mockStore.pushToast.mockReset();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it("moves save actions to the header, removes the footer, guards Escape, and requires explicit '+' click to bump version", async () => {
    const onClose = vi.fn();
    const onBumpVersion = vi.fn();
    const onSave = vi.fn();
    const props = makeBaseProps({ onClose, onBumpVersion, onSave });

    await act(async () => {
      root.render(
        <I18nProvider>
          <ScriptEditorModal {...props} />
        </I18nProvider>,
      );
    });

    expect(container.querySelector(".pl-editor-footer")).toBeNull();

    const header = container.querySelector(".pl-editor-header");
    expect(header).toBeTruthy();

    const saveBtn = Array.from(header?.querySelectorAll("button") ?? []).find((b) =>
      b.textContent?.includes("Build & Save"),
    );
    expect(saveBtn).toBeTruthy();
    await act(async () => {
      saveBtn?.click();
    });
    expect(onSave).toHaveBeenCalledTimes(1);

    // Save split caret opens secondary Save & Dry Run action
    const saveCaret = header?.querySelector<HTMLButtonElement>(".pl-editor-save-caret");
    expect(saveCaret).toBeTruthy();
    await act(async () => {
      saveCaret?.click();
    });
    const dryRunMenuItem = Array.from(
      header?.querySelectorAll<HTMLButtonElement>(".pl-editor-run-menu-item") ?? [],
    ).find((b) => b.textContent?.includes("Save & Dry Run"));
    expect(dryRunMenuItem).toBeTruthy();
    await act(async () => {
      dryRunMenuItem?.click();
    });
    expect(onSave).toHaveBeenCalledWith({ dryRun: true });

    // Clicking version tag text itself does not bump version
    const verTag = header?.querySelector<HTMLElement>(".pl-editor-ver-tag");
    expect(verTag?.textContent).toBe("v1.0.0");
    await act(async () => {
      verTag?.click();
    });
    expect(onBumpVersion).not.toHaveBeenCalled();

    // Clicking explicit '+' bump button bumps version
    const verBump = header?.querySelector<HTMLButtonElement>(".pl-editor-ver-bump");
    expect(verBump).toBeTruthy();
    await act(async () => {
      verBump?.click();
    });
    expect(onBumpVersion).toHaveBeenCalledTimes(1);

    // Pressing bare Escape must not close the fullscreen script editor
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(onClose).not.toHaveBeenCalled();
  });

  it("auto-collapses sidebar for single-file scripts, shows file select when collapsed with multiple files, and persists preferences", async () => {
    const singleProps = makeBaseProps();
    await act(async () => {
      root.render(
        <I18nProvider>
          <ScriptEditorModal {...singleProps} />
        </I18nProvider>,
      );
    });

    expect(container.querySelector(".pl-editor-sidebar")).toBeNull();

    // Format and Word Wrap live exclusively in the bottom-right status bar (not top toolbar)
    const toolbar = container.querySelector(".pl-editor-toolbar");
    const statusBar = container.querySelector(".pl-editor-statusbar");
    expect(toolbar?.querySelector("button[aria-pressed]")).toBeNull();
    expect(statusBar?.textContent).toContain("Format");

    // Toggle word wrap in status bar and verify persistence
    const wrapBtn = statusBar?.querySelector<HTMLButtonElement>('button[aria-pressed="false"]');
    expect(wrapBtn).toBeTruthy();
    await act(async () => {
      wrapBtn?.click();
    });
    expect(readEditorWordWrap()).toBe(true);

    // Open a multi-file script with no stored sidebar preference -> sidebar opens by default
    const onSelectFile = vi.fn();
    const multiProps = makeBaseProps({
      files: [
        { path: "index.ts", content: "export default {};\n" },
        { path: "utils.ts", content: "export const x = 1;\n" },
      ],
      onSelectFile,
    });
    await act(async () => {
      root.render(
        <I18nProvider>
          <ScriptEditorModal {...multiProps} open={false} />
        </I18nProvider>,
      );
    });
    await act(async () => {
      root.render(
        <I18nProvider>
          <ScriptEditorModal {...multiProps} open />
        </I18nProvider>,
      );
    });
    expect(container.querySelector(".pl-editor-sidebar")).toBeTruthy();

    // Manually collapse sidebar -> preference saved and compact file switcher select appears
    const toggleBtn = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Hide files sidebar"]',
    );
    await act(async () => {
      toggleBtn?.click();
    });
    expect(readEditorSidebarPref()).toBe("closed");
    expect(container.querySelector(".pl-editor-sidebar")).toBeNull();
    const fileSelect = container.querySelector<HTMLSelectElement>(".pl-editor-file-select");
    expect(fileSelect).toBeTruthy();
    expect(fileSelect?.options.length).toBe(2);
  });

  it("auto-focuses new file input, cancels on Escape, and inserts image snippet even when navigator.clipboard is unavailable", async () => {
    const onInsertImageSnippet = vi.fn();
    const originalClipboard = navigator.clipboard;
    Object.defineProperty(navigator, "clipboard", { value: undefined, configurable: true });

    try {
      await act(async () => {
        root.render(
          <I18nProvider>
            <EditorFileSidebar
              files={[{ path: "index.ts", content: "" }]}
              activeFilePath="index.ts"
              entryPath="index.ts"
              scriptLang="ts"
              loadingFiles={false}
              visibleAssets={[{ path: "btn.png", sizeBytes: 512 }]}
              editingExisting
              scriptId="custom.demo"
              onSelectFile={vi.fn()}
              onAddFile={vi.fn(() => null)}
              onDeleteFile={vi.fn()}
              onInsertImageSnippet={onInsertImageSnippet}
              onAssetDeleted={vi.fn()}
            />
          </I18nProvider>,
        );
      });

      const newBtn = container.querySelector<HTMLButtonElement>(
        'button[aria-label="Create helper module file"]',
      );
      await act(async () => {
        newBtn?.click();
      });

      const input = container.querySelector<HTMLInputElement>("input.pl-input");
      expect(input).toBeTruthy();
      expect(document.activeElement).toBe(input);

      await act(async () => {
        input?.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
        );
      });
      expect(container.querySelector("input.pl-input")).toBeNull();

      const insertBtn = container.querySelector<HTMLButtonElement>(
        'button[aria-label="Insert findImage code for btn.png"]',
      );
      expect(insertBtn).toBeTruthy();
      await act(async () => {
        insertBtn?.click();
      });
      expect(onInsertImageSnippet).toHaveBeenCalledTimes(1);
      expect(onInsertImageSnippet.mock.calls[0]?.[0]).toContain('findImage("btn.png"');
    } finally {
      Object.defineProperty(navigator, "clipboard", {
        value: originalClipboard,
        configurable: true,
      });
    }
  });

  it("supports unified run split menu, custom draft params popover, and cross-file error jump", async () => {
    const onSelectFile = vi.fn();
    const evalSpy = vi.spyOn(api, "evalHeadlessSnippet").mockResolvedValue({
      ok: true,
      durationMs: 12,
      logs: [],
      output: { ok: true },
    } as never);

    const paramsJson = JSON.stringify({
      type: "object",
      properties: {
        targetText: { type: "string", title: "Target Text", default: "DefaultVal" },
      },
    });

    const props = makeBaseProps({
      platforms: ["headless"],
      files: [
        {
          path: "index.ts",
          content: "import { run } from './helper.js';\nexport default { run };",
        },
        { path: "helper.ts", content: "export async function run() {\n  const x = ;\n}" },
      ],
      activeFilePath: "index.ts",
      onSelectFile,
      paramsJson,
      editorError: "Unexpected token at helper.ts:2:12",
    });

    await act(async () => {
      root.render(
        <I18nProvider>
          <ScriptEditorModal {...props} />
        </I18nProvider>,
      );
    });

    // Cross-file error jump button appears in banner and switches to helper.ts
    const jumpBtn = container.querySelector<HTMLButtonElement>(".pl-editor-error-jump");
    expect(jumpBtn?.textContent).toContain("helper.ts:2");
    await act(async () => {
      jumpBtn?.click();
    });
    expect(onSelectFile).toHaveBeenCalledWith("helper.ts");

    // Open draft Params popover and change targetText value before running
    const paramsBtn = Array.from(container.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Params"),
    );
    expect(paramsBtn).toBeTruthy();
    await act(async () => {
      paramsBtn?.click();
    });
    const paramInput = container.querySelector<HTMLInputElement>(
      ".pl-editor-params-popover input[type='text']",
    );
    expect(paramInput?.value).toBe("DefaultVal");
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter?.call(paramInput, "CustomOverride");
      paramInput?.dispatchEvent(new Event("input", { bubbles: true }));
    });

    // Open unified run split dropdown and trigger full script run
    const caretBtn = container.querySelector<HTMLButtonElement>(".pl-editor-run-caret");
    expect(caretBtn).toBeTruthy();
    await act(async () => {
      caretBtn?.click();
    });
    const runFullItem = Array.from(
      container.querySelectorAll<HTMLButtonElement>(".pl-editor-run-menu-item"),
    ).find((b) => b.textContent?.includes("Run full script"));
    expect(runFullItem).toBeTruthy();
    await act(async () => {
      runFullItem?.click();
      await Promise.resolve();
    });

    expect(evalSpy).toHaveBeenCalledTimes(1);
    expect(evalSpy.mock.calls[0]?.[0].params).toEqual({ targetText: "CustomOverride" });
    evalSpy.mockRestore();
  });

  it("detects permissions from source, offers one-click sync, and provides env var quick-pick chips", async () => {
    const files = [
      {
        path: "index.ts",
        content: `
          // ctx.ssh.exec("ignored in comment");
          await ctx.http.getJson("https://example.com");
          const cookie = await ctx.env.get("MY_COOKIE");
        `,
      },
    ];
    const detected = detectUsedPermissionsFromFiles(files, true);
    expect(detected).toContain("http.outbound");
    expect(detected).toContain("env.read");
    expect(detected).not.toContain("ssh.exec");

    expect(parseErrorLocation("Error at index.ts:3:5", files)).toEqual({
      filePath: "index.ts",
      line: 3,
      col: 4,
    });

    const listEnvSpy = vi.spyOn(api, "listEnvVars").mockResolvedValue({
      items: [{ name: "MY_COOKIE" }, { name: "API_TOKEN" }],
    } as never);
    const onPermissionsChange = vi.fn();
    const onAllowedEnvTextChange = vi.fn();

    await act(async () => {
      root.render(
        <I18nProvider>
          <EditorPermissionsTab
            isHeadlessOnly
            permissions={["env.read"]}
            detectedPermissions={["http.outbound", "env.read"]}
            onPermissionsChange={onPermissionsChange}
            accountEnv="MY_COOKIE"
            onAccountEnvChange={vi.fn()}
            allowedEnvText=""
            onAllowedEnvTextChange={onAllowedEnvTextChange}
            permissionOptions={[
              {
                id: "http.outbound",
                label: "Outbound HTTP",
                desc: "HTTP requests",
                riskLabel: "Action",
                riskTone: "info",
              },
              {
                id: "env.read",
                label: "Read Env",
                desc: "Env secrets",
                riskLabel: "High",
                riskTone: "warn",
              },
            ]}
          />
        </I18nProvider>,
      );
      await Promise.resolve();
    });

    // Click "Add Missing (+1)" button
    const addMissingBtn = Array.from(container.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Add Missing (+1)"),
    );
    expect(addMissingBtn).toBeTruthy();
    await act(async () => {
      addMissingBtn?.click();
    });
    expect(onPermissionsChange).toHaveBeenCalledWith(["env.read", "http.outbound"]);

    // Env quick-pick chip toggles API_TOKEN into allowedEnvText
    const apiTokenChip = Array.from(
      container.querySelectorAll<HTMLButtonElement>(".pl-editor-env-chip"),
    ).find((b) => b.textContent?.includes("API_TOKEN"));
    expect(apiTokenChip).toBeTruthy();
    await act(async () => {
      apiTokenChip?.click();
    });
    expect(onAllowedEnvTextChange).toHaveBeenCalledWith("API_TOKEN");

    listEnvSpy.mockRestore();
  });

  it("resets draftParams between editor sessions and auto-expands collapsed publishing section on minPilotVersion error", async () => {
    const paramsJson = JSON.stringify({
      type: "object",
      properties: {
        targetText: { type: "string", title: "Target Text", default: "FreshDefault" },
      },
    });
    const base = makeBaseProps({ paramsJson });

    await act(async () => {
      root.render(
        <I18nProvider>
          <ScriptEditorModal {...base} />
        </I18nProvider>,
      );
    });

    // Customize draft param in session 1
    const paramsBtn = Array.from(container.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Params"),
    );
    await act(async () => {
      paramsBtn?.click();
    });
    const input1 = container.querySelector<HTMLInputElement>(
      ".pl-editor-params-popover input[type='text']",
    );
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter?.call(input1, "SessionOneOnly");
      input1?.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(input1?.value).toBe("SessionOneOnly");

    // Close and re-open editor with identical schema -> must reset to FreshDefault
    await act(async () => {
      root.render(
        <I18nProvider>
          <ScriptEditorModal {...base} open={false} />
        </I18nProvider>,
      );
    });
    await act(async () => {
      root.render(
        <I18nProvider>
          <ScriptEditorModal
            {...base}
            open
            focusTabReq={{ tab: "meta", seq: 1 }}
            fieldError={{ field: "minPilotVersion", message: "Bad semver" }}
          />
        </I18nProvider>,
      );
    });

    // Meta tab should auto-expand the collapsed Grouping & Publishing section to show minPilotVersion error
    expect(container.textContent).toContain("Bad semver");
    const invalidInput = container.querySelector<HTMLInputElement>('input[data-invalid="true"]');
    expect(invalidInput).toBeTruthy();

    // Switch back to Code tab and verify Params popover has reset to FreshDefault
    const codeTab = container.querySelector<HTMLButtonElement>("#editor-tab-code");
    await act(async () => {
      codeTab?.click();
    });
    const paramsBtn2 = Array.from(container.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Params"),
    );
    await act(async () => {
      paramsBtn2?.click();
    });
    const input2 = container.querySelector<HTMLInputElement>(
      ".pl-editor-params-popover input[type='text']",
    );
    expect(input2?.value).toBe("FreshDefault");
  });
});
