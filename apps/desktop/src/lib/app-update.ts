import { invoke } from "@tauri-apps/api/core";

export interface AppUpdate {
  available: boolean;
  currentVersion: string;
  latestVersion: string;
  downloadUrl?: string | null;
  releaseUrl: string;
}

export function checkAppUpdate(): Promise<AppUpdate> {
  return invoke<AppUpdate>("check_app_update");
}

const LATER_KEY = "lemlio-update-later";
const DAY = 24 * 60 * 60 * 1000;

/** "Later" is quiet for a day, and only for that version. */
export function postponeUpdate(version: string, now = Date.now()) {
  localStorage.setItem(
    LATER_KEY,
    JSON.stringify({ version, until: now + DAY }),
  );
}

export function isPostponed(version: string, now = Date.now()): boolean {
  try {
    const saved = JSON.parse(localStorage.getItem(LATER_KEY) ?? "null");
    return saved?.version === version && saved.until > now;
  } catch {
    return false;
  }
}
