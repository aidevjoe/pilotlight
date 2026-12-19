import type { WebPushSubscriptionPublicView } from "@pilot/contracts";
import { Bell, BellOff, Check, Pencil, Smartphone, Trash2, X } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { api } from "../../lib/api/client.js";
import { useI18n } from "../../lib/i18n/index.js";
import { useAppStore } from "../../lib/store.js";
import {
  Badge,
  Button,
  Card,
  ConfirmDialog,
  EmptyState,
  FormErrorBanner,
  Input,
} from "../ui/index.js";

function base64UrlToUint8Array(base64Url: string): Uint8Array<ArrayBuffer> {
  const padding = "=".repeat((4 - (base64Url.length % 4)) % 4);
  const base64 = (base64Url + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(base64);
  const buffer = new ArrayBuffer(raw.length);
  const out = new Uint8Array(buffer);
  for (let i = 0; i < raw.length; i += 1) {
    out[i] = raw.charCodeAt(i);
  }
  return out;
}

function uint8ArraysEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function maskPushEndpointLocal(endpoint: string): string {
  const trimmed = endpoint.trim();
  try {
    const parsed = new URL(trimmed);
    const tail = trimmed.length > 8 ? trimmed.slice(-6) : trimmed;
    return `${parsed.origin}/...${tail}`;
  } catch {
    if (trimmed.length <= 16) return "***";
    return `${trimmed.slice(0, 12)}...${trimmed.slice(-6)}`;
  }
}

function guessDeviceName(): string {
  if (typeof navigator === "undefined") return "Browser";
  const ua = navigator.userAgent || "";
  const os = /iPhone/i.test(ua)
    ? "iPhone"
    : /iPad/i.test(ua)
      ? "iPad"
      : /Android/i.test(ua)
        ? "Android"
        : /Macintosh|Mac OS X/i.test(ua)
          ? "macOS"
          : /Windows/i.test(ua)
            ? "Windows"
            : /Linux/i.test(ua)
              ? "Linux"
              : "Device";
  const browser = /Edg\//i.test(ua)
    ? "Edge"
    : /Chrome\//i.test(ua) && !/Chromium/i.test(ua)
      ? "Chrome"
      : /Firefox\//i.test(ua)
        ? "Firefox"
        : /Safari\//i.test(ua)
          ? "Safari"
          : "Browser";
  return `${os} · ${browser}`;
}

function detectWebPushEnv(): {
  secure: boolean;
  supported: boolean;
  iosNeedsHomeScreen: boolean;
  permission: NotificationPermission | "unsupported";
} {
  if (typeof window === "undefined" || typeof navigator === "undefined") {
    return {
      secure: false,
      supported: false,
      iosNeedsHomeScreen: false,
      permission: "unsupported",
    };
  }
  const secure = Boolean(window.isSecureContext);
  const ua = navigator.userAgent || "";
  const isIos = /iPad|iPhone|iPod/i.test(ua);
  const isStandalone =
    window.matchMedia?.("(display-mode: standalone)")?.matches === true ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true;
  const iosNeedsHomeScreen = isIos && !isStandalone;
  const supported =
    secure && "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
  const permission = typeof Notification !== "undefined" ? Notification.permission : "unsupported";
  return { secure, supported, iosNeedsHomeScreen, permission };
}

export interface WebPushCardProps {
  hasWebPushChannel: boolean;
  onChannelsChanged: () => Promise<void> | void;
  onSubscriptionsChanged?: (count: number) => void;
}

export function WebPushCard({
  hasWebPushChannel,
  onChannelsChanged,
  onSubscriptionsChanged,
}: WebPushCardProps) {
  const { t, formatDateTime } = useI18n();
  const { pushToast } = useAppStore();

  const [subs, setSubs] = useState<WebPushSubscriptionPublicView[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [currentEndpoint, setCurrentEndpoint] = useState<string | null>(null);
  const [env, setEnv] = useState(detectWebPushEnv);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState("");
  const [savingRename, setSavingRename] = useState(false);
  const [confirmDeleteSub, setConfirmDeleteSub] = useState<WebPushSubscriptionPublicView | null>(
    null,
  );

  const loadSubs = useCallback(async () => {
    try {
      const res = await api.listWebPushSubscriptions();
      setSubs(res.items);
      onSubscriptionsChanged?.(res.items.length);
    } catch {
      // ignore initial error when offline
    } finally {
      setLoading(false);
    }
  }, [onSubscriptionsChanged]);

  const syncLocalSubscription = useCallback(async () => {
    const nextEnv = detectWebPushEnv();
    setEnv(nextEnv);
    if (!nextEnv.supported) {
      setCurrentEndpoint(null);
      return;
    }
    try {
      const reg = await navigator.serviceWorker.getRegistration();
      const sub = await reg?.pushManager?.getSubscription();
      setCurrentEndpoint(sub?.endpoint ?? null);
    } catch {
      setCurrentEndpoint(null);
    }
  }, []);

  useEffect(() => {
    void Promise.all([loadSubs(), syncLocalSubscription()]);
  }, [loadSubs, syncLocalSubscription]);

  const handleEnableThisDevice = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const nextEnv = detectWebPushEnv();
      setEnv(nextEnv);
      if (!nextEnv.supported) {
        throw new Error(
          nextEnv.iosNeedsHomeScreen
            ? t("notify.webPushIosHint")
            : !nextEnv.secure
              ? t("notify.webPushHttpsRequired")
              : t("notify.webPushUnsupported"),
        );
      }

      const perm = await Notification.requestPermission();
      setEnv(detectWebPushEnv());
      if (perm !== "granted") {
        throw new Error(t("notify.webPushPermissionDenied"));
      }

      let reg = await navigator.serviceWorker.getRegistration();
      if (!reg) {
        reg = await navigator.serviceWorker.register("/sw.js");
      }
      await navigator.serviceWorker.ready;

      const { publicKey } = await api.getWebPushVapidKey();
      const expectedKey = base64UrlToUint8Array(publicKey);
      let sub = await reg.pushManager.getSubscription();
      if (sub) {
        const existingKeyBuf = sub.options?.applicationServerKey;
        const keyMatches =
          existingKeyBuf instanceof ArrayBuffer &&
          uint8ArraysEqual(new Uint8Array(existingKeyBuf), expectedKey);
        if (!keyMatches) {
          await sub.unsubscribe().catch(() => {});
          sub = null;
        }
      }
      if (!sub) {
        sub = await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: expectedKey,
        });
      }

      const json = sub.toJSON();
      const p256dh = json.keys?.p256dh;
      const auth = json.keys?.auth;
      if (!sub.endpoint || !p256dh || !auth) {
        throw new Error(t("notify.webPushInvalidSub"));
      }

      await api.subscribeWebPush({
        endpoint: sub.endpoint,
        keys: { p256dh, auth },
        label: guessDeviceName(),
        userAgent: navigator.userAgent,
      });

      if (!hasWebPushChannel) {
        await api.saveChannel({
          channelId: "ch-web-push",
          type: "web_push",
          name: t("notify.defaultWebPushName"),
          enabled: true,
          config: {},
        });
        await onChannelsChanged();
      }

      setCurrentEndpoint(sub.endpoint);
      await loadSubs();
      pushToast(t("notify.webPushSubscribedToast"), { tone: "success" });
    } catch (err) {
      pushToast(t("notify.webPushSubscribeFailed"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusy(false);
    }
  };

  const handleDisableThisDevice = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const reg = await navigator.serviceWorker.getRegistration();
      const sub = await reg?.pushManager?.getSubscription();
      const endpoint = sub?.endpoint ?? currentEndpoint;
      if (sub) {
        await sub.unsubscribe().catch(() => {});
      }
      if (endpoint) {
        await api.unsubscribeWebPush(endpoint);
      }
      setCurrentEndpoint(null);
      await loadSubs();
      pushToast(t("notify.webPushUnsubscribedToast"), { tone: "info" });
    } catch (err) {
      pushToast(t("notify.webPushUnsubscribeFailed"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusy(false);
    }
  };

  const handleSaveRename = async (id: string) => {
    const trimmed = editingName.trim();
    if (!trimmed || savingRename) return;
    setSavingRename(true);
    try {
      await api.renameWebPushSubscription(id, trimmed);
      setEditingId(null);
      await loadSubs();
      pushToast(t("notify.webPushRenamedToast"), { tone: "success" });
    } catch (err) {
      pushToast(t("notify.webPushRenameFailed"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setSavingRename(false);
    }
  };

  const handleDeleteSub = async (sub: WebPushSubscriptionPublicView) => {
    try {
      await api.deleteWebPushSubscription(sub.subscriptionId);
      if (currentEndpoint && maskPushEndpointLocal(currentEndpoint) === sub.endpointPreview) {
        const reg = await navigator.serviceWorker?.getRegistration?.().catch(() => undefined);
        const localSub = await reg?.pushManager?.getSubscription?.().catch(() => null);
        if (localSub && localSub.endpoint === currentEndpoint) {
          await localSub.unsubscribe().catch(() => {});
        }
        setCurrentEndpoint(null);
      }
      await loadSubs();
      pushToast(t("notify.webPushDeletedToast", { name: sub.label }), { tone: "info" });
    } catch (err) {
      pushToast(t("notify.webPushDeleteFailed"), {
        tone: "danger",
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const isSubscribedLocally = Boolean(currentEndpoint);

  return (
    <Card
      title={t("notify.webPushCardTitle", { count: subs.length })}
      action={
        isSubscribedLocally ? (
          <Button size="sm" disabled={busy} onClick={() => void handleDisableThisDevice()}>
            <BellOff size={13} /> {t("notify.webPushDisableBtn")}
          </Button>
        ) : (
          <Button
            size="sm"
            variant="primary"
            disabled={busy || !env.supported || env.permission === "denied"}
            onClick={() => void handleEnableThisDevice()}
          >
            <Bell size={13} />{" "}
            {busy ? t("notify.webPushEnablingBtn") : t("notify.webPushEnableBtn")}
          </Button>
        )
      }
    >
      <div className="pl-flex-col pl-gap-2-5">
        <div className="muted" style={{ fontSize: "var(--text-sm)", lineHeight: 1.5 }}>
          {t("notify.webPushDesc")}
        </div>

        {env.iosNeedsHomeScreen && (
          <FormErrorBanner
            tone="warn"
            scrollIntoView={false}
            icon={<Smartphone size={14} className="pl-diag-alert-icon" aria-hidden="true" />}
            message={t("notify.webPushIosHint")}
          />
        )}

        {!env.iosNeedsHomeScreen && !env.secure && (
          <FormErrorBanner
            tone="warn"
            scrollIntoView={false}
            icon={<BellOff size={14} className="pl-diag-alert-icon" aria-hidden="true" />}
            message={t("notify.webPushHttpsRequired")}
          />
        )}

        {env.supported && env.permission === "denied" && (
          <FormErrorBanner
            tone="danger"
            scrollIntoView={false}
            icon={<BellOff size={14} className="pl-diag-alert-icon" aria-hidden="true" />}
            message={t("notify.webPushPermissionDeniedHint")}
          />
        )}

        {!loading && subs.length === 0 ? (
          <EmptyState
            title={t("notify.webPushEmptyTitle")}
            detail={t("notify.webPushEmptyDetail")}
          />
        ) : (
          <div className="pl-flex-col pl-gap-2">
            {subs.map((sub) => {
              const isEditing = editingId === sub.subscriptionId;
              const isCurrentDevice = Boolean(
                currentEndpoint && maskPushEndpointLocal(currentEndpoint) === sub.endpointPreview,
              );
              return (
                <div
                  key={sub.subscriptionId}
                  className="pl-between"
                  style={{
                    padding: "9px 12px",
                    borderRadius: 8,
                    background: "var(--bg-elevated)",
                    border: "1px solid var(--border-subtle)",
                    gap: 10,
                  }}
                >
                  <div className="pl-min-w-0 pl-flex-1">
                    {isEditing ? (
                      <div className="pl-row pl-gap-1-5 pl-flex-nowrap">
                        <Input
                          aria-label={t("notify.webPushRenameInputAria")}
                          style={{ height: 28, fontSize: "var(--text-sm)", maxWidth: 220 }}
                          value={editingName}
                          maxLength={64}
                          onChange={(e) => setEditingName(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") void handleSaveRename(sub.subscriptionId);
                            if (e.key === "Escape") setEditingId(null);
                          }}
                        />
                        <Button
                          size="sm"
                          variant="primary"
                          iconOnly
                          disabled={savingRename || !editingName.trim()}
                          title={t("common.save")}
                          aria-label={t("common.save")}
                          onClick={() => void handleSaveRename(sub.subscriptionId)}
                        >
                          <Check size={12} />
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          iconOnly
                          title={t("common.cancel")}
                          aria-label={t("common.cancel")}
                          onClick={() => setEditingId(null)}
                        >
                          <X size={12} />
                        </Button>
                      </div>
                    ) : (
                      <div className="pl-row pl-gap-1-5 pl-flex-wrap" title={sub.endpointPreview}>
                        <strong className="pl-text-sm">{sub.label}</strong>
                        {isCurrentDevice && (
                          <Badge tone="success">{t("notify.webPushCurrentDevice")}</Badge>
                        )}
                      </div>
                    )}
                    <div className="muted tabular pl-text-xs pl-mt-0-5">
                      {sub.lastUsedAt
                        ? t("notify.webPushLastUsed", { time: formatDateTime(sub.lastUsedAt) })
                        : t("notify.webPushSubscribedAt", { time: formatDateTime(sub.createdAt) })}
                    </div>
                  </div>
                  <div className="pl-row pl-gap-1-5 pl-shrink-0 pl-flex-nowrap">
                    {!isEditing && (
                      <Button
                        size="sm"
                        iconOnly
                        title={t("notify.webPushRenameAria", { name: sub.label })}
                        aria-label={t("notify.webPushRenameAria", { name: sub.label })}
                        onClick={() => {
                          setEditingId(sub.subscriptionId);
                          setEditingName(sub.label);
                        }}
                      >
                        <Pencil size={12} />
                      </Button>
                    )}
                    <Button
                      size="sm"
                      variant="danger"
                      iconOnly
                      title={t("notify.webPushDeleteAria", { name: sub.label })}
                      aria-label={t("notify.webPushDeleteAria", { name: sub.label })}
                      onClick={() => setConfirmDeleteSub(sub)}
                    >
                      <Trash2 size={12} />
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
      <ConfirmDialog
        open={Boolean(confirmDeleteSub)}
        danger
        title={t("notify.webPushConfirmDeleteTitle", { name: confirmDeleteSub?.label ?? "" })}
        message={t("notify.webPushConfirmDeleteMsg")}
        confirmLabel={t("common.confirmDelete")}
        onClose={() => setConfirmDeleteSub(null)}
        onConfirm={() => {
          const target = confirmDeleteSub;
          setConfirmDeleteSub(null);
          if (target) void handleDeleteSub(target);
        }}
      />
    </Card>
  );
}
