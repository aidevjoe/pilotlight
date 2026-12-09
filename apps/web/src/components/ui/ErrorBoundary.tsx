import { AlertTriangle, RefreshCw } from "lucide-react";
import { Component, type ErrorInfo, type ReactNode } from "react";
import { isChunkLoadError, tryReloadForStaleChunk } from "../../lib/chunk-reload.js";
import { translate } from "../../lib/i18n/index.js";
import { Button, Card } from "./index.js";

interface ErrorBoundaryProps {
  children: ReactNode;
  resetKey?: string;
}

interface ErrorBoundaryState {
  error: Error | null;
}

/**
 * 页面级 React 错误边界：捕获懒加载分包失败或组件渲染异常，
 * 避免整个控制台白屏并提供「重试」与「刷新页面」恢复入口。
 */
export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  override state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  override componentDidUpdate(prevProps: ErrorBoundaryProps): void {
    if (this.state.error && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ error: null });
    }
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    if (isChunkLoadError(error) && tryReloadForStaleChunk()) {
      return;
    }
    console.error("[Pilotlight UI ErrorBoundary]", error, info.componentStack);
  }

  private readonly handleRetry = () => {
    if (isChunkLoadError(this.state.error)) {
      window.location.reload();
      return;
    }
    this.setState({ error: null });
  };

  override render() {
    if (this.state.error) {
      return (
        <Card>
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              textAlign: "center",
              gap: 12,
              padding: "28px 16px",
            }}
          >
            <AlertTriangle size={28} style={{ color: "var(--status-danger)" }} aria-hidden="true" />
            <div style={{ fontWeight: 600, fontSize: 15 }}>{translate("errorBoundary.title")}</div>
            <div className="muted mono" style={{ fontSize: 12, maxWidth: 520 }}>
              {this.state.error.message || translate("errorBoundary.unknown")}
            </div>
            <div className="pl-row" style={{ marginTop: 4 }}>
              <Button variant="primary" size="sm" onClick={this.handleRetry}>
                <RefreshCw size={13} /> {translate("errorBoundary.retry")}
              </Button>
              <Button size="sm" onClick={() => window.location.reload()}>
                {translate("errorBoundary.reload")}
              </Button>
            </div>
          </div>
        </Card>
      );
    }
    return this.props.children;
  }
}
