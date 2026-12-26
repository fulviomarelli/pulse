// Generic blood-pressure CSV parser: auto-detects delimiter and common column names (EN/IT),
// supports ISO/EU/US dates with optional separate time column, and preserves multiple readings per day.
import { fromWall } from "../time";

export type BpColumnMapping = {
  date: number;
  time?: number | null;
  systolic: number;
  diastolic: number;
  pulse?: number | null;
  position?: number | null;
  arm?: number | null;
  notes?: number | null;
};

export type ParsedBpRow = {
  measuredAt: number;
  day: string;
  systolic: number;
  diastolic: number;
  pulseBpm: number | null;
  position: string | null;
  arm: string | null;
  notes: string | null;
};

export type CsvPreview = {
  delimiter: string;
  headers: string[];
  rows: string[][];
  suggested: Partial<BpColumnMapping>;
};

export function detectDelimiter(text: string): string {
  const line = text.split(/\r?\n/, 1)[0] ?? "";
  const counts = [",", ";", "\t"].map((d) => [d, line.split(d).length - 1] as const);
  counts.sort((a, b) => b[1] - a[1]);
  return counts[0][1] > 0 ? counts[0][0] : ",";
}

/** RFC-4180 aware single-delimiter CSV parser. */
export function parseCsvMatrix(text: string, delimiter?: string): { delimiter: string; headers: string[]; rows: string[][] } {
  const clean = text.replace(/^\uFEFF/, "").trim();
  if (!clean) return { delimiter: delimiter ?? ",", headers: [], rows: [] };
  const sep = delimiter ?? detectDelimiter(clean);
  const out: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === sep) {
      row.push(cell.trim());
      cell = "";
    } else if (ch === "\n") {
      row.push(cell.trim());
      if (row.some((c) => c !== "")) out.push(row);
      row = [];
      cell = "";
    } else if (ch !== "\r") {
      cell += ch;
    }
  }
  row.push(cell.trim());
  if (row.some((c) => c !== "")) out.push(row);
  if (!out.length) return { delimiter: sep, headers: [], rows: [] };
  return { delimiter: sep, headers: out[0], rows: out.slice(1) };
}

export function suggestBpMapping(headers: string[]): Partial<BpColumnMapping> {
  const norm = headers.map((h) => h.toLowerCase().replace(/[^a-z0-9]/g, ""));
  const find = (...patterns: RegExp[]) => {
    const idx = norm.findIndex((h) => patterns.some((p) => p.test(h)));
    return idx >= 0 ? idx : undefined;
  };
  return {
    date: find(/datetime/, /^data/, /^date/, /timestamp/, /giorno/),
    time: find(/^ora/, /^time/, /hour/),
    systolic: find(/systol/, /sistol/, /^sys$/, /^max/, /massim/),
    diastolic: find(/diastol/, /^dia$/, /^min/, /minim/),
    pulse: find(/pulse/, /polso/, /bpm/, /heartrate/, /^hr$/, /battit/, /freq/),
    position: find(/posit/, /posiz/, /postur/),
    arm: find(/^arm/, /bracc/, /^side/, /lato/),
    notes: find(/^note/, /comment/, /memo/),
  };
}

export function previewBloodPressureCsv(text: string, delimiter?: string): CsvPreview {
  const { delimiter: sep, headers, rows } = parseCsvMatrix(text, delimiter);
  return { delimiter: sep, headers, rows: rows.slice(0, 8), suggested: suggestBpMapping(headers) };
}

/** Parses ISO, EU (DD/MM/YYYY or DD.MM.YYYY), or US-like dates plus optional time into unix seconds in `tz`. */
export function parseDateTime(dateRaw: string, timeRaw: string | undefined | null, tz: string): { ts: number; day: string } | null {
  const d = dateRaw.trim();
  if (!d) return null;
  const isoMatch = /^(\d{4})-(\d{2})-(\d{2})(?:[T\s](\d{1,2}):(\d{2})(?::(\d{2}))?)?/.exec(d);
  let year: number;
  let month: number;
  let dayNum: number;
  let hh = 12;
  let mm = 0;

  if (isoMatch) {
    year = Number(isoMatch[1]);
    month = Number(isoMatch[2]);
    dayNum = Number(isoMatch[3]);
    if (isoMatch[4] != null) {
      hh = Number(isoMatch[4]);
      mm = Number(isoMatch[5]);
    }
    // If full ISO with timezone offset / Z, trust Date.parse directly.
    if (/(Z|[+-]\d{2}:?\d{2})$/.test(d)) {
      const ms = Date.parse(d);
      if (!Number.isNaN(ms)) {
        const ts = Math.floor(ms / 1000);
        return { ts, day: `${isoMatch[1]}-${isoMatch[2]}-${isoMatch[3]}` };
      }
    }
  } else {
    const euMatch = /^(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{4})(?:[T\s](\d{1,2}):(\d{2}))?/.exec(d);
    if (!euMatch) return null;
    dayNum = Number(euMatch[1]);
    month = Number(euMatch[2]);
    year = Number(euMatch[3]);
    if (month > 12 && dayNum <= 12) [dayNum, month] = [month, dayNum]; // swap MM/DD if unambiguous
    if (euMatch[4] != null) {
      hh = Number(euMatch[4]);
      mm = Number(euMatch[5]);
    }
  }

  if (timeRaw?.trim()) {
    const tm = /^(\d{1,2}):(\d{2})(?:\s*(am|pm))?/i.exec(timeRaw.trim());
    if (tm) {
      hh = Number(tm[1]);
      mm = Number(tm[2]);
      if (tm[3]?.toLowerCase() === "pm" && hh < 12) hh += 12;
      if (tm[3]?.toLowerCase() === "am" && hh === 12) hh = 0;
    }
  }
  if (month < 1 || month > 12 || dayNum < 1 || dayNum > 31 || hh < 0 || hh > 23 || mm < 0 || mm > 59) return null;
  const day = `${year}-${String(month).padStart(2, "0")}-${String(dayNum).padStart(2, "0")}`;
  const wallStr = `${day}T${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
  return { ts: fromWall(wallStr, tz), day };
}

const numInt = (raw: string | undefined) => {
  if (!raw) return null;
  const n = Math.round(Number(raw.replace(",", ".")));
  return Number.isFinite(n) ? n : null;
};

export function parseBloodPressureCsv(
  text: string,
  mapping: BpColumnMapping,
  tz: string,
  delimiter?: string,
): { parsed: ParsedBpRow[]; invalid: number } {
  const { rows } = parseCsvMatrix(text, delimiter);
  const parsed: ParsedBpRow[] = [];
  let invalid = 0;
  for (const r of rows) {
    const dt = parseDateTime(r[mapping.date] ?? "", mapping.time != null ? r[mapping.time] : null, tz);
    const sys = numInt(r[mapping.systolic]);
    const dia = numInt(r[mapping.diastolic]);
    if (!dt || sys === null || dia === null || sys < 40 || sys > 300 || dia < 20 || dia > 200 || sys <= dia) {
      invalid++;
      continue;
    }
    const pulse = mapping.pulse != null ? numInt(r[mapping.pulse]) : null;
    parsed.push({
      measuredAt: dt.ts,
      day: dt.day,
      systolic: sys,
      diastolic: dia,
      pulseBpm: pulse !== null && pulse >= 20 && pulse <= 250 ? pulse : null,
      position: mapping.position != null && r[mapping.position] ? r[mapping.position].slice(0, 40) : null,
      arm: mapping.arm != null && r[mapping.arm] ? r[mapping.arm].slice(0, 40) : null,
      notes: mapping.notes != null && r[mapping.notes] ? r[mapping.notes].slice(0, 500) : null,
    });
  }
  return { parsed, invalid };
}
