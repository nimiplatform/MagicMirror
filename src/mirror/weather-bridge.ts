export interface WeatherInitPayload {
  instanceId: string;
  type?: 'current' | 'forecast' | 'daily' | 'hourly';
  lat?: number;
  lon?: number;
  locationName?: string;
  lang?: string;
  maxNumberOfDays?: number;
  updateInterval?: number;
}

export interface WeatherBridgeDataItem {
  date: number;
  windSpeed: number;
  windFromDirection: number;
  sunrise: number | null;
  sunset: number | null;
  temperature: number;
  minTemperature?: number;
  maxTemperature?: number;
  weatherType: string;
  humidity?: number | null;
  feelsLikeTemp?: number | null;
  rain?: number | null;
  snow?: number | null;
  precipitationAmount?: number | null;
  precipitationProbability?: number | null;
  uvIndex?: number | null;
}

type WeatherEmitter = (notification: string, payload: unknown) => void;

const OPEN_METEO_BASE = 'https://api.open-meteo.com/v1/forecast';
const GEOCODE_BASE = 'https://api.bigdatacloud.net/data/reverse-geocode-client';

const WMO_WEATHER_TYPES: Record<number, { day: string; night: string }> = {
  0: { day: 'day-sunny', night: 'night-clear' },
  1: { day: 'day-cloudy', night: 'night-alt-cloudy' },
  2: { day: 'day-cloudy', night: 'night-alt-cloudy' },
  3: { day: 'day-sunny-overcast', night: 'night-alt-partly-cloudy' },
  45: { day: 'day-fog', night: 'night-fog' },
  48: { day: 'day-fog', night: 'night-fog' },
  51: { day: 'day-sprinkle', night: 'night-sprinkle' },
  53: { day: 'day-showers', night: 'night-showers' },
  55: { day: 'day-thunderstorm', night: 'night-thunderstorm' },
  56: { day: 'day-rain-mix', night: 'night-rain-mix' },
  57: { day: 'snowflake-cold', night: 'snowflake-cold' },
  61: { day: 'day-sprinkle', night: 'night-sprinkle' },
  63: { day: 'day-showers', night: 'night-showers' },
  65: { day: 'day-thunderstorm', night: 'night-thunderstorm' },
  66: { day: 'day-rain-mix', night: 'night-rain-mix' },
  67: { day: 'day-snow-thunderstorm', night: 'night-snow-thunderstorm' },
  71: { day: 'day-snow-wind', night: 'night-snow-wind' },
  73: { day: 'day-snow-wind', night: 'night-snow-wind' },
  75: { day: 'day-snow-thunderstorm', night: 'night-snow-thunderstorm' },
  77: { day: 'day-sleet', night: 'night-sleet' },
  80: { day: 'day-sprinkle', night: 'night-sprinkle' },
  81: { day: 'day-showers', night: 'night-showers' },
  82: { day: 'day-thunderstorm', night: 'night-thunderstorm' },
  85: { day: 'day-rain-mix', night: 'night-rain-mix' },
  86: { day: 'day-rain-mix', night: 'night-rain-mix' },
  95: { day: 'day-thunderstorm', night: 'night-thunderstorm' },
  96: { day: 'day-sleet', night: 'night-sleet' },
  99: { day: 'day-sleet-storm', night: 'night-sleet-storm' },
};

export function mapOpenMeteoWeatherType(code: number, isDay: boolean): string {
  const entry = WMO_WEATHER_TYPES[code];
  if (!entry) return 'na';
  return isDay ? entry.day : entry.night;
}

interface ParsedWeatherBundle {
  locationName: string;
  current: WeatherBridgeDataItem;
  forecast: WeatherBridgeDataItem[];
  isFallback: boolean;
}

function buildAmbientFallbackWeather(locationName: string, now = new Date()): ParsedWeatherBundle {
  const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const sunrise = new Date(startOfDay.getTime() + 6.5 * 3600_000).getTime();
  const sunset = new Date(startOfDay.getTime() + 18.75 * 3600_000).getTime();
  const hour = now.getHours();
  const isDay = hour >= 6 && hour < 19;

  const current: WeatherBridgeDataItem = {
    date: now.getTime(),
    windSpeed: 3.1,
    windFromDirection: 215,
    sunrise,
    sunset,
    temperature: isDay ? 21 : 16,
    minTemperature: 14,
    maxTemperature: 23,
    weatherType: isDay ? 'day-cloudy' : 'night-alt-cloudy',
    humidity: 54,
    feelsLikeTemp: isDay ? 21 : 15,
    precipitationAmount: 0,
    precipitationProbability: 10,
    uvIndex: isDay ? 4 : 0,
  };

  const dayPatterns = [
    { min: 14, max: 23, code: 1 },
    { min: 15, max: 24, code: 0 },
    { min: 13, max: 20, code: 2 },
    { min: 12, max: 19, code: 61 },
    { min: 14, max: 22, code: 1 },
    { min: 15, max: 25, code: 0 },
  ];

  const forecast: WeatherBridgeDataItem[] = dayPatterns.map((pattern, offset) => {
    const dayDate = new Date(startOfDay.getTime() + offset * 86_400_000);
    return {
      date: dayDate.getTime(),
      windSpeed: 3.4,
      windFromDirection: 210,
      sunrise: dayDate.getTime() + 6.5 * 3600_000,
      sunset: dayDate.getTime() + 18.75 * 3600_000,
      temperature: (pattern.min + pattern.max) / 2,
      minTemperature: pattern.min,
      maxTemperature: pattern.max,
      weatherType: mapOpenMeteoWeatherType(pattern.code, true),
      precipitationAmount: pattern.code >= 60 ? 2.4 : 0,
      precipitationProbability: pattern.code >= 60 ? 55 : 10,
      uvIndex: 5,
    };
  });

  return {
    locationName: locationName ? `${locationName} · Local Preview` : 'Local Preview',
    current,
    forecast,
    isFallback: true,
  };
}

async function fetchJsonWithTimeout(url: string, signal: AbortSignal, timeoutMs = 8000): Promise<unknown> {
  const controller = new AbortController();
  const onParentAbort = () => controller.abort();
  signal.addEventListener('abort', onParentAbort, { once: true });
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    return await res.json();
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', onParentAbort);
  }
}

async function fetchOpenMeteoBundle(
  lat: number,
  lon: number,
  fallbackLocation: string,
  lang: string,
  signal: AbortSignal,
): Promise<ParsedWeatherBundle> {
  const forecastUrl = [
    `${OPEN_METEO_BASE}?latitude=${encodeURIComponent(lat)}`,
    `longitude=${encodeURIComponent(lon)}`,
    'timeformat=unixtime',
    'timezone=auto',
    'current_weather=true',
    'temperature_unit=celsius',
    'windspeed_unit=ms',
    'precipitation_unit=mm',
    'forecast_days=6',
    'hourly=temperature_2m,relativehumidity_2m,apparent_temperature,precipitation,precipitation_probability,weathercode,uv_index',
    'daily=temperature_2m_max,temperature_2m_min,precipitation_sum,precipitation_hours,weathercode,sunrise,sunset,windspeed_10m_max,winddirection_10m_dominant,uv_index_max',
  ].join('&');

  const geocodeUrl = `${GEOCODE_BASE}?latitude=${encodeURIComponent(lat)}&longitude=${encodeURIComponent(lon)}&localityLanguage=${encodeURIComponent(lang === 'zh-cn' ? 'zh' : 'en')}`;

  const [weatherRes, geoRes] = await Promise.allSettled([
    fetchJsonWithTimeout(forecastUrl, signal, 8000),
    fetchJsonWithTimeout(geocodeUrl, signal, 5000),
  ]);

  if (weatherRes.status !== 'fulfilled') {
    return buildAmbientFallbackWeather(fallbackLocation);
  }

  let resolvedLocation = fallbackLocation;
  if (geoRes.status === 'fulfilled' && geoRes.value && typeof geoRes.value === 'object') {
    const geo = geoRes.value as Record<string, unknown>;
    if (typeof geo.city === 'string' && geo.city.trim()) {
      const region = typeof geo.principalSubdivisionCode === 'string' && geo.principalSubdivisionCode.trim()
        ? `, ${geo.principalSubdivisionCode.trim()}`
        : '';
      resolvedLocation = `${geo.city.trim()}${region}`;
    } else if (typeof geo.locality === 'string' && geo.locality.trim()) {
      resolvedLocation = geo.locality.trim();
    }
  }

  const raw = weatherRes.value as Record<string, unknown>;
  const currentWeather = raw.current_weather as Record<string, unknown> | undefined;
  const daily = raw.daily as Record<string, number[]> | undefined;
  const hourly = raw.hourly as Record<string, number[]> | undefined;

  if (!currentWeather || !daily?.time?.length) {
    return buildAmbientFallbackWeather(resolvedLocation);
  }

  const currentMs = Number(currentWeather.time) * 1000;
  const todaySunrise = daily.sunrise?.[0] ? daily.sunrise[0] * 1000 : null;
  const todaySunset = daily.sunset?.[0] ? daily.sunset[0] * 1000 : null;
  const isDay = todaySunrise && todaySunset
    ? currentMs >= todaySunrise && currentMs < todaySunset
    : Number(currentWeather.is_day ?? 1) === 1;

  let humidity: number | null = null;
  let feelsLikeTemp: number | null = null;
  let precipitationAmount: number | null = null;
  let precipitationProbability: number | null = null;
  let uvIndex: number | null = null;

  if (hourly?.time?.length) {
    let hourIdx = 0;
    for (let i = 0; i < hourly.time.length; i++) {
      if (hourly.time[i] * 1000 <= currentMs) {
        hourIdx = i;
      }
    }
    humidity = hourly.relativehumidity_2m?.[hourIdx] ?? null;
    feelsLikeTemp = hourly.apparent_temperature?.[hourIdx] ?? null;
    precipitationAmount = hourly.precipitation?.[hourIdx] ?? null;
    precipitationProbability = hourly.precipitation_probability?.[hourIdx] ?? null;
    uvIndex = hourly.uv_index?.[hourIdx] ?? null;
  }

  const current: WeatherBridgeDataItem = {
    date: currentMs,
    windSpeed: Number(currentWeather.windspeed ?? 0),
    windFromDirection: Number(currentWeather.winddirection ?? 0),
    sunrise: todaySunrise,
    sunset: todaySunset,
    temperature: Number(currentWeather.temperature ?? 20),
    minTemperature: daily.temperature_2m_min?.[0],
    maxTemperature: daily.temperature_2m_max?.[0],
    weatherType: mapOpenMeteoWeatherType(Number(currentWeather.weathercode ?? 0), isDay),
    humidity,
    feelsLikeTemp,
    precipitationAmount,
    precipitationProbability,
    uvIndex,
  };

  const forecast: WeatherBridgeDataItem[] = daily.time.map((ts, index) => {
    const minT = Number(daily.temperature_2m_min?.[index] ?? current.temperature);
    const maxT = Number(daily.temperature_2m_max?.[index] ?? current.temperature);
    return {
      date: ts * 1000,
      windSpeed: Number(daily.windspeed_10m_max?.[index] ?? 0),
      windFromDirection: Number(daily.winddirection_10m_dominant?.[index] ?? 0),
      sunrise: daily.sunrise?.[index] ? daily.sunrise[index] * 1000 : null,
      sunset: daily.sunset?.[index] ? daily.sunset[index] * 1000 : null,
      temperature: (minT + maxT) / 2,
      minTemperature: minT,
      maxTemperature: maxT,
      weatherType: mapOpenMeteoWeatherType(Number(daily.weathercode?.[index] ?? 0), true),
      precipitationAmount: daily.precipitation_sum?.[index] ?? null,
      precipitationProbability: daily.precipitation_hours?.[index] != null
        ? Math.round((daily.precipitation_hours[index] * 100) / 24)
        : null,
      uvIndex: daily.uv_index_max?.[index] ?? null,
    };
  });

  return {
    locationName: resolvedLocation,
    current,
    forecast,
    isFallback: false,
  };
}

export class BrowserWeatherBridge {
  private readonly controllers = new Map<string, AbortController>();
  private readonly timers = new Map<string, ReturnType<typeof setInterval>>();
  private readonly inflightBundles = new Map<string, Promise<ParsedWeatherBundle>>();
  private lastBundle: ParsedWeatherBundle | null = null;

  handleSocketNotification(notification: string, payload: unknown, emit: WeatherEmitter): void {
    if (notification === 'STOP_WEATHER') {
      const instanceId = (payload as { instanceId?: string } | null)?.instanceId;
      if (instanceId) {
        this.stopInstance(instanceId);
      }
      return;
    }

    if (notification !== 'INIT_WEATHER' || !payload || typeof payload !== 'object') {
      return;
    }

    const config = payload as WeatherInitPayload;
    const instanceId = config.instanceId;
    if (!instanceId) return;

    this.stopInstance(instanceId);
    const controller = new AbortController();
    this.controllers.set(instanceId, controller);

    const lat = typeof config.lat === 'number' ? config.lat : 40.7128;
    const lon = typeof config.lon === 'number' ? config.lon : -74.006;
    const locationName = config.locationName || 'Local';
    const lang = config.lang || 'en';
    const type = config.type === 'daily' ? 'forecast' : (config.type || 'current');

    const deliver = async () => {
      const key = `${lat.toFixed(3)},${lon.toFixed(3)},${lang}`;
      let bundlePromise = this.inflightBundles.get(key);
      if (!bundlePromise) {
        bundlePromise = fetchOpenMeteoBundle(lat, lon, locationName, lang, controller.signal)
          .finally(() => {
            this.inflightBundles.delete(key);
          });
        this.inflightBundles.set(key, bundlePromise);
      }

      try {
        const bundle = await bundlePromise;
        if (controller.signal.aborted) return;
        this.lastBundle = bundle;

        emit('WEATHER_INITIALIZED', {
          instanceId,
          locationName: bundle.locationName,
        });

        emit('WEATHER_DATA', {
          instanceId,
          type,
          data: type === 'forecast' ? bundle.forecast : bundle.current,
        });
      } catch {
        if (controller.signal.aborted) return;
        const fallback = buildAmbientFallbackWeather(locationName);
        this.lastBundle = fallback;
        emit('WEATHER_INITIALIZED', {
          instanceId,
          locationName: fallback.locationName,
        });
        emit('WEATHER_DATA', {
          instanceId,
          type,
          data: type === 'forecast' ? fallback.forecast : fallback.current,
        });
      }
    };

    void deliver();

    const intervalMs = Math.max(60_000, Number(config.updateInterval ?? 10 * 60 * 1000));
    const timer = setInterval(() => {
      if (!controller.signal.aborted) {
        void deliver();
      }
    }, intervalMs);
    this.timers.set(instanceId, timer);
  }

  getLatestSummary(): { locationName: string; temperatureC: number; weatherType: string; isFallback: boolean } | null {
    if (!this.lastBundle) return null;
    return {
      locationName: this.lastBundle.locationName,
      temperatureC: Math.round(this.lastBundle.current.temperature),
      weatherType: this.lastBundle.current.weatherType,
      isFallback: this.lastBundle.isFallback,
    };
  }

  private stopInstance(instanceId: string): void {
    const controller = this.controllers.get(instanceId);
    if (controller) {
      controller.abort();
      this.controllers.delete(instanceId);
    }
    const timer = this.timers.get(instanceId);
    if (timer) {
      clearInterval(timer);
      this.timers.delete(instanceId);
    }
  }

  dispose(): void {
    for (const id of [...this.controllers.keys()]) {
      this.stopInstance(id);
    }
    this.inflightBundles.clear();
  }
}
