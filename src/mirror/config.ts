export interface MirrorLocalEvent {
  id: string;
  title: string;
  dateIso: string; // YYYY-MM-DD
  time?: string; // HH:mm optional
  fullDay: boolean;
  location?: string;
  symbol?: string;
}

export interface MirrorModuleToggles {
  clock: boolean;
  calendar: boolean;
  weatherCurrent: boolean;
  weatherForecast: boolean;
  compliments: boolean;
  companion: boolean;
}

export interface MirrorSettings {
  language: 'en' | 'zh-cn';
  timeFormat: 24 | 12;
  units: 'metric' | 'imperial';
  clockDisplayType: 'digital' | 'analog' | 'both';
  clockShowSeconds: boolean;
  clockShowSunTimes: boolean;
  locationName: string;
  lat: number;
  lon: number;
  modules: MirrorModuleToggles;
  customEvents: MirrorLocalEvent[];
  customIcsUrl: string;
}

export interface CityPreset {
  id: string;
  name: string;
  lat: number;
  lon: number;
}

export const CITY_PRESETS: readonly CityPreset[] = [
  { id: 'new-york', name: 'New York', lat: 40.7128, lon: -74.006 },
  { id: 'san-francisco', name: 'San Francisco', lat: 37.7749, lon: -122.4194 },
  { id: 'london', name: 'London', lat: 51.5072, lon: -0.1276 },
  { id: 'tokyo', name: 'Tokyo', lat: 35.6762, lon: 139.6503 },
  { id: 'shanghai', name: 'Shanghai', lat: 31.2304, lon: 121.4737 },
  { id: 'beijing', name: 'Beijing', lat: 39.9042, lon: 116.4074 },
  { id: 'berlin', name: 'Berlin', lat: 52.52, lon: 13.405 },
  { id: 'sydney', name: 'Sydney', lat: -33.8688, lon: 151.2093 },
];

export const MIRROR_SETTINGS_STORAGE_KEY = 'magicmirror.nimi.settings.v1';

export function createDefaultMirrorSettings(): MirrorSettings {
  return {
    language: 'en',
    timeFormat: 24,
    units: 'metric',
    clockDisplayType: 'digital',
    clockShowSeconds: true,
    clockShowSunTimes: true,
    locationName: 'New York',
    lat: 40.7128,
    lon: -74.006,
    modules: {
      clock: true,
      calendar: true,
      weatherCurrent: true,
      weatherForecast: true,
      compliments: true,
      companion: true,
    },
    customEvents: [],
    customIcsUrl: '',
  };
}

function sanitizeNumber(value: unknown, fallback: number, min: number, max: number): number {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num) || num < min || num > max) {
    return fallback;
  }
  return num;
}

function sanitizeEvents(raw: unknown): MirrorLocalEvent[] {
  if (!Array.isArray(raw)) return [];
  const out: MirrorLocalEvent[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const id = typeof rec.id === 'string' && rec.id.trim() ? rec.id.trim() : `evt-${out.length + 1}`;
    const title = typeof rec.title === 'string' ? rec.title.trim() : '';
    const dateIso = typeof rec.dateIso === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(rec.dateIso) ? rec.dateIso : '';
    if (!title || !dateIso) continue;
    const time = typeof rec.time === 'string' && /^\d{2}:\d{2}$/.test(rec.time) ? rec.time : undefined;
    const fullDay = typeof rec.fullDay === 'boolean' ? rec.fullDay : !time;
    const location = typeof rec.location === 'string' && rec.location.trim() ? rec.location.trim() : undefined;
    const symbol = typeof rec.symbol === 'string' && rec.symbol.trim() ? rec.symbol.trim() : 'calendar-check';
    out.push({ id, title, dateIso, time, fullDay, location, symbol });
  }
  return out.slice(0, 40);
}

export function loadMirrorSettings(storage: Pick<Storage, 'getItem'> | null = typeof window !== 'undefined' ? window.localStorage : null): MirrorSettings {
  const defaults = createDefaultMirrorSettings();
  if (!storage) return defaults;
  try {
    const raw = storage.getItem(MIRROR_SETTINGS_STORAGE_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') return defaults;
    const mods = (parsed.modules && typeof parsed.modules === 'object' ? parsed.modules : {}) as Record<string, unknown>;
    return {
      language: parsed.language === 'zh-cn' ? 'zh-cn' : 'en',
      timeFormat: parsed.timeFormat === 12 ? 12 : 24,
      units: parsed.units === 'imperial' ? 'imperial' : 'metric',
      clockDisplayType: parsed.clockDisplayType === 'analog' || parsed.clockDisplayType === 'both' ? parsed.clockDisplayType : 'digital',
      clockShowSeconds: typeof parsed.clockShowSeconds === 'boolean' ? parsed.clockShowSeconds : defaults.clockShowSeconds,
      clockShowSunTimes: typeof parsed.clockShowSunTimes === 'boolean' ? parsed.clockShowSunTimes : defaults.clockShowSunTimes,
      locationName: typeof parsed.locationName === 'string' && parsed.locationName.trim() ? parsed.locationName.trim().slice(0, 64) : defaults.locationName,
      lat: sanitizeNumber(parsed.lat, defaults.lat, -90, 90),
      lon: sanitizeNumber(parsed.lon, defaults.lon, -180, 180),
      modules: {
        clock: typeof mods.clock === 'boolean' ? mods.clock : true,
        calendar: typeof mods.calendar === 'boolean' ? mods.calendar : true,
        weatherCurrent: typeof mods.weatherCurrent === 'boolean' ? mods.weatherCurrent : true,
        weatherForecast: typeof mods.weatherForecast === 'boolean' ? mods.weatherForecast : true,
        compliments: typeof mods.compliments === 'boolean' ? mods.compliments : true,
        companion: typeof mods.companion === 'boolean' ? mods.companion : true,
      },
      customEvents: sanitizeEvents(parsed.customEvents),
      customIcsUrl: typeof parsed.customIcsUrl === 'string' ? parsed.customIcsUrl.trim().slice(0, 512) : '',
    };
  } catch {
    return defaults;
  }
}

export function saveMirrorSettings(
  settings: MirrorSettings,
  storage: Pick<Storage, 'setItem'> | null = typeof window !== 'undefined' ? window.localStorage : null,
): void {
  if (!storage) return;
  try {
    storage.setItem(MIRROR_SETTINGS_STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Ignore quota/private-mode storage failures quietly.
  }
}

export interface MagicMirrorModuleEntry {
  module: string;
  position?: string;
  header?: string;
  classes?: string;
  config?: Record<string, unknown>;
}

export interface MagicMirrorConfig {
  basePath: string;
  language: string;
  locale: string;
  logLevel: string[];
  timeFormat: number;
  units: string;
  defaultModulesDir: string;
  foreignModulesDir: string;
  customCss: string;
  reloadAfterServerRestart: boolean;
  modules: MagicMirrorModuleEntry[];
}

export function resolveMmBasePrefix(): string {
  const hosted = (import.meta as { env?: { NIMI_MM_BASE?: string } }).env?.NIMI_MM_BASE;
  if (hosted) return hosted;
  const base = typeof import.meta !== 'undefined'
    && typeof (import.meta as { env?: { BASE_URL?: unknown } }).env?.BASE_URL === 'string'
    ? ((import.meta as { env?: { BASE_URL?: string } }).env?.BASE_URL ?? './')
    : './';
  if (base === '/') return '/mm';
  if (base === './' || base === '.') return 'mm';
  const trimmed = base.endsWith('/') ? base.slice(0, -1) : base;
  return `${trimmed}/mm`;
}

export function buildMagicMirrorConfig(settings: MirrorSettings): MagicMirrorConfig {
  const isZh = settings.language === 'zh-cn';
  const mmPrefix = resolveMmBasePrefix();
  const modules: MagicMirrorModuleEntry[] = [
    { module: 'alert' },
  ];

  if (settings.modules.clock) {
    modules.push({
      module: 'clock',
      position: 'top_left',
      config: {
        displayType: settings.clockDisplayType,
        timeFormat: settings.timeFormat,
        displaySeconds: settings.clockShowSeconds,
        showSunTimes: settings.clockShowSunTimes,
        showDate: true,
        lat: settings.lat,
        lon: settings.lon,
      },
    });
  }

  if (settings.modules.calendar) {
    const calendars: Array<Record<string, unknown>> = [
      {
        symbol: 'calendar-check',
        url: 'nimi://local-calendar',
      },
    ];
    if (settings.customIcsUrl && /^https?:\/\//i.test(settings.customIcsUrl)) {
      calendars.push({
        symbol: 'calendar-days',
        url: settings.customIcsUrl,
      });
    }
    modules.push({
      module: 'calendar',
      header: isZh ? '近期日程' : 'Upcoming',
      position: 'top_left',
      config: {
        maximumEntries: 6,
        fade: true,
        fadePoint: 0.35,
        timeFormat: 'relative',
        calendars,
      },
    });
  }

  if (settings.modules.weatherCurrent) {
    modules.push({
      module: 'weather',
      position: 'top_right',
      config: {
        weatherProvider: 'openmeteo',
        type: 'current',
        lat: settings.lat,
        lon: settings.lon,
        locationName: settings.locationName,
        units: settings.units,
        tempUnits: settings.units,
        windUnits: settings.units,
        timeFormat: settings.timeFormat,
        lang: settings.language,
        showFeelsLike: true,
        showSun: true,
        roundTemp: true,
      },
    });
  }

  if (settings.modules.weatherForecast) {
    modules.push({
      module: 'weather',
      header: isZh ? '天气预报' : 'Weather Forecast',
      position: 'top_right',
      config: {
        weatherProvider: 'openmeteo',
        type: 'forecast',
        lat: settings.lat,
        lon: settings.lon,
        locationName: settings.locationName,
        units: settings.units,
        tempUnits: settings.units,
        windUnits: settings.units,
        timeFormat: settings.timeFormat,
        lang: settings.language,
        maxNumberOfDays: 5,
        roundTemp: true,
        fade: true,
      },
    });
  }

  if (settings.modules.compliments) {
    modules.push({
      module: 'compliments',
      position: 'lower_third',
      config: {
        updateInterval: 45000,
        fadeSpeed: 3000,
        compliments: isZh
          ? {
              anytime: ['保持平静，专注当下。'],
              morning: ['早安，愿今天清澈从容。', '新的一天开始了，慢慢来。', '清晨光线正好，祝你顺心。'],
              afternoon: ['午后安好，记得稍作舒展。', '专注节奏，一切井然有序。', '愿你下午思绪明朗。'],
              evening: ['夜色温柔，辛苦了一天。', '放慢脚步，享受安静的夜晚。', '晚安前的片刻宁静属于你。'],
              day_sunny: ['今天阳光明媚，适合出门走走。'],
              day_showers: ['窗外有微雨，记得带伞。'],
            }
          : {
              anytime: ['Calm glass, clear focus.'],
              morning: ['Good morning. Set a steady pace for the day.', 'Fresh light, fresh start.', 'Take a breath — today is yours.'],
              afternoon: ['Steady momentum through the afternoon.', 'A quiet pause sharpens the rest of the day.', 'Looking calm and focused today.'],
              evening: ['Unwind gently — the evening is yours.', 'Quiet light for a restful night ahead.', 'Good evening. Leave the rush at the door.'],
              day_sunny: ['Clear skies outside — catch some sunlight today.'],
              day_showers: ['Rain on the way — keep an umbrella handy.'],
            },
      },
    });
  }

  if (settings.modules.companion) {
    modules.push({
      module: 'MMM-Nimi-Companion',
      position: 'bottom_bar',
      config: {
        language: settings.language,
      },
    });
  }

  return {
    basePath: mmPrefix.startsWith('/') ? '/' : './',
    language: settings.language,
    locale: isZh ? 'zh-CN' : 'en-US',
    logLevel: ['WARN', 'ERROR'],
    timeFormat: settings.timeFormat,
    units: settings.units,
    defaultModulesDir: `${mmPrefix}/defaultmodules`,
    foreignModulesDir: `${mmPrefix}/modules`,
    customCss: '',
    reloadAfterServerRestart: false,
    modules,
  };
}

export function exportMagicMirrorConfigJs(settings: MirrorSettings): string {
  const mmConfig = buildMagicMirrorConfig(settings);
  const cleanConfig = {
    address: 'localhost',
    port: 8080,
    basePath: '/',
    language: mmConfig.language,
    locale: mmConfig.locale,
    timeFormat: mmConfig.timeFormat,
    units: mmConfig.units,
    modules: mmConfig.modules.map((entry) => ({
      module: entry.module,
      ...(entry.position ? { position: entry.position } : {}),
      ...(entry.header ? { header: entry.header } : {}),
      ...(entry.config ? { config: entry.config } : {}),
    })),
  };

  return [
    '/* MagicMirror² Config exported from MagicMirror² for Nimi */',
    `const config = ${JSON.stringify(cleanConfig, null, 2)};`,
    '',
    'if (typeof module !== "undefined") { module.exports = config; }',
    '',
  ].join('\n');
}
