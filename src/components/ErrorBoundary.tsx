import { Component, type ErrorInfo, type ReactNode } from "react";
import { api } from "../lib/api";
import { revealInDir } from "../lib/platform";

interface State {
  error: Error | null;
  stack: string;
}

/** Catch unexpected React render crashes, persist them to ShibaPix's log file, and offer recovery. */
export class ErrorBoundary extends Component<{ children: ReactNode }, State> {
  state: State = { error: null, stack: "" };

  static getDerivedStateFromError(error: Error): State {
    return { error, stack: error.stack ?? "" };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    const detail = `${error.name}: ${error.message}\n${error.stack ?? ""}\n${info.componentStack ?? ""}`;
    this.setState({ error, stack: detail });
    void api.writeLog("error", "react", detail).catch(() => {});
  }

  render() {
    if (!this.state.error) return this.props.children;
    const detail = this.state.stack || this.state.error.message;
    return (
      <div className="flex h-screen w-screen items-center justify-center bg-bg p-6 text-fg">
        <div className="w-full max-w-lg rounded-2xl border border-line bg-surface p-6 shadow-pop">
          <h1 className="text-[16px] font-semibold text-fg">界面遇到意外错误 / Unexpected UI Error</h1>
          <p className="mt-1.5 text-[12.5px] leading-relaxed text-fg-2">
            错误详情已自动写入本地运行日志，点击下方按钮可恢复界面或打开日志目录查看。
          </p>
          <pre className="mt-3 max-h-48 overflow-auto whitespace-pre-wrap rounded-xl bg-hover p-3 font-mono text-[11px] text-danger">
            {detail}
          </pre>
          <div className="mt-4 flex flex-wrap justify-end gap-2">
            <button
              type="button"
              onClick={() => void navigator.clipboard.writeText(detail).catch(() => {})}
              className="h-8 rounded-lg bg-hover px-3 text-[12.5px] font-medium text-fg hover:bg-active"
            >
              复制错误
            </button>
            <button
              type="button"
              onClick={() =>
                void api
                  .readLogs(50)
                  .then((snap) => revealInDir(snap.dir))
                  .catch(() => {})
              }
              className="h-8 rounded-lg bg-hover px-3 text-[12.5px] font-medium text-fg hover:bg-active"
            >
              打开日志目录
            </button>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="h-8 rounded-lg bg-accent-strong px-3 text-[12.5px] font-medium text-white hover:opacity-90"
            >
              重新加载界面
            </button>
          </div>
        </div>
      </div>
    );
  }
}
