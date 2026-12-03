#!/usr/bin/env node
/**
 * shelly-codex-provider.js — Codex custom API provider setup (fork patch).
 *
 * Background
 * ──────────
 * Shelly's `codex` wrapper only accepts a ChatGPT device-auth login
 * (auth.json with auth_mode="chatgpt"; see shelly-codex-auth.js). This
 * fork adds a "Codex Custom API" settings section for users who want
 * Codex to talk to their own OpenAI-Responses-compatible endpoint with
 * an API key instead — no ChatGPT sign-in. Codex itself supports this
 * natively via ~/.codex/config.toml ([model_providers.<id>] with
 * requires_openai_auth = true reads the key from auth.json, the exact
 * shape `codex login --with-api-key` writes). This script is the
 * on-disk half of that settings section: it merges the provider into
 * config.toml and the key into auth.json.
 *
 * Invocation
 * ──────────
 *   node shelly-codex-provider.js
 *
 * The payload is NOT taken from argv (an API key must never appear in a
 * process list). The settings UI writes it as JSON to
 * $HOME/.shelly-codex-provider-input.json (mode 0600) and runs this
 * script right after; the script deletes the payload file as soon as it
 * has read it. Payload shape:
 *
 *   { "baseUrl": "https://example.com/v1", "model": "some-model",
 *     "apiKey": "sk-..." }
 *   { "clear": true }
 *
 * Result is printed to stdout as a single JSON line:
 *   {"ok":true} or {"ok":false,"error":"..."} (exit code mirrors ok).
 *
 * Merge rules (both files are shared with other writers — the
 * HomeInitializer-managed `check_for_update_on_startup` line, `shelly
 * codex trust` project entries and Codex itself all touch config.toml,
 * and shelly-codex-auth.js owns the chatgpt shape of auth.json):
 *   - config.toml is edited line-wise and preserving: root-zone keys
 *     (before the first [table] header) `model` / `model_provider` are
 *     upserted, the [model_providers.custom] table is upserted, and
 *     every other line is kept byte for byte.
 *   - auth.json is merged as JSON: existing fields (notably `tokens`)
 *     are preserved; only OPENAI_API_KEY / auth_mode change.
 *   - clear mode removes the provider table, drops the root-zone keys
 *     (only when model_provider still points at "custom"), deletes
 *     OPENAI_API_KEY, and restores auth_mode="chatgpt" when ChatGPT
 *     tokens are still present (otherwise removes apikey state).
 *   - Both files are written atomically (tmp file + rename), mode 0600.
 */

'use strict';

const fs = require('fs');
const path = require('path');

const PROVIDER_ID = 'custom';
const RESERVED_PROVIDER_IDS = ['openai', 'ollama', 'lmstudio'];

function fail(error) {
  process.stdout.write(JSON.stringify({ ok: false, error: String(error) }) + '\n');
  process.exit(1);
}

function tomlString(value) {
  return '"' + String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
}

function atomicWrite(filePath, content) {
  const tmp = filePath + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, content, { mode: 0o600 });
  fs.renameSync(tmp, filePath);
  try { fs.chmodSync(filePath, 0o600); } catch (_) { /* best effort */ }
}

const TABLE_HEADER_RE = /^\s*\[\s*([^\]]+?)\s*\]/;

function isTableHeader(line) {
  return TABLE_HEADER_RE.test(line);
}

function rootZoneEnd(lines) {
  for (let i = 0; i < lines.length; i++) {
    if (isTableHeader(lines[i])) return i;
  }
  return lines.length;
}

/** Upsert `key = value` inside lines[start, end); returns the (possibly
 *  extended) end index of the zone after insertion. */
function upsertRootKey(lines, key, value) {
  const end = rootZoneEnd(lines);
  const re = new RegExp('^\\s*' + key + '\\s*=');
  for (let i = 0; i < end; i++) {
    if (re.test(lines[i])) {
      lines[i] = key + ' = ' + tomlString(value);
      return;
    }
  }
  lines.splice(end, 0, key + ' = ' + tomlString(value));
}

/** Remove a root-zone `key = ...` line, but only when its current value
 *  equals expectedValue (so clear never clobbers a hand-edited choice). */
function removeRootKeyIfValue(lines, key, expectedValue) {
  const end = rootZoneEnd(lines);
  const re = new RegExp('^\\s*' + key + '\\s*=\\s*["\']([^"\']*)["\']');
  for (let i = 0; i < end; i++) {
    const m = lines[i].match(re);
    if (m) {
      if (m[1] === expectedValue) lines.splice(i, 1);
      return;
    }
  }
}

/** Find [model_providers.custom] section as [start, end) line indexes,
 *  or null. end is the next table header (any table, incl. [[...]]) or EOF. */
function findProviderTable(lines) {
  let start = -1;
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(TABLE_HEADER_RE);
    if (m) {
      if (start >= 0) return [start, i];
      if (m[1] === 'model_providers.' + PROVIDER_ID) start = i;
    }
  }
  return start >= 0 ? [start, lines.length] : null;
}

function upsertTableKey(lines, start, end, key, renderedValue) {
  const re = new RegExp('^\\s*' + key + '\\s*=');
  for (let i = start + 1; i < end; i++) {
    if (re.test(lines[i])) {
      lines[i] = key + ' = ' + renderedValue;
      return end;
    }
  }
  lines.splice(end, 0, key + ' = ' + renderedValue);
  return end + 1;
}

function applyProviderToConfig(configPath, payload) {
  let text = '';
  try { text = fs.readFileSync(configPath, 'utf8'); } catch (_) { text = ''; }
  const trailingNewline = text === '' || text.endsWith('\n');
  const lines = text === '' ? [] : text.split(/\r?\n/);
  if (trailingNewline && lines.length > 0 && lines[lines.length - 1] === '') lines.pop();

  if (payload.clear) {
    removeRootKeyIfValue(lines, 'model_provider', PROVIDER_ID);
    // Drop the root `model` only when it still names the model we wrote;
    // without a payload model name we cannot know, so leave it — Codex
    // ignores `model` once model_provider no longer selects custom.
    const table = findProviderTable(lines);
    if (table) lines.splice(table[0], table[1] - table[0]);
  } else {
    upsertRootKey(lines, 'model', payload.model);
    upsertRootKey(lines, 'model_provider', PROVIDER_ID);
    let table = findProviderTable(lines);
    if (!table) {
      if (lines.length > 0 && lines[lines.length - 1] !== '') lines.push('');
      lines.push('[model_providers.' + PROVIDER_ID + ']');
      table = [lines.length - 1, lines.length];
    }
    let end = table[1];
    end = upsertTableKey(lines, table[0], end, 'name', tomlString('Custom API'));
    end = upsertTableKey(lines, table[0], end, 'base_url', tomlString(payload.baseUrl));
    end = upsertTableKey(lines, table[0], end, 'wire_api', tomlString('responses'));
    end = upsertTableKey(lines, table[0], end, 'requires_openai_auth', 'true');
  }

  atomicWrite(configPath, lines.join('\n') + '\n');
}

function applyProviderToAuth(authPath, payload) {
  let auth = {};
  let existed = false;
  try {
    auth = JSON.parse(fs.readFileSync(authPath, 'utf8'));
    existed = true;
    if (!auth || typeof auth !== 'object' || Array.isArray(auth)) auth = {};
  } catch (_) { auth = {}; }

  if (payload.clear) {
    if (!existed) return;
    delete auth.OPENAI_API_KEY;
    if (auth.auth_mode === 'apikey') {
      if (auth.tokens && auth.tokens.refresh_token) {
        auth.auth_mode = 'chatgpt';
      } else {
        delete auth.auth_mode;
      }
    }
    if (Object.keys(auth).length === 0) {
      try { fs.unlinkSync(authPath); } catch (_) { /* already gone */ }
      return;
    }
  } else {
    auth.OPENAI_API_KEY = payload.apiKey;
    auth.auth_mode = 'apikey';
  }
  atomicWrite(authPath, JSON.stringify(auth, null, 2) + '\n');
}

function main() {
  const home = process.env.HOME;
  if (!home) fail('HOME is not set');
  const codexHome = process.env.CODEX_HOME || path.join(home, '.codex');
  const inputPath = path.join(home, '.shelly-codex-provider-input.json');

  let raw;
  try {
    raw = fs.readFileSync(inputPath, 'utf8');
  } catch (e) {
    fail('cannot read provider payload: ' + (e && e.message ? e.message : e));
  }
  // The payload carries the API key: remove it before doing any work.
  try { fs.unlinkSync(inputPath); } catch (_) { /* best effort */ }

  let payload;
  try {
    payload = JSON.parse(raw);
  } catch (_) {
    fail('provider payload is not valid JSON');
  }
  if (!payload || typeof payload !== 'object') fail('provider payload is not an object');

  if (!payload.clear) {
    payload.baseUrl = typeof payload.baseUrl === 'string' ? payload.baseUrl.trim() : '';
    payload.model = typeof payload.model === 'string' ? payload.model.trim() : '';
    payload.apiKey = typeof payload.apiKey === 'string' ? payload.apiKey.trim() : '';
    if (!/^https?:\/\//.test(payload.baseUrl)) fail('baseUrl must start with http:// or https://');
    if (!payload.model) fail('model is empty');
    if (!payload.apiKey) fail('apiKey is empty');
    if (RESERVED_PROVIDER_IDS.indexOf(PROVIDER_ID) >= 0) fail('provider id is reserved');
  }

  fs.mkdirSync(codexHome, { recursive: true, mode: 0o700 });
  applyProviderToConfig(path.join(codexHome, 'config.toml'), payload);
  applyProviderToAuth(path.join(codexHome, 'auth.json'), payload);
  process.stdout.write(JSON.stringify({ ok: true }) + '\n');
}

main();
