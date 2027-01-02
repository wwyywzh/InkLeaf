"use client";

import { useCallback, useEffect, useState } from "react";
import {
  Check,
  Copy,
  Eye,
  EyeOff,
  Loader2,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Terminal,
  XCircle,
} from "lucide-react";
import type {
  McpAuditLogEntry,
  McpSettingsPublic,
  McpWritePlan,
} from "@/lib/types";

interface McpStatusResponse {
  mcp: McpSettingsPublic;
  token?: string;
  toolCount: number;
  resourceCount: number;
  templateCount: number;
  pendingPlans: McpWritePlan[];
  auditLogs: McpAuditLogEntry[];
}

interface McpSettingsPanelProps {
  enabled: boolean;
  allowWrites: boolean;
  savedEnabled: boolean;
  savedAllowWrites: boolean;
  saving: boolean;
  saveVersion: number;
  hasToken: boolean;
  tokenPreview: string;
  onEnabledChange: (next: boolean) => void;
  onAllowWritesChange: (next: boolean) => void;
  onMcpPublicSync: (pub: McpSettingsPublic) => void;
}

function formatTime(ms: number): string {
  if (!ms) return "—";
  try {
    return new Date(ms).toLocaleString("zh-CN", {
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
  } catch {
    return "—";
  }
}

async function copyToClipboardSafe(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fall through to textarea fallback
  }
  try {
    const el = document.createElement("textarea");
    el.value = text;
    el.setAttribute("readonly", "");
    el.style.position = "fixed";
    el.style.left = "-9999px";
    el.style.opacity = "0";
    document.body.appendChild(el);
    el.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(el);
    return ok;
  } catch {
    return false;
  }
}

export function McpSettingsPanel({
  enabled,
  allowWrites,
  savedEnabled,
  savedAllowWrites,
  saving,
  saveVersion,
  hasToken,
  tokenPreview,
  onEnabledChange,
  onAllowWritesChange,
  onMcpPublicSync,
}: McpSettingsPanelProps) {
  const [statusData, setStatusData] = useState<McpStatusResponse | null>(null);
  const [loadingStatus, setLoadingStatus] = useState(false);
  const [revealedToken, setRevealedToken] = useState<string | null>(null);
  const [rotating, setRotating] = useState(false);
  const [cancellingId, setCancellingId] = useState<string | null>(null);
  const [snippetTab, setSnippetTab] = useState<"json" | "codex">("json");
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [panelError, setPanelError] = useState("");
  const [origin, setOrigin] = useState("http://127.0.0.1:3000");

  useEffect(() => {
    if (typeof window !== "undefined" && window.location?.origin) {
      setOrigin(window.location.origin);
    }
  }, []);

  const fetchStatus = useCallback(
    async (reveal = false) => {
      setLoadingStatus(true);
      setPanelError("");
      try {
        const res = await fetch(
          reveal ? "/api/mcp/status?reveal=1" : "/api/mcp/status",
          { cache: "no-store" }
        );
        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          setPanelError(data.error || "加载 MCP 状态失败");
          return;
        }
        const data = (await res.json()) as McpStatusResponse;
        setStatusData(data);
        if (data.mcp) {
          onMcpPublicSync(data.mcp);
        }
        if (reveal && typeof data.token === "string") {
          setRevealedToken(data.token);
        }
      } catch {
        setPanelError("网络错误，无法加载 MCP 状态");
      } finally {
        setLoadingStatus(false);
      }
    },
    [onMcpPublicSync]
  );

  useEffect(() => {
    fetchStatus(false);
  }, [fetchStatus, saveVersion]);

  async function copyText(key: string, text: string) {
    const ok = await copyToClipboardSafe(text);
    if (ok) {
      setPanelError("");
      setCopiedKey(key);
      setTimeout(() => {
        setCopiedKey((prev) => (prev === key ? null : prev));
      }, 1800);
    } else {
      setPanelError("复制失败，请手动选中复制");
    }
  }

  async function handleToggleReveal() {
    if (revealedToken !== null) {
      setRevealedToken(null);
      return;
    }
    await fetchStatus(true);
  }

  async function handleCopyToken() {
    if (revealedToken) {
      await copyText("token", revealedToken);
      return;
    }
    try {
      const res = await fetch("/api/mcp/status?reveal=1", { cache: "no-store" });
      const data = (await res.json()) as McpStatusResponse;
      if (res.ok && data.token) {
        // Keep token masked on screen when copying from hidden state
        await copyText("token", data.token);
      } else {
        setPanelError("尚未生成访问令牌，请先开启 MCP 服务并保存，或点击生成令牌");
      }
    } catch {
      setPanelError("获取令牌失败");
    }
  }

  async function handleRotateToken() {
    if (saving) return;
    if (
      hasToken &&
      !window.confirm(
        "确定重新生成 MCP Bearer Token 吗？旧令牌将立即失效，已连接的外部 AI 客户端需要更新配置。"
      )
    ) {
      return;
    }
    setRotating(true);
    setPanelError("");
    try {
      const res = await fetch("/api/mcp/status", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "rotate_token" }),
      });
      const data = await res.json();
      if (!res.ok) {
        setPanelError(data.error || "重新生成令牌失败");
        return;
      }
      if (data.mcp) {
        onMcpPublicSync(data.mcp);
        setStatusData((prev) => (prev ? { ...prev, mcp: data.mcp } : prev));
      }
      if (typeof data.token === "string") {
        setRevealedToken(data.token);
      }
    } catch {
      setPanelError("网络错误，重新生成令牌失败");
    } finally {
      setRotating(false);
    }
  }

  async function handleCancelPlan(planId: string) {
    setCancellingId(planId);
    setPanelError("");
    try {
      const res = await fetch("/api/mcp/status", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "cancel_plan", planId }),
      });
      const data = await res.json();
      if (!res.ok) {
        setPanelError(data.error || "取消计划失败");
        return;
      }
      setStatusData((prev) =>
        prev
          ? {
              ...prev,
              pendingPlans: data.pendingPlans ?? prev.pendingPlans,
              auditLogs: data.auditLogs ?? prev.auditLogs,
            }
          : prev
      );
    } catch {
      setPanelError("网络错误，取消计划失败");
    } finally {
      setCancellingId(null);
    }
  }

  const endpointUrl = `${origin}/api/mcp`;
  const tokenForSnippet = revealedToken || "<YOUR_INKLEAF_MCP_TOKEN>";
  const hasUnsavedChanges =
    enabled !== savedEnabled || allowWrites !== savedAllowWrites;
  const serverEnabled = statusData?.mcp?.enabled ?? savedEnabled;

  const jsonSnippet = JSON.stringify(
    {
      mcpServers: {
        inkleaf: {
          type: "http",
          url: endpointUrl,
          headers: {
            Authorization: `Bearer ${tokenForSnippet}`,
          },
        },
      },
    },
    null,
    2
  );

  const codexSnippet = `[mcp_servers.inkleaf]
url = "${endpointUrl}"
http_headers = { Authorization = "Bearer ${tokenForSnippet}" }`;

  const activeSnippet = snippetTab === "json" ? jsonSnippet : codexSnippet;

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
      {/* Left: Enable, Security & Connection Config */}
      <div className="lg:col-span-7 space-y-3.5">
        <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)]/55 p-4 space-y-3.5">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5">
                <h3 className="text-xs font-semibold">
                  MCP 协议服务（Streamable HTTP）
                </h3>
                <span
                  className="px-1.5 py-0.5 rounded text-[10px] font-medium"
                  style={
                    serverEnabled
                      ? {
                          backgroundColor: "var(--status-ok-bg)",
                          color: "var(--status-ok-fg)",
                        }
                      : {
                          backgroundColor: "var(--bg-muted)",
                          color: "var(--text-muted)",
                        }
                  }
                >
                  {serverEnabled ? "已启用" : "未启用"}
                </span>
                {hasUnsavedChanges && (
                  <span
                    className="px-1.5 py-0.5 rounded text-[10px] font-medium"
                    style={{
                      backgroundColor: "var(--status-warn-bg)",
                      color: "var(--status-warn-fg)",
                    }}
                  >
                    未保存
                  </span>
                )}
              </div>
              <p className="text-[11px] text-[var(--text-muted)] mt-1 leading-relaxed">
                将墨笺书库暴露为标准 Model Context Protocol (MCP 2025-03-26) 服务端，供 Claude Code、Codex、Cursor、Antigravity 等外部 AI 客户端直接检索书库、阅读防剧透前情与管理笔记。
              </p>
            </div>
            <label className="inline-flex items-center gap-1.5 text-xs font-medium cursor-pointer shrink-0 select-none">
              <input
                type="checkbox"
                checked={enabled}
                onChange={(e) => onEnabledChange(e.target.checked)}
                className="rounded accent-[var(--accent)]"
              />
              启用 MCP
            </label>
          </div>

          <div className="pt-2.5 border-t border-[var(--border-subtle)] space-y-2.5">
            <label className="flex items-start gap-2 text-xs cursor-pointer select-none">
              <input
                type="checkbox"
                checked={allowWrites}
                onChange={(e) => onAllowWritesChange(e.target.checked)}
                className="mt-0.5 rounded accent-[var(--accent)]"
              />
              <span>
                <span className="font-medium block">
                  允许外部客户端执行两阶段写入（元数据 / 书架 / 划线 / 书签 / 进度 / 生词）
                </span>
                <span className="text-[11px] text-[var(--text-muted)]">
                  所有写操作强制经过「生成计划 → confirm_write → apply_write」两阶段确认并记录审计日志；关闭后 MCP 仅保留只读检索权限。
                </span>
              </span>
            </label>

            <p className="text-[11px] text-[var(--text-muted)]">
              提示：修改开关后请点击底部「保存设置」生效；首次启用将自动生成高强度 Bearer 令牌。
            </p>
          </div>

          {/* Endpoint + Bearer Token */}
          <div className="pt-2.5 border-t border-[var(--border-subtle)] space-y-2.5">
            <div>
              <div className="flex items-center justify-between mb-1">
                <span className="text-[11px] font-medium text-[var(--text-muted)]">
                  MCP 端点地址
                </span>
                <button
                  type="button"
                  onClick={() => copyText("endpoint", endpointUrl)}
                  className="inline-flex items-center gap-1 text-[11px] text-[var(--text-soft)] hover:text-[var(--text-ink)] cursor-pointer"
                >
                  {copiedKey === "endpoint" ? (
                    <>
                      <Check
                        className="w-3 h-3"
                        style={{ color: "var(--status-ok-fg)" }}
                      />
                      已复制
                    </>
                  ) : (
                    <>
                      <Copy className="w-3 h-3" />
                      复制地址
                    </>
                  )}
                </button>
              </div>
              <div className="px-2.5 py-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] font-mono text-xs truncate">
                {endpointUrl}
              </div>
            </div>

            <div>
              <div className="flex items-center justify-between mb-1">
                <span className="text-[11px] font-medium text-[var(--text-muted)]">
                  Bearer 访问令牌（独立于网页登录密码）
                </span>
                <div className="flex items-center gap-1.5">
                  {hasToken && (
                    <>
                      <button
                        type="button"
                        onClick={handleToggleReveal}
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-[var(--border-subtle)] bg-[var(--bg-card)] hover:bg-[var(--bg-hover)] text-[11px] cursor-pointer"
                      >
                        {revealedToken !== null ? (
                          <>
                            <EyeOff className="w-3 h-3" />
                            隐藏
                          </>
                        ) : (
                          <>
                            <Eye className="w-3 h-3" />
                            显示
                          </>
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={handleCopyToken}
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-[var(--border-subtle)] bg-[var(--bg-card)] hover:bg-[var(--bg-hover)] text-[11px] cursor-pointer"
                      >
                        {copiedKey === "token" ? (
                          <>
                            <Check
                              className="w-3 h-3"
                              style={{ color: "var(--status-ok-fg)" }}
                            />
                            已复制
                          </>
                        ) : (
                          <>
                            <Copy className="w-3 h-3" />
                            复制
                          </>
                        )}
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    onClick={handleRotateToken}
                    disabled={rotating || saving}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-[var(--border-strong)] bg-[var(--bg-card)] hover:bg-[var(--bg-hover)] text-[11px] font-medium disabled:opacity-40 cursor-pointer"
                  >
                    {rotating ? (
                      <Loader2 className="w-3 h-3 animate-spin" />
                    ) : (
                      <RefreshCw className="w-3 h-3" />
                    )}
                    {hasToken ? "重新生成" : "生成令牌"}
                  </button>
                </div>
              </div>
              <div className="px-2.5 py-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] font-mono text-xs break-all">
                {revealedToken
                  ? revealedToken
                  : hasToken
                  ? tokenPreview || "inkleaf_mcp_••••••••••••••••"
                  : "尚未生成（启用 MCP 并保存，或点击「生成令牌」）"}
              </div>
            </div>
          </div>
        </div>

        {/* Client Configuration Snippets */}
        <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)]/55 p-4 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <Terminal className="w-3.5 h-3.5 text-[var(--text-muted)]" />
              <h4 className="text-xs font-semibold">客户端一键接入配置</h4>
            </div>
            <div className="flex items-center gap-1.5">
              <div
                role="tablist"
                aria-label="客户端配置格式"
                className="inline-flex rounded-md border border-[var(--border-subtle)] bg-[var(--bg-card)] p-0.5 text-[11px]"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={snippetTab === "json"}
                  onClick={() => setSnippetTab("json")}
                  className={`px-2 py-0.5 rounded transition-colors cursor-pointer ${
                    snippetTab === "json"
                      ? "bg-[var(--accent)] text-[var(--accent-contrast)] font-medium"
                      : "text-[var(--text-soft)] hover:text-[var(--text-ink)]"
                  }`}
                >
                  Claude / Cursor / 通用 JSON
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={snippetTab === "codex"}
                  onClick={() => setSnippetTab("codex")}
                  className={`px-2 py-0.5 rounded transition-colors cursor-pointer ${
                    snippetTab === "codex"
                      ? "bg-[var(--accent)] text-[var(--accent-contrast)] font-medium"
                      : "text-[var(--text-soft)] hover:text-[var(--text-ink)]"
                  }`}
                >
                  Codex TOML
                </button>
              </div>
              <button
                type="button"
                onClick={() => copyText("snippet", activeSnippet)}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-[var(--border-strong)] bg-[var(--bg-card)] hover:bg-[var(--bg-hover)] text-[11px] font-medium cursor-pointer"
              >
                {copiedKey === "snippet" ? (
                  <>
                    <Check
                      className="w-3 h-3"
                      style={{ color: "var(--status-ok-fg)" }}
                    />
                    已复制
                  </>
                ) : (
                  <>
                    <Copy className="w-3 h-3" />
                    复制配置
                  </>
                )}
              </button>
            </div>
          </div>
          <pre className="p-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] text-[11px] font-mono overflow-x-auto leading-relaxed">
            {activeSnippet}
          </pre>
          {!revealedToken && hasToken && (
            <p className="text-[11px] text-[var(--text-muted)]">
              为防止屏幕泄露，上方配置默认使用占位符；点击令牌栏的「显示」后，配置将自动填入完整 Bearer Token。
            </p>
          )}
        </div>
      </div>

      {/* Right: Capabilities, Pending Plans & Audit Log */}
      <div className="lg:col-span-5 space-y-3.5">
        {panelError && (
          <div
            role="alert"
            className="rounded-lg border px-3 py-2 text-xs break-words"
            style={{
              backgroundColor: "var(--status-err-bg)",
              borderColor: "var(--status-err-fg)",
              color: "var(--status-err-fg)",
            }}
          >
            {panelError}
          </div>
        )}

        {/* Capability overview */}
        <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)]/55 p-4 space-y-2.5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold flex items-center gap-1.5">
              <ShieldCheck className="w-3.5 h-3.5 text-[var(--text-muted)]" />
              服务能力与安全边界
            </span>
            <button
              type="button"
              onClick={() => fetchStatus(revealedToken !== null)}
              disabled={loadingStatus}
              className="p-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-card)] hover:bg-[var(--bg-hover)] text-[var(--text-muted)] cursor-pointer"
              title="刷新 MCP 状态与审计日志"
              aria-label="刷新 MCP 状态与审计日志"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${loadingStatus ? "animate-spin" : ""}`}
              />
            </button>
          </div>
          <div className="grid grid-cols-3 gap-2 text-center">
            <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] p-2">
              <div className="text-sm font-semibold tabular-nums">
                {statusData?.toolCount ?? "—"}
              </div>
              <div className="text-[10px] text-[var(--text-muted)]">MCP 工具</div>
            </div>
            <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] p-2">
              <div className="text-sm font-semibold tabular-nums">
                {statusData?.resourceCount ?? "—"}
              </div>
              <div className="text-[10px] text-[var(--text-muted)]">静态资源</div>
            </div>
            <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] p-2">
              <div className="text-sm font-semibold tabular-nums">
                {statusData?.templateCount ?? "—"}
              </div>
              <div className="text-[10px] text-[var(--text-muted)]">资源模板</div>
            </div>
          </div>
          <ul className="text-[11px] text-[var(--text-muted)] space-y-1 leading-relaxed list-disc pl-4">
            <li>支持书库检索、EPUB/PDF 目录与正文读取、防剧透前情回顾、划线/书签/生词本与阅读统计</li>
            <li>所有接口均不返回 API Key、网页密码、PDF 密码或服务器本地绝对路径</li>
            <li>外部 Origin 跨站请求自动拦截，仅接受 Bearer Token 认证</li>
          </ul>
        </div>

        {/* Pending write plans */}
        {statusData && statusData.pendingPlans.length > 0 && (
          <div
            className="rounded-xl border p-3.5 space-y-2"
            style={{
              backgroundColor: "var(--status-warn-bg)",
              borderColor: "var(--border-strong)",
            }}
          >
            <div
              className="flex items-center gap-1.5 text-xs font-semibold"
              style={{ color: "var(--status-warn-fg)" }}
            >
              <ShieldAlert className="w-3.5 h-3.5" />
              待执行的写入计划 ({statusData.pendingPlans.length})
            </div>
            <div className="space-y-1.5 max-h-44 overflow-y-auto">
              {statusData.pendingPlans.map((plan) => (
                <div
                  key={plan.id}
                  className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] p-2 text-[11px] flex items-start justify-between gap-2"
                >
                  <div className="min-w-0">
                    <div className="font-medium break-words leading-snug">
                      {plan.summary}
                    </div>
                    <div className="text-[10px] text-[var(--text-muted)] font-mono mt-0.5">
                      {plan.action} · {plan.status} · {formatTime(plan.created_at)}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleCancelPlan(plan.id)}
                    disabled={cancellingId === plan.id}
                    className="shrink-0 inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded border border-[var(--border-subtle)] bg-[var(--bg-card)] hover:bg-[var(--bg-hover)] text-[10px] cursor-pointer"
                    style={{ color: "var(--status-err-fg)" }}
                    title="立即取消该写入计划"
                  >
                    <XCircle className="w-3 h-3" />
                    取消
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Recent audit logs */}
        <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)]/55 p-4 space-y-2.5">
          <div className="flex items-center justify-between">
            <h4 className="text-xs font-semibold">最近 MCP 写入审计日志</h4>
            <span className="text-[10px] text-[var(--text-muted)] tabular-nums">
              最近 {statusData?.auditLogs.length ?? 0} 条
            </span>
          </div>
          {statusData && statusData.auditLogs.length > 0 ? (
            <div className="space-y-1.5 max-h-60 overflow-y-auto pr-0.5">
              {statusData.auditLogs.map((log) => (
                <div
                  key={log.id}
                  className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] px-2.5 py-2 text-[11px] space-y-0.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-[10px] text-[var(--text-soft)] truncate">
                      {log.action}
                    </span>
                    <span
                      className="shrink-0 px-1.5 py-0.5 rounded text-[9px] font-medium"
                      style={
                        log.status === "applied"
                          ? {
                              backgroundColor: "var(--status-ok-bg)",
                              color: "var(--status-ok-fg)",
                            }
                          : log.status === "cancelled"
                          ? {
                              backgroundColor: "var(--bg-muted)",
                              color: "var(--text-muted)",
                            }
                          : {
                              backgroundColor: "var(--status-err-bg)",
                              color: "var(--status-err-fg)",
                            }
                      }
                    >
                      {log.status === "applied"
                        ? "已执行"
                        : log.status === "cancelled"
                        ? "已取消"
                        : "失败"}
                    </span>
                  </div>
                  <div className="text-[var(--text-ink)] leading-snug break-words">
                    {log.summary}
                  </div>
                  {log.error && (
                    <div
                      className="text-[10px] break-words leading-snug"
                      style={{ color: "var(--status-err-fg)" }}
                    >
                      {log.error}
                    </div>
                  )}
                  <div className="text-[10px] text-[var(--text-muted)] tabular-nums">
                    {formatTime(log.created_at)}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <p className="text-[11px] text-[var(--text-muted)] leading-relaxed">
              暂无写入记录。当外部 AI 客户端通过两阶段确认执行写操作后，每次变更都会自动记录在此。
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
