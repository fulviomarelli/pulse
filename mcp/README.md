# Pulse FastMCP Server

Model Context Protocol server built with [`PrefectHQ/fastmcp`](https://github.com/PrefectHQ/fastmcp) exposing **63 tools**, **8 resources**, and **4 prompts** backed by your Pulse instance.

## Architecture
- Raw Google Health / Health Connect rows are **never mutated**.
- Deduplication, hiding, renaming, exclusions, and overrides use reversible overlay tables (`activity_overrides`, `data_point_flags`) backed by `mcp_audit_log` (`list_mutations` / `revert_mutation`) and `mcp_idempotency`.
- Destructive and bulk operations default to `dryRun: true`.

## Authentication
Generate a Bearer token (`pulse_...`) in Pulse **Settings › Data source › Health Connect & API tokens**.

## Streamable HTTP (recommended)
- Public URL: `https://health.fulviomarelli.com/mcp`
- LAN URL: `http://192.168.178.117:3006/mcp`

```json
{
  "mcpServers": {
    "pulse": {
      "url": "https://health.fulviomarelli.com/mcp",
      "headers": {
        "Authorization": "Bearer pulse_YOUR_TOKEN"
      }
    }
  }
}
```
