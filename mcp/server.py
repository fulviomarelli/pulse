"""FastMCP server for Pulse Health.

Exposes 29 tools, 6 resources, and 4 prompts over Streamable HTTP (default) or stdio (--stdio).
Authenticates every call against Pulse using the caller's `pulse_...` Bearer token.
"""

from __future__ import annotations

import json
import os
import sys
from typing import Any

import httpx
from fastmcp import FastMCP
from fastmcp.exceptions import ToolError
from fastmcp.server.dependencies import get_http_headers
from starlette.requests import Request
from starlette.responses import PlainTextResponse

PULSE_API_URL = os.getenv("PULSE_API_URL", "http://pulse:3000").rstrip("/")
DEFAULT_TIMEOUT = 30.0
SYNC_TIMEOUT = 65.0

mcp = FastMCP(
    "Pulse Health",
    instructions=(
        "Personal health assistant backed by self-hosted Pulse (Google Health / Fitbit, "
        "Health Connect, blood pressure, body composition, nutrition, journal, and goals). "
        "Always fetch numbers with tools before stating them, respect missing-data reasons "
        "instead of guessing, and remind users insights are informational rather than medical advice."
    ),
)


def _extract_token() -> str | None:
    headers = get_http_headers(include_all=True) or {}
    auth = headers.get("authorization") or ""
    if auth.lower().startswith("bearer "):
        tok = auth[7:].strip()
        if tok:
            return tok
    api_key = (headers.get("x-api-key") or "").strip()
    if api_key:
        return api_key
    env_tok = os.getenv("PULSE_API_TOKEN", "").strip()
    return env_tok or None


async def _call_pulse(tool: str, payload: dict[str, Any] | None = None, *, timeout: float = DEFAULT_TIMEOUT) -> Any:
    token = _extract_token()
    if not token:
        raise ToolError("Missing Authorization: Bearer pulse_... token (create one in Pulse Settings > Data source).")
    body = {k: v for k, v in (payload or {}).items() if v is not None}
    url = f"{PULSE_API_URL}/api/agent/{tool}"
    try:
        async with httpx.AsyncClient(timeout=timeout) as client:
            resp = await client.post(
                url,
                headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"},
                json=body,
            )
    except httpx.HTTPError as exc:
        raise ToolError(f"Pulse API request failed: {exc}") from exc

    try:
        parsed = resp.json()
    except ValueError:
        raise ToolError(f"Pulse API returned HTTP {resp.status_code} (non-JSON response)")

    if resp.status_code >= 400 or not parsed.get("ok"):
        raise ToolError(parsed.get("error") or f"Pulse API error (HTTP {resp.status_code})")
    return parsed.get("data")


@mcp.custom_route("/health", methods=["GET"])
async def health(_request: Request) -> PlainTextResponse:
    return PlainTextResponse("ok")


# ── Read tools (18) ──────────────────────────────────────────────────────────


@mcp.tool(annotations={"readOnlyHint": True})
async def get_profile() -> dict[str, Any]:
    """Get user profile: age, sex, max HR, height, time zone, BP guideline, custom HR zones, and data date bounds."""
    return await _call_pulse("get_profile")


@mcp.tool(annotations={"readOnlyHint": True})
async def get_day(day: str | None = None) -> dict[str, Any]:
    """Get daily digest for YYYY-MM-DD (default today): recovery, sleep, strain, energy bank, stress, and guidance."""
    return await _call_pulse("get_day", {"day": day})


@mcp.tool(annotations={"readOnlyHint": True})
async def get_sleep(day: str | None = None) -> dict[str, Any]:
    """Get sleep analysis for wake day YYYY-MM-DD (default today): performance, stages, need, summary, and planner."""
    return await _call_pulse("get_sleep", {"day": day})


@mcp.tool(annotations={"readOnlyHint": True})
async def get_health(day: str | None = None) -> dict[str, Any]:
    """Get health monitor, vitals, blood pressure summary, illness watch, Pulse Age, VO2max, ACWR, HRV status, and readiness."""
    return await _call_pulse("get_health", {"day": day})


@mcp.tool(annotations={"readOnlyHint": True})
async def get_trend(metric: str, start: str | None = None, end: str | None = None) -> dict[str, Any]:
    """Get daily trend series (max 90d) and prior-period comparison for a Pulse trend metric key (e.g. recovery, hrv, rhr, sleep_performance, strain, steps, weight)."""
    return await _call_pulse("get_trend", {"metric": metric, "start": start, "end": end})


@mcp.tool(annotations={"readOnlyHint": True})
async def get_metric_detail(key: str, range: str = "30d", day: str | None = None) -> dict[str, Any]:
    """Get detailed metric stats and points for any Pulse detail key (steps, calories, hrv, rhr, resp, spo2, skin, weight, body_fat, distance, floors, elevation, azm, active_minutes, avg_hr, min_hr, max_hr, zone_kcal_*, water, calories_in, protein, carbs, fat, glucose, core_temp, swim_strokes). Range: 7d|14d|30d|90d|6m|1y."""
    return await _call_pulse("get_metric_detail", {"key": key, "range": range, "day": day})


@mcp.tool(annotations={"readOnlyHint": True})
async def get_activities(days: int = 14, limit: int = 50) -> dict[str, Any]:
    """List recent workouts over the last 1..90 days (up to 50 items)."""
    return await _call_pulse("get_activities", {"days": days, "limit": limit})


@mcp.tool(annotations={"readOnlyHint": True})
async def get_activity(id: str) -> dict[str, Any]:
    """Get detailed workout analysis by activity ID: stats, HR zones, HR recovery, training effect, and insight."""
    return await _call_pulse("get_activity", {"id": id})


@mcp.tool(annotations={"readOnlyHint": True})
async def get_activity_telemetry(id: str, includeSeries: bool = True, maxPoints: int = 200) -> dict[str, Any]:
    """Get Health Connect telemetry for an exercise: laps, avg/max power, avg speed, cadence, and downsampled GPS route/series."""
    return await _call_pulse("get_activity_telemetry", {"id": id, "includeSeries": includeSeries, "maxPoints": maxPoints})


@mcp.tool(annotations={"readOnlyHint": True})
async def get_blood_pressure(day: str | None = None, from_day: str | None = None, to_day: str | None = None) -> dict[str, Any]:
    """Get blood pressure summary (latest, 7d/30d averages, day readings) or a full date range when from_day/to_day (YYYY-MM-DD) are given."""
    return await _call_pulse("get_blood_pressure", {"day": day, "from": from_day, "to": to_day})


@mcp.tool(annotations={"readOnlyHint": True})
async def get_body_composition(day: str | None = None, limit: int = 30) -> dict[str, Any]:
    """Get latest and recent body composition readings (lean mass, bone mass, body water %) plus weight and body fat history."""
    return await _call_pulse("get_body_composition", {"day": day, "limit": limit})


@mcp.tool(annotations={"readOnlyHint": True})
async def get_intraday_biometrics(day: str | None = None, types: list[str] | None = None, includeWaveform: bool = False) -> dict[str, Any]:
    """Get intraday biometrics (HRV, SpO2, sleep resp, activity level, zone kcal, swim lengths, basal energy), minute series (hr, stress, energy_bank, load), and heart rhythm records (ECG/IRN) for a day."""
    return await _call_pulse("get_intraday_biometrics", {"day": day, "types": types, "includeWaveform": includeWaveform})


@mcp.tool(annotations={"readOnlyHint": True})
async def get_nutrition(day: str | None = None) -> dict[str, Any]:
    """Get daily nutrition macros, calories burned, 14-day energy balance, and frequent recent foods."""
    return await _call_pulse("get_nutrition", {"day": day})


@mcp.tool(annotations={"readOnlyHint": True})
async def get_goals() -> dict[str, Any]:
    """Get weekly and daily targets and current progress (sleep, strain, HR zones, strength, steps, calories)."""
    return await _call_pulse("get_goals")


@mcp.tool(annotations={"readOnlyHint": True})
async def get_journal_impacts(outcome: str = "recovery") -> dict[str, Any]:
    """Get statistical impact of logged behaviours/tags on outcome ('recovery', 'hrv', or 'sleep')."""
    return await _call_pulse("get_journal_impacts", {"outcome": outcome})


@mcp.tool(annotations={"readOnlyHint": True})
async def get_journal_entries(from_day: str | None = None, to_day: str | None = None) -> dict[str, Any]:
    """Get raw journal tag entries and free-text daily notes between from_day and to_day (YYYY-MM-DD, default last 14 days)."""
    return await _call_pulse("get_journal_entries", {"from": from_day, "to": to_day})


@mcp.tool(annotations={"readOnlyHint": True})
async def get_report(kind: str = "week") -> dict[str, Any]:
    """Get latest 'week' or 'month' summary report with score dials, averages, training balance, and highlights."""
    return await _call_pulse("get_report", {"kind": kind})


@mcp.tool(annotations={"readOnlyHint": True})
async def get_sync_status() -> dict[str, Any]:
    """Get data source sync status per data type and metadata of API tokens (prefixes and last-used timestamps only)."""
    return await _call_pulse("get_sync_status")


# ── Memory tools (3) ─────────────────────────────────────────────────────────


@mcp.tool(annotations={"readOnlyHint": True})
async def list_memories() -> dict[str, Any]:
    """List active persistent user context memories (conditions, medications, injuries, goals, preferences)."""
    return await _call_pulse("list_memories")


@mcp.tool(annotations={"readOnlyHint": False})
async def save_memory(
    text: str,
    category: str = "other",
    expiresDay: str | None = None,
    supersedesId: str | None = None,
) -> dict[str, Any]:
    """Save a durable or expiring personal fact (category: condition|medication|injury|goal|preference|other). Never store numeric biometrics."""
    return await _call_pulse(
        "save_memory",
        {"text": text, "category": category, "expiresDay": expiresDay, "supersedesId": supersedesId},
    )


@mcp.tool(annotations={"readOnlyHint": False})
async def delete_memory(id: str) -> dict[str, Any]:
    """Delete a saved memory by ID (restores any older memory it superseded)."""
    return await _call_pulse("delete_memory", {"id": id})


# ── Write & action tools (8) ─────────────────────────────────────────────────


@mcp.tool(annotations={"readOnlyHint": False})
async def log_blood_pressure(
    systolic: int,
    diastolic: int,
    pulseBpm: int | None = None,
    position: str | None = None,
    arm: str | None = None,
    notes: str | None = None,
    at: str | None = None,
) -> dict[str, Any]:
    """Log a blood pressure reading (systolic/diastolic mmHg, optional pulseBpm, position, arm, notes, and local timestamp YYYY-MM-DDTHH:mm)."""
    return await _call_pulse(
        "log_blood_pressure",
        {
            "systolic": systolic,
            "diastolic": diastolic,
            "pulseBpm": pulseBpm,
            "position": position,
            "arm": arm,
            "notes": notes,
            "at": at,
        },
    )


@mcp.tool(annotations={"readOnlyHint": False})
async def log_water(ml: int, at: str | None = None) -> dict[str, Any]:
    """Log water intake in milliliters (10..5000). Optional local timestamp YYYY-MM-DDTHH:mm."""
    return await _call_pulse("log_water", {"ml": ml, "at": at})


@mcp.tool(annotations={"readOnlyHint": False})
async def log_food(
    meal: str,
    kcal: int,
    name: str | None = None,
    protein: float | None = None,
    carbs: float | None = None,
    fat: float | None = None,
    at: str | None = None,
) -> dict[str, Any]:
    """Log a food entry (meal: breakfast|lunch|dinner|snack, kcal, optional name and macros in grams, local timestamp YYYY-MM-DDTHH:mm)."""
    return await _call_pulse(
        "log_food",
        {"meal": meal, "kcal": kcal, "name": name, "protein": protein, "carbs": carbs, "fat": fat, "at": at},
    )


@mcp.tool(annotations={"readOnlyHint": False})
async def log_weight(kg: float, fatPct: float | None = None, at: str | None = None) -> dict[str, Any]:
    """Log body weight in kg (20..300) and optional body fat percentage (2..75). Optional local timestamp YYYY-MM-DDTHH:mm."""
    return await _call_pulse("log_weight", {"kg": kg, "fatPct": fatPct, "at": at})


@mcp.tool(annotations={"readOnlyHint": False})
async def log_mood(moods: list[str], valence: str | None = None, at: str | None = None) -> dict[str, Any]:
    """Log mood tags (1..5 items) with optional valence and local timestamp YYYY-MM-DDTHH:mm."""
    return await _call_pulse("log_mood", {"moods": moods, "valence": valence, "at": at})


@mcp.tool(annotations={"readOnlyHint": False})
async def log_symptoms(symptoms: list[str], at: str | None = None) -> dict[str, Any]:
    """Log symptoms (1..10 items) with optional local timestamp YYYY-MM-DDTHH:mm."""
    return await _call_pulse("log_symptoms", {"symptoms": symptoms, "at": at})


@mcp.tool(annotations={"readOnlyHint": False})
async def update_goals(
    sleepHoursTarget: float | None = None,
    strainTarget: float | None = None,
    zone13MinTarget: int | None = None,
    zone45MinTarget: int | None = None,
    strengthMinTarget: int | None = None,
    stepsDailyTarget: int | None = None,
    caloriesDailyTarget: int | None = None,
) -> dict[str, Any]:
    """Partially update weekly and daily personal goals and return the updated progress snapshot."""
    return await _call_pulse(
        "update_goals",
        {
            "sleepHoursTarget": sleepHoursTarget,
            "strainTarget": strainTarget,
            "zone13MinTarget": zone13MinTarget,
            "zone45MinTarget": zone45MinTarget,
            "strengthMinTarget": strengthMinTarget,
            "stepsDailyTarget": stepsDailyTarget,
            "caloriesDailyTarget": caloriesDailyTarget,
        },
    )


@mcp.tool(annotations={"readOnlyHint": False})
async def trigger_sync() -> dict[str, Any]:
    """Trigger an immediate Google Health sync for the authenticated user and wait for completion."""
    return await _call_pulse("trigger_sync", timeout=SYNC_TIMEOUT)


# ── Resources (6) ────────────────────────────────────────────────────────────


@mcp.resource("pulse://profile", mime_type="application/json")
async def res_profile() -> str:
    """User profile and data bounds."""
    return json.dumps(await _call_pulse("get_profile"), indent=2)


@mcp.resource("pulse://today", mime_type="application/json")
async def res_today() -> str:
    """Today's recovery, sleep, strain, energy bank, and stress digest."""
    return json.dumps(await _call_pulse("get_day"), indent=2)


@mcp.resource("pulse://health", mime_type="application/json")
async def res_health() -> str:
    """Current vitals monitor, fitness, HRV status, and readiness."""
    return json.dumps(await _call_pulse("get_health"), indent=2)


@mcp.resource("pulse://blood-pressure", mime_type="application/json")
async def res_blood_pressure() -> str:
    """Latest blood pressure reading, 7d/30d averages, and recent history."""
    return json.dumps(await _call_pulse("get_blood_pressure"), indent=2)


@mcp.resource("pulse://goals", mime_type="application/json")
async def res_goals() -> str:
    """Current weekly and daily goals and progress."""
    return json.dumps(await _call_pulse("get_goals"), indent=2)


@mcp.resource("pulse://memories", mime_type="application/json")
async def res_memories() -> str:
    """Active persistent coach memories."""
    return json.dumps(await _call_pulse("list_memories"), indent=2)


# ── Prompts (4) ──────────────────────────────────────────────────────────────


@mcp.prompt()
def daily_briefing(day: str = "") -> str:
    """Morning readiness and training briefing prompt."""
    target = f"for {day}" if day else "for today"
    return (
        f"Give me a concise morning briefing {target}. Fetch `get_day`, `get_sleep`, `get_health`, "
        "and `list_memories`. Summarize recovery, sleep quality, vitals/BP flags, readiness, "
        "and recommend today's training intensity. Flag missing data honestly."
    )


@mcp.prompt()
def weekly_review() -> str:
    """Weekly performance, recovery, and goals review."""
    return (
        "Run a weekly health review. Call `get_report(kind='week')`, `get_goals`, `get_activities(days=7)`, "
        "`get_journal_impacts(outcome='recovery')`, and `get_nutrition`. Highlight wins, bottlenecks, "
        "training balance (Zone 1-3 vs 4-5 and strength), and 3 concrete adjustments for next week."
    )


@mcp.prompt()
def blood_pressure_review(days: int = 30) -> str:
    """Blood pressure trend review against the user's configured guideline."""
    return (
        f"Review my blood pressure over the last {days} days. Call `get_profile`, `get_blood_pressure`, "
        "`get_trend(metric='rhr')`, and `get_trend(metric='hrv')`. Report guideline category (ESH/AHA), "
        "7d vs 30d averages, morning/evening or notable spikes, and lifestyle correlations without giving a medical diagnosis."
    )


@mcp.prompt()
def workout_debrief(activity_id: str) -> str:
    """Deep-dive debrief for a single workout session."""
    return (
        f"Analyze workout `{activity_id}` using `get_activity(id='{activity_id}')` and "
        f"`get_activity_telemetry(id='{activity_id}')`. Compare HR zones, strain, training effect, "
        "power/speed/cadence (if present), and recovery context for my next session."
    )


if __name__ == "__main__":
    if "--stdio" in sys.argv:
        mcp.run(transport="stdio")
    else:
        mcp.run(
            transport="streamable-http",
            host="0.0.0.0",
            port=int(os.getenv("PORT", "8000")),
            path="/mcp",
            stateless_http=True,
        )
