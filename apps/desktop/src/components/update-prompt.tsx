import { open } from "@tauri-apps/plugin-shell";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useRef, useState } from "react";
import {
  type AppUpdate,
  checkAppUpdate,
  isPostponed,
  postponeUpdate,
} from "@/lib/app-update";
import { Button } from "./ui/button";

/** After start, once the project list and the assistant have settled. */
const FIRST_CHECK = 6_000;
const CHECK_EVERY = 6 * 60 * 60 * 1000;

/** Tells people about a new release. Nothing is downloaded until they ask. */
export function UpdatePrompt() {
  const [update, setUpdate] = useState<AppUpdate | null>(null);
  const [started, setStarted] = useState(false);
  const [error, setError] = useState("");
  const startedRef = useRef(false);

  useEffect(() => {
    const check = () =>
      void checkAppUpdate()
        .then((found) => {
          if (startedRef.current) return;
          setUpdate(
            found?.available && !isPostponed(found.latestVersion)
              ? found
              : null,
          );
        })
        // Offline, or GitHub is busy: the next check will tell.
        .catch(() => {});
    const first = setTimeout(check, FIRST_CHECK);
    const timer = setInterval(check, CHECK_EVERY);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, []);

  const openLink = async (url: string) => {
    setError("");
    try {
      await open(url);
      return true;
    } catch (e) {
      setError(String(e));
      return false;
    }
  };
  const isMac = navigator.userAgent.includes("Macintosh");

  return (
    <AnimatePresence>
      {update && (
        <motion.section
          key={update.latestVersion}
          role="status"
          aria-label="Update available"
          initial={{ opacity: 0, x: 56, scale: 0.96 }}
          animate={{ opacity: 1, x: 0, scale: 1 }}
          exit={{ opacity: 0, x: 56, scale: 0.97 }}
          transition={{ type: "spring", stiffness: 340, damping: 30 }}
          className="glass fixed top-13 right-4 z-40 w-84 rounded-2xl p-4 text-sm shadow-xl"
        >
          <div className="flex gap-3">
            <img src="/icon-192.png" alt="" className="size-10 rounded-xl" />
            <div className="min-w-0 flex-1">
              <p className="font-semibold">
                {started
                  ? "Finish the update"
                  : `Lemlio ${update.latestVersion} is here`}
              </p>
              <p className="mt-0.5 text-muted-foreground text-xs leading-relaxed">
                {started
                  ? isMac
                    ? "When the download is done, quit Lemlio, open the file and drag Lemlio into Applications."
                    : "When the download is done, close Lemlio and run the installer."
                  : `Please update. You have ${update.currentVersion}. Your projects and settings stay as they are.`}
              </p>
              {error && (
                <p role="alert" className="mt-1 text-destructive text-xs">
                  {error}
                </p>
              )}
            </div>
          </div>
          <div className="mt-3 flex items-center justify-end gap-2">
            {started ? (
              <Button size="sm" onClick={() => setUpdate(null)}>
                Got it
              </Button>
            ) : (
              <>
                <Button
                  size="sm"
                  variant="ghost"
                  className="mr-auto"
                  onClick={() => void openLink(update.releaseUrl)}
                >
                  What’s new
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    postponeUpdate(update.latestVersion);
                    setUpdate(null);
                  }}
                >
                  Later
                </Button>
                <Button
                  size="sm"
                  onClick={async () => {
                    if (
                      await openLink(update.downloadUrl || update.releaseUrl)
                    ) {
                      startedRef.current = true;
                      setStarted(true);
                    }
                  }}
                >
                  Update
                </Button>
              </>
            )}
          </div>
        </motion.section>
      )}
    </AnimatePresence>
  );
}
