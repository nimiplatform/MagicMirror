import { describe, expect, it, vi } from 'vitest';
import {
  buildMagicMirrorConfig,
  createDefaultMirrorSettings,
  exportMagicMirrorConfigJs,
  loadMirrorSettings,
  saveMirrorSettings,
} from './config';
import { BrowserCalendarBridge, parseSimpleIcs } from './calendar-bridge';
import { mapOpenMeteoWeatherType } from './weather-bridge';

describe('MagicMirror² local config & browser bridges', () => {
  it('round-trips local MirrorSettings safely and builds starter MagicMirror² config', () => {
    const store = new Map<string, string>();
    const fakeStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
    };

    const settings = createDefaultMirrorSettings();
    settings.language = 'zh-cn';
    settings.timeFormat = 12;
    settings.units = 'imperial';
    settings.locationName = 'Tokyo';
    settings.lat = 35.6762;
    settings.lon = 139.6503;
    settings.customEvents = [
      { id: 'e1', title: 'Design Review', dateIso: '2027-01-15', fullDay: true, symbol: 'calendar-check' },
    ];

    saveMirrorSettings(settings, fakeStorage);
    const loaded = loadMirrorSettings(fakeStorage);
    expect(loaded).toEqual(settings);

    const mmConfig = buildMagicMirrorConfig(loaded);
    const names = mmConfig.modules.map((m) => m.module);
    expect(names).toContain('clock');
    expect(names).toContain('calendar');
    expect(names).toContain('weather');
    expect(names).toContain('compliments');
    expect(names).toContain('MMM-Nimi-Companion');

    const exported = exportMagicMirrorConfigJs(loaded);
    expect(exported).toContain('const config =');
    expect(exported).toContain('"MMM-Nimi-Companion"');
  });

  it('maps Open-Meteo WMO weather codes to MagicMirror WeatherIcons classes for day and night', () => {
    expect(mapOpenMeteoWeatherType(0, true)).toBe('day-sunny');
    expect(mapOpenMeteoWeatherType(0, false)).toBe('night-clear');
    expect(mapOpenMeteoWeatherType(63, true)).toBe('day-showers');
    expect(mapOpenMeteoWeatherType(95, false)).toBe('night-thunderstorm');
    expect(mapOpenMeteoWeatherType(999, true)).toBe('na');
  });

  it('parses RFC-5545 VEVENT entries cleanly in browser calendar bridge', () => {
    const sampleIcs = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'BEGIN:VEVENT',
      'SUMMARY:Mirror Demo Showcase',
      'DTSTART:20270501T093000Z',
      'DTEND:20270501T103000Z',
      'LOCATION:Main Studio',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'SUMMARY:All Day Retreat',
      'DTSTART;VALUE=DATE:20270504',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');

    const events = parseSimpleIcs(sampleIcs, new Date('2027-04-01T00:00:00Z'));
    expect(events).toHaveLength(2);
    expect(events[0].title).toBe('Mirror Demo Showcase');
    expect(events[0].fullDayEvent).toBe(false);
    expect(events[0].location).toBe('Main Studio');
    expect(events[1].title).toBe('All Day Retreat');
    expect(events[1].fullDayEvent).toBe(true);
  });

  it('delivers built-in demo schedule events and refreshes live without personal calendar login', async () => {
    vi.useFakeTimers();
    try {
      const localEvents = [
        { id: 'e-demo', title: 'Morning Standup', dateIso: '2099-01-15', fullDay: true, symbol: 'calendar-check' },
      ];
      const bridge = new BrowserCalendarBridge(
        () => localEvents,
        () => 'en',
      );
      const emissions: Array<{ notification: string; payload: { events: Array<{ title: string }> } }> = [];

      bridge.handleSocketNotification(
        'ADD_CALENDAR',
        { id: 'cal-1', url: 'nimi://local-calendar', fetchInterval: 60_000, maximumEntries: 6 },
        (notification, payload) => {
          emissions.push({ notification, payload: payload as { events: Array<{ title: string }> } });
        },
      );

      await Promise.resolve();
      expect(emissions).toHaveLength(1);
      expect(emissions[0].notification).toBe('CALENDAR_EVENTS');
      expect(emissions[0].payload.events.length).toBeGreaterThan(0);

      // Advance live refresh interval and verify demo schedule re-emits automatically
      vi.advanceTimersByTime(60_000);
      await Promise.resolve();
      expect(emissions).toHaveLength(2);

      bridge.dispose();
      vi.advanceTimersByTime(120_000);
      await Promise.resolve();
      expect(emissions).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });
});
