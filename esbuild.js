const esbuild = require('esbuild');

const watchMode = process.argv.includes('--watch');

const sharedConfig = {
  entryPoints: ['src/web/extension.ts'],
  bundle: true,
  format: 'cjs',
  platform: 'browser',
  target: 'es2022',
  outfile: 'dist/web/extension.js',
  external: ['vscode'],
  sourcemap: true,
  logLevel: 'info',
  mainFields: ['browser', 'module', 'main'],
  define: {
    global: 'globalThis'
  }
};

async function main() {
  if (watchMode) {
    const ctx = await esbuild.context(sharedConfig);
    await ctx.watch();
    console.log('Watching for changes...');
    return;
  }

  await esbuild.build(sharedConfig);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
