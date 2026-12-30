"use client";

import { useEffect, useRef, useState } from "react";
import { Eye, EyeOff, KeyRound, Loader2, X } from "lucide-react";

interface PdfPasswordModalProps {
  open: boolean;
  filename: string;
  errorMessage?: string;
  submitting?: boolean;
  onSubmit: (password: string) => void;
  onCancel: () => void;
}

export function PdfPasswordModal({
  open,
  filename,
  errorMessage,
  submitting = false,
  onSubmit,
  onCancel,
}: PdfPasswordModalProps) {
  const [password, setPassword] = useState("");
  const [showPwd, setShowPwd] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) {
      setPassword("");
      setShowPwd(false);
      return;
    }
    requestAnimationFrame(() => inputRef.current?.focus());
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing) return;
      if (e.key === "Escape" && !submitting) {
        e.preventDefault();
        e.stopPropagation();
        onCancel();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open, submitting, onCancel]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-xs p-4">
      <div
        className="fixed inset-0"
        onClick={() => {
          if (!submitting) onCancel();
        }}
      />
      <form
        role="dialog"
        aria-modal="true"
        aria-label="输入加密 PDF 密码"
        onSubmit={(e) => {
          e.preventDefault();
          if (!password || submitting) return;
          onSubmit(password);
        }}
        className="relative z-10 w-full max-w-sm rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] text-[var(--text-ink)] shadow-2xl overflow-hidden"
      >
        <div className="flex items-center justify-between px-5 py-4 border-b border-[var(--border-subtle)]">
          <div className="flex items-center gap-2">
            <KeyRound className="w-4 h-4 text-[var(--text-soft)]" />
            <h2 className="text-sm font-semibold">加密 PDF 解锁</h2>
          </div>
          <button
            type="button"
            disabled={submitting}
            onClick={onCancel}
            aria-label="关闭"
            className="p-1.5 rounded-lg text-[var(--text-muted)] hover:text-[var(--text-ink)] hover:bg-[var(--bg-hover)] disabled:opacity-40 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-3.5">
          <div className="text-xs text-[var(--text-soft)] leading-relaxed">
            文件{" "}
            <span className="font-medium text-[var(--text-ink)] break-all">
              {filename}
            </span>{" "}
            受密码保护。请输入打开密码，验证通过后将自动保存解锁状态以便跨设备直接阅读。
          </div>

          <div className="relative">
            <input
              ref={inputRef}
              type={showPwd ? "text" : "password"}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              disabled={submitting}
              placeholder="输入 PDF 打开密码"
              autoComplete="off"
              className="w-full pl-3 pr-9 py-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-paper)] text-sm focus:outline-none focus:ring-1 focus:ring-[var(--accent)]"
            />
            <button
              type="button"
              tabIndex={-1}
              onClick={() => setShowPwd((v) => !v)}
              aria-label={showPwd ? "隐藏密码" : "显示密码"}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-[var(--text-muted)] hover:text-[var(--text-ink)] cursor-pointer"
            >
              {showPwd ? (
                <EyeOff className="w-3.5 h-3.5" />
              ) : (
                <Eye className="w-3.5 h-3.5" />
              )}
            </button>
          </div>

          {errorMessage && (
            <p className="text-xs text-red-600 dark:text-red-400">
              {errorMessage}
            </p>
          )}
        </div>

        <div className="px-5 py-3 border-t border-[var(--border-subtle)] bg-[var(--bg-paper)]/60 flex items-center justify-end gap-2">
          <button
            type="button"
            disabled={submitting}
            onClick={onCancel}
            className="px-3 py-1.5 rounded-lg border border-[var(--border-subtle)] hover:bg-[var(--bg-hover)] text-xs text-[var(--text-soft)] disabled:opacity-40 cursor-pointer"
          >
            跳过 / 取消
          </button>
          <button
            type="submit"
            disabled={!password || submitting}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-[var(--accent-contrast)] text-xs font-medium disabled:opacity-40 cursor-pointer"
          >
            {submitting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            解锁并导入
          </button>
        </div>
      </form>
    </div>
  );
}
