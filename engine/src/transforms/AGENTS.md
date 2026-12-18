# Dive Custom Transformations

<!-- Dive writes this file and replaces it when it changes. -->

This folder configures custom text transformations for Omarchy Dive. Edit `dive.config.ts` (or `dive.config.js`, or legacy `hex.config.ts`/`hex.config.js`; keep only one). `dive.d.ts` types `@dive/commands` (and the legacy `@hex/commands` alias) and is managed by Dive.

Dive runs the config in an embedded QuickJS engine and hot-reloads after local `.ts`/`.js`/`.json` edits (type annotations are erased in place; enums, namespaces, parameter properties, and `import x = require()` are unsupported). No Node, Bun, or npm packages are used.

- Allowed imports: `@dive/commands` (`@hex/commands` works too), `node:child_process` (`exec`, `execFile`), `node:util` (`promisify`), and relative files (`./lib.ts`, `./data.json`).
- `fetch` and `node:child_process` run only after you approve the config with `omarchy-dive voice commands trust` (pass dictated text via `execFile` args/`input`, never a shell string).
- Check types locally with `npx -y -p typescript tsc`.

```ts
import { defineDiveConfig } from "@dive/commands"

export default defineDiveConfig({
  transformations: {
    "trim-whitespace": {
      name: "Trim whitespace",
      description: "Remove leading and trailing whitespace",
      transform: (text) => text.trim(),
    },
  },
})
```

Do not reuse built-in IDs (`lowercase`, `spongebob-case`, `no-trailing-punctuation`).
