// Home's configurable modules (Edit Home): synced per user via profile.home_layout.
// Default Home keeps the screen clean and uncluttered; extra modules stay one tap away.
export const HOME_MODULES = [
  "monitor",
  "todayPlan",
  "dashboard",
  "insights",
  "energy",
  "strainRecovery",
  "tonight",
  "journal",
] as const;

export type HomeModule = (typeof HOME_MODULES)[number];

export type HomeLayout = {
  order: HomeModule[];
  hidden: HomeModule[];
};

export const HOME_MODULE_META: Record<HomeModule, { label: string; description: string }> = {
  monitor: { label: "Monitor, Stress & BP", description: "Health Monitor, daytime Stress, and latest Blood Pressure strip." },
  todayPlan: { label: "Today's Plan & Activities", description: "Planned workouts from Calendar and completed activities." },
  dashboard: { label: "My Dashboard", description: "Custom pinned metric cards and quick links." },
  insights: { label: "Insights & Alerts", description: "Daily outlook, Monitor alerts, and week in review." },
  energy: { label: "Energy Bank", description: "Intraday energy charge/drain curve." },
  strainRecovery: { label: "Strain & Recovery", description: "Multi-day strain vs recovery trend chart." },
  tonight: { label: "Tonight's Sleep", description: "Sleep planner target bedtime and sleep need." },
  journal: { label: "Journal Prompt", description: "Weekly check-in strip and daily journal shortcut." },
};

export const DEFAULT_LAYOUT: HomeLayout = {
  order: [...HOME_MODULES],
  hidden: ["energy", "strainRecovery", "tonight", "journal"],
};

export const isHomeModule = (k: unknown): k is HomeModule =>
  typeof k === "string" && (HOME_MODULES as readonly string[]).includes(k);

/** Normalizes a stored layout: drops unknown/duplicate keys and inserts newly added modules cleanly. */
export function resolveLayout(raw: unknown): HomeLayout {
  if (!raw || typeof raw !== "object") {
    return { order: [...DEFAULT_LAYOUT.order], hidden: [...DEFAULT_LAYOUT.hidden] };
  }
  const v = raw as { order?: unknown; hidden?: unknown };
  const order = [...new Set(Array.isArray(v.order) ? v.order.filter(isHomeModule) : [])];
  for (const [i, k] of HOME_MODULES.entries()) {
    if (order.includes(k)) continue;
    const prev = HOME_MODULES.slice(0, i).findLast((p) => order.includes(p));
    order.splice(prev ? order.indexOf(prev) + 1 : 0, 0, k);
  }
  const hidden = Array.isArray(v.hidden) ? [...new Set(v.hidden.filter(isHomeModule))] : [];
  return { order, hidden };
}
