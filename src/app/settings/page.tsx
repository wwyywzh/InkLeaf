"use client";

import { Suspense, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { AuthGate } from "@/components/AuthGate";
import {
  SettingsSectionId,
  SettingsWorkspace,
} from "@/components/SettingsWorkspace";

const VALID_SECTIONS = new Set<SettingsSectionId>([
  "reading",
  "fonts",
  "interaction",
  "tts",
  "ai",
  "sync",
  "security",
]);

function SettingsPageInner() {
  const searchParams = useSearchParams();
  const tabParam = searchParams.get("tab") as SettingsSectionId | null;
  const initialSection: SettingsSectionId =
    tabParam && VALID_SECTIONS.has(tabParam) ? tabParam : "reading";

  const [authLocked, setAuthLocked] = useState(false);

  useEffect(() => {
    fetch("/api/settings", { cache: "no-store" })
      .then((r) => {
        if (r.status === 401) setAuthLocked(true);
      })
      .catch(() => {});
  }, []);

  if (authLocked) {
    return <AuthGate onUnlocked={() => setAuthLocked(false)} />;
  }

  return <SettingsWorkspace mode="page" initialSection={initialSection} />;
}

export default function SettingsPage() {
  return (
    <Suspense fallback={null}>
      <SettingsPageInner />
    </Suspense>
  );
}
