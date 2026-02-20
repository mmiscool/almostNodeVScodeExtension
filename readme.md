# Almostnode VS Code Web Extension

This repository contains a **web-extension-only** VS Code extension that runs Node.js scripts inside the browser using [`almostnode`](https://almostnode.dev/).

It is designed for **Visual Studio Code for the Web** (`vscode.dev` / `github.dev`) and avoids APIs that are unavailable in that environment.

## What this extension does

- Adds `Almostnode: Run Active File`
- Adds `Almostnode: Run Active File (Install Dependencies)`
- Copies the current workspace folder into almostnode's virtual file system
- Runs the active file with almostnode runtime
- Streams console output into the `Almostnode` output channel

## Why this works in VS Code Web

- Uses the `browser` extension entry point (no Node extension host).
- Uses `vscode.workspace.fs` (web-safe) instead of Node `fs`.
- Avoids `child_process`, terminals, sockets, and other Node-only APIs.
- Bundles the extension into one browser-targeted file (`dist/web/extension.js`).

## Project structure

- `src/web/extension.ts`: extension logic
- `esbuild.js`: bundles web extension code
- `package.json`: extension metadata, commands, settings

## Commands

- `almostnodeWeb.runActiveFile`: run the active file
- `almostnodeWeb.runActiveFileWithInstall`: run active file and install dependencies from `package.json` first

## Settings

- `almostnodeWeb.maxFileSizeKB`: max file size copied into almostnode VFS
- `almostnodeWeb.maxWorkspaceFiles`: max number of files copied
- `almostnodeWeb.excludeDirectories`: folder names skipped while syncing

## Local development

```bash
npm install
npm run compile
```

For watch mode:

```bash
npm run watch
```

## Notes and limitations

- This extension targets browser execution, so native Node addons are not supported.
- Dependency installation requires network access from the browser session.
- Very large workspaces may be partially synced based on configured limits.
