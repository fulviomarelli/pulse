import { describe, expect, it } from "vitest";
import { parseBloodPressureCsv, previewBloodPressureCsv } from "./csvBloodPressure";

describe("parseBloodPressureCsv", () => {
  it("auto-detects semicolon delimiter and Italian headers, keeping multiple readings per day", () => {
    const csv = [
      "Data;Ora;Sistolica;Diastolica;Polso;Braccio;Posizione;Note",
      "26/12/2026;08:15;118;76;60;Sinistro;Seduto;Sveglio",
      "26/12/2026;20:30;124;80;64;Sinistro;Seduto;Sera",
      "26/12/2026;21:00;80;120;64;Sinistro;Seduto;Invalid sys<=dia",
    ].join("\n");
    const prev = previewBloodPressureCsv(csv);
    expect(prev.delimiter).toBe(";");
    expect(prev.suggested).toMatchObject({ date: 0, time: 1, systolic: 2, diastolic: 3, pulse: 4, arm: 5, position: 6, notes: 7 });

    const { parsed, invalid } = parseBloodPressureCsv(
      csv,
      {
        date: 0,
        time: 1,
        systolic: 2,
        diastolic: 3,
        pulse: 4,
        arm: 5,
        position: 6,
        notes: 7,
      },
      "Europe/Rome",
      ";",
    );
    expect(parsed).toHaveLength(2);
    expect(invalid).toBe(1);
    expect(parsed[0].day).toBe("2026-12-26");
    expect(parsed[1].day).toBe("2026-12-26");
    expect(parsed[0].measuredAt).not.toBe(parsed[1].measuredAt);
  });
});
