import { Check, Copy, FileCode2, Search, ShieldAlert } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { type StaticMessageKey, useI18n } from "../../lib/i18n/index.js";
import { useAppStore } from "../../lib/store.js";
import { Badge, Button, Card, FilterChip } from "../ui/index.js";
import {
  API_DOCS_EN,
  COOLDOWN_EXAMPLE_EN,
  MULTI_ENTRY_CODE_EN,
  MULTI_ENTRY_MANIFEST_EN,
} from "./scriptApiDocs.en-US.js";

export interface ParamRow {
  name: string;
  type: string;
  required: boolean;
  requiredScope?: string;
  defaultVal?: string;
  desc: string;
}

export interface ReturnRow {
  field: string;
  type: string;
  desc: string;
}

export interface ApiMethodDoc {
  id: string;
  category: "lifecycle" | "device" | "screen" | "runtime";
  title: string;
  signature: string;
  permission?: string;
  sensitive?: boolean;
  summary: string;
  notes?: string;
  params: ParamRow[];
  returns: ReturnRow[];
  example: string;
}

type ZhDocsModule = typeof import("./scriptApiDocs.zh-CN.js");
let cachedZhDocs: ZhDocsModule | null = null;

const API_CATEGORIES: Array<{ id: string; labelKey: StaticMessageKey }> = [
  { id: "all", labelKey: "scripts.docs.catAll" },
  { id: "lifecycle", labelKey: "scripts.docs.catLifecycle" },
  { id: "device", labelKey: "scripts.docs.catDevice" },
  { id: "screen", labelKey: "scripts.docs.catScreen" },
  { id: "runtime", labelKey: "scripts.docs.catRuntime" },
];

export function ScriptApiDocs({ onCopySuccess }: { onCopySuccess: (msg: string) => void }) {
  const { t, locale } = useI18n();
  const { isHeadlessMode } = useAppStore();
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState("all");
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [zhDocs, setZhDocs] = useState<ZhDocsModule | null>(cachedZhDocs);

  const visibleCategories = useMemo(
    () =>
      isHeadlessMode
        ? API_CATEGORIES.filter((c) => c.id !== "device" && c.id !== "screen")
        : API_CATEGORIES,
    [isHeadlessMode],
  );

  useEffect(() => {
    if (isHeadlessMode && (category === "device" || category === "screen")) {
      setCategory("all");
    }
  }, [isHeadlessMode, category]);

  useEffect(() => {
    if (locale !== "zh-CN" || cachedZhDocs) return;
    let active = true;
    void import("./scriptApiDocs.zh-CN.js").then((mod) => {
      cachedZhDocs = mod;
      if (active) setZhDocs(mod);
    });
    return () => {
      active = false;
    };
  }, [locale]);

  // 默认以英文文档为基准，仅在中文界面下按需切换至懒加载的中文文档
  const activeDocs = locale === "zh-CN" && zhDocs ? zhDocs.API_DOCS_ZH : API_DOCS_EN;
  const activeCooldownExample =
    locale === "zh-CN" && zhDocs ? zhDocs.COOLDOWN_EXAMPLE_ZH : COOLDOWN_EXAMPLE_EN;
  const activeMultiManifest =
    locale === "zh-CN" && zhDocs ? zhDocs.MULTI_ENTRY_MANIFEST_ZH : MULTI_ENTRY_MANIFEST_EN;
  const activeMultiCode =
    locale === "zh-CN" && zhDocs ? zhDocs.MULTI_ENTRY_CODE_ZH : MULTI_ENTRY_CODE_EN;

  const formatRequiredLabel = (p: ParamRow) => {
    const base = p.required ? t("scripts.docs.requiredBadge") : t("scripts.docs.optionalBadge");
    return p.requiredScope ? `${base} (${p.requiredScope})` : base;
  };

  const filteredDocs = useMemo(() => {
    const q = search.trim().toLowerCase();
    return activeDocs.filter((doc) => {
      if (
        isHeadlessMode &&
        (doc.category === "device" ||
          doc.category === "screen" ||
          doc.id === "runtime.waitForHuman")
      ) {
        return false;
      }
      if (category !== "all" && doc.category !== category) return false;
      if (!q) return true;
      const hay =
        `${doc.title} ${doc.signature} ${doc.summary} ${doc.permission ?? ""} ${doc.params.map((p) => p.name + p.desc).join(" ")}`.toLowerCase();
      return hay.includes(q);
    });
  }, [activeDocs, category, isHeadlessMode, search]);

  const copyText = (id: string, text: string) => {
    void navigator.clipboard?.writeText(text);
    setCopiedId(id);
    onCopySuccess(t("scripts.docs.copied"));
    window.setTimeout(() => {
      setCopiedId((cur) => (cur === id ? null : cur));
    }, 1500);
  };

  return (
    <div className="pl-stack pl-stack-lg">
      <Card title={t("scripts.docs.searchCardTitle")}>
        <div className="pl-stack">
          <div className="pl-grid pl-grid-2" style={{ alignItems: "start" }}>
            <label className="pl-field">
              <span className="pl-label">{t("scripts.docs.searchLabel")}</span>
              <div className="pl-relative">
                <Search
                  size={15}
                  className="muted"
                  style={{
                    position: "absolute",
                    left: 11,
                    top: "50%",
                    transform: "translateY(-50%)",
                    pointerEvents: "none",
                  }}
                />
                <input
                  className="pl-input"
                  style={{ paddingLeft: 34 }}
                  placeholder={t("scripts.docs.searchPlaceholder")}
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
              </div>
            </label>
            <div className="pl-field">
              <span className="pl-label">{t("scripts.docs.categoryLabel")}</span>
              <div
                className="pl-row"
                style={{ flexWrap: "wrap", gap: 6, minHeight: 38, alignItems: "center" }}
              >
                {visibleCategories.map((cat) => (
                  <FilterChip
                    key={cat.id}
                    active={category === cat.id}
                    onClick={() => setCategory(cat.id)}
                  >
                    {t(cat.labelKey)}
                  </FilterChip>
                ))}
              </div>
            </div>
          </div>

          <div
            style={{
              padding: 12,
              borderRadius: 10,
              background: "var(--bg-elevated)",
              border: "1px solid var(--border-subtle)",
              fontSize: "var(--text-sm)",
            }}
          >
            <strong>{t("scripts.docs.sandboxTitle")}</strong> {t("scripts.docs.sandboxBody1")}{" "}
            <code className="mono">--permission</code> {t("scripts.docs.sandboxBody2")}{" "}
            <code className="mono">ctx</code> {t("scripts.docs.sandboxBody3")}{" "}
            <code className="mono">manifest.json</code> {t("scripts.docs.sandboxBody4")}{" "}
            <code className="mono">permissions</code> {t("scripts.docs.sandboxBody5")}{" "}
            <code className="mono">PERMISSION_DENIED</code>.
          </div>
        </div>
      </Card>

      {filteredDocs.map((doc) => (
        <Card
          key={doc.id}
          className="pl-api-doc-card"
          title={
            <span className="pl-row pl-flex-nowrap pl-items-start pl-gap-1-5">
              <FileCode2 size={16} style={{ flexShrink: 0, marginTop: 2 }} />
              <span>{doc.title}</span>
            </span>
          }
          action={
            doc.permission ? (
              <Badge tone={doc.sensitive ? "danger" : "info"}>
                {doc.sensitive && <ShieldAlert size={11} style={{ flexShrink: 0 }} />}{" "}
                {t("scripts.docs.permissionBadge", { permission: doc.permission })}
              </Badge>
            ) : (
              <Badge tone="success">{t("scripts.docs.noPermissionBadge")}</Badge>
            )
          }
        >
          <div className="pl-stack">
            <pre
              className="pl-log-box mono"
              style={{
                whiteSpace: "pre-wrap",
                maxHeight: "none",
                margin: 0,
                padding: "8px 12px",
                color: "var(--accent-primary)",
              }}
            >
              {doc.signature}
            </pre>

            <div className="secondary pl-text-base">{doc.summary}</div>

            {doc.params.length > 0 && (
              <div>
                <div className="pl-font-semibold pl-mb-1-5 pl-text-sm">
                  {t("scripts.docs.paramsHeading")}
                </div>
                <div className="pl-table-wrap pl-desktop-table">
                  <table className="pl-table">
                    <thead>
                      <tr>
                        <th>{t("scripts.docs.colParam")}</th>
                        <th>{t("scripts.docs.colType")}</th>
                        <th>{t("scripts.docs.colRequired")}</th>
                        <th>{t("scripts.docs.colDefault")}</th>
                        <th>{t("scripts.docs.colDesc")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {doc.params.map((p) => (
                        <tr key={p.name}>
                          <td className="mono pl-font-semibold">{p.name}</td>
                          <td className="mono pl-text-xs">{p.type}</td>
                          <td>
                            <Badge tone={p.required ? "amber" : "neutral"}>
                              {formatRequiredLabel(p)}
                            </Badge>
                          </td>
                          <td className="mono muted">{p.defaultVal ?? "—"}</td>
                          <td>{p.desc}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="pl-mobile-cards">
                  {doc.params.map((p) => (
                    <div key={p.name} className="pl-api-doc-field-card">
                      <div className="pl-row pl-gap-1-5 pl-flex-wrap">
                        <code className="mono pl-font-semibold pl-text-sm">{p.name}</code>
                        <Badge tone={p.required ? "amber" : "neutral"}>
                          {formatRequiredLabel(p)}
                        </Badge>
                        {p.defaultVal && (
                          <span className="mono muted pl-text-xs">
                            {t("scripts.docs.colDefault")}: {p.defaultVal}
                          </span>
                        )}
                      </div>
                      <code className="pl-api-doc-type mono">{p.type}</code>
                      <div className="pl-api-doc-desc">{p.desc}</div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div>
              <div className="pl-font-semibold pl-mb-1-5 pl-text-sm">
                {t("scripts.docs.returnsHeading")}
              </div>
              <div className="pl-table-wrap pl-desktop-table">
                <table className="pl-table">
                  <thead>
                    <tr>
                      <th>{t("scripts.docs.colReturn")}</th>
                      <th>{t("scripts.docs.colType")}</th>
                      <th>{t("scripts.docs.colDesc")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {doc.returns.map((r) => (
                      <tr key={r.field}>
                        <td className="mono pl-font-semibold">{r.field}</td>
                        <td className="mono pl-text-xs">{r.type}</td>
                        <td>{r.desc}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="pl-mobile-cards">
                {doc.returns.map((r) => (
                  <div key={r.field} className="pl-api-doc-field-card">
                    <code className="mono pl-font-semibold pl-text-sm">{r.field}</code>
                    <code className="pl-api-doc-type mono">{r.type}</code>
                    <div className="pl-api-doc-desc">{r.desc}</div>
                  </div>
                ))}
              </div>
            </div>

            <div>
              <div className="pl-between pl-mb-1-5">
                <span className="pl-font-semibold pl-text-sm">
                  {t("scripts.docs.exampleHeading")}
                </span>
                <Button size="sm" onClick={() => copyText(doc.id, doc.example)}>
                  {copiedId === doc.id ? <Check size={12} /> : <Copy size={12} />}{" "}
                  {copiedId === doc.id
                    ? t("scripts.docs.copiedBtn")
                    : t("scripts.docs.copyCodeBtn")}
                </Button>
              </div>
              <pre
                className="pl-log-box mono"
                style={{ whiteSpace: "pre-wrap", maxHeight: "none", margin: 0 }}
              >
                {doc.example}
              </pre>
            </div>
          </div>
        </Card>
      ))}

      <Card title={t("scripts.docs.cooldownCardTitle")}>
        <div className="pl-stack pl-stack-md">
          <p className="secondary pl-m-0 pl-text-base">
            {t("scripts.docs.cooldownIntro1")} <code className="mono">run(ctx)</code>{" "}
            {t("scripts.docs.cooldownIntro2")} <code className="mono">nextRunAfterSec</code>{" "}
            {t("scripts.docs.cooldownIntro3")} <code className="mono">nextRunAt</code>{" "}
            {t("scripts.docs.cooldownIntro4")}
          </p>
          {(() => {
            const cooldownFields = [
              {
                field: "status",
                type: "'done' | 'waiting' | 'claimed' | 'blocked' | 'skipped'",
                desc: t("scripts.docs.cooldownStatusDesc"),
              },
              {
                field: "nextRunAfterSec",
                type: "number",
                desc: t("scripts.docs.cooldownAfterSecDesc"),
              },
              {
                field: "nextRunAt",
                type: "number",
                desc: t("scripts.docs.cooldownAtDesc"),
              },
              {
                field: "reason / summary",
                type: "string",
                desc: t("scripts.docs.cooldownReasonDesc"),
              },
            ];
            return (
              <>
                <div className="pl-table-wrap pl-desktop-table">
                  <table className="pl-table">
                    <thead>
                      <tr>
                        <th>{t("scripts.docs.colField")}</th>
                        <th>{t("scripts.docs.colType")}</th>
                        <th>{t("scripts.docs.colDesc")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {cooldownFields.map((item) => (
                        <tr key={item.field}>
                          <td className="mono">{item.field}</td>
                          <td className="mono">{item.type}</td>
                          <td>{item.desc}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="pl-mobile-cards">
                  {cooldownFields.map((item) => (
                    <div key={item.field} className="pl-api-doc-field-card">
                      <code className="mono pl-font-semibold pl-text-sm">{item.field}</code>
                      <code className="pl-api-doc-type mono">{item.type}</code>
                      <div className="pl-api-doc-desc">{item.desc}</div>
                    </div>
                  ))}
                </div>
              </>
            );
          })()}
          <pre
            className="pl-log-box mono"
            style={{ whiteSpace: "pre-wrap", maxHeight: "none", margin: 0 }}
          >
            {activeCooldownExample}
          </pre>
        </div>
      </Card>

      <Card title={t("scripts.docs.multiEntryCardTitle")}>
        <div className="pl-stack">
          <p className="secondary pl-m-0 pl-text-base">
            {t("scripts.docs.multiEntryIntro1")}
            <strong>{t("scripts.docs.multiEntryIntroStrong")}</strong>
            {t("scripts.docs.multiEntryIntro2")} <code className="mono">manifest.json</code>{" "}
            {t("scripts.docs.multiEntryIntro3")} <code className="mono">targetApp</code>{" "}
            {t("scripts.docs.multiEntryIntro4")} <code className="mono">entries[]</code>
            {t("scripts.docs.multiEntryIntro5")}
          </p>
          <div className="pl-grid pl-grid-2">
            <div>
              <div className="pl-between pl-mb-1-5">
                <strong>manifest.json</strong>
                <Button size="sm" onClick={() => copyText("manifest", activeMultiManifest)}>
                  {copiedId === "manifest" ? <Check size={12} /> : <Copy size={12} />}{" "}
                  {t("scripts.docs.copyBtn")}
                </Button>
              </div>
              <pre
                className="pl-log-box mono"
                style={{ whiteSpace: "pre-wrap", maxHeight: "none", margin: 0 }}
              >
                {activeMultiManifest}
              </pre>
            </div>
            <div>
              <div className="pl-between pl-mb-1-5">
                <strong>index.ts</strong>
                <Button size="sm" onClick={() => copyText("multicode", activeMultiCode)}>
                  {copiedId === "multicode" ? <Check size={12} /> : <Copy size={12} />}{" "}
                  {t("scripts.docs.copyBtn")}
                </Button>
              </div>
              <pre
                className="pl-log-box mono"
                style={{ whiteSpace: "pre-wrap", maxHeight: "none", margin: 0 }}
              >
                {activeMultiCode}
              </pre>
            </div>
          </div>
          <div
            style={{
              padding: 12,
              borderRadius: 10,
              background: "var(--bg-elevated)",
              border: "1px solid var(--border-subtle)",
              fontSize: "var(--text-sm)",
            }}
          >
            <strong>{t("scripts.docs.manifestNotesTitle")}</strong>
            <ul style={{ margin: "6px 0 0", paddingLeft: 18 }}>
              <li>
                <code className="mono">
                  platforms?: (&quot;android&quot; | &quot;ios&quot; | &quot;headless&quot;)[]
                </code>
                {t("scripts.docs.manifestNotePlatforms")}
              </li>
              <li>
                <code className="mono">
                  taskKinds?: Array&lt;&#123; id: string; label: string &#125;&gt;
                </code>
                {t("scripts.docs.manifestNoteTaskKinds")}
              </li>
              <li>
                <strong>{t("scripts.docs.manifestNoteUpgradeStrong")}</strong>
                {t("scripts.docs.manifestNoteUpgrade1")} <code className="mono">id</code>{" "}
                {t("scripts.docs.manifestNoteUpgrade2")}
              </li>
            </ul>
          </div>
          <div
            style={{
              padding: 12,
              borderRadius: 10,
              background: "var(--bg-elevated)",
              border: "1px solid var(--border-subtle)",
              fontSize: "var(--text-sm)",
            }}
          >
            <strong>{t("scripts.docs.importGuideTitle")}</strong>
            <ul style={{ margin: "6px 0 0", paddingLeft: 18 }}>
              <li>
                <strong>{t("scripts.docs.importZipStrong")}</strong>
                {t("scripts.docs.importZip1")} <code className="mono">.zip</code>
                {t("scripts.docs.importZip2")} <code className="mono">manifest.json</code>{" "}
                {t("scripts.docs.importZip3")}
              </li>
              <li>
                <strong>{t("scripts.docs.importMarketStrong")}</strong>
                {t("scripts.docs.importMarket1")} <code className="mono">index.json</code>{" "}
                {t("scripts.docs.importMarket2")}
              </li>
            </ul>
          </div>
        </div>
      </Card>
    </div>
  );
}
