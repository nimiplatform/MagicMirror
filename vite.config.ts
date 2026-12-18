import { cpSync, existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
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

function magicMirrorAssetsPlugin(rootDir: string): Plugin {
  let outDir = path.resolve(rootDir, 'dist/renderer');

  return {
    name: 'magicmirror-runtime-assets',
    configResolved(config) {
      outDir = path.isAbsolute(config.build.outDir)
        ? config.build.outDir
        : path.resolve(config.root, config.build.outDir);
    },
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
    closeBundle() {
      const mmOutDir = path.join(outDir, 'mm');
      mkdirSync(mmOutDir, { recursive: true });
      for (const relFile of MM_ASSET_FILES) {
        const src = path.resolve(rootDir, relFile);
        const dest = path.resolve(mmOutDir, relFile);
        if (existsSync(src)) {
          mkdirSync(path.dirname(dest), { recursive: true });
          cpSync(src, dest);
        }
      }
      for (const relDir of MM_ASSET_DIRS) {
        const src = path.resolve(rootDir, relDir);
        const dest = path.resolve(mmOutDir, relDir);
        if (existsSync(src)) {
          mkdirSync(path.dirname(dest), { recursive: true });
          cpSync(src, dest, { recursive: true });
        }
      }
    },
  };
}

export default defineConfig(({ mode }) => {
  const isWebRelease = mode === 'web-release';
  const isWebCarrier = mode === 'web' || isWebRelease || process.env.NIMI_APP_CARRIER === 'web';
  const outDir = path.resolve(repoRoot, isWebCarrier ? 'dist-web' : 'dist/renderer');

  return {
    ...(isWebRelease ? {} : { base: './' }),
    root: path.resolve(repoRoot, 'src/renderer'),
    cacheDir: path.resolve(repoRoot, 'node_modules/.vite'),
    plugins: [
      nimiAppVitePlugin({
        root: repoRoot,
        ...(isWebCarrier ? { env: { NIMI_APP_CARRIER: 'web' } } : {}),
      }),
      magicMirrorAssetsPlugin(repoRoot),
    ],
    build: {
      outDir,
      emptyOutDir: true,
      sourcemap: false,
    },
    server: {
      host: '127.0.0.1',
      port: 4428,
      strictPort: true,
    },
  };
});
