# Omarchy Dive Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Transform OpenDive into Omarchy Dive — an Omarchy-only voice computer-use assistant renamed to `omarchy-dive`, shipped as an Omarchy shell plugin HUD with a Bun daemon/CLI, and able to use multiple AI providers via in-app adapters plus Omarchy/OpenCode credential discovery.

**Architecture:** Rename paths/binaries/services/config first; then extend `src/provider.ts` with provider presets and credential discovery, refactor the model client into `src/chat.ts` + OpenAI-compatible (`src/openai.ts`) + Anthropic Messages (`src/anthropic.ts`) adapters, add provider CLI commands, convert the standalone Quickshell HUD into an Omarchy `panel` plugin at the repo root (`manifest.json` + `plugin/Dive.qml`), and finish with installer migration + docs/pitch.

**Tech Stack:** Bun 1.4.4, TypeScript (zero npm dependencies), Quickshell QML (Omarchy shell plugin APIs: `qs.Ui`, `qs.Commons`), systemd user unit, Hyprland (`hyprctl`), `grim`, `ydotool`, `wl-clipboard`, Hex, `parec`, `opencode`, `secret-tool`.

**Spec:** `docs/superpowers/specs/2026-12-18-omarchy-dive-design.md`

## Global Constraints

- Zero runtime npm dependencies; hand-rolled JSON/HTTP with `fetch`, Zod-free config validation.
- All tests run with `bun test`; keep the suite green after every task.
- Code style: double quotes, semicolons, explicit types, string concatenation with `+`, flat files in `src/`.
- **Never edit `/usr/share/omarchy/`.** User config only in `~/.config/omarchy/`, plugin only in `~/.config/omarchy/plugins/rh0kzy.dive/`.
- Third-party plugin id is `rh0kzy.dive` (must not use `omarchy.*` until upstream acceptance). `manifest.json` must live at repo root; no symlinks anywhere in the repo/plugin folder.
- Paths: config `~/.config/omarchy/dive.json` (`OMARCHY_DIVE_CONFIG`), runtime `$XDG_RUNTIME_DIR/omarchy-dive` (`OMARCHY_DIVE_RUNTIME_DIR`), state `.../state.json` (`OMARCHY_DIVE_STATE_PATH`), socket `.../control.sock`.
- Secrets are never printed to stdout/stderr, written to state, or passed as process arguments other than fixed lookup keys to `secret-tool`. Provider token resolution must not log the token.
- CLI/UI name `Omarchy Dive` / `omarchy-dive`. Plugin UI strings via `Commons.Translations` + `i18n/en.json`; untrusted text rendered with `textFormat: Text.PlainText`; motion via `Style.duration`.
- Do not restart `omarchy-shell`, log out, or install/uninstall system services on the user's live session without telling the user and waiting for approval; prefer `omarchy-shell shell rescanPlugins` / `omarchy plugin enable`.
- Git commits: conventional (`feat(provider): ...`, `refactor(chat): ...`, `feat(plugin): ...`, `chore(rename): ...`, `docs: ...`), one commit per task at minimum.
- Repo rename (GitHub), making the repo public, releases, AUR publishing, posting the upstream pitch or opening PRs to `omacom/omarchy` are **not** part of this plan; they need explicit user approval.

## Review Focus

- **Credential safety:** every new key source (env, keyring, Omarchy agent JSON, OpenCode auth) must never leak a key in errors/logs/argv, and a missing key must produce an actionable error; pinned by Task 3/6 tests.
- **Anthropic conversation conversion:** multiple tool calls, tool results, images, and consecutive same-role messages (tool_result followed by next screenshot) must merge into valid Anthropic Messages blocks; pinned by Task 5 tests.
- **Config migration / legacy compatibility:** existing `~/.config/opendive/config.json` values survive migration and invalid provider names are rejected; pinned by Task 1/6/8 checks.
- **Plugin validity and HUD interactions:** `omarchy plugin validate .` passes (root manifest, no `omarchy.*`, no symlinks), overlay remains click-through outside the pill, and Stop/Allow/Deny still dispatch `omarchy-dive` commands; verified in Task 7.
- **Rename leftovers:** no user-facing `opendive`/`OpenDive`/`OPENDIVE_*` references remain except intentional legacy migration code/docs; verified by grep in Task 9.

---

### Task 1: Rename identity, paths, and services to Omarchy Dive

**Files:**
- Modify: `package.json`
- Create: `bin/omarchy-dive` (delete `bin/opendive`)
- Modify: `src/config.ts`, `src/cli.ts`, `src/doctor.ts`, `src/daemon.ts`, `src/agent.ts`, `src/state.ts`, `src/screen.ts`, `src/voice.ts`, `src/mcp.ts`
- Modify: `hud/shell.qml`
- Modify: `systemd/opendive.service.in` → `systemd/omarchy-dive.service.in`; `systemd/opendive-hud.service.in` → `systemd/omarchy-dive-hud.service.in`
- Modify: `scripts/install.sh`, `scripts/uninstall.sh`, `scripts/hypr-bindings.lua`
- Modify: `scripts/install.sh` desktop/icon names, `tests/*` references
- Test: `tests/config.test.ts`, `tests/mcp.test.ts`, `tests/daemon.test.ts`

**Interfaces:**
- Consumes: existing `getPaths(env)` callers.
- Produces: `getPaths(env)` returning `{ configDir, configPath: join(env.OMARCHY_DIVE_CONFIG || join(configRoot, "omarchy", "dive.json")), runtimeDir, statePath, controlSocket }`; runtime dir env `OMARCHY_DIVE_RUNTIME_DIR` else `join(env.XDG_RUNTIME_DIR || join(tmpdir(), "omarchy-dive-" + String(process.getuid?.() ?? 0)), "omarchy-dive")`; `loadConfig` uses `env.OMARCHY_DIVE_CONFIG`.
- Produces: `bin/omarchy-dive` wrapper (same content as old `bin/opendive`, executable, execs `bun run "$REPO_DIR/src/cli.ts" "$@"`).

- [ ] **Step 1: Update the failing path test**

In `tests/config.test.ts`, replace the `paths honor env overrides` test with:

```ts
test("paths use Omarchy Dive config and runtime names", () => {
  const paths = getPaths({ HOME: "/home/u", XDG_CONFIG_HOME: "/cfg", XDG_RUNTIME_DIR: "/run/u" });
  expect(paths.configPath).toBe("/cfg/omarchy/dive.json");
  expect(paths.statePath).toBe("/run/u/omarchy-dive/state.json");
  expect(paths.controlSocket).toBe("/run/u/omarchy-dive/control.sock");
});

test("paths honor OMARCHY_DIVE overrides", () => {
  const paths = getPaths({ HOME: "/home/u", OMARCHY_DIVE_CONFIG: "/x/dive.json", OMARCHY_DIVE_RUNTIME_DIR: "/tmp/dive" });
  expect(paths.configPath).toBe("/x/dive.json");
  expect(paths.runtimeDir).toBe("/tmp/dive");
});
```

Also replace every `OPENDIVE_CONFIG` in `tests/config.test.ts` with `OMARCHY_DIVE_CONFIG`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `bun test tests/config.test.ts`
Expected: FAIL — received `/cfg/opendive/config.json` / `/run/u/opendive/state.json`.

- [ ] **Step 3: Implement the rename**

Apply these exact changes:

1. `src/config.ts` `getPaths`:
```ts
export function getPaths(env: NodeJS.ProcessEnv = process.env): OpenDivePaths {
  const home = env.HOME || homedir();
  const configRoot = env.XDG_CONFIG_HOME || join(home, ".config");
  const configDir = join(configRoot, "omarchy");
  const runtimeRoot =
    env.OMARCHY_DIVE_RUNTIME_DIR ||
    join(env.XDG_RUNTIME_DIR || join(tmpdir(), "omarchy-dive-" + String(process.getuid?.() ?? 0)), "omarchy-dive");
  return {
    configDir,
    configPath: env.OMARCHY_DIVE_CONFIG || join(configDir, "dive.json"),
    runtimeDir: runtimeRoot,
    statePath: join(runtimeRoot, "state.json"),
    controlSocket: join(runtimeRoot, "control.sock"),
  };
}
```
`loadConfig`: `const path = env.OMARCHY_DIVE_CONFIG || getPaths(env).configPath;`.
2. Create `bin/omarchy-dive` with the old wrapper content; remove `bin/opendive`. Update `package.json`: `"name": "omarchy-dive"`, `"description": "Voice computer-use assistant for Omarchy"`, `"bin": { "omarchy-dive": "./bin/omarchy-dive" }`.
3. `src/cli.ts` help/errors: `"omarchy-dive — voice computer-use assistant for Omarchy"`, usage strings `omarchy-dive ask <text>`, `"omarchy-dive daemon is not running"`, `"Could not reach omarchy-dive daemon: ..."`.
4. `src/daemon.ts`: log prefixes `omarchy-dive: ...` and `console.log("omarchy-dive daemon listening on " + daemon.paths.controlSocket)`. `src/state.ts` timeout error `"timed out waiting for omarchy-dive daemon"`. `src/screen.ts` temp prefix `"omarchy-dive-shot-"`. `src/agent.ts` system prompt `"You are Omarchy Dive, ..."` and `"Never modify the Omarchy Dive settings, ..."`; session id `"omarchy-dive-" + crypto.randomUUID()`; `src/mcp.ts` serverInfo name `"omarchy-dive"` (update `tests/mcp.test.ts` expectation).
5. Rename systemd templates via git mv: `systemd/opendive.service.in` → `systemd/omarchy-dive.service.in` (`Description=Omarchy Dive daemon ...`, `ExecStart=@HOME@/.local/bin/omarchy-dive daemon`); `systemd/opendive-hud.service.in` → `systemd/omarchy-dive-hud.service.in` (`Description=Omarchy Dive Quickshell HUD`). Update `scripts/install.sh`/`uninstall.sh` unit loop, bin symlink, desktop file `omarchy-dive.desktop`, `Name=Omarchy Dive`, `Comment=Voice computer-use assistant for Omarchy`, `Exec=$BIN_DIR/omarchy-dive listen`, icon `omarchy-dive.svg`, dock pin name; `scripts/hypr-bindings.lua` commands `omarchy-dive listen` / `omarchy-dive stop` with labels `"Omarchy Dive listen"` / `"Omarchy Dive stop"`.
6. `hud/shell.qml`: state path env `OMARCHY_DIVE_STATE_PATH` default `.../omarchy-dive/state.json`; labels "Omarchy Dive"; layer namespace `omarchy-dive` / `omarchy-dive-annotations`; `execDetached` commands `"omarchy-dive"`.
7. `src/doctor.ts` strings: config paths use `getPaths`; status names stay; replace `opendive` mentions with `omarchy-dive` if any.

- [ ] **Step 4: Run tests and grep**

Run: `bun test`
Expected: all pass.
Run: `grep -rn "opendive\|OpenDive\|OPENDIVE" src tests scripts bin systemd hud package.json | grep -v "tests.*opendive-test"` and fix any remaining user-facing hit (test tmpdir prefixes are fine but prefer `omarchy-dive-*`).
Expected: only intentional legacy identifiers in docs or test temp dir names remain.

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "chore(rename): rename OpenDive to Omarchy Dive and move paths/services"
```

---

### Task 2: Omarchy environment checks in doctor

**Files:**
- Modify: `src/doctor.ts`
- Test: `tests/doctor.test.ts` (create)

**Interfaces:**
- Consumes: `runDoctor(deps: DoctorDeps): Promise<DoctorCheck[]>` (existing), where `run` is `RunCommand`, `which`, `env`, `config`, `paths`, `fetch`, `fileExists`, `accessWritable`.
- Produces: three new checks in the returned array:
  - `{ name: "omarchy", ok, required: true, detail }`: runs `omarchy version` (5 s timeout); `ok` when exit 0, not timed out, trimmed stdout matches `/^\d+\.\d+/` and major/minor `>= 4.6`; detail `"Omarchy " + version` or error text from stderr/`"omarchy CLI not found (Omarchy is required)"`.
  - `{ name: "omarchy-shell", ok, required: false, detail }`: runs `omarchy-shell shell ping` (5 s timeout); ok when exit 0; detail `"shell IPC ok"` or failure text.
  - `{ name: "dictation", ok, required: false, detail }`: runs `omarchy default dictation`; ok when stdout.trim() === `"hex"`; detail `"backend=" + backend` or `"backend=" + backend + " (OpenDive records transcripts with Hex; set: omarchy default dictation hex)"`.

- [ ] **Step 1: Write the failing doctor test**

Create `tests/doctor.test.ts` with a full stub environment. Use this helper:

```ts
import { describe, expect, test } from "bun:test";
import { defaultConfig } from "../src/config";
import { runDoctor } from "../src/doctor";
import type { RunCommand } from "../src/exec";

function stubRun(overrides: Record<string, { code?: number; stdout?: string; stderr?: string; timedOut?: boolean }> = {}): RunCommand {
  return async (cmd, args) => {
    const key = [cmd, ...(args ?? [])].join(" ");
    const hit = overrides[key];
    return { code: 0, stdout: "", stderr: "", timedOut: false, ...(hit ?? {}) };
  };
}
```
For `runDoctor` to complete in the test, stub these command results at least: `hex status --json` → `{ code: 0, stdout: JSON.stringify({ app_version: "3.8.1", status: "ok", permissions: { ready: true }, model: { name: "test" } }) }`, `opencode auth export` → `{ code: 0, stdout: JSON.stringify([{ integrationID: "opencode", active: true, value: { access: "t", expires: 0 } }]) }` or set `OPENCODE_API_KEY: "t"` in env; `hyprctl monitors -j` → `{ code: 0, stdout: JSON.stringify([{ name: "eDP-1", width: 1920, height: 1080, scale: 1.25 }]) }`; `systemctl --user is-active ydotool.service` → `{ code: 0, stdout: "active\n" }`; `omarchy version` → `{ code: 0, stdout: "4.6.0.r9510.g94e09f0-1\n" }`; `omarchy-shell shell ping` → `{ code: 0, stdout: "pong\n" }`; `omarchy default dictation` → `{ code: 0, stdout: "hex\n" }`. Pass `which: () => "/usr/bin/" + cmd` style stub (always returns `/usr/bin/x`), `accessWritable: () => true`, `fileExists: () => true`, `fetch: async () => new Response(JSON.stringify({ data: [{ id: defaultConfig().model, name: "DeepSeek V4.1 Flash 1214" }] }), { status: 200 })`, `env: { HOME: "/home/u", OPENCODE_API_KEY: "t" }`.

Tests:
- `"reports omarchy 4.6+ as ok and old versions as failed"`: with stub, find check name `"omarchy"` → ok true, required true, detail contains `"4.6.0"`. With `omarchy version` override `{ code: 0, stdout: "4.5.9\n" }` → ok false.
- `"reports missing omarchy and non-hex dictation backend"`: override `omarchy version` `{ code: 1, stderr: "not found" }` → ok false; override `omarchy default dictation` `{ stdout: "superwhisper\n" }` → dictation ok false, required false, detail contains `"omarchy default dictation hex"`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `bun test tests/doctor.test.ts`
Expected: FAIL — checks named `omarchy` / `dictation` are `undefined`.

- [ ] **Step 3: Implement the checks**

In `runDoctor`, after the `bun` check, add:

```ts
const omarchy = await run("omarchy", ["version"], { timeoutMs: 5000 });
let omarchyOk = false;
let omarchyDetail = "";
if (omarchy.code === 0 && !omarchy.timedOut && omarchy.stdout.trim()) {
  const version = omarchy.stdout.trim().split(/\s+/)[0] ?? "";
  const match = /^(\d+)\.(\d+)/.exec(version);
  if (match) {
    const major = Number(match[1]);
    const minor = Number(match[2]);
    omarchyOk = major > 4 || (major === 4 && minor >= 6);
    omarchyDetail = "Omarchy " + version + (omarchyOk ? "" : " (needs Omarchy 4.6+ with shell plugin support)");
  } else {
    omarchyDetail = "Could not parse omarchy version: " + omarchy.stdout.trim();
  }
} else {
  omarchyDetail = "omarchy CLI not available (Omarchy is required): " + (omarchy.stderr.trim() || omarchy.error || "command failed");
}
add("omarchy", omarchyOk, omarchyDetail);

const shellPing = await run("omarchy-shell", ["shell", "ping"], { timeoutMs: 5000 });
add(
  "omarchy-shell",
  shellPing.code === 0 && !shellPing.timedOut,
  shellPing.code === 0 && !shellPing.timedOut ? "shell IPC ok" : "omarchy-shell ping failed: " + (shellPing.stderr.trim() || shellPing.error || "timeout"),
  false,
);

const dict = await run("omarchy", ["default", "dictation"], { timeoutMs: 5000 });
const dictBackend = dict.code === 0 ? dict.stdout.trim() : "";
add(
  "dictation",
  dictBackend === "hex",
  dictBackend === "hex"
    ? "backend=hex"
    : "backend=" + (dictBackend || "unknown") + " (Omarchy Dive records transcripts with Hex; set: omarchy default dictation hex)",
  false,
);
```

- [ ] **Step 4: Run tests**

Run: `bun test tests/doctor.test.ts tests/config.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/doctor.ts tests/doctor.test.ts
git commit -m "feat(doctor): check Omarchy version, shell IPC, and Hex dictation backend"
```

---

### Task 3: Provider presets and credential discovery

**Files:**
- Modify: `src/config.ts`, `src/provider.ts`, `src/opencode-auth.ts`
- Test: `tests/provider.test.ts`, `tests/config.test.ts`

**Interfaces:**
- `src/config.ts`:
  - `export type ProviderName = "opencode" | "openai" | "anthropic" | "google" | "openrouter" | "deepseek" | "fireworks" | "minimax" | "synthetic" | "zai" | "mistral" | "xai" | "groq" | "ollama" | "openai-compatible";`
  - `export const PROVIDER_DEFAULTS: Record<ProviderName, { apiBaseUrl: string; apiKeyEnv: string }>` with all presets:
    - opencode → `https://opencode.ai/inference/go/openai/v1`, `OPENCODE_API_KEY`
    - openai → `https://api.openai.com/v1`, `OPENAI_API_KEY`
    - anthropic → `https://api.anthropic.com/v1`, `ANTHROPIC_API_KEY`
    - google → `https://generativelanguage.googleapis.com/v1beta/openai`, `GEMINI_API_KEY`
    - openrouter → `https://openrouter.ai/api/v1`, `OPENROUTER_API_KEY`
    - deepseek → `https://api.deepseek.com/v1`, `DEEPSEEK_API_KEY`
    - fireworks → `https://api.fireworks.ai/inference/v1`, `FIREWORKS_API_KEY`
    - minimax → `https://api.minimax.io/v1`, `MINIMAX_API_KEY`
    - synthetic → `https://api.synthetic.new/openai/v1`, `SYNTHETIC_API_KEY`
    - zai → `https://api.z.ai/api/paas/v4`, `ZAI_API_KEY`
    - mistral → `https://api.mistral.ai/v1`, `MISTRAL_API_KEY`
    - xai → `https://api.x.ai/v1`, `XAI_API_KEY`
    - groq → `https://api.groq.com/openai/v1`, `GROQ_API_KEY`
    - ollama → `http://127.0.0.1:11434/v1`, `""`
    - openai-compatible → `https://api.openai.com/v1`, `OPENAI_API_KEY`
  - Validation accepts only keys present in `PROVIDER_DEFAULTS` (`Object.prototype.hasOwnProperty.call(PROVIDER_DEFAULTS, raw.provider)`).
- `src/opencode-auth.ts`:
  - `export interface OpenCodeAuthEntry { integrationID?: string; active?: boolean; label?: string; value?: { access?: string; expires?: number; type?: string; metadata?: Record<string, unknown> }; }`
  - `export async function readOpenCodeAuth(options?: { env?: NodeJS.ProcessEnv; run?: RunCommand }): Promise<OpenCodeAuthEntry[]>` (runs `opencode auth export`; accepts array or object map; throws `OpenCodeAuthError` on failure as today). `resolveOpenCodeToken` uses it.
- `src/provider.ts`:
  - `export type ProviderProtocol = "openai-compatible" | "anthropic";`
  - `export interface ProviderPreset { protocol: ProviderProtocol; apiBaseUrl: string; apiKeyEnv: string; envVars: string[]; keyring: boolean; opencodeIds: string[]; keyOptional: boolean; }`
  - `export const PROVIDER_PRESETS: Record<ProviderName, ProviderPreset>`:
    - protocol: `anthropic` only for `anthropic`, otherwise `openai-compatible`.
    - envVars: primary env + aliases (`google`: `["GEMINI_API_KEY", "GOOGLE_API_KEY"]`; `zai`: `["ZAI_API_KEY", "ZHIPU_API_KEY"]`; `ollama`: `["OLLAMA_API_KEY"]`; others `[apiKeyEnv]` or `[]` when empty).
    - keyring: `true` for `openrouter`, `openai`, `anthropic`, `google`; false otherwise.
    - opencodeIds: `[provider]` plus aliases `google: ["google", "google-ai"]`, `zai: ["zai", "zhipuai"]`, `fireworks: ["fireworks"]`, else `[provider]`; `opencode`: `["opencode"]`.
    - keyOptional: `true` for `ollama` and `openai-compatible` with `config.apiKeyEnv === ""`; else false.
  - `export interface CredentialInspection { token: string | null; source: "config-env" | "env" | "keyring" | "omarchy-agent" | "opencode-auth" | "none"; sourceDetail: string; required: boolean; }`
  - `export interface ProviderAuthOptions { env?: NodeJS.ProcessEnv; run?: RunCommand; readFile?: (path: string) => string; }`
  - `export async function inspectProviderCredentials(config: Config, options?: ProviderAuthOptions): Promise<CredentialInspection>`
  - `export async function resolveProviderToken(config: Config, options?: ProviderAuthOptions): Promise<string | null>` — returns token/null for optional providers; throws `ProviderAuthError` when required and missing.
  - `export class ProviderAuthError extends Error`.

Credential order (matches spec):
1. `config.apiKeyEnv` env var (if non-empty) → source `"config-env"`, detail `"env:" + config.apiKeyEnv`.
2. Preset `envVars` in order → source `"env"`, detail `"env:" + name`.
3. Keyring if `preset.keyring`: run `secret-tool lookup service omarchy-voice provider <provider>` (timeout 3000 ms); trimmed stdout → source `"keyring"`, detail `"keyring:omarchy-voice/" + provider`.
4. Omarchy agent file at `join(env.XDG_CONFIG_HOME || join(env.HOME || homedir(), ".config"), "omarchy", "agents", provider + ".json")`; JSON `apiKey` non-empty string → source `"omarchy-agent"`, detail relative path.
5. OpenCode auth: for `opencode` call `resolveOpenCodeToken` (catch `OpenCodeAuthError` → none); for other providers call `readOpenCodeAuth`, pick active entry (or first) whose `integrationID` is in `preset.opencodeIds` with `value.access` truthy and `expires` not in the past (`typeof expires === "number" && expires > 0 && expires <= Date.now()` skipped) → source `"opencode-auth"`, detail `"opencode:" + integrationID`.
6. none → `{ token: null, source: "none", sourceDetail: "none", required }`.

`required = !preset.keyOptional && !(provider === "openai-compatible" && config.apiKeyEnv === "")`. For `opencode`, `resolveOpenCodeToken` handles env first and throws its own error when required and missing; `inspectProviderCredentials` catches `OpenCodeAuthError` and returns `source: "none"` (with `required: true`). `resolveProviderToken` throws `ProviderAuthError` with message listing tried env names/keyring/agent file/OpenCode auth and hint `omarchy-dive provider use <provider> <model>`.

- [ ] **Step 1: Write failing tests in `tests/provider.test.ts`**

Add tests using injected `env`, `run` (record commands), `readFile` (map of paths), `config` overrides:

```ts
test("anthropic resolves from config env var first", async () => {
  const cfg = { ...defaultConfig(), provider: "anthropic" as const, apiBaseUrl: "https://api.anthropic.com/v1", model: "claude-test" };
  expect(await resolveProviderToken(cfg, { env: { ANTHROPIC_API_KEY: "  ak  " }, run: async () => ({ code: 1, stdout: "", stderr: "", timedOut: false }) })).toBe("ak");
});

test("openrouter falls back to Omarchy keyring then agents file", async () => {
  const cfg = { ...defaultConfig(), provider: "openrouter" as const, model: "x" };
  const seen: string[][] = [];
  const run = async (cmd: string, args: string[]) => {
    seen.push([cmd, ...args]);
    return { code: 0, stdout: "or-key\n", stderr: "", timedOut: false };
  };
  expect(await resolveProviderToken(cfg, { env: {}, run })).toBe("or-key");
  expect(seen[0]).toEqual(["secret-tool", "lookup", "service", "omarchy-voice", "provider", "openrouter"]);

  const fromFile = await resolveProviderToken(cfg, {
    env: { HOME: "/home/u" },
    run: async () => ({ code: 1, stdout: "", stderr: "", timedOut: false }),
    readFile: (path) => {
      if (path === "/home/u/.config/omarchy/agents/openrouter.json") return JSON.stringify({ apiKey: "file-key" });
      throw new Error("ENOENT " + path);
    },
  });
  expect(fromFile).toBe("file-key");
});

test("google reads GEMINI_API_KEY alias and OpenCode auth integration", async () => {
  const cfg = { ...defaultConfig(), provider: "google" as const, model: "gemini-2.5-pro" };
  expect(await resolveProviderToken(cfg, { env: { GOOGLE_API_KEY: "gk" } })).toBe("gk");
  const run = async (cmd: string, args: string[]) =>
    cmd === "opencode" && args[0] === "auth" && args[1] === "export"
      ? { code: 0, stdout: JSON.stringify([{ integrationID: "google", active: true, value: { access: "oc-google", expires: 0 } }]), stderr: "", timedOut: false }
      : { code: 1, stdout: "", stderr: "", timedOut: false };
  const inspection = await inspectProviderCredentials(cfg, { env: {}, run, readFile: () => { throw new Error("no"); } });
  expect(inspection).toMatchObject({ token: "oc-google", source: "opencode-auth", required: true });
});

test("missing required key throws ProviderAuthError without leaking other secrets", async () => {
  const cfg = { ...defaultConfig(), provider: "anthropic" as const, model: "claude-test" };
  let message = "";
  try {
    await resolveProviderToken(cfg, { env: { UNRELATED: "supersecret" }, run: async () => ({ code: 1, stdout: "", stderr: "secret-in-stderr", timedOut: false }), readFile: () => { throw new Error("nope"); } });
  } catch (error) {
    message = error instanceof Error ? error.message : String(error);
  }
  expect(message).toContain("anthropic");
  expect(message).not.toContain("supersecret");
  expect(message).not.toContain("secret-in-stderr");
});
```

Also update the existing `ollama` test to create `cfg` with full `ProviderName` type (it stays valid) and update `tests/config.test.ts` provider test with `anthropic` and `google` defaults:
```ts
withConfigFile(JSON.stringify({ provider: "anthropic", model: "claude-test" }), (path) => {
  const cfg = loadConfig({ HOME: "/home/u", OMARCHY_DIVE_CONFIG: path });
  expect(cfg.apiBaseUrl).toBe("https://api.anthropic.com/v1");
  expect(cfg.apiKeyEnv).toBe("ANTHROPIC_API_KEY");
});
```

- [ ] **Step 2: Run tests to verify failures**

Run: `bun test tests/provider.test.ts tests/config.test.ts`
Expected: FAIL — `inspectProviderCredentials` missing, provider `"anthropic"` rejected/unrecognized.

- [ ] **Step 3: Implement presets, validation, and credential resolution**

Implement `src/config.ts` provider union/defaults/validation, `src/opencode-auth.ts` `readOpenCodeAuth`, and `src/provider.ts` `PROVIDER_PRESETS`/`inspectProviderCredentials`/`resolveProviderToken` as specified in **Interfaces**. Notes:
- Never interpolate token or stderr into errors; `ProviderAuthError` message names `provider`, env var names, `secret-tool` service, agent path, OpenCode auth, and `omarchy-dive provider use <provider> <model>`.
- `readFile` default is `(p) => readFileSync(p, "utf8")`; missing file throws and is treated as not found; invalid JSON → ignore that source.
- `resolveProviderToken` returns `inspection.token`; if `inspection.required && !token` throw `ProviderAuthError`.
- Keep `PROVIDER_DEFAULTS` derived from the preset values above (duplication in `config.ts` is fine; `provider.ts` reads `PROVIDER_DEFAULTS`).

- [ ] **Step 4: Run tests**

Run: `bun test tests/provider.test.ts tests/config.test.ts tests/doctor.test.ts`
Expected: PASS (doctor tests may need `opencode auth export` result unchanged; `OPENCODE_API_KEY` in env bypasses).

- [ ] **Step 5: Commit**

```bash
git add src/config.ts src/provider.ts src/opencode-auth.ts tests/provider.test.ts tests/config.test.ts
git commit -m "feat(provider): add provider presets and Omarchy/OpenCode credential discovery"
```

---

### Task 4: Provider-neutral chat types and OpenAI-compatible adapter refactor

**Files:**
- Create: `src/chat.ts`, `src/openai.ts`
- Delete: `src/opencode.ts`
- Modify: `src/agent.ts`, `src/tools.ts`, `src/mcp-tools.ts`, `src/daemon.ts`, `src/mcp.ts` (imports only)
- Test: `tests/opencode.test.ts` → `tests/openai.test.ts` (git mv + update), `tests/agent.test.ts`, `tests/mcp-tools.test.ts`, `tests/tools.test.ts` (import updates), add dispatcher test in `tests/chat.test.ts`

**Interfaces:**
- `src/chat.ts`:
```ts
import { Config } from "./config";

export type ContentPart = { type: "text"; text: string } | { type: "image_url"; image_url: { url: string } };
export interface ToolCall { id: string; type: "function"; function: { name: string; arguments: string }; }
export interface ChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string | ContentPart[] | null;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
  name?: string;
}
export interface ToolSchema { type: "function"; function: { name: string; description: string; parameters: Record<string, unknown> }; }
export class ModelApiError extends Error { status?: number; constructor(message: string, status?: number) { super(message); this.name = "ModelApiError"; this.status = status; } }
export function createAbortError(): Error;
export interface ChatCallOptions { config: Config; token: string | null; messages: ChatMessage[]; tools: ToolSchema[]; sessionId: string; signal?: AbortSignal; fetchImpl?: typeof fetch; }
export interface ChatResult { content: string; toolCalls: ToolCall[]; finishReason: string | null; assistantMessage: ChatMessage; usage?: unknown; }
export async function chatCompletion(options: ChatCallOptions): Promise<ChatResult>;
```
- `src/openai.ts`:
```ts
export async function chatCompletionOpenAI(options: ChatCallOptions): Promise<ChatResult>;
```
Behavior identical to old `chatCompletion` in `src/opencode.ts`, with:
- headers `Content-Type: application/json`, `Authorization: Bearer <token>` only if token; `x-opencode-session: <sessionId>` only when `config.provider === "opencode"`; body includes `reasoning_effort` only when `config.provider === "opencode"`.
- POST `${config.apiBaseUrl}/chat/completions`.
- Error messages use `ModelApiError` with label `Model API (${config.provider})` (e.g., `Model API (openai) HTTP 401: ...`, `Model API (openai) request timed out`).
- `src/chat.ts` `chatCompletion` chooses `PROVIDER_PRESETS[config.provider]?.protocol === "anthropic"` → `chatCompletionAnthropic` (import from `./anthropic`, which Task 5 creates — for this task leave a placeholder `throw new ModelApiError("Anthropic adapter not implemented")`? No: better create `src/anthropic.ts` stub in Task 5; for Task 4 dispatcher only routes to `chatCompletionOpenAI` unless protocol anthropic which isn't tested yet. To avoid dead import, define `if (protocol === "anthropic") throw new ModelApiError("Anthropic adapter unavailable");` and Task 5 replaces with call; or create `src/anthropic.ts` in Task 5 and import dynamically. Choose: Task 4 `chatCompletion` imports `chatCompletionOpenAI` only and throws `ModelApiError("Anthropic provider requires the anthropic adapter")` for anthropic; Task 5 changes the import/dispatch and adds test.)
- Delete `src/opencode.ts`; update all imports:
  - `src/agent.ts`: `import { chatCompletion, ChatMessage, ChatResult, ChatCallOptions? } from "./chat";` and `import { chatCompletionOpenAI }` no; types needed: `AgentDeps.chat?: typeof chatCompletion`; error handling in `daemon.ts` currently catches `OpenCodeApiError`? Search and update to `ModelApiError`.
  - `src/tools.ts`: `import { ToolCall, ToolSchema } from "./chat";`
  - `src/mcp-tools.ts`: import types from `./chat`.
  - tests: move `tests/opencode.test.ts` to `tests/openai.test.ts`; update imports to `chatCompletionOpenAI`/`ModelApiError` and expected error strings; update error-class assertions in other tests (`OpenCodeApiError` → `ModelApiError`).

- [ ] **Step 1: Copy and adapt tests first**

Run `git mv tests/opencode.test.ts tests/openai.test.ts` and update it to import `chatCompletionOpenAI` from `../src/openai`, `ModelApiError` from `../src/chat`, `defaultConfig` from `../src/config`; replace `OpenCodeApiError` with `ModelApiError` and message expectations `"OpenCode API"` → `"Model API (opencode)"` (for provider `opencode`).

Add `tests/chat.test.ts`:
```ts
import { describe, expect, test } from "bun:test";
import { chatCompletion } from "../src/chat";
import { ModelApiError } from "../src/chat";
import { defaultConfig } from "../src/config";

describe("chat dispatcher", () => {
  test("routes openai-compatible providers to the OpenAI adapter", async () => {
    const cfg = { ...defaultConfig(), provider: "openai" as const, apiBaseUrl: "https://api.openai.com/v1", model: "gpt-test" };
    let seenUrl = "";
    const fetchImpl = (async (url: string) => {
      seenUrl = String(url);
      return new Response(JSON.stringify({ choices: [{ finish_reason: "stop", message: { role: "assistant", content: "ok" } }] }), { status: 200 });
    }) as unknown as typeof fetch;
    const result = await chatCompletion({ config: cfg, token: "k", messages: [{ role: "user", content: "hi" }], tools: [], sessionId: "s", fetchImpl });
    expect(seenUrl).toBe("https://api.openai.com/v1/chat/completions");
    expect(result.content).toBe("ok");
  });

  test("anthropic provider does not fall through to the OpenAI adapter", async () => {
    const cfg = { ...defaultConfig(), provider: "anthropic" as const, apiBaseUrl: "https://api.anthropic.com/v1", model: "claude-test" };
    await expect(chatCompletion({ config: cfg, token: "k", messages: [], tools: [], sessionId: "s" })).rejects.toBeInstanceOf(ModelApiError);
  });
});
```
(Second test will be replaced in Task 5 with a real anthropic call test.)

- [ ] **Step 2: Run tests to verify failures**

Run: `bun test tests/chat.test.ts tests/openai.test.ts`
Expected: FAIL — modules `../src/chat`, `../src/openai` not found / exports missing.

- [ ] **Step 3: Implement `src/chat.ts` and `src/openai.ts`, update imports**

Move the type declarations and `chatCompletion` body from `src/opencode.ts`:
- `src/chat.ts` holds types + `ModelApiError` + `createAbortError` + dispatcher.
- `src/openai.ts` holds the fetch loop/body/response parsing (`chatCompletionOpenAI`), using `ModelApiError`; keep timeout/abort behavior and `sanitizeToolCalls` unchanged.
- Delete `src/opencode.ts`; grep `from "./opencode"` / `from "../src/opencode"` and update all imports; grep `OpenCodeApiError` and replace with `ModelApiError`.
- `tests/openai.test.ts` assertions: for default config provider opencode, messages should now contain `Model API (opencode) HTTP ...`, `Model API (opencode) request timed out`, `Model API (opencode) returned invalid JSON`, etc. Adjust expected strings.

- [ ] **Step 4: Run all tests**

Run: `bun test`
Expected: PASS (fix any remaining import/class/message mismatches).

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "refactor(chat): extract provider-neutral chat types and OpenAI-compatible adapter"
```

---

### Task 5: Anthropic Messages adapter

**Files:**
- Create: `src/anthropic.ts`
- Modify: `src/chat.ts` (dispatch to `chatCompletionAnthropic`)
- Test: `tests/anthropic.test.ts` (create), update `tests/chat.test.ts`

**Interfaces:**
- Consumes: `ChatCallOptions`, `ChatResult`, `ChatMessage`, `ToolCall`, `ModelApiError`, `createAbortError` from `./chat`; `Config` from `./config`.
- Produces: `export async function chatCompletionAnthropic(options: ChatCallOptions): Promise<ChatResult>`.
- Request: POST `${config.apiBaseUrl}/messages`; headers `content-type: application/json`, `x-api-key: token ?? ""`, `anthropic-version: 2023-06-01` (only add `x-api-key` when token is non-null; if token null send empty? Anthropic always requires a key; send `x-api-key` only when token present and let API return 401 otherwise — tests expect header when token given). Body:
  ```json
  {
    "model": config.model,
    "max_tokens": 1024,
    "system": "<joined system messages with \n\n>",
    "messages": [ ... ],
    "tools": [ {"name":"click","description":"...","input_schema":{...}} ],
    "tool_choice": {"type":"auto"}
  }
  ```
  Omit `tools`/`tool_choice` when `tools.length === 0`; omit `system` when empty.
- Message conversion (always arrays of blocks):
  - Collect `system` strings from `role === "system"` messages (`content` string) and remove from messages.
  - `user`: `content` string → `[{ type: "text", text }]`; array parts → text parts `{type:"text",text}`; `image_url` data URLs matching `/^data:(image\/[a-z0-9.+-]+);base64,(.+)$/i` → `{type:"image", source:{type:"base64", media_type, data}}`; other image URLs → `{type:"text", text:"[image omitted: only data URLs are supported]"}`.
  - `assistant`: blocks = text block (if `content` non-empty string) + each `tool_calls[]` → `{type:"tool_use", id, name: call.function.name, input: parsedArgs}` where `parsedArgs` is `JSON.parse(arguments)` if valid JSON object else `{}`; if no blocks, push `{type:"text", text:""}`.
  - `tool`: block `{type:"tool_result", tool_use_id: message.tool_call_id ?? "", content: typeof content === "string" ? content : JSON.stringify(content ?? "")}`.
  - Push with merge: if previous output message has same role, concatenate `content` arrays; else push `{role, content: blocks}`. (Ensures tool_result + next user screenshot merge into one user message, tool_result first.)
- Response parsing:
  - `data.content` array; accumulate `text` blocks; map `tool_use` blocks to `ToolCall { id, type: "function", function: { name, arguments: JSON.stringify(input ?? {}) } }`; `content` = joined text; `assistantMessage = { role: "assistant", content: content || null, ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}) }`; `finishReason = typeof data.stop_reason === "string" ? data.stop_reason : null`; usage `data.usage`.
  - If no `content` array → throw `ModelApiError("Anthropic API response had no content")`.
- Errors/timeouts/abort mirror `chatCompletionOpenAI`: `AbortController` timeout `config.modelTimeoutMs`; on abort throw `createAbortError()`; timeout message `"Anthropic API request timed out"`; network error `"Anthropic API request failed: " + message`; non-ok parse `{error?: {message?: string}}` text snippet → `ModelApiError("Anthropic API HTTP " + status + ": " + detail, status)`; invalid JSON → `ModelApiError("Anthropic API returned invalid JSON")`.

- [ ] **Step 1: Write failing tests in `tests/anthropic.test.ts`**

```ts
import { describe, expect, test } from "bun:test";
import { chatCompletionAnthropic } from "../src/anthropic";
import { ModelApiError } from "../src/chat";
import type { ChatMessage, ToolSchema } from "../src/chat";
import { defaultConfig } from "../src/config";

const tools: ToolSchema[] = [{ type: "function", function: { name: "click", description: "Click", parameters: { type: "object", properties: { x: { type: "integer" } }, required: ["x"] } } }];
const cfg = { ...defaultConfig(), provider: "anthropic" as const, apiBaseUrl: "https://api.anthropic.com/v1", model: "claude-test" };

describe("anthropic adapter", () => {
  test("sends system, tools, image blocks, and auth headers to /messages", async () => {
    let seenUrl = "";
    let seenHeaders: Record<string, string> = {};
    let seenBody: any = null;
    const fetchImpl = (async (url: string, init: RequestInit) => {
      seenUrl = String(url);
      seenHeaders = init.headers as Record<string, string>;
      seenBody = JSON.parse(String(init.body));
      return new Response(JSON.stringify({ content: [{ type: "text", text: "Hello" }], stop_reason: "end_turn", usage: { input_tokens: 1 } }), { status: 200 });
    }) as unknown as typeof fetch;
    const messages: ChatMessage[] = [
      { role: "system", content: "You are Omarchy Dive." },
      { role: "user", content: [{ type: "text", text: "Look" }, { type: "image_url", image_url: { url: "data:image/jpeg;base64,AAAA" } }] },
    ];
    const result = await chatCompletionAnthropic({ config: cfg, token: "ak", messages, tools, sessionId: "s", fetchImpl });
    expect(seenUrl).toBe("https://api.anthropic.com/v1/messages");
    expect(seenHeaders["x-api-key"]).toBe("ak");
    expect(seenHeaders["anthropic-version"]).toBe("2023-06-01");
    expect(seenBody.model).toBe("claude-test");
    expect(seenBody.system).toBe("You are Omarchy Dive.");
    expect(seenBody.tools[0]).toEqual({ name: "click", description: "Click", input_schema: tools[0].function.parameters });
    expect(seenBody.messages[0]).toEqual({ role: "user", content: [{ type: "text", text: "Look" }, { type: "image", source: { type: "base64", media_type: "image/jpeg", data: "AAAA" } }] });
    expect(result).toMatchObject({ content: "Hello", toolCalls: [], finishReason: "end_turn" });
  });

  test("converts tool_use/tool_result and merges adjacent user blocks", async () => {
    let seenBody: any = null;
    const fetchImpl = (async (_url: string, init: RequestInit) => {
      seenBody = JSON.parse(String(init.body));
      return new Response(JSON.stringify({ content: [{ type: "text", text: "ok" }, { type: "tool_use", id: "tu1", name: "click", input: { x: 5 } }], stop_reason: "tool_use" }), { status: 200 });
    }) as unknown as typeof fetch;
    const messages: ChatMessage[] = [
      { role: "user", content: "click it" },
      { role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "click", arguments: "{\"x\":1}" } }] },
      { role: "tool", tool_call_id: "c1", content: "clicked" },
      { role: "user", content: [{ type: "text", text: "next screenshot" }, { type: "image_url", image_url: { url: "data:image/jpeg;base64,BBBB" } }] },
    ];
    const result = await chatCompletionAnthropic({ config: cfg, token: "ak", messages, tools, sessionId: "s", fetchImpl });
    expect(seenBody.messages).toHaveLength(3);
    expect(seenBody.messages[1]).toEqual({ role: "assistant", content: [{ type: "tool_use", id: "c1", name: "click", input: { x: 1 } }] });
    expect(seenBody.messages[2].role).toBe("user");
    expect(seenBody.messages[2].content[0]).toEqual({ type: "tool_result", tool_use_id: "c1", content: "clicked" });
    expect(seenBody.messages[2].content[1]).toEqual({ type: "text", text: "next screenshot" });
    expect(seenBody.messages[2].content[2].type).toBe("image");
    expect(result.toolCalls).toEqual([{ id: "tu1", type: "function", function: { name: "click", arguments: "{\"x\":5}" } }]);
    expect(result.content).toBe("ok");
  });

  test("surfaces HTTP errors without leaking the key", async () => {
    const fetchImpl = (async () => new Response(JSON.stringify({ error: { message: "invalid x-api-key" } }), { status: 401 })) as unknown as typeof fetch;
    let error: unknown;
    try {
      await chatCompletionAnthropic({ config: cfg, token: "very-secret", messages: [{ role: "user", content: "hi" }], tools: [], sessionId: "s", fetchImpl });
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(ModelApiError);
    expect((error as Error).message).toContain("Anthropic API HTTP 401: invalid x-api-key");
    expect((error as Error).message).not.toContain("very-secret");
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `bun test tests/anthropic.test.ts`
Expected: FAIL — cannot find module `../src/anthropic`.

- [ ] **Step 3: Implement `src/anthropic.ts` and update dispatcher**

Write `src/anthropic.ts` with the exact request/conversion/response/error rules under **Interfaces**. In `src/chat.ts`:
```ts
import { chatCompletionAnthropic } from "./anthropic";
...
const protocol = PROVIDER_PRESETS[options.config.provider]?.protocol ?? "openai-compatible";
if (protocol === "anthropic") return chatCompletionAnthropic(options);
return chatCompletionOpenAI(options);
```
Update `tests/chat.test.ts`: replace the anthropic rejection test with a test that `chatCompletion` with provider `anthropic` posts to `/messages` using a fake fetch and returns content `"ok"` (assert seen URL).

- [ ] **Step 4: Run tests**

Run: `bun test tests/anthropic.test.ts tests/chat.test.ts tests/openai.test.ts`
Expected: PASS. Run `bun test` → PASS.

- [ ] **Step 5: Commit**

```bash
git add src/anthropic.ts src/chat.ts tests/anthropic.test.ts tests/chat.test.ts
git commit -m "feat(provider): add native Anthropic Messages adapter"
```

---

### Task 6: Provider CLI (`list`, `use`, `test`) and doctor provider check

**Files:**
- Create: `src/provider-cli.ts`
- Modify: `src/provider.ts` (add `checkProvider`), `src/cli.ts`, `src/doctor.ts`
- Test: `tests/provider-cli.test.ts` (create), `tests/provider.test.ts`, `tests/doctor.test.ts`

**Interfaces:**
- `src/provider.ts`:
```ts
export interface ProviderCheckResult { ok: boolean; detail: string; }
export async function checkProvider(
  config: Config,
  options?: { env?: NodeJS.ProcessEnv; run?: RunCommand; readFile?: (path: string) => string; fetchImpl?: typeof fetch },
): Promise<ProviderCheckResult>;
```
Behavior: resolve token via `resolveProviderToken` (catch `ProviderAuthError`/`OpenCodeAuthError` → `{ok:false, detail: message}`). GET `${config.apiBaseUrl}/models` with 5 s timeout; headers: `Authorization: Bearer <token>` for OpenAI-compatible when token; for Anthropic: `x-api-key: token`, `anthropic-version: 2023-06-01`; non-ok → `{ok:false, detail: "provider " + config.provider + " models request failed: HTTP " + status}` (do not include body/secrets). Parse JSON list: OpenAI `data?: [{id,name}]`; Anthropic `data?: [{id, display_name}]`; Ollama `models?: [{name, model}]`; find `id === config.model` (match `name`/`model` too). Found → `{ok:true, detail: "provider=" + config.provider + ", model=" + model.id + " (" + (displayName ?? "unknown name") + ")"}`; not found → `{ok:false, detail: "provider=" + config.provider + ", model=" + config.model + " not listed"}`. Fetch/parse errors → `{ok:false, detail: "Provider check failed: " + message}`.
- `src/provider-cli.ts`:
```ts
export interface ProviderStatus {
  provider: ProviderName; current: boolean; protocol: ProviderProtocol; apiBaseUrl: string; model: string;
  available: boolean; credentialSource: string;
}
export async function listProviders(config: Config, options?: ProviderAuthOptions): Promise<ProviderStatus[]>;
export async function useProvider(path: string, provider: ProviderName, model?: string): Promise<Config>;
export function formatProviderList(statuses: ProviderStatus[]): string;
```
- `listProviders(config, options)`: for each provider name in `Object.keys(PROVIDER_DEFAULTS)`: effective model = `provider === config.provider ? config.model : ""`; call `inspectProviderCredentials({ ...config, provider, apiBaseUrl: PROVIDER_DEFAULTS[provider].apiBaseUrl, apiKeyEnv: PROVIDER_DEFAULTS[provider].apiKeyEnv }, options)`; catch → `{available:false, credentialSource:"error"}`; `available = inspection.token !== null || !inspection.required`; return array in `PROVIDER_DEFAULTS` key order.
- `useProvider(path, provider, model?)`: validate `provider` in `PROVIDER_DEFAULTS` else throw `ConfigError`; if model provided trim non-empty else throw `ConfigError("model must be a non-empty string")`; read existing file at `path` if exists, parse object (throw `ConfigError` on invalid JSON / non-object); set `raw.provider = provider`; if model set `raw.model = model.trim()`; `delete raw.apiBaseUrl; delete raw.apiKeyEnv;` mkdir parent dir recursive; write `${path}.tmp-${process.pid}` (mode 0600) + `renameSync`; return `loadConfig({ OMARCHY_DIVE_CONFIG: path } as NodeJS.ProcessEnv)` (careful: loadConfig also reads env default provider defaults; only need path).
- `formatProviderList`: one line per provider, prefix `"* "` for current else `"  "`, then provider padded 18, protocol padded 18, `available ? "available (" + credentialSource + ")" : "not configured"`, base URL. Deterministic tests can assert substrings.
- CLI additions (`src/cli.ts`): `provider list [--json]`, `provider use <provider> [model]`, `provider test [--json]`; help text lists commands. On `provider use`: path = `process.env.OMARCHY_DIVE_CONFIG || getPaths().configPath`; call `useProvider(path, provider, model)`, print `"provider set to " + provider + (model ? " (" + model + ")" : "")`; exit 2 on usage/ConfigError. `provider list`: call `listProviders(loadConfig())`; json → JSON.stringify(statuses, null, 2); else formatProviderList. `provider test`: `checkProvider(loadConfig(), { env: process.env })`; print detail; exit 0 if ok else 1.
- `src/doctor.ts`: replace the inline provider token/fetch block with:
```ts
const providerResult = await checkProvider(config, { env, run, fetchImpl });
add("provider", providerResult.ok, providerResult.detail);
```
(detail/messages same style as existing tests expect).

- [ ] **Step 1: Write failing tests**

`tests/provider-cli.test.ts`:
```ts
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultConfig } from "../src/config";
import { listProviders, useProvider } from "../src/provider-cli";

describe("provider-cli", () => {
  test("useProvider preserves unrelated keys and resets provider defaults", async () => {
    const dir = mkdtempSync(join(tmpdir(), "omarchy-dive-provider-"));
    try {
      const path = join(dir, "nested", "dive.json");
      const before = { provider: "opencode", model: "old", apiBaseUrl: "https://old", maxSteps: 12, safety: { requireConfirmation: false } };
      // write to a temp existing path under dir root first, then point useProvider at it
      const file = join(dir, "dive.json");
      writeFileSync(file, JSON.stringify(before));
      const cfg = await useProvider(file, "anthropic", "claude-test");
      expect(cfg.provider).toBe("anthropic");
      expect(cfg.model).toBe("claude-test");
      expect(cfg.apiBaseUrl).toBe("https://api.anthropic.com/v1");
      expect(cfg.maxSteps).toBe(12);
      const raw = JSON.parse(readFileSync(file, "utf8"));
      expect(raw.apiBaseUrl).toBeUndefined();
      expect(raw.apiKeyEnv).toBeUndefined();
      expect(raw.safety).toEqual({ requireConfirmation: false });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("useProvider creates parent directories and rejects unknown provider", async () => {
    const dir = mkdtempSync(join(tmpdir(), "omarchy-dive-provider-"));
    try {
      const file = join(dir, "omarchy", "dive.json");
      const cfg = await useProvider(file, "openai");
      expect(cfg.provider).toBe("openai");
      await expect(useProvider(file, "nope" as never)).rejects.toThrow("provider");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("listProviders reports availability and current provider", async () => {
    const statuses = await listProviders(
      { ...defaultConfig(), provider: "anthropic", model: "claude-test" },
      {
        env: { ANTHROPIC_API_KEY: "ak" },
        run: async () => ({ code: 1, stdout: "", stderr: "", timedOut: false }),
        readFile: () => { throw new Error("ENOENT"); },
      },
    );
    const anthropic = statuses.find((s) => s.provider === "anthropic")!;
    expect(anthropic).toMatchObject({ current: true, available: true, credentialSource: "config-env" });
    const openrouter = statuses.find((s) => s.provider === "openrouter")!;
    expect(openrouter).toMatchObject({ current: false, available: false });
    const ollama = statuses.find((s) => s.provider === "ollama")!;
    expect(ollama.available).toBe(true);
    const opencode = statuses.find((s) => s.provider === "opencode")!;
    expect(opencode.available).toBe(false);
  });
});
```
In `tests/provider.test.ts`, add `checkProvider` tests with fake fetch: one for openai headers/body (`Authorization: Bearer k`) and model listed; one for anthropic header `x-api-key` and `display_name`; one for 401 → ok false message contains `HTTP 401` and not the key.

- [ ] **Step 2: Run tests to verify failures**

Run: `bun test tests/provider-cli.test.ts tests/provider.test.ts`
Expected: FAIL — `src/provider-cli.ts` missing, `checkProvider` not exported.

- [ ] **Step 3: Implement `checkProvider`, `src/provider-cli.ts`, CLI commands, doctor update**

Implement exactly as under **Interfaces**. In `src/cli.ts`, parse `provider` subcommand with `const [sub, ...rest] = args` before the generic unknown command branch, handling flags with existing `flags` set (`--json`).

- [ ] **Step 4: Run tests + manual CLI smoke**

Run: `bun test`
Expected: PASS.
Run: `bun run src/cli.ts provider list` and `bun run src/cli.ts provider use --help`? (No `--help` for subcommand unless implemented; cover `bun run src/cli.ts help` shows provider lines.) `provider list` should print `* opencode ... available` on this machine.
Run: `bun run src/cli.ts doctor` (read-only) — expect `provider` ok for current opencode config.

- [ ] **Step 5: Commit**

```bash
git add src/provider.ts src/provider-cli.ts src/cli.ts src/doctor.ts tests/provider-cli.test.ts tests/provider.test.ts tests/doctor.test.ts
git commit -m "feat(cli): add provider list/use/test and reuse provider check in doctor"
```

---

### Task 7: Convert HUD into an Omarchy shell plugin

**Files:**
- Create: `manifest.json`
- Create: `plugin/Dive.qml` (ported from `hud/shell.qml`), `plugin/i18n/en.json`, `plugin/assets/dive-orb.svg` (moved from `hud/skydive-orb.svg`)
- Delete: `hud/shell.qml`, `hud/skydive-orb.svg`, `hud/` dir; `systemd/omarchy-dive-hud.service.in`
- Modify: `src/doctor.ts` (replace `hud` check with `plugin` check), `tests/doctor.test.ts`
- Modify: `.gitignore` if needed (no symlinks; ignore build artifacts only)

**Interfaces:**
- Consumes: daemon state JSON `$XDG_RUNTIME_DIR/omarchy-dive/state.json` with fields `phase`, `transcript`, `message`, `action`, `error`, `confirmation` (`{id, title, detail}`), `annotations`, `hideHud` (unchanged from `src/state.ts`).
- Produces: Quickshell panel plugin `rh0kzy.dive`:
  - `manifest.json`:
```json
{
  "schemaVersion": 1,
  "id": "rh0kzy.dive",
  "name": "Omarchy Dive",
  "version": "0.2.0",
  "author": "Aymen Belkadi",
  "license": "MIT",
  "description": "Voice-first computer-use assistant for Omarchy using your own AI provider",
  "kinds": ["panel"],
  "keepLoaded": true,
  "entryPoints": { "panel": "plugin/Dive.qml" }
}
```
  - `plugin/Dive.qml`: root `Item { id: root; property var shell: null }`; two `OverlayWindow`s imported from `qs.Ui` (`hudWindow`, `annotationsWindow`); watched `FileView` for state path `Quickshell.env("OMARCHY_DIVE_STATE_PATH") || ((Quickshell.env("XDG_RUNTIME_DIR") || "/tmp") + "/omarchy-dive/state.json")`; `ShellIpc { target: "dive"; function refresh(): string; function update(payloadJson: string): string; function close(): string }`; `Connections` on `root.shell` `onSessionLockedChanged` closes HUD when `root.shell.sessionLocked`.
  - HUD shows when `!hideHud` and active/confirming/error or idle message visible; annotations window shown when `!hideHud && annotations.length > 0` with empty mask (`mask: Region {}`) and namespace `omarchy-dive-annotations`; HUD window namespace `omarchy-dive`, mask includes only the interactive pill/controls (`mask: Region { item: pill }` or explicit regions for orb/pill buttons).
  - Buttons call `Quickshell.execDetached(["omarchy-dive","stop"])`, `["omarchy-dive","confirm", confirmationId]`, `["omarchy-dive","deny", confirmationId]`.
  - Theme: `import qs.Commons`; use `Commons.Color.background`, `Commons.Color.foreground`, `Commons.Color.accent`, `Commons.Color.urgent` for pill/buttons/annotation colors; `Style.font.family`, `Style.font.body`, `Style.font.subtitle`, `Style.duration`, `Style.easeOut`; keep `plugin/assets/dive-orb.svg` as orb mark (relative `Qt.resolvedUrl("assets/dive-orb.svg")`).
  - i18n: `Commons.Translations { id: strings; directory: Qt.resolvedUrl("i18n") }`; `plugin/i18n/en.json` maps keys used by the QML: `"idle"`, `"listening"`, `"transcribing"`, `"thinking"`, `"looking"`, `"deciding"`, `"working"`, `"allow"`, `"deny"`, `"stop"`, `"allowPrompt"`, tool labels (`"click"`, `"move_mouse"`, `"type_text"`, `"press_key"`, `"scroll"`, `"drag"`, `"open_app"`, `"request_approval"`, `"annotate"`, `"clear_annotations"`, `"wait"`, `"finish"`). Keep state messages/transcripts dynamic and capped exactly as today (`safeText` 8000/400/400 etc. — copy existing caps); bind `textFormat: Text.PlainText` on every `Text` showing state/model data.
  - `src/doctor.ts` `plugin` check: run `omarchy plugin list --json`; parse array; find `{ id: "rh0kzy.dive" }`; ok when found and `enabled === true`; detail `"rh0kzy.dive enabled"` or `"rh0kzy.dive not installed or not enabled (run: bash scripts/install.sh)"`; remove old `hud`/`qs`/theme checks.

- [ ] **Step 1: Write failing doctor test**

In `tests/doctor.test.ts`, update stub default `omarchy plugin list --json` → `{ code: 0, stdout: JSON.stringify([{ id: "rh0kzy.dive", name: "Omarchy Dive", kinds: ["panel"], enabled: true, active: true, canDisable: true, firstParty: false, clonedFrom: "" }]) }`. Add tests:
- `"reports plugin enabled"`: check `"plugin"` exists, ok true, required true, detail contains `"rh0kzy.dive"`.
- `"reports plugin missing/disabled"`: override `omarchy plugin list --json` stdout `"[]"` → plugin ok false, detail contains `"scripts/install.sh"`.

- [ ] **Step 2: Run tests to verify failure**

Run: `bun test tests/doctor.test.ts`
Expected: FAIL — no `"plugin"` check (old `"hud"` check still present).

- [ ] **Step 3: Create the plugin and port the HUD**

1. `git mv hud/skydive-orb.svg plugin/assets/dive-orb.svg` (create dirs). Create `manifest.json` and `plugin/i18n/en.json`.
2. Port `hud/shell.qml` into `plugin/Dive.qml` following the **Interfaces** section. Specifically:
   - Keep the state parsing (`applyState`, `computeStatus`, `safeText`, `shortLabel`) and visuals (orb, glass pill, stop button, confirmation Allow/Deny, idle message timer, annotation Canvas/overlay); replace `ShellRoot`/`PanelWindow` with root `Item` + two `OverlayWindow`s, `visible` bindings with `shown:` on overlays, layer namespaces updated, colors/fonts/motion from `qs.Commons`/`qs.Ui`, visible strings via `strings.t(...)`, dynamic texts `textFormat: Text.PlainText`.
   - `ShellIpc` as above; state `FileView` `watchChanges: true`; `applyState` signature stays safe when file missing (`onLoadFailed: root.close()` like Voice).
   - Add `Connections` lock handler.
3. Delete `hud/shell.qml`, `hud/` dir, and `systemd/omarchy-dive-hud.service.in` (install script cleanup happens in Task 8).
4. Update `src/doctor.ts` plugin check as above; update `tests/doctor.test.ts` stubs (remove reliance on `qs`).

- [ ] **Step 4: Validate, look, and run tests**

Run: `bun test`
Expected: PASS.
Run: `omarchy plugin validate .`
Expected: exit 0, no output.
Run: `omarchy agent look plugin . --out /tmp/omarchy-dive-plugin.png`
Expected: prints the PNG path and no QML errors; open `/tmp/omarchy-dive-plugin.png` and verify the plugin renders without clipped/untitled content (for panel plugins that look doesn't render, fall back to installing into the user plugin dir with `omarchy plugin validate` + live state-file smoke test: write a fixture `state.json` in a temp runtime dir, run `OMARCHY_DIVE_RUNTIME_DIR=...`? for plugin path env can't inject into running shell; instead test via live install once approved by user). Report any QML warnings.
Run: `grep -rn "<html\|AutoText" plugin/` — expect no unguarded rich-text bindings of state strings.

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "feat(plugin): convert HUD into Omarchy shell panel plugin rh0kzy.dive"
```

---

### Task 8: Installer, uninstaller, bindings, and config migration

**Files:**
- Modify: `scripts/install.sh`, `scripts/uninstall.sh`, `scripts/hypr-bindings.lua`

**Interfaces:**
- Consumes: repo layout (`bin/omarchy-dive`, `manifest.json`, `plugin/`, `systemd/omarchy-dive.service.in`, `plugin/assets/dive-orb.svg`), Omarchy commands (`omarchy`, `omarchy-shell`, `omarchy plugin enable`, `omarchy-dock`).
- Produces: `scripts/install.sh` behavior (idempotent, fails clearly off-Omarchy):
  1. `command -v omarchy` check → exit 1 with `"Omarchy is required (omarchy CLI not found)"`.
  2. Migrate config: if `$HOME/.config/opendive/config.json` exists and `$HOME/.config/omarchy/dive.json` missing → `mkdir -p "$HOME/.config/omarchy"`, copy, `chmod 600`, echo message. If new exists, keep it.
  3. Clean old units: `systemctl --user disable --now opendive.service opendive-hud.service 2>/dev/null || true`; remove old unit files `~/.config/systemd/user/opendive*.service`.
  4. `ln -sf "$REPO_DIR/bin/omarchy-dive" "$BIN_DIR/omarchy-dive"` and remove old `$BIN_DIR/opendive` symlink if present.
  5. Desktop/icon: write `$DESKTOP_DIR/omarchy-dive.desktop` (`Name=Omarchy Dive`, `GenericName=Voice Computer-Use Assistant`, `Comment=Voice computer-use assistant for Omarchy`, `Exec=$BIN_DIR/omarchy-dive listen`, `Icon=omarchy-dive`, Terminal=false); copy `plugin/assets/dive-orb.svg` to `$ICON_DIR/omarchy-dive.svg`; remove old `opendive.desktop`/`opendive.svg`; `update-desktop-database` if available; `omarchy-dock unpin opendive` best-effort; `omarchy-dock pin omarchy-dive` best-effort.
  6. Install plugin: `PLUGIN_DIR="$HOME/.config/omarchy/plugins/rh0kzy.dive"`; if exists back up to `${XDG_STATE_HOME:-$HOME/.local/state}/omarchy/dive/plugin-backup-<timestamp>` (best-effort) then `rm -rf "$PLUGIN_DIR" && mkdir -p "$PLUGIN_DIR"`; copy `manifest.json` and `plugin/` into it (`cp -R`); run `omarchy-shell -q shell rescanPlugins`; wait up to 2 s (loop 40 × 0.05 s) for `omarchy plugin list --json` to include `rh0kzy.dive`; then `omarchy plugin enable rh0kzy.dive` (capture error and print warning, don't fail whole install); print note `"If the HUD does not appear, run: omarchy restart shell"` (do not restart automatically).
  7. ydotool service enable (existing block), install `omarchy-dive.service` via sed templates, systemctl daemon-reload, enable --now `omarchy-dive.service` (no HUD unit).
  8. Print paths and the bindings snippet, noting `omarchy-dive` command; run `omarchy-dive doctor` hint? Print only.
- `scripts/uninstall.sh`: disable/remove `omarchy-dive.service` and legacy `opendive.service`/`opendive-hud.service` + unit files; remove bin link `omarchy-dive` and legacy `opendive`; remove desktop/icon new + legacy; `omarchy-dock unpin omarchy-dive` and `opendive` best-effort; remove `~/.config/omarchy/plugins/rh0kzy.dive` + `omarchy-shell -q shell rescanPlugins` best-effort; leave `~/.config/omarchy/dive.json` and legacy config in place; message says config kept.
- `scripts/hypr-bindings.lua`:
```lua
o.bind("SUPER + ALT + SPACE", "Omarchy Dive listen", "omarchy-dive listen")
o.bind("SUPER + ALT + X", "Omarchy Dive stop", "omarchy-dive stop")
```

- [ ] **Step 1: Write syntax check as the verification gate**

Run: `bash -n scripts/install.sh scripts/uninstall.sh scripts/hypr-bindings.lua` — wait, `bash -n` on `.lua` fails; use `bash -n scripts/install.sh scripts/uninstall.sh` and inspect `scripts/hypr-bindings.lua`.

- [ ] **Step 2: Implement installer/uninstaller/bindings**

Apply the exact behavior under **Interfaces**. Keep `set -euo pipefail`; quote paths; use `cp -f`/`rm -f` without failing if missing; keep existing executable chmod setup.

- [ ] **Step 3: Verify script syntax and contents**

Run: `bash -n scripts/install.sh scripts/uninstall.sh`
Expected: exit 0.
Run: `grep -n "omarchy-dive\|omarchy plugin\|opendive" scripts/install.sh scripts/uninstall.sh`
Expected: only intentional legacy migration lines mention `opendive`, all new paths/commands use `omarchy-dive`, `omarchy plugin enable`.

- [ ] **Step 4: Run the live installer only after user confirmation (it changes their session services)**

If confirmed: `bash scripts/install.sh`; then verify `systemctl --user status omarchy-dive.service --no-pager`, `omarchy-dive doctor`, `omarchy plugin list --json | jq '.[] | select(.id=="rh0kzy.dive")'` shows `enabled: true`, and — after user approval to restart shell if needed — the HUD appears when `omarchy-dive ask`? (use `listen` or state fixture; check screenshot). Update `docs/e2e.md` with commands/results (docs commit in Task 9).

- [ ] **Step 5: Commit**

```bash
git add scripts/install.sh scripts/uninstall.sh scripts/hypr-bindings.lua
git commit -m "feat(install): install Omarchy Dive plugin, migrate config, remove standalone HUD service"
```

---

### Task 9: Documentation, README rewrite, and upstream pitch draft

**Files:**
- Modify: `README.md`, `docs/e2e.md`
- Create: `docs/upstream-pitch.md`
- Verify: `docs/omarchy-guide.md` stays accurate (plugin section/names match final code)

**Interfaces:**
- Consumes: all previous tasks (new names, plugin install, provider CLI, config path).
- Produces: README sections: intro (Omarchy-only, Omarchy 4.6+, plugin + daemon), How it works (plugin HUD, daemon, Hex, safety), Requirements (Omarchy 4.6+, Bun 1.4.4 or Arch `bun`, quickshell via Omarchy, grim, ydotool, wl-clipboard, parec, Hex, OpenCode optional), Install (`bash scripts/install.sh` or `omarchy plugin add` for plugin + CLI install), Usage, Providers (table + `provider list/use/test`, credential sources), Configuration (`~/.config/omarchy/dive.json` full example), MCP (`omarchy-dive mcp` + OpenCode wiring snippet with updated name), Privacy & safety, Limitations (Hex only, vision-model providers required, no streaming/multi-monitor beyond current), Development, Upstream status (third-party `rh0kzy.dive`; `omarchy.dive` only after acceptance), License.
- `docs/upstream-pitch.md`: draft GitHub Discussion post for `omacom/omarchy` Suggestions category + PR/package checklist (`omarchy.dive` id, `shell/plugins/` or package plugin, `/usr/bin/omarchy-dive` metadata for `omarchy dive`, omarchy-pkgs recipe, i18n contribution, tests); header states **DRAFT — do not post without Aymen's explicit approval**; mentions model/harness attribution line needed when posting (`omacom/omarchy` contribution rules).
- `docs/e2e.md`: add "Omarchy Dive plugin + providers" section describing validation commands, live verification results (after Task 8), provider switch smoke test (no secrets), rollback/uninstall notes.

- [ ] **Step 1: Rewrite README and update docs**

Rewrite `README.md` with the sections above; ensure every command uses `omarchy-dive`, every path uses `~/.config/omarchy/dive.json`, and no stale `opendive` instructions remain (legacy migration note only if helpful).

Create `docs/upstream-pitch.md` with a concise pitch: problem (voice-first cloud-vision computer-use missing from Omarchy; Omarchy Voice restricts computer control to local brains), solution (Omarchy Dive: plugin HUD + daemon + own providers), Omarchy integration points (plugin system, Omarchy/OpenCode credentials, local models, `omarchy agent computer` compatibility, theme/i18n), safety, ask (Discussion feedback + blessing to submit `omarchy.dive` PR/omarchy-pkgs recipe), demo media placeholder.

- [ ] **Step 2: Verify docs and plugin in fresh state**

Run: `bun test` → PASS.
Run: `omarchy plugin validate .` → exit 0.
Run: `grep -rn "opendive\|OpenDive\|OPENDIVE" README.md docs/e2e.md docs/upstream-pitch.md src scripts bin manifest.json plugin systemd package.json | grep -v "opendive/config.json\|opendive.desktop\|opendive.service\|opendive-hud\|opendive.svg\|opendive-app\|legacy"`
Expected: no remaining stale references except declared migration mentions. (Inspect hits; fix unintended ones.)
Run: `git status --short` → only intended docs/scripts/plugin/src/test changes.

- [ ] **Step 3: Commit**

```bash
git add README.md docs/e2e.md docs/upstream-pitch.md docs/omarchy-guide.md
git commit -m "docs: rewrite README for Omarchy Dive and add upstream pitch draft"
```

---

## Planned execution order and verification summary

1. Tasks 1–2: rename + Omarchy doctor checks.
2. Tasks 3–6: providers (presets/credentials → chat refactor → Anthropic → CLI/doctor).
3. Task 7: shell plugin HUD (validate/look; live test after user approval).
4. Task 8: installer/uninstaller migration (live run only with user approval).
5. Task 9: docs + upstream pitch draft (posting to GitHub needs separate approval).
6. Final: `bun test`, `omarchy plugin validate .`, `omarchy-dive doctor`, `omarchy plugin list --json`, `bash -n scripts/install.sh scripts/uninstall.sh`, fresh shell restart check only with user consent. Report any gap honestly (especially live HUD test and provider endpoint checks needing network).
