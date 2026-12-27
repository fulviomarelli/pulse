"""FastMCP server for Pulse Health.

Exposes 68 tools, 8 resources, and 4 prompts over Streamable HTTP (default) or stdio (--stdio).
Raw Health Connect / Google Health records are never mutated: hygiene, deduplication, and
overrides use reversible overlay tables with audit logging and dryRun defaults.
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
        "Personal health & coaching platform backed by self-hosted Pulse (Google Health / Fitbit, "
        "Health Connect, blood pressure, body composition, nutrition, journal, training plans, "
        "injuries, and reversible data hygiene with audit logs). Always fetch numbers with tools "
        "before stating them, never assume missing data, use dryRun=true before destructive or "
        "bulk hygiene calls, and note that insights are informational rather than medical advice."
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
        code = parsed.get("code")
        msg = parsed.get("error") or f"Pulse API error (HTTP {resp.status_code})"
        raise ToolError(f"[{code}] {msg}" if code else msg)
    return parsed.get("data")


@mcp.custom_route("/health", methods=["GET"])
async def health(_request: Request) -> PlainTextResponse:
    return PlainTextResponse("ok")


# ── Core reads & analysis (20) ───────────────────────────────────────────────


@mcp.tool(annotations={"readOnlyHint": True})
async def get_profile() -> dict[str, Any]:
    """Get user profile including age, sex, maxHr, maxHrSource, lthr, hrZoneMethod, rhrBaselinePolicy, customHrZones, bpGuideline, timeZone, and date bounds."""
    return await _call_pulse("get_profile")


@mcp.tool(annotations={"readOnlyHint": True})
async def get_day(day: str | None = None) -> dict[str, Any]:
    """Get daily digest for YYYY-MM-DD (default today): recovery, sleep, strain, energy bank, stress, and guidance."""
    return await _call_pulse("get_day", {"day": day})


@mcp.tool(annotations={"readOnlyHint": True})
async def get_sleep(day: str | None = None) -> dict[str, Any]:
    """Get sleep analysis for wake day YYYY-MM-DD with bedAtLocal, wakeAtLocal, timezone, and filtered SpO2 stats."""
    return await _call_pulse("get_sleep", {"day": day})


@mcp.tool(annotations={"readOnlyHint": True})
async def get_health(day: str | None = None) -> dict[str, Any]:
    """Get health monitor, vitals, blood pressure summary, illness watch, Pulse Age, VO2max, ACWR, HRV status, and readiness."""
    return await _call_pulse("get_health", {"day": day})


@mcp.tool(annotations={"readOnlyHint": True})
async def get_trend(metric: str, start: str | None = None, end: str | None = None, bucket: str = "day") -> dict[str, Any]:
    """Get up to 365d trend series with p10/p50/p90 percentiles and bucket (day|week|month). Supports core metrics plus vo2max, acwr, training_load_acute, training_load_chronic, training_readiness, pulse_age, sleep_debt, sleep_efficiency, rem_min, deep_min, hr_recovery, weekly_z13_min, weekly_z45_min."""
    return await _call_pulse("get_trend", {"metric": metric, "start": start, "end": end, "bucket": bucket})


@mcp.tool(annotations={"readOnlyHint": True})
async def get_metric_detail(key: str, range: str = "30d", day: str | None = None) -> dict[str, Any]:
    """Get detailed metric stats and points for any Pulse detail key. Range: 7d|14d|30d|90d|6m|1y."""
    return await _call_pulse("get_metric_detail", {"key": key, "range": range, "day": day})


@mcp.tool(annotations={"readOnlyHint": True})
async def get_activities(
    days: int | None = None,
    from_day: str | None = None,
    to_day: str | None = None,
    type: list[str] | None = None,
    source: list[str] | None = None,
    minStrain: float | None = None,
    includeHidden: bool = False,
    deduplicated: bool = True,
    limit: int = 30,
    cursor: str | None = None,
    sort: str = "date_desc",
) -> dict[str, Any]:
    """List workouts with date/type/source/strain filters, dedup/hidden toggles, cursor pagination, and sort (date_desc|date_asc|strain_desc|duration_desc)."""
    return await _call_pulse(
        "get_activities",
        {
            "days": days,
            "from": from_day,
            "to": to_day,
            "type": type,
            "source": source,
            "minStrain": minStrain,
            "includeHidden": includeHidden,
            "deduplicated": deduplicated,
            "limit": limit,
            "cursor": cursor,
            "sort": sort,
        },
    )


@mcp.tool(annotations={"readOnlyHint": True})
async def get_activity(id: str) -> dict[str, Any]:
    """Get full workout analysis: local timestamps, source/device, dataQuality, zoneBasis, hrRecoveryDetail (30/60/120/180s), aerobicMetrics (drift/TRIMP/EPOC/TSS-like), splits, and override."""
    return await _call_pulse("get_activity", {"id": id})


@mcp.tool(annotations={"readOnlyHint": True})
async def get_activity_telemetry(id: str, includeSeries: bool = True, maxPoints: int = 200) -> dict[str, Any]:
    """Get Health Connect telemetry for an exercise: laps, avg/max power, avg speed, cadence, and downsampled GPS route/series."""
    return await _call_pulse("get_activity_telemetry", {"id": id, "includeSeries": includeSeries, "maxPoints": maxPoints})


@mcp.tool(annotations={"readOnlyHint": True})
async def analyze_intervals(
    activityId: str,
    plannedWorkoutId: str | None = None,
    mode: str = "auto",
    workThresholdBpm: float | None = None,
    recoveryGateBpm: float | None = None,
    manualBlocks: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Segment workout HR into warmup/work/recovery/cooldown blocks, drop rates, gate timing, out-of-plan blocks, adherenceScore (0-100), and deviations."""
    return await _call_pulse(
        "analyze_intervals",
        {
            "activityId": activityId,
            "plannedWorkoutId": plannedWorkoutId,
            "mode": mode,
            "workThresholdBpm": workThresholdBpm,
            "recoveryGateBpm": recoveryGateBpm,
            "manualBlocks": manualBlocks,
        },
    )


@mcp.tool(annotations={"readOnlyHint": True})
async def compare_activities(activityIds: list[str]) -> dict[str, Any]:
    """Compare 2-10 workouts side by side: pace, avgHR, efficiencyFactor, HRR60s, strain, TRIMP, cardiac drift, training effect, and next-day recovery."""
    return await _call_pulse("compare_activities", {"activityIds": activityIds})


@mcp.tool(annotations={"readOnlyHint": True})
async def get_blood_pressure(day: str | None = None, from_day: str | None = None, to_day: str | None = None) -> dict[str, Any]:
    """Get blood pressure summary (latest, 7d/30d averages, day readings) or a full date range when from_day/to_day are given."""
    return await _call_pulse("get_blood_pressure", {"day": day, "from": from_day, "to": to_day})


@mcp.tool(annotations={"readOnlyHint": True})
async def get_body_composition(day: str | None = None, limit: int = 30) -> dict[str, Any]:
    """Get latest and recent body composition readings (lean mass, bone mass, body water %) plus weight/body fat history."""
    return await _call_pulse("get_body_composition", {"day": day, "limit": limit})


@mcp.tool(annotations={"readOnlyHint": True})
async def get_intraday_biometrics(
    day: str | None = None,
    types: list[str] | None = None,
    fromTime: str | None = None,
    toTime: str | None = None,
    bucketSec: int = 60,
    statsOnly: bool = False,
    includeWaveform: bool = False,
) -> dict[str, Any]:
    """Get intraday biometrics, heart rhythm records (ECG/IRN), and windowed/downsampled minute series (fromTime/toTime HH:mm, bucketSec 60|300|900, statsOnly)."""
    return await _call_pulse(
        "get_intraday_biometrics",
        {
            "day": day,
            "types": types,
            "fromTime": fromTime,
            "toTime": toTime,
            "bucketSec": bucketSec,
            "statsOnly": statsOnly,
            "includeWaveform": includeWaveform,
        },
    )


@mcp.tool(annotations={"readOnlyHint": True})
async def get_nutrition(day: str | None = None) -> dict[str, Any]:
    """Get daily nutrition macros, calories burned, 14-day energy balance, and frequent recent foods."""
    return await _call_pulse("get_nutrition", {"day": day})


@mcp.tool(annotations={"readOnlyHint": True})
async def get_goals() -> dict[str, Any]:
    """Get weekly and daily targets and current progress."""
    return await _call_pulse("get_goals")


@mcp.tool(annotations={"readOnlyHint": True})
async def get_journal_impacts(outcome: str = "recovery") -> dict[str, Any]:
    """Get statistical impact of logged behaviours/tags on outcome ('recovery', 'hrv', or 'sleep')."""
    return await _call_pulse("get_journal_impacts", {"outcome": outcome})


@mcp.tool(annotations={"readOnlyHint": True})
async def get_journal_entries(from_day: str | None = None, to_day: str | None = None) -> dict[str, Any]:
    """Get raw journal tag entries and free-text daily notes between from_day and to_day (YYYY-MM-DD)."""
    return await _call_pulse("get_journal_entries", {"from": from_day, "to": to_day})


@mcp.tool(annotations={"readOnlyHint": True})
async def get_report(kind: str = "week") -> dict[str, Any]:
    """Get latest 'week' or 'month' summary report with score dials, averages, training balance, and highlights."""
    return await _call_pulse("get_report", {"kind": kind})


@mcp.tool(annotations={"readOnlyHint": True})
async def get_sync_status(includeRevoked: bool = False) -> dict[str, Any]:
    """Get sync status per data type, lastDataPointAt timestamps, and active API token metadata (revoked hidden unless includeRevoked=true)."""
    return await _call_pulse("get_sync_status", {"includeRevoked": includeRevoked})


# ── Pillar 1: Plans & structured workouts (11) ───────────────────────────────


@mcp.tool(annotations={"readOnlyHint": False})
async def create_plan(
    name: str,
    goal: str,
    startDay: str,
    endDay: str,
    status: str = "draft",
    constraints: dict[str, Any] | None = None,
    phases: list[dict[str, Any]] | None = None,
    id: str | None = None,
    idempotencyKey: str | None = None,
) -> dict[str, Any]:
    """Create a training plan/mesocycle (goal: vo2max|10k|base|hypertrophy|rehab|cut; status: draft|active|paused|completed|archived)."""
    return await _call_pulse(
        "create_plan",
        {"id": id, "name": name, "goal": goal, "startDay": startDay, "endDay": endDay, "status": status, "constraints": constraints, "phases": phases, "idempotencyKey": idempotencyKey},
    )


@mcp.tool(annotations={"readOnlyHint": False})
async def update_plan(
    id: str,
    name: str | None = None,
    goal: str | None = None,
    startDay: str | None = None,
    endDay: str | None = None,
    status: str | None = None,
    constraints: dict[str, Any] | None = None,
    phases: list[dict[str, Any]] | None = None,
    reason: str | None = None,
    idempotencyKey: str | None = None,
) -> dict[str, Any]:
    """Update an existing training plan (audited)."""
    return await _call_pulse(
        "update_plan",
        {"id": id, "name": name, "goal": goal, "startDay": startDay, "endDay": endDay, "status": status, "constraints": constraints, "phases": phases, "reason": reason, "idempotencyKey": idempotencyKey},
    )


@mcp.tool(annotations={"readOnlyHint": True})
async def get_plan(id: str) -> dict[str, Any]:
    """Get a training plan and all its planned workouts."""
    return await _call_pulse("get_plan", {"id": id})


@mcp.tool(annotations={"readOnlyHint": True})
async def list_plans(status: str | None = None) -> dict[str, Any]:
    """List training plans, optionally filtered by status."""
    return await _call_pulse("list_plans", {"status": status})


@mcp.tool(annotations={"readOnlyHint": False})
async def delete_plan(id: str, dryRun: bool = True, reason: str | None = None, idempotencyKey: str | None = None) -> dict[str, Any]:
    """Delete a training plan (dryRun=true by default; reversible via audit log)."""
    return await _call_pulse("delete_plan", {"id": id, "dryRun": dryRun, "reason": reason, "idempotencyKey": idempotencyKey})


@mcp.tool(annotations={"readOnlyHint": False})
async def upsert_planned_workouts(
    workouts: list[dict[str, Any]],
    reason: str | None = None,
    idempotencyKey: str | None = None,
) -> dict[str, Any]:
    """Batch create/update planned workouts (with structured interval steps[] and optional gateCondition)."""
    return await _call_pulse("upsert_planned_workouts", {"workouts": workouts, "reason": reason, "idempotencyKey": idempotencyKey})


@mcp.tool(annotations={"readOnlyHint": True})
async def get_planned_workouts(planId: str | None = None, from_day: str | None = None, to_day: str | None = None) -> dict[str, Any]:
    """Get planned workouts by planId or date window."""
    return await _call_pulse("get_planned_workouts", {"planId": planId, "from": from_day, "to": to_day})


@mcp.tool(annotations={"readOnlyHint": False})
async def delete_planned_workout(id: str, dryRun: bool = True, reason: str | None = None, idempotencyKey: str | None = None) -> dict[str, Any]:
    """Delete a planned workout (dryRun=true by default)."""
    return await _call_pulse("delete_planned_workout", {"id": id, "dryRun": dryRun, "reason": reason, "idempotencyKey": idempotencyKey})


@mcp.tool(annotations={"readOnlyHint": False})
async def link_activity_to_plan(
    plannedWorkoutId: str,
    activityId: str | None = None,
    autoMatch: bool = True,
    idempotencyKey: str | None = None,
) -> dict[str, Any]:
    """Link an actual workout activityId to a plannedWorkoutId (explicit or auto-match)."""
    return await _call_pulse("link_activity_to_plan", {"plannedWorkoutId": plannedWorkoutId, "activityId": activityId, "autoMatch": autoMatch, "idempotencyKey": idempotencyKey})


@mcp.tool(annotations={"readOnlyHint": True})
async def validate_plan(
    planId: str | None = None,
    plannedWorkouts: list[dict[str, Any]] | None = None,
    horizonDays: int = 14,
) -> dict[str, Any]:
    """Read-only guardrail engine: projects ACWR/strain spikes, consecutive high-intensity/strength days, recovery/injury/schedule conflicts, and 80/20 intensity split."""
    return await _call_pulse("validate_plan", {"planId": planId, "plannedWorkouts": plannedWorkouts, "horizonDays": horizonDays})


@mcp.tool(annotations={"readOnlyHint": True})
async def export_workout(plannedWorkoutId: str, format: str = "json") -> dict[str, Any]:
    """Export a planned workout as json, ics, zwo, or tcx."""
    return await _call_pulse("export_workout", {"plannedWorkoutId": plannedWorkoutId, "format": format})


# ── Pillar 3: Data hygiene & audit (10) ──────────────────────────────────────


@mcp.tool(annotations={"readOnlyHint": True})
async def audit_data_quality(
    from_day: str | None = None,
    to_day: str | None = None,
    checks: list[str] | None = None,
) -> dict[str, Any]:
    """Audit duplicates, outliers (VO2max jumps), sensor artifacts (SpO2 <90%), misclassified workouts, and sync gaps."""
    return await _call_pulse("audit_data_quality", {"from": from_day, "to": to_day, "checks": checks})


@mcp.tool(annotations={"readOnlyHint": False})
async def deduplicate_activities(
    from_day: str | None = None,
    to_day: str | None = None,
    activityIds: list[str] | None = None,
    keepId: str | None = None,
    strategy: str = "richest_telemetry",
    preferSource: str | None = None,
    dryRun: bool = True,
    reason: str = "Deduplicate overlapping workouts",
    idempotencyKey: str | None = None,
) -> dict[str, Any]:
    """Non-destructively deduplicate overlapping workouts via activity_overrides (never deletes raw exercises). dryRun=true by default."""
    return await _call_pulse(
        "deduplicate_activities",
        {"from": from_day, "to": to_day, "activityIds": activityIds, "keepId": keepId, "strategy": strategy, "preferSource": preferSource, "dryRun": dryRun, "reason": reason, "idempotencyKey": idempotencyKey},
    )


@mcp.tool(annotations={"readOnlyHint": False})
async def merge_activities(
    activityIds: list[str],
    keepId: str | None = None,
    strategy: str = "richest_telemetry",
    preferSource: str | None = None,
    dryRun: bool = True,
    reason: str = "Merge duplicate workouts",
    idempotencyKey: str | None = None,
) -> dict[str, Any]:
    """Alias for non-destructive workout deduplication/merging (dryRun=true by default)."""
    return await _call_pulse(
        "merge_activities",
        {"activityIds": activityIds, "keepId": keepId, "strategy": strategy, "preferSource": preferSource, "dryRun": dryRun, "reason": reason, "idempotencyKey": idempotencyKey},
    )


@mcp.tool(annotations={"readOnlyHint": False})
async def update_activity_override(
    activityId: str,
    patch: dict[str, Any],
    reason: str | None = None,
    dryRun: bool = False,
    idempotencyKey: str | None = None,
) -> dict[str, Any]:
    """Set reversible override fields (name, type, excludeFromLoad, excludeFromVo2max, excludeFromBaseline, rpe, surface, elevationGainM, tags, notes) without mutating raw."""
    return await _call_pulse("update_activity_override", {"activityId": activityId, "patch": patch, "reason": reason, "dryRun": dryRun, "idempotencyKey": idempotencyKey})


@mcp.tool(annotations={"readOnlyHint": False})
async def hide_activity(activityId: str, reason: str | None = None, dryRun: bool = True, idempotencyKey: str | None = None) -> dict[str, Any]:
    """Soft-hide a workout via activity_overrides (dryRun=true by default; reversible)."""
    return await _call_pulse("hide_activity", {"activityId": activityId, "reason": reason, "dryRun": dryRun, "idempotencyKey": idempotencyKey})


@mcp.tool(annotations={"readOnlyHint": False})
async def restore_activity(activityId: str, reason: str | None = None, dryRun: bool = False, idempotencyKey: str | None = None) -> dict[str, Any]:
    """Restore a hidden or merged workout via activity_overrides."""
    return await _call_pulse("restore_activity", {"activityId": activityId, "reason": reason, "dryRun": dryRun, "idempotencyKey": idempotencyKey})


@mcp.tool(annotations={"readOnlyHint": False})
async def flag_data_point(
    entityType: str,
    day: str,
    flag: str,
    endDay: str | None = None,
    reason: str | None = None,
    idempotencyKey: str | None = None,
) -> dict[str, Any]:
    """Flag a day/range (sleep|spo2|hrv|rhr|vo2max|weight|blood_pressure|day) as exclude_from_baseline|artifact|outlier_suspect|illness|travel."""
    return await _call_pulse("flag_data_point", {"entityType": entityType, "day": day, "endDay": endDay, "flag": flag, "reason": reason, "idempotencyKey": idempotencyKey})


@mcp.tool(annotations={"readOnlyHint": True})
async def list_mutations(limit: int = 50, includeReverted: bool = True) -> dict[str, Any]:
    """List the MCP audit log (mutationId, ts, tool, entityType, before, after, reverted)."""
    return await _call_pulse("list_mutations", {"limit": limit, "includeReverted": includeReverted})


@mcp.tool(annotations={"readOnlyHint": False})
async def revert_mutation(mutationId: str, dryRun: bool = True) -> dict[str, Any]:
    """Atomically revert an audited MCP mutation back to its `before` snapshot (dryRun=true by default)."""
    return await _call_pulse("revert_mutation", {"mutationId": mutationId, "dryRun": dryRun})


@mcp.tool(annotations={"readOnlyHint": False})
async def create_manual_activity(
    day: str,
    startTime: str,
    durationMin: int,
    type: str,
    name: str | None = None,
    calories: float | None = None,
    distanceM: float | None = None,
    affectsLoad: bool = True,
    notes: str | None = None,
    idempotencyKey: str | None = None,
) -> dict[str, Any]:
    """Log a manual workout (source='manual') not captured by a wearable."""
    return await _call_pulse(
        "create_manual_activity",
        {"day": day, "startTime": startTime, "durationMin": durationMin, "type": type, "name": name, "calories": calories, "distanceM": distanceM, "affectsLoad": affectsLoad, "notes": notes, "idempotencyKey": idempotencyKey},
    )


# ── Pillar 4: Profile, journal, injuries, reports, logs (11) ─────────────────


@mcp.tool(annotations={"readOnlyHint": False})
async def update_profile_training_params(
    maxHr: int | None = None,
    lthr: int | None = None,
    customHrZones: list[int] | None = None,
    hrZoneMethod: str | None = None,
    rhrBaselinePolicy: str | None = None,
    manualRhr: int | None = None,
    excludeTaggedDays: bool | None = None,
    bpGuideline: str | None = None,
    reason: str | None = None,
    idempotencyKey: str | None = None,
) -> dict[str, Any]:
    """Update profile training parameters (maxHr, lthr, customHrZones, hrZoneMethod, rhrBaselinePolicy, manualRhr, excludeTaggedDays, bpGuideline)."""
    return await _call_pulse(
        "update_profile_training_params",
        {"maxHr": maxHr, "lthr": lthr, "customHrZones": customHrZones, "hrZoneMethod": hrZoneMethod, "rhrBaselinePolicy": rhrBaselinePolicy, "manualRhr": manualRhr, "excludeTaggedDays": excludeTaggedDays, "bpGuideline": bpGuideline, "reason": reason, "idempotencyKey": idempotencyKey},
    )


@mcp.tool(annotations={"readOnlyHint": False})
async def log_journal_entry(
    day: str | None = None,
    tags: list[dict[str, Any]] | None = None,
    note: str | None = None,
    idempotencyKey: str | None = None,
) -> dict[str, Any]:
    """Write journal tags (feeding get_journal_impacts) and/or free-text daily note."""
    return await _call_pulse("log_journal_entry", {"day": day, "tags": tags, "note": note, "idempotencyKey": idempotencyKey})


@mcp.tool(annotations={"readOnlyHint": False})
async def update_journal_entry(
    day: str | None = None,
    tags: list[dict[str, Any]] | None = None,
    note: str | None = None,
    idempotencyKey: str | None = None,
) -> dict[str, Any]:
    """Update journal tags and/or free-text daily note for a day."""
    return await _call_pulse("update_journal_entry", {"day": day, "tags": tags, "note": note, "idempotencyKey": idempotencyKey})


@mcp.tool(annotations={"readOnlyHint": False})
async def delete_journal_entry(day: str, tag: str | None = None, deleteNote: bool = False, dryRun: bool = True) -> dict[str, Any]:
    """Delete a journal tag or note for a day (dryRun=true by default)."""
    return await _call_pulse("delete_journal_entry", {"day": day, "tag": tag, "deleteNote": deleteNote, "dryRun": dryRun})


@mcp.tool(annotations={"readOnlyHint": False})
async def upsert_injury(
    area: str,
    severity: int,
    onsetDay: str,
    status: str = "active",
    painTriggers: list[str] | None = None,
    loadRestrictions: list[str] | None = None,
    notes: str | None = None,
    id: str | None = None,
    idempotencyKey: str | None = None,
) -> dict[str, Any]:
    """Create or update a structured injury record (consumed by validate_plan guardrails)."""
    return await _call_pulse(
        "upsert_injury",
        {"id": id, "area": area, "severity": severity, "onsetDay": onsetDay, "status": status, "painTriggers": painTriggers, "loadRestrictions": loadRestrictions, "notes": notes, "idempotencyKey": idempotencyKey},
    )


@mcp.tool(annotations={"readOnlyHint": True})
async def list_injuries(status: str | None = None) -> dict[str, Any]:
    """List injuries, optionally filtered by status (active|recovering|resolved)."""
    return await _call_pulse("list_injuries", {"status": status})


@mcp.tool(annotations={"readOnlyHint": False})
async def save_report(
    title: str,
    periodStart: str,
    periodEnd: str,
    markdown: str,
    kind: str = "custom",
    linkedActivityIds: list[str] | None = None,
    linkedPlanId: str | None = None,
    structuredSummary: dict[str, Any] | None = None,
    id: str | None = None,
    idempotencyKey: str | None = None,
) -> dict[str, Any]:
    """Persist a workout/weekly/block analysis report inside Pulse."""
    return await _call_pulse(
        "save_report",
        {"id": id, "kind": kind, "title": title, "periodStart": periodStart, "periodEnd": periodEnd, "linkedActivityIds": linkedActivityIds, "linkedPlanId": linkedPlanId, "markdown": markdown, "structuredSummary": structuredSummary, "idempotencyKey": idempotencyKey},
    )


@mcp.tool(annotations={"readOnlyHint": True})
async def list_reports(kind: str | None = None, limit: int = 30) -> dict[str, Any]:
    """List saved analysis reports (summaries only)."""
    return await _call_pulse("list_reports", {"kind": kind, "limit": limit})


@mcp.tool(annotations={"readOnlyHint": True})
async def get_saved_report(id: str) -> dict[str, Any]:
    """Retrieve a saved report including its full markdown body."""
    return await _call_pulse("get_saved_report", {"id": id})


@mcp.tool(annotations={"readOnlyHint": True})
async def list_logged_entries(kind: str, from_day: str | None = None, to_day: str | None = None, limit: int = 50) -> dict[str, Any]:
    """List personal logged entries (kind: water|food|weight|mood|symptoms|blood_pressure)."""
    return await _call_pulse("list_logged_entries", {"kind": kind, "from": from_day, "to": to_day, "limit": limit})


@mcp.tool(annotations={"readOnlyHint": False})
async def delete_logged_entry(kind: str, id: str, dryRun: bool = True) -> dict[str, Any]:
    """Delete a manual/MCP logged entry (refuses deleting synced raw rows; dryRun=true by default)."""
    return await _call_pulse("delete_logged_entry", {"kind": kind, "id": id, "dryRun": dryRun})


# ── Memories (3) ─────────────────────────────────────────────────────────────


@mcp.tool(annotations={"readOnlyHint": True})
async def list_memories() -> dict[str, Any]:
    """List active persistent user context memories."""
    return await _call_pulse("list_memories")


@mcp.tool(annotations={"readOnlyHint": False})
async def save_memory(
    text: str,
    category: str = "other",
    expiresDay: str | None = None,
    supersedesId: str | None = None,
    idempotencyKey: str | None = None,
) -> dict[str, Any]:
    """Save a durable or expiring personal fact (category: condition|medication|injury|goal|preference|other)."""
    return await _call_pulse("save_memory", {"text": text, "category": category, "expiresDay": expiresDay, "supersedesId": supersedesId, "idempotencyKey": idempotencyKey})


@mcp.tool(annotations={"readOnlyHint": False})
async def delete_memory(id: str) -> dict[str, Any]:
    """Delete a saved memory by ID (restores any superseded memory)."""
    return await _call_pulse("delete_memory", {"id": id})


# ── Direct writes & sync (8) ─────────────────────────────────────────────────


@mcp.tool(annotations={"readOnlyHint": False})
async def log_blood_pressure(
    systolic: int,
    diastolic: int,
    pulseBpm: int | None = None,
    position: str | None = None,
    arm: str | None = None,
    notes: str | None = None,
    at: str | None = None,
    idempotencyKey: str | None = None,
) -> dict[str, Any]:
    """Log a blood pressure reading (systolic/diastolic mmHg)."""
    return await _call_pulse("log_blood_pressure", {"systolic": systolic, "diastolic": diastolic, "pulseBpm": pulseBpm, "position": position, "arm": arm, "notes": notes, "at": at, "idempotencyKey": idempotencyKey})


@mcp.tool(annotations={"readOnlyHint": False})
async def log_water(ml: int, at: str | None = None, idempotencyKey: str | None = None) -> dict[str, Any]:
    """Log water intake in milliliters (10..5000)."""
    return await _call_pulse("log_water", {"ml": ml, "at": at, "idempotencyKey": idempotencyKey})


@mcp.tool(annotations={"readOnlyHint": False})
async def log_food(
    meal: str,
    kcal: int,
    name: str | None = None,
    protein: float | None = None,
    carbs: float | None = None,
    fat: float | None = None,
    fiber: float | None = None,
    sodiumMg: float | None = None,
    sugar: float | None = None,
    caffeineMg: float | None = None,
    alcoholG: float | None = None,
    at: str | None = None,
    idempotencyKey: str | None = None,
) -> dict[str, Any]:
    """Log a food entry with optional macros and micronutrients (fiber, sodiumMg, sugar, caffeineMg, alcoholG)."""
    return await _call_pulse(
        "log_food",
        {"meal": meal, "kcal": kcal, "name": name, "protein": protein, "carbs": carbs, "fat": fat, "fiber": fiber, "sodiumMg": sodiumMg, "sugar": sugar, "caffeineMg": caffeineMg, "alcoholG": alcoholG, "at": at, "idempotencyKey": idempotencyKey},
    )


@mcp.tool(annotations={"readOnlyHint": False})
async def log_weight(kg: float, fatPct: float | None = None, at: str | None = None, idempotencyKey: str | None = None) -> dict[str, Any]:
    """Log body weight in kg (20..300) and optional body fat percentage (2..75)."""
    return await _call_pulse("log_weight", {"kg": kg, "fatPct": fatPct, "at": at, "idempotencyKey": idempotencyKey})


@mcp.tool(annotations={"readOnlyHint": False})
async def log_mood(moods: list[str], valence: str | None = None, at: str | None = None, idempotencyKey: str | None = None) -> dict[str, Any]:
    """Log mood tags (1..5 items) with optional valence."""
    return await _call_pulse("log_mood", {"moods": moods, "valence": valence, "at": at, "idempotencyKey": idempotencyKey})


@mcp.tool(annotations={"readOnlyHint": False})
async def log_symptoms(symptoms: list[str], at: str | None = None, idempotencyKey: str | None = None) -> dict[str, Any]:
    """Log symptoms (1..10 items)."""
    return await _call_pulse("log_symptoms", {"symptoms": symptoms, "at": at, "idempotencyKey": idempotencyKey})


@mcp.tool(annotations={"readOnlyHint": False})
async def update_goals(
    sleepHoursTarget: float | None = None,
    strainTarget: float | None = None,
    zone13MinTarget: int | None = None,
    zone45MinTarget: int | None = None,
    strengthMinTarget: int | None = None,
    stepsDailyTarget: int | None = None,
    caloriesDailyTarget: int | None = None,
    idempotencyKey: str | None = None,
) -> dict[str, Any]:
    """Partially update weekly and daily personal goals."""
    return await _call_pulse(
        "update_goals",
        {"sleepHoursTarget": sleepHoursTarget, "strainTarget": strainTarget, "zone13MinTarget": zone13MinTarget, "zone45MinTarget": zone45MinTarget, "strengthMinTarget": strengthMinTarget, "stepsDailyTarget": stepsDailyTarget, "caloriesDailyTarget": caloriesDailyTarget, "idempotencyKey": idempotencyKey},
    )


@mcp.tool(annotations={"readOnlyHint": False})
async def trigger_sync() -> dict[str, Any]:
    """Trigger an immediate Google Health sync and wait for completion."""
    return await _call_pulse("trigger_sync", timeout=SYNC_TIMEOUT)


# ── Pulse Age v2 What-If & CKM Lab Biomarkers (5) ────────────────────────────


@mcp.tool(annotations={"readOnlyHint": True})
async def simulate_health_age(
    day: str | None = None,
    overrides: dict[str, float] | None = None,
) -> dict[str, Any]:
    """Simulate 12-week counterfactual Pulse Age trajectories (Coachable Health Age / SensorWM-inspired).
    Returns baseline, historical feasibility stats, and 3 ranked pathways (gentle, balanced, ambitious).
    Allowed override keys: steps, azm, sleepHours, restingHr, bloodPressure, vo2max, strength.
    """
    return await _call_pulse("simulate_health_age", {"day": day, "overrides": overrides})


@mcp.tool(annotations={"readOnlyHint": True})
async def get_ckm_profile(day: str | None = None) -> dict[str, Any]:
    """Return the latest CKM blood biomarkers (Chol/HDL, eGFR, HOMA-IR) and multi-organ deviance profile."""
    return await _call_pulse("get_ckm_profile", {"day": day})


@mcp.tool(annotations={"readOnlyHint": False})
async def log_lab_result(
    day: str | None = None,
    totalCholMgDl: float | None = None,
    hdlMgDl: float | None = None,
    cholHdlRatio: float | None = None,
    egfr: float | None = None,
    fastingGlucoseMgDl: float | None = None,
    fastingInsulinUiuMl: float | None = None,
    homaIr: float | None = None,
    hbA1cPct: float | None = None,
    ldlMgDl: float | None = None,
    triglyceridesMgDl: float | None = None,
    apoBMgDl: float | None = None,
    notes: str | None = None,
    reason: str | None = None,
    idempotencyKey: str | None = None,
) -> dict[str, Any]:
    """Log routine clinical blood biomarkers for CKM profiling and Pulse Age v2 (auto-computes Chol/HDL and HOMA-IR)."""
    return await _call_pulse(
        "log_lab_result",
        {
            "day": day,
            "totalCholMgDl": totalCholMgDl,
            "hdlMgDl": hdlMgDl,
            "cholHdlRatio": cholHdlRatio,
            "egfr": egfr,
            "fastingGlucoseMgDl": fastingGlucoseMgDl,
            "fastingInsulinUiuMl": fastingInsulinUiuMl,
            "homaIr": homaIr,
            "hbA1cPct": hbA1cPct,
            "ldlMgDl": ldlMgDl,
            "triglyceridesMgDl": triglyceridesMgDl,
            "apoBMgDl": apoBMgDl,
            "notes": notes,
            "reason": reason,
            "idempotencyKey": idempotencyKey,
        },
    )


@mcp.tool(annotations={"readOnlyHint": True})
async def list_lab_results(
    from_: str | None = None,
    to: str | None = None,
    limit: int = 20,
) -> dict[str, Any]:
    """List logged clinical lab panels ordered newest first."""
    return await _call_pulse("list_lab_results", {"from": from_, "to": to, "limit": limit})


@mcp.tool(annotations={"readOnlyHint": False})
async def delete_lab_result(
    id: int,
    dryRun: bool = True,
    reason: str | None = None,
    idempotencyKey: str | None = None,
) -> dict[str, Any]:
    """Delete a logged lab panel (dryRun defaults to true; audited in mcp_audit_log)."""
    return await _call_pulse(
        "delete_lab_result",
        {"id": id, "dryRun": dryRun, "reason": reason, "idempotencyKey": idempotencyKey},
    )


# ── Resources (8) ────────────────────────────────────────────────────────────


@mcp.resource("pulse://profile", mime_type="application/json")
async def res_profile() -> str:
    return json.dumps(await _call_pulse("get_profile"), indent=2)


@mcp.resource("pulse://today", mime_type="application/json")
async def res_today() -> str:
    return json.dumps(await _call_pulse("get_day"), indent=2)


@mcp.resource("pulse://health", mime_type="application/json")
async def res_health() -> str:
    return json.dumps(await _call_pulse("get_health"), indent=2)


@mcp.resource("pulse://blood-pressure", mime_type="application/json")
async def res_blood_pressure() -> str:
    return json.dumps(await _call_pulse("get_blood_pressure"), indent=2)


@mcp.resource("pulse://goals", mime_type="application/json")
async def res_goals() -> str:
    return json.dumps(await _call_pulse("get_goals"), indent=2)


@mcp.resource("pulse://memories", mime_type="application/json")
async def res_memories() -> str:
    return json.dumps(await _call_pulse("list_memories"), indent=2)


@mcp.resource("pulse://plans/active", mime_type="application/json")
async def res_active_plans() -> str:
    return json.dumps(await _call_pulse("list_plans", {"status": "active"}), indent=2)


@mcp.resource("pulse://injuries", mime_type="application/json")
async def res_injuries() -> str:
    return json.dumps(await _call_pulse("list_injuries", {"status": "active"}), indent=2)


# ── Prompts (4) ──────────────────────────────────────────────────────────────


@mcp.prompt()
def daily_briefing(day: str = "") -> str:
    """Morning readiness and training briefing prompt."""
    target = f"for {day}" if day else "for today"
    return (
        f"Give me a concise morning briefing {target}. Fetch `get_day`, `get_sleep`, `get_health`, "
        "`list_injuries`, and `list_memories`. Summarize recovery, sleep quality, vitals/BP flags, "
        "readiness, and recommend today's training intensity. Flag missing data honestly."
    )


@mcp.prompt()
def weekly_review() -> str:
    """Weekly performance, recovery, and goals review."""
    return (
        "Run a weekly health review. Call `get_report(kind='week')`, `get_goals`, `get_activities(days=7)`, "
        "`validate_plan`, `get_journal_impacts(outcome='recovery')`, and `get_nutrition`. Highlight wins, "
        "bottlenecks, training balance, and 3 concrete adjustments for next week."
    )


@mcp.prompt()
def blood_pressure_review(days: int = 30) -> str:
    """Blood pressure trend review against the configured guideline."""
    return (
        f"Review my blood pressure over the last {days} days. Call `get_profile`, `get_blood_pressure`, "
        "`get_trend(metric='rhr')`, and `get_trend(metric='hrv')`. Report guideline category (ESH/AHA), "
        "7d vs 30d averages, spikes, and lifestyle correlations without giving a medical diagnosis."
    )


@mcp.prompt()
def workout_debrief(activity_id: str) -> str:
    """Deep-dive debrief for a single workout session."""
    return (
        f"Analyze workout `{activity_id}` using `get_activity(id='{activity_id}')`, "
        f"`analyze_intervals(activityId='{activity_id}')`, and `get_activity_telemetry(id='{activity_id}')`. "
        "Compare HR zones, drift, HRR, intervals, adherence, and recovery context for my next session."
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
