# Fork notes (yyds9988/Shelly)

Personal fork of RYOITABASHI/Shelly. Purpose: let the bundled Codex CLI run
against a user-supplied custom API (Responses API) instead of ChatGPT sign-in.

Planned changes:
- Default signing mode switched to legacy-debug (fork has no author release key).
- Codex login gate bypassed when a custom provider is configured in ~/.codex/config.toml.
- New "Codex Custom API" settings section (base_url / API key / model).
