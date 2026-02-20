import * as vscode from 'vscode';
import { createContainer } from 'almostnode';

const WORKSPACE_ROOT = '/workspace';
const DEFAULT_EXCLUDED_DIRECTORIES = [
  '.git',
  'node_modules',
  '.vscode',
  'dist',
  'build',
  '.next',
  '.turbo',
  '.cache'
];

interface AlmostNodeContainerLike {
  vfs: {
    existsSync(path: string): boolean;
    mkdirSync(path: string, options?: { recursive?: boolean }): void;
    readFileSync(path: string, encoding?: string): unknown;
    writeFileSync(path: string, data: Uint8Array | string): void;
  };
  runtime: Record<string, unknown>;
  npm: Record<string, unknown>;
}

interface SyncOptions {
  excludedDirectories: Set<string>;
  maxFileSizeBytes: number;
  maxWorkspaceFiles: number;
}

interface SyncStats {
  copiedBytes: number;
  copiedFiles: number;
  skippedByFileLimit: number;
  skippedDirectories: number;
  skippedLargeFiles: number;
}

interface RunRequest {
  installDependencies: boolean;
  output: vscode.OutputChannel;
}

export function activate(context: vscode.ExtensionContext): void {
  const output = vscode.window.createOutputChannel('Almostnode');
  context.subscriptions.push(output);

  context.subscriptions.push(
    vscode.commands.registerCommand('almostnodeWeb.runActiveFile', async () => {
      await runActiveFile({ installDependencies: false, output });
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand(
      'almostnodeWeb.runActiveFileWithInstall',
      async () => {
        await runActiveFile({ installDependencies: true, output });
      }
    )
  );
}

export function deactivate(): void {
  // No persistent processes to dispose.
}

async function runActiveFile(request: RunRequest): Promise<void> {
  const editor = vscode.window.activeTextEditor;
  if (!editor) {
    void vscode.window.showWarningMessage(
      'Open a JavaScript/TypeScript file to run it with Almostnode.'
    );
    return;
  }

  const document = editor.document;
  if (document.isUntitled) {
    void vscode.window.showWarningMessage(
      'Save the active file before running it with Almostnode.'
    );
    return;
  }

  const workspaceFolder = vscode.workspace.getWorkspaceFolder(document.uri);
  if (!workspaceFolder) {
    void vscode.window.showWarningMessage(
      'The active file must be inside an open workspace folder.'
    );
    return;
  }

  const entryRelativePath = getRelativePath(workspaceFolder.uri, document.uri);
  if (!entryRelativePath) {
    void vscode.window.showErrorMessage(
      'Unable to resolve the active file path relative to workspace root.'
    );
    return;
  }

  request.output.clear();
  request.output.show(true);
  request.output.appendLine(
    `Preparing Almostnode runtime for ${entryRelativePath}`
  );

  try {
    const container = createContainer({
      cwd: WORKSPACE_ROOT,
      onConsole: (level: unknown, ...args: unknown[]) => {
        request.output.appendLine(
          `[${String(level)}] ${args.map(formatValue).join(' ')}`
        );
      }
    }) as unknown as AlmostNodeContainerLike;

    const syncOptions = getSyncOptions();
    const syncStats = await syncWorkspaceFolder(
      container,
      workspaceFolder.uri,
      syncOptions
    );
    request.output.appendLine(
      `Synced ${syncStats.copiedFiles} files (${formatBytes(syncStats.copiedBytes)}) into VFS.`
    );
    if (
      syncStats.skippedLargeFiles > 0 ||
      syncStats.skippedByFileLimit > 0 ||
      syncStats.skippedDirectories > 0
    ) {
      request.output.appendLine(
        `Skipped dirs: ${syncStats.skippedDirectories}, oversized files: ${syncStats.skippedLargeFiles}, limit hits: ${syncStats.skippedByFileLimit}`
      );
    }

    // Ensure unsaved editor content is the source of truth for the entry file.
    container.vfs.writeFileSync(
      toVirtualPath(entryRelativePath),
      document.getText()
    );

    if (request.installDependencies) {
      await installWorkspaceDependencies(container, request.output);
    }

    request.output.appendLine(`Running ${entryRelativePath}`);
    await runEntryFile(container, toVirtualPath(entryRelativePath));
    request.output.appendLine('Execution completed.');
    void vscode.window.setStatusBarMessage(
      'Almostnode run completed',
      3000
    );
  } catch (error: unknown) {
    const message = getErrorMessage(error);
    request.output.appendLine(`Execution failed: ${message}`);
    void vscode.window.showErrorMessage(`Almostnode failed: ${message}`);
  }
}

function getSyncOptions(): SyncOptions {
  const config = vscode.workspace.getConfiguration('almostnodeWeb');
  const maxFileSizeKB = clampNumber(config.get<number>('maxFileSizeKB', 512), 1);
  const maxWorkspaceFiles = clampNumber(
    config.get<number>('maxWorkspaceFiles', 2000),
    10
  );
  const configuredExcludes =
    config.get<string[]>('excludeDirectories') ?? DEFAULT_EXCLUDED_DIRECTORIES;

  return {
    excludedDirectories: new Set(
      configuredExcludes.map((item) => item.trim()).filter((item) => item.length > 0)
    ),
    maxFileSizeBytes: maxFileSizeKB * 1024,
    maxWorkspaceFiles
  };
}

function clampNumber(value: number, min: number): number {
  if (!Number.isFinite(value)) {
    return min;
  }
  return Math.max(min, Math.floor(value));
}

async function syncWorkspaceFolder(
  container: AlmostNodeContainerLike,
  workspaceFolderUri: vscode.Uri,
  options: SyncOptions
): Promise<SyncStats> {
  const stats: SyncStats = {
    copiedBytes: 0,
    copiedFiles: 0,
    skippedByFileLimit: 0,
    skippedDirectories: 0,
    skippedLargeFiles: 0
  };

  container.vfs.mkdirSync(WORKSPACE_ROOT, { recursive: true });

  await copyDirectoryRecursive(
    container,
    workspaceFolderUri,
    '',
    options,
    stats
  );
  return stats;
}

async function copyDirectoryRecursive(
  container: AlmostNodeContainerLike,
  currentUri: vscode.Uri,
  relativePath: string,
  options: SyncOptions,
  stats: SyncStats
): Promise<void> {
  const entries = await vscode.workspace.fs.readDirectory(currentUri);

  for (const [name, fileType] of entries) {
    const childRelativePath = relativePath.length > 0 ? `${relativePath}/${name}` : name;
    const childUri = vscode.Uri.joinPath(currentUri, name);

    if ((fileType & vscode.FileType.Directory) !== 0) {
      if (options.excludedDirectories.has(name)) {
        stats.skippedDirectories += 1;
        continue;
      }

      container.vfs.mkdirSync(toVirtualPath(childRelativePath), {
        recursive: true
      });
      await copyDirectoryRecursive(
        container,
        childUri,
        childRelativePath,
        options,
        stats
      );
      continue;
    }

    if ((fileType & vscode.FileType.File) === 0) {
      continue;
    }

    if (stats.copiedFiles >= options.maxWorkspaceFiles) {
      stats.skippedByFileLimit += 1;
      continue;
    }

    const bytes = await vscode.workspace.fs.readFile(childUri);
    if (bytes.byteLength > options.maxFileSizeBytes) {
      stats.skippedLargeFiles += 1;
      continue;
    }

    container.vfs.writeFileSync(toVirtualPath(childRelativePath), bytes);
    stats.copiedFiles += 1;
    stats.copiedBytes += bytes.byteLength;
  }
}

async function installWorkspaceDependencies(
  container: AlmostNodeContainerLike,
  output: vscode.OutputChannel
): Promise<void> {
  const packageJsonPath = toVirtualPath('package.json');
  if (!container.vfs.existsSync(packageJsonPath)) {
    output.appendLine('No package.json at workspace root, skipping dependency install.');
    return;
  }

  const packageJsonRaw = container.vfs.readFileSync(packageJsonPath, 'utf8');
  let packageJson: Record<string, unknown>;
  try {
    packageJson = JSON.parse(String(packageJsonRaw)) as Record<string, unknown>;
  } catch {
    output.appendLine('package.json is invalid JSON, skipping dependency install.');
    return;
  }

  if (!hasAnyDependencies(packageJson)) {
    output.appendLine('No dependencies found in package.json, skipping dependency install.');
    return;
  }

  const installFromPackageJson = container.npm
    .installFromPackageJson as unknown as undefined | (() => Promise<unknown>);
  if (!installFromPackageJson) {
    throw new Error('almostnode npm.installFromPackageJson() is not available.');
  }

  output.appendLine('Installing dependencies from package.json...');
  await installFromPackageJson.call(container.npm);
  output.appendLine('Dependency installation completed.');
}

function hasAnyDependencies(packageJson: Record<string, unknown>): boolean {
  const dependencyKeys = [
    'dependencies',
    'devDependencies',
    'optionalDependencies',
    'peerDependencies'
  ];

  for (const key of dependencyKeys) {
    const value = packageJson[key];
    if (value && typeof value === 'object' && Object.keys(value as object).length > 0) {
      return true;
    }
  }
  return false;
}

async function runEntryFile(
  container: AlmostNodeContainerLike,
  entryPath: string
): Promise<void> {
  const runtime = container.runtime;
  const runFileAsync = runtime.runFileAsync as
    | undefined
    | ((path: string) => Promise<unknown>);
  if (runFileAsync) {
    await runFileAsync.call(runtime, entryPath);
    return;
  }

  const runFile = runtime.runFile as undefined | ((path: string) => unknown);
  if (runFile) {
    await Promise.resolve(runFile.call(runtime, entryPath));
    return;
  }

  throw new Error('almostnode runtime.runFile() is not available.');
}

function getRelativePath(
  workspaceUri: vscode.Uri,
  fileUri: vscode.Uri
): string | undefined {
  const rootPath = trimTrailingSlash(workspaceUri.path);
  if (!fileUri.path.startsWith(`${rootPath}/`)) {
    return undefined;
  }

  return fileUri.path.slice(rootPath.length + 1);
}

function trimTrailingSlash(value: string): string {
  if (value.endsWith('/')) {
    return value.slice(0, -1);
  }
  return value;
}

function toVirtualPath(relativePath: string): string {
  const normalized = relativePath
    .replace(/\\/g, '/')
    .split('/')
    .filter((segment) => segment.length > 0)
    .join('/');

  if (!normalized) {
    return WORKSPACE_ROOT;
  }
  return `${WORKSPACE_ROOT}/${normalized}`;
}

function formatBytes(byteCount: number): string {
  if (byteCount < 1024) {
    return `${byteCount} B`;
  }
  if (byteCount < 1024 * 1024) {
    return `${(byteCount / 1024).toFixed(1)} KB`;
  }
  return `${(byteCount / (1024 * 1024)).toFixed(1)} MB`;
}

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

function formatValue(value: unknown): string {
  if (typeof value === 'string') {
    return value;
  }
  if (
    typeof value === 'number' ||
    typeof value === 'boolean' ||
    value === null ||
    value === undefined
  ) {
    return String(value);
  }

  try {
    return JSON.stringify(value);
  } catch {
    return '[unserializable]';
  }
}
