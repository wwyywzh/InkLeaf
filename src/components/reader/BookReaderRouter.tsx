"use client";

import dynamic from "next/dynamic";
import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { BookFormat } from "@/lib/types";
import { AuthGate } from "../AuthGate";

const EpubReader = dynamic(
  () => import("./EpubReader").then((m) => m.EpubReader),
  {
    ssr: false,
    loading: () => (
      <div className="fixed inset-0 flex flex-col items-center justify-center gap-2 bg-[var(--bg-paper)] text-[var(--text-muted)]">
        <Loader2 className="w-5 h-5 animate-spin" />
        <span className="text-sm">正在加载阅读器…</span>
      </div>
    ),
  }
);

const PdfReader = dynamic(
  () => import("./PdfReader").then((m) => m.PdfReader),
  {
    ssr: false,
    loading: () => (
      <div className="fixed inset-0 flex flex-col items-center justify-center gap-2 bg-[var(--bg-paper)] text-[var(--text-muted)]">
        <Loader2 className="w-5 h-5 animate-spin" />
        <span className="text-sm">正在加载 PDF 阅读器…</span>
      </div>
    ),
  }
);

interface BookReaderRouterProps {
  bookId: string;
  initialFormat: BookFormat | null;
}

export function BookReaderRouter({
  bookId,
  initialFormat,
}: BookReaderRouterProps) {
  const [format, setFormat] = useState<BookFormat | null>(initialFormat);
  const [authLocked, setAuthLocked] = useState(false);
  const [reloadTick, setReloadTick] = useState(0);

  useEffect(() => {
    if (format || authLocked) return;
    let cancelled = false;
    fetch(`/api/books/${bookId}`, { cache: "no-store" })
      .then(async (res) => {
        if (cancelled) return;
        if (res.status === 401) {
          setAuthLocked(true);
          return;
        }
        if (!res.ok) {
          setFormat("epub");
          return;
        }
        const data = await res.json();
        const b = data?.book;
        const isPdf =
          b?.format === "pdf" || b?.file_path?.toLowerCase().endsWith(".pdf");
        setFormat(isPdf ? "pdf" : "epub");
      })
      .catch(() => {
        if (!cancelled) setFormat("epub");
      });
    return () => {
      cancelled = true;
    };
  }, [bookId, format, authLocked, reloadTick]);

  if (authLocked) {
    return (
      <AuthGate
        onUnlocked={() => {
          setAuthLocked(false);
          setFormat(null);
          setReloadTick((t) => t + 1);
        }}
      />
    );
  }

  if (!format) {
    return (
      <div className="fixed inset-0 flex flex-col items-center justify-center gap-2 bg-[var(--bg-paper)] text-[var(--text-muted)]">
        <Loader2 className="w-5 h-5 animate-spin" />
        <span className="text-sm">正在识别书籍格式…</span>
      </div>
    );
  }

  if (format === "pdf") {
    return <PdfReader bookId={bookId} />;
  }

  return <EpubReader bookId={bookId} />;
}
