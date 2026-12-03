/**
 * __tests__/codex-custom-provider-script.test.ts
 *
 * Fork patch: Settings → Codex Custom API writes ~/.codex/config.toml and
 * ~/.codex/auth.json through the bundled shelly-codex-provider.js asset.
 * These tests run the real asset script under node against a scratch HOME
 * and assert the merge contract the settings UI relies on:
 *  - save creates/updates the root keys + [model_providers.custom] table
 *    and the apikey-shaped auth.json, preserving unrelated content;
 *  - re-saving updates in place (no duplicated table);
 *  - clear removes the provider + key, restoring chatgpt mode when
 *    ChatGPT tokens are still stored, deleting an apikey-only auth.json;
 *  - invalid payloads fail with exit 1 and a JSON error;
 *  - the 0600 payload file is always consumed (deleted).
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawnSync } from 'child_process';

const scriptPath = path.resolve(
  __dirname,
  '..',
  'modules/terminal-emulator/android/src/main/assets/shelly-codex-provider.js',
);

function makeHome(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'shelly-codex-provider-'));
}

function runScript(home: string, payload: Record<string, unknown>) {
  const input = path.join(home, '.shelly-codex-provider-input.json');
  fs.writeFileSync(input, JSON.stringify(payload), { mode: 0o600 });
  const r = spawnSync(process.execPath, [scriptPath], {
    env: { ...process.env, HOME: home },
    encoding: 'utf8',
  });
  return { r, input };
}

const SAVE = { baseUrl: 'https://api.example.com/v1', model: 'my-model', apiKey: 'sk-test-123' };

describe('shelly-codex-provider.js', () => {
  it('fresh save writes config.toml + apikey auth.json and consumes the payload', () => {
    const home = makeHome();
    const { r, input } = runScript(home, SAVE);
    expect(r.status).toBe(0);
    expect(JSON.parse(r.stdout.trim()).ok).toBe(true);
    expect(fs.existsSync(input)).toBe(false);

    const config = fs.readFileSync(path.join(home, '.codex', 'config.toml'), 'utf8');
    expect(config).toContain('model = "my-model"');
    expect(config).toContain('model_provider = "custom"');
    expect(config).toContain('[model_providers.custom]');
    expect(config).toContain('base_url = "https://api.example.com/v1"');
    expect(config).toContain('wire_api = "responses"');
    expect(config).toContain('requires_openai_auth = true');

    const auth = JSON.parse(fs.readFileSync(path.join(home, '.codex', 'auth.json'), 'utf8'));
    expect(auth.OPENAI_API_KEY).toBe('sk-test-123');
    expect(auth.auth_mode).toBe('apikey');
  });

  it('merge preserves Shelly-managed lines and user tables; re-save updates in place', () => {
    const home = makeHome();
    const codexDir = path.join(home, '.codex');
    fs.mkdirSync(codexDir, { recursive: true });
    fs.writeFileSync(
      path.join(codexDir, 'config.toml'),
      'check_for_update_on_startup = false\n\n[projects."/data/home"]\ntrust_level = "trusted"\n',
    );
    expect(runScript(home, SAVE).r.status).toBe(0);
    expect(runScript(home, { ...SAVE, baseUrl: 'https://other.example/v1' }).r.status).toBe(0);

    const config = fs.readFileSync(path.join(codexDir, 'config.toml'), 'utf8');
    expect(config).toContain('check_for_update_on_startup = false');
    expect(config).toContain('[projects."/data/home"]');
    expect(config).toContain('base_url = "https://other.example/v1"');
    expect(config.match(/\[model_providers\.custom\]/g)).toHaveLength(1);
    expect(config.match(/model_provider = "custom"/g)).toHaveLength(1);
  });

  it('clear restores chatgpt mode when tokens survive, and drops the provider', () => {
    const home = makeHome();
    const codexDir = path.join(home, '.codex');
    fs.mkdirSync(codexDir, { recursive: true });
    fs.writeFileSync(
      path.join(codexDir, 'auth.json'),
      JSON.stringify({ tokens: { refresh_token: 'rt-1' }, auth_mode: 'chatgpt' }, null, 2),
    );
    expect(runScript(home, SAVE).r.status).toBe(0);
    expect(runScript(home, { clear: true }).r.status).toBe(0);

    const config = fs.readFileSync(path.join(codexDir, 'config.toml'), 'utf8');
    expect(config).not.toContain('[model_providers.custom]');
    expect(config).not.toContain('model_provider');
    const auth = JSON.parse(fs.readFileSync(path.join(codexDir, 'auth.json'), 'utf8'));
    expect(auth.OPENAI_API_KEY).toBeUndefined();
    expect(auth.auth_mode).toBe('chatgpt');
    expect(auth.tokens.refresh_token).toBe('rt-1');
  });

  it('clear deletes an apikey-only auth.json', () => {
    const home = makeHome();
    expect(runScript(home, SAVE).r.status).toBe(0);
    expect(runScript(home, { clear: true }).r.status).toBe(0);
    expect(fs.existsSync(path.join(home, '.codex', 'auth.json'))).toBe(false);
  });

  it('rejects a non-http(s) base URL', () => {
    const home = makeHome();
    const { r } = runScript(home, { ...SAVE, baseUrl: 'ftp://x' });
    expect(r.status).toBe(1);
    expect(JSON.parse(r.stdout.trim()).ok).toBe(false);
    expect(fs.existsSync(path.join(home, '.codex', 'config.toml'))).toBe(false);
  });
});
