import { DEFAULT_HEADLESS_POOL_ID } from "@pilot/contracts";
import { useMemo, useState } from "react";
import type { EditorFieldError } from "../../components/scripts/editor/helpers.js";
import type {
  ScriptEditorAsset,
  ScriptEditorFile,
} from "../../components/scripts/ScriptEditorModal.js";
import {
  buildDefaultScriptParams,
  type ScriptParamsSchema,
} from "../../components/scripts/ScriptParamsForm.js";
import {
  api,
  type HttpImportGeneratedDraft,
  type ScriptListItem,
  type ScriptPlatformItem,
  type ScriptTriggerModeItem,
} from "../../lib/api/client.js";
import type { FleetDeviceItem } from "../../lib/api/types.js";
import { useI18n } from "../../lib/i18n/index.js";
import { isValidSemver } from "../../lib/semver.js";
import { useAppStore } from "../../lib/store.js";
import {
  buildDefaultHeadlessTemplate,
  buildDefaultScriptTemplate,
  buildPermissionOptions,
  bumpPatchVersion,
  isHeadlessOnly,
  supportsDevicePlatform,
  supportsHeadless,
} from "./helpers.js";

const DEFAULT_DEVICE_PERMS = ["device.read", "ocr.read"] as const;
const DEFAULT_HEADLESS_PERMS = ["http.outbound", "kv.rw", "env.read"] as const;
const DEVICE_ONLY_PERMS = new Set(["device.read", "device.input", "device.shell", "ocr.read"]);
const SCRIPT_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;

function samePermSet(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const set = new Set(a);
  return b.every((item) => set.has(item));
}

function resolveDefaultDevicePlatforms(devices: readonly FleetDeviceItem[]): ScriptPlatformItem[] {
  const plats = new Set<ScriptPlatformItem>();
  for (const d of devices) {
    if (d.platform === "android" || d.platform === "ios") {
      plats.add(d.platform);
    }
  }
  if (plats.size === 0) return ["android"];
  return Array.from(plats);
}

export function useScriptEditorState({
  effectiveDevices,
  onReload,
}: {
  effectiveDevices: FleetDeviceItem[];
  onReload: () => Promise<void>;
}) {
  const { t } = useI18n();
  const { isHeadlessMode, devices, navigate, openMonitor, pushToast, refreshStatus } =
    useAppStore();
  const runnableDevices = useMemo(() => (isHeadlessMode ? [] : devices), [isHeadlessMode, devices]);
  const permissionOptions = useMemo(() => buildPermissionOptions(t), [t]);

  const [editorOpen, setEditorOpen] = useState(false);
  const [editingExisting, setEditingExisting] = useState(false);
  const [scriptId, setScriptId] = useState("");
  const [scriptName, setScriptName] = useState("");
  const [version, setVersion] = useState("1.0.0");
  const [minPilotVersion, setMinPilotVersion] = useState("");
  const [scriptLang, setScriptLang] = useState<"ts" | "js">("ts");
  const [description, setDescription] = useState("");
  const [timeoutMs, setTimeoutMs] = useState("30000");
  const [author, setAuthor] = useState("");
  const [authorUrl, setAuthorUrl] = useState("");
  const [repository, setRepository] = useState("");
  const [targetAppName, setTargetAppName] = useState("");
  const [targetAppPkg, setTargetAppPkg] = useState("");
  const [targetAppIosBundleId, setTargetAppIosBundleId] = useState("");
  const [tags, setTags] = useState<string[]>([]);
  const [paramsJson, setParamsJson] = useState("");
  const [triggerMode, setTriggerMode] = useState<ScriptTriggerModeItem>("standard");
  const [defaultInQueue, setDefaultInQueue] = useState(false);
  const [editingIsSuite, setEditingIsSuite] = useState(false);
  const [platforms, setPlatforms] = useState<ScriptPlatformItem[]>(["android"]);
  const [permissions, setPermissions] = useState<string[]>(["device.read", "ocr.read"]);
  const [accountEnv, setAccountEnv] = useState("");
  const [allowedEnvText, setAllowedEnvText] = useState("");
  const [entryPath, setEntryPath] = useState("index.ts");
  const [editorFiles, setEditorFiles] = useState<ScriptEditorFile[]>(() => [
    { path: "index.ts", content: buildDefaultScriptTemplate(t) },
  ]);
  const [activeFilePath, setActiveFilePath] = useState("index.ts");
  const [editorAssets, setEditorAssets] = useState<ScriptEditorAsset[]>([]);
  const [loadingEditorFiles, setLoadingEditorFiles] = useState(false);
  const [editorError, setEditorError] = useState<string | null>(null);
  const [editorFieldError, setEditorFieldError] = useState<EditorFieldError | null>(null);
  const [savingEditor, setSavingEditor] = useState(false);
  const [savedSeq, setSavedSeq] = useState(0);
  const [baselineSeq, setBaselineSeq] = useState(0);
  const [focusTabReq, setFocusTabReq] = useState<{
    tab: "code" | "meta" | "permissions" | "params";
    seq: number;
  } | null>(null);

  const openEditor = (existing?: ScriptListItem) => {
    setEditorError(null);
    setEditorFieldError(null);
    setSavingEditor(false);
    if (existing) {
      const resolvedEntry = existing.manifest.entry || "index.ts";
      const isJs = /\.(?:js|mjs)$/i.test(resolvedEntry);
      const fallbackContent = existing.sourceCode || buildDefaultScriptTemplate(t);
      setEditingExisting(true);
      setScriptId(existing.scriptId);
      setScriptName(existing.name);
      setVersion(existing.version);
      setMinPilotVersion(existing.minPilotVersion ?? existing.manifest.minPilotVersion ?? "");
      setScriptLang(isJs ? "js" : "ts");
      setEntryPath(resolvedEntry);
      setEditorFiles([{ path: resolvedEntry, content: fallbackContent }]);
      setActiveFilePath(resolvedEntry);
      setEditorAssets([]);
      setDescription(existing.description ?? existing.manifest.description ?? "");
      setTimeoutMs(String(existing.manifest.timeoutMs ?? 30_000));
      setAuthor(existing.author ?? "");
      setAuthorUrl(existing.authorUrl ?? "");
      setRepository(existing.repository ?? "");
      setTargetAppName(existing.targetApp?.name ?? "");
      setTargetAppPkg(existing.targetApp?.androidPkg ?? "");
      setTargetAppIosBundleId(existing.targetApp?.iosBundleId ?? "");
      setTags([...(existing.tags ?? [])]);
      setParamsJson(existing.params ? JSON.stringify(existing.params, null, 2) : "");
      setTriggerMode(existing.triggerMode ?? "standard");
      setDefaultInQueue(existing.defaultInQueue === true);
      setEditingIsSuite(Boolean(existing.entries && existing.entries.length > 0));
      setPlatforms(existing.platforms ?? []);
      setPermissions([...(existing.permissions ?? existing.manifest.permissions)]);
      const existingAccountEnv = existing.accountEnv ?? "";
      setAccountEnv(existingAccountEnv);
      setAllowedEnvText(
        (existing.allowedEnv ?? []).filter((n) => n !== existingAccountEnv).join(", "),
      );
      setEditorOpen(true);

      setLoadingEditorFiles(true);
      void api
        .getScriptFiles(existing.scriptId)
        .then((res) => {
          const nextEntry = res.entry || resolvedEntry;
          setEntryPath(nextEntry);
          setScriptLang(/\.(?:js|mjs)$/i.test(nextEntry) ? "js" : "ts");
          if (res.files.length > 0) {
            setEditorFiles(res.files);
            setActiveFilePath(
              res.files.some((f) => f.path === nextEntry)
                ? nextEntry
                : (res.files[0]?.path ?? nextEntry),
            );
          }
          setEditorAssets(res.assets ?? []);
        })
        .catch(() => {
          // 读取失败时保留已展示的单文件回退内容
        })
        .finally(() => {
          setLoadingEditorFiles(false);
        });
    } else {
      const defaultHeadless = isHeadlessMode || devices.length === 0;
      setEditingExisting(false);
      setLoadingEditorFiles(false);
      setScriptId(`custom.script_${Date.now().toString(36)}`);
      setScriptName(t("scripts.toast.newScriptDefaultName"));
      setVersion("1.0.0");
      setMinPilotVersion("");
      setScriptLang("ts");
      setEntryPath("index.ts");
      setEditorFiles([
        {
          path: "index.ts",
          content: defaultHeadless
            ? buildDefaultHeadlessTemplate(t)
            : buildDefaultScriptTemplate(t),
        },
      ]);
      setActiveFilePath("index.ts");
      setEditorAssets([]);
      setDescription("");
      setTimeoutMs("30000");
      setAuthor("me");
      setAuthorUrl("");
      setRepository("");
      setTargetAppName("");
      setTargetAppPkg("");
      setTargetAppIosBundleId("");
      setTags([]);
      setParamsJson("");
      setTriggerMode("standard");
      setDefaultInQueue(false);
      setEditingIsSuite(false);
      setPlatforms(defaultHeadless ? ["headless"] : resolveDefaultDevicePlatforms(runnableDevices));
      setPermissions(defaultHeadless ? [...DEFAULT_HEADLESS_PERMS] : [...DEFAULT_DEVICE_PERMS]);
      setAccountEnv("");
      setAllowedEnvText(defaultHeadless ? "MONITOR_URL" : "");
      setEditorOpen(true);
    }
  };

  const openEditorFromImport = (draft: HttpImportGeneratedDraft) => {
    setEditorError(null);
    setEditorFieldError(null);
    setSavingEditor(false);
    setEditingExisting(false);
    setLoadingEditorFiles(false);
    const resolvedEntry = draft.manifest.entry || "index.ts";
    setScriptId(draft.manifest.id);
    setScriptName(draft.manifest.name);
    setVersion(draft.manifest.version || "1.0.0");
    setMinPilotVersion("");
    setScriptLang(/\.(?:js|mjs)$/i.test(resolvedEntry) ? "js" : "ts");
    setEntryPath(resolvedEntry);
    setEditorFiles([{ path: resolvedEntry, content: draft.sourceCode }]);
    setActiveFilePath(resolvedEntry);
    setEditorAssets([]);
    setDescription(draft.manifest.description ?? "");
    setTimeoutMs(String(draft.manifest.timeoutMs ?? 30_000));
    setAuthor("me");
    setAuthorUrl("");
    setRepository("");
    setTargetAppName("");
    setTargetAppPkg("");
    setTargetAppIosBundleId("");
    setTags([]);
    setParamsJson("");
    setTriggerMode(draft.manifest.triggerMode ?? "standard");
    setDefaultInQueue(false);
    setEditingIsSuite(false);
    setPlatforms(draft.manifest.platforms ?? ["headless"]);
    setPermissions([...draft.manifest.permissions]);
    const importedAccountEnv = draft.manifest.accountEnv ?? "";
    setAccountEnv(importedAccountEnv);
    setAllowedEnvText(
      (draft.manifest.allowedEnv ?? []).filter((n) => n !== importedAccountEnv).join(", "),
    );
    setEditorOpen(true);
  };

  const handleApplyScriptMode = (mode: "device" | "headless") => {
    const effectiveMode = isHeadlessMode ? "headless" : mode;
    const currentlyHeadless = isHeadlessOnly(platforms);
    if ((effectiveMode === "headless") === currentlyHeadless) {
      return;
    }
    const nextPlatforms: ScriptPlatformItem[] =
      effectiveMode === "headless" ? ["headless"] : resolveDefaultDevicePlatforms(runnableDevices);
    const deviceTpl = buildDefaultScriptTemplate(t).trim();
    const headlessTpl = buildDefaultHeadlessTemplate(t).trim();
    const entryFile = editorFiles.find((f) => f.path === entryPath);
    const curEntryTrimmed = entryFile?.content.trim() ?? "";
    const isPristineTemplate =
      editorFiles.length === 1 &&
      (!curEntryTrimmed || curEntryTrimmed === deviceTpl || curEntryTrimmed === headlessTpl);

    setPlatforms(nextPlatforms);
    setPermissions((prev) => {
      if (samePermSet(prev, DEFAULT_DEVICE_PERMS) || samePermSet(prev, DEFAULT_HEADLESS_PERMS)) {
        return effectiveMode === "headless"
          ? [...DEFAULT_HEADLESS_PERMS]
          : [...DEFAULT_DEVICE_PERMS];
      }
      if (effectiveMode === "headless") {
        return prev.filter((p) => !DEVICE_ONLY_PERMS.has(p));
      }
      return prev;
    });
    if (effectiveMode === "headless" && !accountEnv.trim() && !allowedEnvText.trim()) {
      setAllowedEnvText("MONITOR_URL");
    } else if (
      effectiveMode === "device" &&
      !accountEnv.trim() &&
      allowedEnvText.trim() === "MONITOR_URL"
    ) {
      setAllowedEnvText("");
    }
    setEditorFiles((prev) =>
      prev.map((f) => {
        if (f.path !== entryPath) return f;
        const cur = f.content.trim();
        if (!cur || cur === deviceTpl || cur === headlessTpl) {
          return {
            ...f,
            content:
              effectiveMode === "headless"
                ? buildDefaultHeadlessTemplate(t)
                : buildDefaultScriptTemplate(t),
          };
        }
        return f;
      }),
    );
    if (isPristineTemplate) {
      setBaselineSeq((n) => n + 1);
    }
  };

  const handleScriptLangChange = (nextLang: "ts" | "js") => {
    const oldEntry = entryPath;
    const nextEntry = oldEntry.replace(/\.(?:ts|mts|js|mjs)$/i, nextLang === "js" ? ".js" : ".ts");
    const finalEntry =
      nextEntry === oldEntry ? (nextLang === "js" ? "index.js" : "index.ts") : nextEntry;
    if (finalEntry !== oldEntry && editorFiles.some((f) => f.path === finalEntry)) {
      pushToast(t("scripts.toast.errLangSwitchCollision", { path: finalEntry }), {
        tone: "warn",
      });
      return;
    }
    setScriptLang(nextLang);
    if (finalEntry === oldEntry) return;
    setEntryPath(finalEntry);
    setEditorFiles((prev) =>
      prev.map((f) => {
        if (f.path !== oldEntry) return f;
        return { path: finalEntry, content: f.content };
      }),
    );
    if (activeFilePath === oldEntry) {
      setActiveFilePath(finalEntry);
    }
  };

  const handleUpdateFileContent = (path: string, content: string) => {
    setEditorFiles((prev) => prev.map((f) => (f.path === path ? { ...f, content } : f)));
    setEditorError((prev) => (prev ? null : prev));
  };

  const handleAddEditorFile = (rawPath: string): string | null => {
    const clean = rawPath.trim().replace(/\\/g, "/");
    if (!clean) return t("scripts.toast.errEmptyFile");
    if (
      clean.startsWith("/") ||
      clean.endsWith("/") ||
      clean.split("/").some((p) => !p || p === "." || p === "..")
    ) {
      return t("scripts.toast.errInvalidPath");
    }
    if (clean === "manifest.json" || clean === "bundle.mjs" || clean === ".pilot-install.json") {
      return t("scripts.toast.errReservedFile");
    }
    if (!/\.(?:ts|mts|cts|js|mjs|cjs|json|md|txt|ya?ml)$/i.test(clean)) {
      return t("scripts.toast.errUnsupportedExt");
    }
    if (editorFiles.some((f) => f.path === clean)) {
      return t("scripts.toast.errFileExists", { path: clean });
    }
    const defaultBody = /\.json$/i.test(clean) ? "{\n  \n}\n" : `// ${clean}\n`;
    setEditorFiles((prev) => [...prev, { path: clean, content: defaultBody }]);
    setActiveFilePath(clean);
    return null;
  };

  const handleDeleteEditorFile = (path: string) => {
    if (path === entryPath) return;
    setEditorFiles((prev) => {
      const next = prev.filter((f) => f.path !== path);
      if (activeFilePath === path) {
        setActiveFilePath(next[0]?.path ?? entryPath);
      }
      return next;
    });
  };

  const handleFormatParamsJson = () => {
    const raw = paramsJson.trim();
    if (!raw) return;
    try {
      const parsed = JSON.parse(raw) as unknown;
      setParamsJson(JSON.stringify(parsed, null, 2));
      setEditorError(null);
    } catch (err) {
      setEditorError(
        t("scripts.toast.errFormatParams", {
          detail: err instanceof Error ? err.message : String(err),
        }),
      );
    }
  };

  const saveScript = async (opts?: { dryRun?: boolean }) => {
    setEditorError(null);
    setEditorFieldError(null);
    const cleanId = scriptId.trim();
    if (!cleanId || !SCRIPT_ID_RE.test(cleanId)) {
      const msg = t("scripts.toast.errInvalidScriptId");
      setEditorError(msg);
      setEditorFieldError({ field: "scriptId", message: msg });
      setFocusTabReq((prev) => ({ tab: "meta", seq: (prev?.seq ?? 0) + 1 }));
      return;
    }
    const cleanVersion = version.trim() || "1.0.0";
    if (!isValidSemver(cleanVersion)) {
      const msg = t("scripts.toast.errInvalidVersion");
      setEditorError(msg);
      setEditorFieldError({ field: "version", message: msg });
      setFocusTabReq((prev) => ({ tab: "meta", seq: (prev?.seq ?? 0) + 1 }));
      return;
    }
    const cleanMinPilotVersion = minPilotVersion.trim();
    if (cleanMinPilotVersion && !isValidSemver(cleanMinPilotVersion)) {
      const msg = t("scripts.toast.errMinPilotVersion");
      setEditorError(msg);
      setEditorFieldError({ field: "minPilotVersion", message: msg });
      setFocusTabReq((prev) => ({ tab: "meta", seq: (prev?.seq ?? 0) + 1 }));
      return;
    }
    const parsedTimeout = Number(timeoutMs.trim());
    if (!Number.isFinite(parsedTimeout) || parsedTimeout < 1000 || parsedTimeout > 3_600_000) {
      const msg = t("scripts.toast.errTimeoutRange");
      setEditorError(msg);
      setEditorFieldError({ field: "timeoutMs", message: msg });
      setFocusTabReq((prev) => ({ tab: "meta", seq: (prev?.seq ?? 0) + 1 }));
      return;
    }

    let parsedParams: ScriptParamsSchema | undefined;
    const rawParams = paramsJson.trim();
    if (rawParams) {
      try {
        const obj = JSON.parse(rawParams) as unknown;
        if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
          setEditorError(t("scripts.toast.errParamsObject"));
          setFocusTabReq((prev) => ({ tab: "params", seq: (prev?.seq ?? 0) + 1 }));
          return;
        }
        parsedParams = obj as ScriptParamsSchema;
      } catch (err) {
        setEditorError(
          t("scripts.toast.errParamsInvalid", {
            detail: err instanceof Error ? err.message : String(err),
          }),
        );
        setFocusTabReq((prev) => ({ tab: "params", seq: (prev?.seq ?? 0) + 1 }));
        return;
      }
    }

    const cleanName = scriptName.trim() || cleanId;
    const cleanAppName = targetAppName.trim();
    const cleanAndroidPkg = targetAppPkg.trim();
    const cleanIosBundleId = targetAppIosBundleId.trim();
    const targetApp =
      cleanAppName || cleanAndroidPkg || cleanIosBundleId
        ? {
            id:
              (cleanAppName || cleanAndroidPkg || cleanIosBundleId)
                .toLowerCase()
                .replace(/[^a-z0-9._-]+/g, "") || "custom-app",
            name: cleanAppName || cleanAndroidPkg || cleanIosBundleId,
            androidPkg: cleanAndroidPkg || undefined,
            iosBundleId: cleanIosBundleId || undefined,
          }
        : undefined;

    const entryFileObj = editorFiles.find((f) => f.path === entryPath) ?? editorFiles[0];
    const resolvedEntry = entryFileObj?.path ?? entryPath;
    const entrySource = entryFileObj?.content ?? "";

    setSavingEditor(true);
    try {
      const cleanAccountEnv = accountEnv.trim();
      const parsedAllowedEnv = Array.from(
        new Set(
          allowedEnvText
            .split(/[\s,，;；]+/)
            .map((v) => v.trim())
            .filter(Boolean),
        ),
      );
      const saved = await api.saveScript({
        scriptId: cleanId,
        name: cleanName,
        version: cleanVersion,
        minPilotVersion: cleanMinPilotVersion,
        entry: resolvedEntry,
        runtime: "L2-subprocess",
        sourceCode: entrySource,
        files: editorFiles,
        description: description.trim() || undefined,
        timeoutMs: Math.round(parsedTimeout),
        author: author.trim() || undefined,
        authorUrl: authorUrl.trim() || undefined,
        repository: repository.trim() || undefined,
        targetApp,
        tags: tags.length > 0 ? tags : undefined,
        triggerMode,
        ...(editingIsSuite ? {} : { defaultInQueue }),
        platforms: platforms.length > 0 ? platforms : undefined,
        permissions,
        accountEnv: cleanAccountEnv,
        allowedEnv: parsedAllowedEnv,
        params: parsedParams,
      });

      if (opts?.dryRun) {
        const compatibleCandidates = isHeadlessOnly(platforms)
          ? []
          : [
              ...effectiveDevices.filter((d) => supportsDevicePlatform(platforms, d)),
              ...runnableDevices.filter((d) => supportsDevicePlatform(platforms, d)),
            ];
        const compatibleDevice =
          compatibleCandidates.find((d) => d.connectionStatus === "online") ??
          (supportsHeadless(platforms) ? undefined : compatibleCandidates[0]);
        const useHeadlessDryRun = !compatibleDevice && supportsHeadless(platforms);
        if (!compatibleDevice && !useHeadlessDryRun) {
          pushToast(t("scripts.toast.savedNoDryRunDevice"), { tone: "warn" });
          setEditorOpen(false);
          navigate("automation", "installed");
          await onReload();
          return;
        }
        const dryParams = parsedParams ? buildDefaultScriptParams(parsedParams) : undefined;
        const runRes = await api.runScript(saved.item.scriptId, {
          ...(useHeadlessDryRun || !compatibleDevice
            ? { targetKind: "headless" as const, targetId: DEFAULT_HEADLESS_POOL_ID }
            : { targetKind: "device" as const, targetId: compatibleDevice.deviceId }),
          dryRun: true,
          ...(dryParams ? { params: dryParams } : {}),
        });
        pushToast(t("scripts.toast.savedAndDryRun", { name: cleanName }), {
          tone: "success",
          detail:
            useHeadlessDryRun || !compatibleDevice
              ? t("schedules.headlessBadge")
              : compatibleDevice.name,
        });
        setEditorOpen(false);
        navigate("automation", "installed");
        await Promise.all([onReload(), refreshStatus()]);
        if (runRes.item?.runId) {
          openMonitor(runRes.item.runId);
        }
        return;
      }

      pushToast(t("scripts.toast.saved"), { tone: "success" });
      setEditingExisting(true);
      setSavedSeq((n) => n + 1);
      await onReload();
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      setEditorError(detail);
      pushToast(t("scripts.toast.saveFailed"), { tone: "danger", detail });
    } finally {
      setSavingEditor(false);
    }
  };

  return {
    openEditor,
    openEditorFromImport,
    editorModalProps: {
      open: editorOpen,
      onClose: () => setEditorOpen(false),
      editingExisting,
      loadingFiles: loadingEditorFiles,
      saving: savingEditor,
      canDryRun:
        (!isHeadlessOnly(platforms) &&
          runnableDevices.some((d) => supportsDevicePlatform(platforms, d))) ||
        supportsHeadless(platforms),
      editorError,
      fieldError: editorFieldError,
      onClearEditorError: () => {
        setEditorError(null);
        setEditorFieldError(null);
      },
      savedSeq,
      baselineSeq,
      focusTabReq,
      scriptId,
      onScriptIdChange: (v: string) => {
        setScriptId(v);
        setEditorFieldError((prev) => (prev?.field === "scriptId" ? null : prev));
      },
      scriptName,
      onScriptNameChange: setScriptName,
      version,
      onVersionChange: (v: string) => {
        setVersion(v);
        setEditorFieldError((prev) => (prev?.field === "version" ? null : prev));
      },
      onBumpVersion: () => {
        setVersion((v) => bumpPatchVersion(v));
        setEditorFieldError((prev) => (prev?.field === "version" ? null : prev));
      },
      minPilotVersion,
      onMinPilotVersionChange: (v: string) => {
        setMinPilotVersion(v);
        setEditorFieldError((prev) => (prev?.field === "minPilotVersion" ? null : prev));
      },
      scriptLang,
      onScriptLangChange: handleScriptLangChange,
      entryPath,
      files: editorFiles,
      activeFilePath,
      onSelectFile: setActiveFilePath,
      onUpdateFileContent: handleUpdateFileContent,
      onAddFile: handleAddEditorFile,
      onDeleteFile: handleDeleteEditorFile,
      assets: editorAssets,
      onAssetsChanged: (targetScriptId: string, nextAssets: ScriptEditorAsset[]) => {
        if (targetScriptId === scriptId) {
          setEditorAssets(nextAssets);
        }
      },
      description,
      onDescriptionChange: setDescription,
      timeoutMs,
      onTimeoutMsChange: (v: string) => {
        setTimeoutMs(v);
        setEditorFieldError((prev) => (prev?.field === "timeoutMs" ? null : prev));
      },
      author,
      onAuthorChange: setAuthor,
      authorUrl,
      onAuthorUrlChange: setAuthorUrl,
      repository,
      onRepositoryChange: setRepository,
      targetAppName,
      onTargetAppNameChange: setTargetAppName,
      targetAppPkg,
      onTargetAppPkgChange: setTargetAppPkg,
      targetAppIosBundleId,
      onTargetAppIosBundleIdChange: setTargetAppIosBundleId,
      triggerMode,
      onTriggerModeChange: setTriggerMode,
      defaultInQueue,
      onDefaultInQueueChange: setDefaultInQueue,
      isSuite: editingIsSuite,
      platforms,
      onPlatformsChange: setPlatforms,
      permissions,
      onPermissionsChange: setPermissions,
      accountEnv,
      onAccountEnvChange: setAccountEnv,
      allowedEnvText,
      onAllowedEnvTextChange: setAllowedEnvText,
      permissionOptions,
      paramsJson,
      onParamsJsonChange: setParamsJson,
      onFormatParamsJson: handleFormatParamsJson,
      onApplyScriptMode: handleApplyScriptMode,
      onSave: (opts?: { dryRun?: boolean }) => void saveScript(opts),
    },
  };
}
