/**
 * __tests__/codex-custom-provider-gate.test.ts
 *
 * Fork patch (bashrc v296): both Codex login gates HomeInitializer
 * generates — the bashrc codex() function and the ~/bin/codex shim — must
 * ALSO pass when ~/.codex/config.toml selects a custom API provider, so a
 * user-supplied /v1/responses endpoint + API key can replace the ChatGPT
 * device-code sign-in. Asserts against the real HomeInitializer.kt
 * source, in the style of bashrc-non-bash-guard.test.ts:
 *  - BASHRC_VERSION was bumped to >= 296 (older installs regenerate);
 *  - exactly two generated gate sites carry the __codex_custom_ok check,
 *    with byte-identical node payloads (the two must stay in sync);
 *  - both gate conditions require auth_ok OR custom_ok (upstream
 *    behaviour is untouched when no custom provider is configured);
 *  - the shelly-codex-provider.js asset exists and is extracted to $HOME.
 */
import * as fs from 'fs';
import * as path from 'path';

const ktPath = path.resolve(
  __dirname,
  '..',
  'modules/terminal-emulator/android/src/main/java/expo/modules/terminalemulator/HomeInitializer.kt',
);
const ktSrc = fs.readFileSync(ktPath, 'utf8');

function unescapeKotlin(lit: string): string {
  let out = '';
  for (let i = 0; i < lit.length; i++) {
    const ch = lit[i];
    if (ch === '\\' && i + 1 < lit.length) {
      const nx = lit[++i];
      out += nx === 'n' ? '\n' : nx === 't' ? '\t' : nx === 'r' ? '\r' : nx;
      continue;
    }
    out += ch;
  }
  return out;
}

const generatedLines = [...ktSrc.matchAll(/sb\.appendLine\("((?:[^"\\]|\\.)*)"\)/g)].map((m) =>
  unescapeKotlin(m[1]),
);

describe('codex custom-provider login gate (fork patch)', () => {
  it('bumps BASHRC_VERSION to at least 296', () => {
    const m = ktSrc.match(/BASHRC_VERSION = (\d+)/);
    expect(m).not.toBeNull();
    expect(Number(m![1])).toBeGreaterThanOrEqual(296);
  });

  it('has exactly two gate sites with identical custom-provider payloads', () => {
    const payloadLines = generatedLines.filter((l) => l.includes('model_providers.'));
    expect(payloadLines).toHaveLength(2);
    const payloadOf = (l: string) => l.slice(l.indexOf("-e '") + 4, l.lastIndexOf("'"));
    expect(payloadOf(payloadLines[0])).toBe(payloadOf(payloadLines[1]));
    for (const l of payloadLines) {
      expect(l).toContain('__codex_custom_ok=1');
      expect(l).toContain('"openai"');
      expect(l).toContain('base_url');
    }
  });

  it('both gate conditions pass on auth_ok OR custom_ok', () => {
    const conditions = generatedLines.filter(
      (l) => l.includes('__codex_auth_ok') && l.includes('__codex_custom_ok') && l.includes('if ['),
    );
    expect(conditions).toHaveLength(2);
    for (const c of conditions) {
      expect(c).toContain('[ "$__codex_auth_ok" != "1" ]');
      expect(c).toContain('[ "$__codex_custom_ok" != "1" ]');
    }
  });

  it('extracts the provider script asset to $HOME', () => {
    expect(ktSrc).toContain('shelly-codex-provider.js');
    const asset = path.resolve(
      __dirname,
      '..',
      'modules/terminal-emulator/android/src/main/assets/shelly-codex-provider.js',
    );
    expect(fs.existsSync(asset)).toBe(true);
  });
});
