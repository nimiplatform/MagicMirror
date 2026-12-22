import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { nimiAppVitePlugin } from '@nimiplatform/app-tools/vite';
import { defineConfig, type Plugin } from 'vite';

const repoRoot = path.dirname(fileURLToPath(import.meta.url));

const MM_ASSET_FILES: readonly string[] = [
  'defaultmodules/defaultmodules.js',
  'defaultmodules/utils.js',
  'defaultmodules/clock/clock.js',
  'defaultmodules/clock/clock_styles.css',
  'defaultmodules/calendar/calendar.js',
  'defaultmodules/calendar/calendarutils.js',
  'defaultmodules/calendar/calendar.css',
  'defaultmodules/compliments/compliments.js',
  'defaultmodules/weather/weather.js',
  'defaultmodules/weather/weatherobject.js',
  'defaultmodules/weather/weatherutils.js',
  'defaultmodules/weather/weather.css',
  'defaultmodules/weather/current.njk',
  'defaultmodules/weather/forecast.njk',
  'defaultmodules/weather/hourly.njk',
  'defaultmodules/alert/alert.js',
  'defaultmodules/alert/notificationFx.mjs',
  'defaultmodules/helloworld/helloworld.js',
  'defaultmodules/helloworld/helloworld.njk',
];

const MM_ASSET_DIRS: readonly string[] = [
  'defaultmodules/clock/faces',
  'defaultmodules/alert/styles',
  'defaultmodules/alert/templates',
  'translations',
];

function mimeTypeForPath(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  switch (ext) {
    case '.js':
    case '.mjs':
      return 'application/javascript; charset=utf-8';
    case '.css':
      return 'text/css; charset=utf-8';
    case '.json':
      return 'application/json; charset=utf-8';
    case '.svg':
      return 'image/svg+xml';
    case '.njk':
    case '.html':
      return 'text/plain; charset=utf-8';
    case '.png':
      return 'image/png';
    default:
      return 'application/octet-stream';
  }
}

function isAllowedMmAssetRelativePath(relPath: string): boolean {
  const normalized = relPath.replace(/\\/g, '/').replace(/\/+/g, '/').replace(/^\/+/, '');
  if (!normalized || normalized.includes('..')) {
    return false;
  }
  if (MM_ASSET_FILES.includes(normalized)) {
    return true;
  }
  return MM_ASSET_DIRS.some((dir) => normalized === dir || normalized.startsWith(`${dir}/`));
}

function collectMmAssetRelPaths(rootDir: string): string[] {
  const relPaths: string[] = [];
  for (const relFile of MM_ASSET_FILES) {
    const src = path.resolve(rootDir, relFile);
    if (existsSync(src) && statSync(src).isFile()) {
      relPaths.push(relFile);
    }
  }
  const walkDir = (absDir: string, relDir: string) => {
    for (const entry of readdirSync(absDir, { withFileTypes: true })) {
      const nextAbs = path.join(absDir, entry.name);
      const nextRel = `${relDir}/${entry.name}`;
      if (entry.isDirectory()) {
        walkDir(nextAbs, nextRel);
      } else if (entry.isFile()) {
        relPaths.push(nextRel);
      }
    }
  };
  for (const relDir of MM_ASSET_DIRS) {
    const src = path.resolve(rootDir, relDir);
    if (existsSync(src) && statSync(src).isDirectory()) {
      walkDir(src, relDir);
    }
  }
  return relPaths.sort();
}

function magicMirrorAssetsPlugin(rootDir: string, assetDir: string): Plugin {
  return {
    name: 'magicmirror-runtime-assets',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const rawUrl = (req.url || '').split('?')[0] || '';
        const prefix = '/mm/';
        if (!rawUrl.startsWith(prefix)) {
          next();
          return;
        }
        const relPath = decodeURIComponent(rawUrl.slice(prefix.length));
        if (!isAllowedMmAssetRelativePath(relPath)) {
          res.statusCode = 404;
          res.end('Not found');
          return;
        }
        const fullPath = path.resolve(rootDir, relPath);
        if (!fullPath.startsWith(rootDir + path.sep) || !existsSync(fullPath) || !statSync(fullPath).isFile()) {
          res.statusCode = 404;
          res.end('Not found');
          return;
        }
        res.setHeader('Content-Type', mimeTypeForPath(fullPath));
        res.setHeader('Cache-Control', 'no-cache');
        res.end(readFileSync(fullPath));
      });
    },
    generateBundle() {
      for (const relPath of collectMmAssetRelPaths(rootDir)) {
        const src = path.resolve(rootDir, relPath);
        this.emitFile({
          type: 'asset',
          fileName: `${assetDir}/${relPath}`,
          source: readFileSync(src),
        });
      }
    },
  };
}

export default defineConfig(({ mode }) => {
  const isWebRelease = mode === 'web-release';
  const assetDir = isWebRelease
    ? `_releases/${process.env.NIMI_WEB_VERSION || JSON.parse(readFileSync(path.join(repoRoot, 'package.json'), 'utf8')).version}/mm`
    : 'mm';
  const isWebCarrier = mode === 'web' || isWebRelease || process.env.NIMI_APP_CARRIER === 'web';
  const outDir = path.resolve(repoRoot, isWebCarrier ? 'dist-web' : 'dist/renderer');

  return {
    ...(isWebRelease ? {} : { base: './' }),
    root: path.resolve(repoRoot, 'src/renderer'),
    define: isWebRelease ? { 'import.meta.env.NIMI_MM_BASE': JSON.stringify('/' + assetDir) } : {},
    cacheDir: path.resolve(repoRoot, 'node_modules/.vite'),
    plugins: [
      nimiAppVitePlugin({
        root: repoRoot,
        ...(isWebRelease ? { release: true } : {}),
        ...(isWebCarrier ? { env: { NIMI_APP_CARRIER: 'web' } } : {}),
      }),
      magicMirrorAssetsPlugin(repoRoot, assetDir),
    ],
    build: {
      outDir,
      emptyOutDir: true,
      minify: 'esbuild',
      sourcemap: false,
    },
    server: {
      host: '127.0.0.1',
      port: 4428,
      strictPort: true,
    },
  };
});
