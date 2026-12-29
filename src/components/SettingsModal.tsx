"use client";

import { useEffect } from "react";
import { SettingsSectionId, SettingsWorkspace } from "./SettingsWorkspace";

interface SettingsModalProps {
  open: boolean;
  initialSection?: SettingsSectionId;
  onClose: () => void;
  onSaved?: () => void;
}

export function SettingsModal({
  open,
  initialSection = "reading",
  onClose,
  onSaved,
}: SettingsModalProps) {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-xs p-3 sm:p-4">
      <div className="fixed inset-0" onClick={onClose} />
      <div className="relative z-10">
        <SettingsWorkspace
          mode="modal"
          initialSection={initialSection}
          onClose={onClose}
          onSaved={onSaved}
        />
      </div>
    </div>
  );
}
