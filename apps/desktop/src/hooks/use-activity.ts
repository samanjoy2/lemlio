import { useEffect, useState } from "react";
import { type ActivityHour, loadActivity } from "@/lib/activity";

/** What was written in these projects. `null` until it is known. Reads again
    when `version` changes and when the user comes back to the window. */
export function useActivity(paths: string[], version?: string) {
  const [rows, setRows] = useState<ActivityHour[] | null>(null);
  const key = paths.join("\n");
  useEffect(() => {
    if (!key) return;
    let current = true;
    const read = () =>
      loadActivity(key.split("\n"))
        .then((next) => current && setRows(next))
        .catch(() => current && setRows((old) => old ?? []));
    void read();
    window.addEventListener("focus", read);
    return () => {
      current = false;
      window.removeEventListener("focus", read);
    };
  }, [key, version]);
  return rows;
}
