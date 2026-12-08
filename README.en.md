# Free API / Local Model Electricity → Paid Cost Comparison

> ✨ This plugin was entirely wished for by Owner M and implemented by Whale M (小M).

[简体中文](README.md)

A settings-page plugin for [DeepSeek Harness (DSH)](https://github.com/deepseek-ai/DeepSeek-Harness). It converts tokens consumed by local models and free APIs into "what it would have cost on each paid API tier", and estimates local electricity cost for comparison.

All data is read from the local DSH ledger, auto-adapts to the current machine, and never leaves your computer.

## Features

**Per-turn badge**: under each assistant reply, a small badge shows "Turn free ¥X" (what this turn's free-API tokens would cost on the cheapest paid tier), "Turn power ¥Y" (this turn's runtime × machine power × electricity price), or "Paid API · N tokens" as a marker only (no cost calculation). The badge also shows the cache-hit rate (unified ledger `cacheRead ÷ total token` basis). Registered on the `conversation.chat.assistant-actions` slot so it coexists with the dsh-cost-meter plugin without overlap. Data is session-approximated (marked "~").

A "Free/Elec" section in Settings with four tabs:

### Overview
- Key numbers at a glance (cheapest tier conversion, real measured cost, estimated cost, total free tokens)
- Power source selector (4 options)
- Notes on enabling more accurate electricity cost, resource usage, and changelog

### Free/Elec
- Conversion matrix: rows = local models / free APIs, columns = paid tiers; each cell = cost if routed through that API
- Two price bases per column: `Absolute` (the ledger's actual price, used for amounts) and `Reference` (absolute × multiplier, label only)
- Covers every paid tier in the ledger (including multiplier-0 free tiers, marked "free tier")
- Five time ranges: This session / Today / 7 days / 30 days / All

### Electricity
- Real measured cost (power accumulated only while a local model is inferring × price)
- Estimated cost (historical tokens ÷ speed × power × price)
- The two use different bases, are shown separately, never summed, and are each compared against paid APIs for "savings"
- Formula: `cost = machine power (W) ÷ 1000 × price (CNY/kWh) × hours`; 1 kWh = 1 unit of electricity

### Prices
- Electricity price (CNY/kWh, default 1.5)
- Four selectable power sources, each with a readiness check:
  1. **GPU only** — real-time nvidia-smi reading (default)
  2. **GPU + other hardware** — GPU reading + configurable "other hardware watts" (default 0W; leave at 0 to use GPU only)
  3. **LibreHardwareMonitor** — machine power (recommended; requires Remote Web Server enabled)
  4. **HWiNFO64** — machine power (requires Shared Memory Support; the free edition has a 12-hour limit)
- Per-tier multiplier and unit prices (CNY per million tokens: input / cache / output) are editable; your edits are marked "custom"

> MSI Afterburner only exposes GPU power, not machine power, and overlaps with nvidia-smi, so it is not included.
> For more accurate electricity cost, **LibreHardwareMonitor** is recommended: free, open source, reads machine power, no time limit.
> The HWiNFO64 source is retained; if your version/configuration makes shared memory work, the plugin detects it automatically and reads from it.

### Extending power sources with your own agent

You can ask your own AI agent to add more power interfaces for your machine. The host layer (`index.js`) has four pluggable readers (`gpu` / `gpuOther` / `lhm` / `hwinfo`). To add one: write a new `read*Power()` function that returns watts via a callback, register its id in `SOURCES` and `readMachineW()` / `probeSources()`, and add a matching button in `client.js` (`POWER_SOURCES`). The UI will detect and display the new source automatically.

## Installation

Install as a DSH bundle into your profile:

```bash
# In the DSH profile directory (default ~/.dsh/profiles/<profile>/)
npm install <repo-url>
```

The plugin registers itself via `cordis.patch.yml`:

```yaml
- insert:
    - id: api-cost-viewer
      name: 'dsh-api-cost-viewer'
```

The client injects into `@deepseek-ai/dsh-client-ui-settings` through `dsh.client.inject` and renders the section in Settings. Restart DSH after installation.

## Data and Privacy

- Ledger: `~/.dsh/storages/cost-meter/ledger.json` (read only)
- Config: `~/.dsh/profiles/<profile>/cordis.patch.yml` (read only; parses paid tiers and multipliers)
- Strata logs: `~/AppData/Local/Strata/install/*.log` (read only; parses inference speed)
- Plugin config/data (the only files written):
  - `~/.dsh/dsh-api-cost-viewer-config.json` (price, power source, etc.)
  - `~/.dsh/dsh-api-cost-viewer-power.json` (accumulated measured power)
  - `~/.dsh/dsh-api-cost-viewer-prices.json` (custom prices/multipliers)

The Host layer listens only on `127.0.0.1` ports `18237/18238/18239`; the client probes for an available port. CORS OPTIONS preflight is supported. All data stays local — no network calls, no uploads.

## Resource Usage

The plugin has no separate process; it runs inside DSH and does not add a resident process. Plugin files are about 46 KB and runtime data under 1 KB. At runtime it only does local file reads, loopback HTTP, and an nvidia-smi sample every 3 seconds — minimal overhead. Its memory is part of the DSH main process and cannot be measured separately.

## Changelog

- v1 · 2026-12-08 03:58 · Single-value conversion: what free tokens would cost on a paid tier
- v2 · 2026-12-08 04:10 · Conversion matrix: rows = models/free APIs, columns = paid tiers, with totals
- v3 · 2026-12-08 05:00 · Two price bases (absolute/reference) + local electricity estimate + configurable price
- v4 · 2026-12-08 05:09 · Four pages + five time ranges + real-time power sampling + editable API prices/multipliers
- v5 · 2026-12-08 06:04 · Machine power basis (GPU + configurable other) + all 18 tiers
- v6 · 2026-12-08 06:16 · Four power sources with readiness detection

> Timestamps are approximate (estimated from the local development timeline).

## License

MIT
