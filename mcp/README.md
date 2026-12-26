# Pulse FastMCP Server

Model Context Protocol server built with [`PrefectHQ/fastmcp`](https://github.com/PrefectHQ/fastmcp) exposing **29 tools**, **6 resources**, and **4 prompts** backed by your Pulse instance.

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

## Local stdio
```bash
pip install -r mcp/requirements.txt
PULSE_API_URL=https://health.fulviomarelli.com PULSE_API_TOKEN=pulse_YOUR_TOKEN python mcp/server.py --stdio
```
