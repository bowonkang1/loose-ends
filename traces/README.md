# Execution traces

- `traces/private/`: runtime traces (default `TRACE_DIR`). Git-ignored, because
  traces may contain record excerpts. Nothing writes traces yet.
- `traces/examples/`: the only committed traces. They must be synthetic and
  sanitized; see `traces/examples/README.md`.

Everything else under `traces/` is git-ignored.
