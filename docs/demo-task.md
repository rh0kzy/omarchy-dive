# Task-success demo

A short, harmless end-to-end task that proves Omarchy Dive can see the desktop, call a tool, finish the loop, and report phase timings.

**Default task:** `Open a terminal window and finish with the message: Terminal opened.`

This only opens a terminal window; it does not edit files, send messages, or change configuration. It uses the configured AI provider and sends screenshots of the current desktop to that provider, like any normal Omarchy Dive task. Use a local provider (`ollama` or `openai-compatible` on `127.0.0.1`) if you want to keep the demo on this machine.

## Prerequisites

- Omarchy 4.6+ session running with Hyprland and `omarchy-shell`.
- Omarchy Dive plugin enabled and its daemon running (`omarchy plugin list --json`, `omarchy-dive status --json`; the plugin's `Service.qml` starts the daemon automatically).
- A configured provider and model with vision and tool calling (`omarchy-dive doctor`, `omarchy-dive provider test`).
- A terminal launcher available (for example `omarchy-launch-terminal` or `alacritty`; both are present on a standard Omarchy install).

## Run the demo

Open two terminals.

**Terminal A — watch timing logs:**

```bash
journalctl --user -f | grep --line-buffered 'omarchy-dive'
```

To show only the compact timing lines:

```bash
journalctl --user -f | grep --line-buffered 'omarchy-dive timings'
```

**Terminal B — run the safe task:**

```bash
bash scripts/demo-task.sh
```

Or run the command directly:

```bash
omarchy-dive ask "Open a terminal window and finish with the message: Terminal opened."
```

The `ask` command returns quickly with `Thinking...`; the daemon runs the task asynchronously. Watch the HUD status pill (Thinking / Looking at screen / Deciding / Opening app / Finishing) and the new terminal window.

## Expected result

1. `omarchy-dive ask` prints:

   ```text
   Thinking...
   ```

2. The HUD becomes visible and cycles through working actions; a terminal window opens.
3. The model calls `finish` with a message matching **Terminal opened.** (wording may vary slightly by model).
4. Terminal A emits one timing line per task, for example:

   ```text
   omarchy-dive timings: steps=2 total=4210ms model=3110ms capture=240ms settle=310ms tools=550ms
   ```

   Numbers and `steps` vary by provider latency, desktop state, and whether the screen was still settling. `steps` counts completed model responses: a `steps=0` line appears only when a task was cancelled or failed before the first model response completed (for example during initial capture). A successful demo has at least one model step and at least one tool step (`open_app`, then `finish`).

5. Check the final state and audit trail:

   ```bash
   omarchy-dive status --json   # phase becomes "idle" when done; message is the final reply
   omarchy-dive history --limit 10
   ```

   The audit log lists `open_app` followed by `finish` (no typed text or screenshots are stored, only the tool name and safe details).

## Stop / cancel

Any of these cancel the task immediately:

- `omarchy-dive stop`
- The HUD **Stop** button
- `Super+Alt+X`

## Cleanup

- Close the terminal window opened by the task (normal window close or `exit` inside it).
- No project files are modified. If you ran the demo after a failed task and want to clear the HUD, run `omarchy-dive stop` and wait for the idle message.
- The demo leaves the daemon and config untouched.

## Prompt override

The script accepts a custom harmless prompt as its first argument, for example if you have a calculator installed:

```bash
bash scripts/demo-task.sh "Open the calculator, then finish with the message: Calculator opened."
```

Keep demo prompts free of risky keywords (send, delete, pay, login, …) so the default confirmation gate does not pause for Allow/Deny.
