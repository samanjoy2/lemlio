import { save } from "@tauri-apps/plugin-dialog";
import { writeFile } from "@tauri-apps/plugin-fs";
import {
  BotIcon,
  CalendarDaysIcon,
  FlameIcon,
  ImageDownIcon,
  PencilLineIcon,
} from "lucide-react";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { ChangeSummary } from "@/components/affectui/change-summary";
import { EmptyState } from "@/components/affectui/empty-state";
import { HoverCard } from "@/components/affectui/hover-card";
import { NumberTicker } from "@/components/affectui/number-ticker";
import { SegmentedControl } from "@/components/affectui/segmented-control";
import { Button } from "@/components/ui/button";
import { ExpandChevron, Reveal } from "@/components/ui/disclosure";
import { useActivity } from "@/hooks/use-activity";
import {
  addDays,
  amount,
  type Author,
  type Cell,
  hourGrid,
  startOfDay,
  summarize,
  topProjects,
  WEEKS,
  yearGrid,
} from "@/lib/activity";
import type { CatalogProject } from "@/lib/project-catalog";
import { ActivityGrid } from "./activity-grid";
import "./activity.css";

type Range = "year" | "week" | "today";
const HIDDEN_KEY = "lemlio-activity-hidden";
const NONE: string[] = [];

/** The flame moves with Lottie; without animations it is a plain icon. */
function Flame({ lit }: { lit: boolean }) {
  const host = useRef<HTMLSpanElement>(null);
  const [drawn, setDrawn] = useState(false);
  useEffect(() => {
    if (
      !lit ||
      (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? true)
    )
      return;
    let current = true;
    let stop = () => {};
    void Promise.all([
      import("lottie-web/build/player/lottie_light"),
      import("@/lib/streak-flame"),
    ])
      .then(([{ default: lottie }, { streakFlame }]) => {
        if (!current || !host.current) return;
        const animation = lottie.loadAnimation({
          container: host.current,
          renderer: "svg",
          loop: true,
          autoplay: true,
          animationData: structuredClone(streakFlame),
        });
        setDrawn(true);
        // Nobody sees it in the background, so it rests there.
        const rest = () =>
          document.hidden ? animation.pause() : animation.play();
        document.addEventListener("visibilitychange", rest);
        stop = () => {
          document.removeEventListener("visibilitychange", rest);
          animation.destroy();
        };
      })
      .catch(() => {});
    return () => {
      current = false;
      stop();
      setDrawn(false);
    };
  }, [lit]);
  return (
    <span className="activity-flame" aria-hidden="true">
      <span ref={host} />
      {!drawn && <FlameIcon size={14} />}
    </span>
  );
}

function Tile({
  icon,
  label,
  value,
  unit,
  note,
  format,
  bars,
  children,
}: {
  icon: ReactNode;
  label: string;
  value: number;
  unit?: string;
  note: string;
  format?: Intl.NumberFormatOptions;
  bars?: { key: string; label: string; value: number }[];
  children?: ReactNode;
}) {
  const most = Math.max(1, ...(bars ?? []).map((bar) => bar.value));
  return (
    <div className="activity-tile">
      <p>
        {icon}
        {label}
      </p>
      <strong>
        <NumberTicker value={value} format={format} />
        {unit && <small>{unit}</small>}
      </strong>
      <div>
        <span>{note}</span>
        {bars && (
          <span className="activity-bars" aria-hidden="true">
            {bars.map((bar) => (
              <i
                key={bar.key}
                title={`${bar.label}: ${bar.value.toLocaleString()}`}
                style={{ height: `${Math.max(8, (bar.value / most) * 100)}%` }}
                data-empty={bar.value === 0 || undefined}
              />
            ))}
          </span>
        )}
        {children}
      </div>
    </div>
  );
}

export function ActivityOverview({
  projects,
  onOpen,
}: {
  projects: CatalogProject[];
  onOpen: (project: CatalogProject) => void;
}) {
  const [hidden, setHidden] = useState(
    () => localStorage.getItem(HIDDEN_KEY) === "1",
  );
  const [range, setRange] = useState<Range>("year");
  const [author, setAuthor] = useState<Author>("all");
  const [saving, setSaving] = useState(false);
  const section = useRef<HTMLElement>(null);
  const paths = useMemo(() => projects.map((p) => p.path).sort(), [projects]);
  const rows = useActivity(hidden ? NONE : paths);
  const now = new Date();
  // Worked out again when the hour turns, not on every render.
  const hourKey = `${now.toDateString()} ${now.getHours()}`;
  const data = useMemo(() => {
    const list = rows ?? [];
    const names = new Map(projects.map((p) => [p.path, p.name]));
    const top = topProjects(list, names, now, 4);
    const day = (cell: Cell, value: number) => ({
      key: cell.key,
      label: cell.label,
      value,
    });
    const summary = summarize(list, now);
    return {
      top,
      summary,
      bars: summary.recent.map((cell) => day(cell, amount(cell, "all"))),
      aiBars: summary.recent.map((cell) => day(cell, cell.ai)),
      year: yearGrid(list, now),
      week: hourGrid(
        list,
        [6, 5, 4, 3, 2, 1, 0].map((ago) => {
          const date = addDays(now, -ago);
          return {
            day: date,
            label:
              ago === 0
                ? "Today"
                : date.toLocaleDateString(undefined, {
                    weekday: "short",
                    day: "numeric",
                  }),
          };
        }),
        now,
      ),
      today: hourGrid(
        list,
        top.map((project) => ({
          label: project.name,
          project: project.path,
          day: startOfDay(now),
        })),
        now,
      ),
    };
  }, [rows, projects, hourKey]);
  const { summary, top } = data;
  const most = Math.max(1, ...top.map((p) => p.mine + p.ai));

  const toggle = () => {
    localStorage.setItem(HIDDEN_KEY, hidden ? "0" : "1");
    setHidden(!hidden);
  };
  const share = async () => {
    setSaving(true);
    try {
      const path = await save({
        title: "Save your year as a picture",
        defaultPath: "lemlio-year.gif",
        filters: [{ name: "GIF picture", extensions: ["gif"] }],
      });
      if (!path || !section.current) return;
      const look = getComputedStyle(
        section.current.querySelector(".activity-grid-wrap") ?? section.current,
      );
      const color = (name: string) => look.getPropertyValue(name).trim();
      const { activityGif } = await import("@/lib/activity-gif");
      const total = data.year.cells.reduce(
        (sum, cell) => sum + amount(cell, author),
        0,
      );
      const who =
        author === "mine" ? " by me" : author === "ai" ? " by AI" : "";
      await writeFile(
        path,
        await activityGif(
          data.year.cells,
          author,
          `${total.toLocaleString()} lines changed${who} in the last year`,
          {
            background: color("--activity-surface"),
            text: color("--foreground"),
            muted: color("--muted-foreground"),
            ramp: [0, 1, 2, 3, 4].map((i) => color(`--heat-${i}`)),
          },
        ),
      );
      toast.success("Saved your year as an animated picture");
    } catch (error) {
      toast.error("The picture could not be saved", {
        description: String(error),
      });
    } finally {
      setSaving(false);
    }
  };

  const hourLines = range === "week" ? data.week : data.today;
  const change = summary.week - summary.lastWeek;
  const note = (text: string) => (rows ? text : "Reading…");
  return (
    <section ref={section} className="activity" aria-label="Writing activity">
      <button
        type="button"
        className="activity-toggle"
        aria-expanded={!hidden}
        onClick={toggle}
      >
        <ExpandChevron open={!hidden} />
        Activity
      </button>
      <Reveal open={!hidden}>
        <div className="activity-tiles">
          <Tile
            icon={<PencilLineIcon size={14} />}
            label="Today"
            value={summary.today.mine + summary.today.ai}
            unit="lines"
            note={note(
              `You ${summary.today.mine.toLocaleString()} · AI ${summary.today.ai.toLocaleString()}`,
            )}
            bars={data.bars}
          />
          <Tile
            icon={<CalendarDaysIcon size={14} />}
            label="Last 7 days"
            value={summary.week}
            unit="lines"
            note={note(
              change === 0
                ? "Same as the week before"
                : `${Math.abs(change).toLocaleString()} ${change > 0 ? "more" : "fewer"} than the week before`,
            )}
          />
          <Tile
            icon={<Flame lit={summary.streak > 0} />}
            label="Streak"
            value={summary.streak}
            unit={summary.streak === 1 ? "day" : "days"}
            note={note(
              `Best ${summary.best} · ${summary.activeDays} active ${summary.activeDays === 1 ? "day" : "days"} this year`,
            )}
          />
          <Tile
            icon={<BotIcon size={14} />}
            label="Written by AI"
            value={summary.aiShare}
            format={{ style: "percent", maximumFractionDigits: 0 }}
            note={note("Last 30 days")}
            bars={data.aiBars}
          />
        </div>
        <div
          className="activity-panel"
          data-alone={top.length === 0 || undefined}
        >
          <div className="activity-main">
            <div className="activity-controls">
              <SegmentedControl<Range>
                aria-label="Time range"
                size="sm"
                variant="tray"
                value={range}
                onChange={setRange}
                options={[
                  { value: "year", label: "Year" },
                  { value: "week", label: "7 days" },
                  { value: "today", label: "Today" },
                ]}
              />
              <SegmentedControl<Author>
                aria-label="Whose changes"
                size="sm"
                variant="tray"
                value={author}
                onChange={setAuthor}
                options={[
                  { value: "all", label: "Both" },
                  {
                    value: "mine",
                    label: "You",
                    icon: <i className="activity-dot is-mine" />,
                  },
                  {
                    value: "ai",
                    label: "AI",
                    icon: <i className="activity-dot is-ai" />,
                  },
                ]}
              />
              <Button
                size="icon-sm"
                variant="ghost"
                className="ml-auto"
                disabled={saving || !summary.year}
                aria-label="Save your year as an animated picture"
                title="Save your year as an animated picture"
                onClick={() => void share()}
              >
                <ImageDownIcon />
              </Button>
            </div>
            {rows === null ? (
              <div className="activity-loading" role="status">
                Reading your project history…
              </div>
            ) : summary.year === 0 ? (
              <EmptyState
                bare
                title="Your activity starts here"
                text="Write something or ask the AI for a change, and the boxes fill in."
              />
            ) : range === "year" ? (
              <div className="activity-year">
                <div className="activity-days" aria-hidden="true">
                  <span>Mon</span>
                  <span>Wed</span>
                  <span>Fri</span>
                </div>
                <div>
                  <div className="activity-months" aria-hidden="true">
                    {data.year.months.map((month) => (
                      <span
                        key={month.column}
                        style={{ left: `${(month.column / WEEKS) * 100}%` }}
                      >
                        {month.label}
                      </span>
                    ))}
                  </div>
                  <ActivityGrid
                    cells={data.year.cells}
                    columns={WEEKS}
                    rows={7}
                    flow="column"
                    author={author}
                    label="Lines changed on each day of the last year"
                  />
                </div>
              </div>
            ) : hourLines.length === 0 ? (
              <EmptyState
                bare
                title="Nothing in the last 30 days"
                text="Projects you work on show up here, hour by hour."
              />
            ) : (
              <div className="activity-hours">
                <div className="activity-lines" aria-hidden="true">
                  {hourLines.map((line) => (
                    <span
                      key={line.cells[0].key + line.label}
                      title={line.label}
                    >
                      {line.label}
                    </span>
                  ))}
                </div>
                <div>
                  <ActivityGrid
                    key={range}
                    cells={hourLines.flatMap((line, row) =>
                      line.cells.map((cell) => ({
                        ...cell,
                        key: `${row}-${cell.key}`,
                      })),
                    )}
                    columns={24}
                    rows={hourLines.length}
                    flow="row"
                    author={author}
                    now={now.getHours() + now.getMinutes() / 60}
                    label={
                      range === "week"
                        ? "Lines changed in each hour of the last seven days"
                        : "Lines changed in each hour of today, by project"
                    }
                  />
                  <div className="activity-axis" aria-hidden="true">
                    {[0, 6, 12, 18].map((hour) => (
                      <span
                        key={hour}
                        style={{ left: `${(hour / 24) * 100}%` }}
                      >
                        {String(hour).padStart(2, "0")}:00
                      </span>
                    ))}
                  </div>
                </div>
              </div>
            )}
            <div
              className="activity-legend"
              data-author={author}
              hidden={summary.year === 0}
            >
              <span>Lines added or removed in your documents</span>
              <span aria-hidden="true">
                Less
                {[0, 1, 2, 3, 4].map((step) => (
                  <i key={step} className="activity-cell" data-level={step} />
                ))}
                More
              </span>
            </div>
          </div>
          {top.length > 0 && (
            <div className="activity-side">
              <h3>
                Most active <small>30 days</small>
              </h3>
              <ul>
                {top.map((entry) => {
                  const project = projects.find((p) => p.path === entry.path);
                  return (
                    <li key={entry.path}>
                      <HoverCard
                        side="left"
                        openDelay={350}
                        width={250}
                        className="activity-hover"
                        content={
                          <ChangeSummary
                            title={entry.name}
                            changes={[
                              {
                                label: "You",
                                change: `${entry.mine.toLocaleString()} lines`,
                                tone: "neutral",
                              },
                              {
                                label: "AI",
                                change: `${entry.ai.toLocaleString()} lines`,
                                tone: "neutral",
                              },
                            ]}
                          />
                        }
                      >
                        <button
                          type="button"
                          disabled={!project}
                          onClick={() => project && onOpen(project)}
                        >
                          <span>
                            <b>{entry.name}</b>
                            <small>
                              {(entry.mine + entry.ai).toLocaleString()}
                            </small>
                          </span>
                          <span
                            className="activity-split"
                            aria-hidden="true"
                            style={{
                              width: `${Math.max(4, ((entry.mine + entry.ai) / most) * 100)}%`,
                            }}
                          >
                            {entry.mine > 0 && (
                              <i
                                className="is-mine"
                                style={{ flexGrow: entry.mine }}
                              />
                            )}
                            {entry.ai > 0 && (
                              <i
                                className="is-ai"
                                style={{ flexGrow: entry.ai }}
                              />
                            )}
                          </span>
                        </button>
                      </HoverCard>
                    </li>
                  );
                })}
              </ul>
              <p>
                <i className="activity-dot is-mine" /> You
                <i className="activity-dot is-ai" /> AI
              </p>
            </div>
          )}
        </div>
      </Reveal>
    </section>
  );
}
