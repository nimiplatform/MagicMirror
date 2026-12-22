import type { MirrorLocalEvent } from './config';

export interface MagicMirrorCalendarEvent {
  title: string;
  startDate: string;
  endDate: string;
  fullDayEvent: boolean;
  class: string;
  location: string | false;
  geo: false;
  description: string;
}

type CalendarEmitter = (notification: string, payload: unknown) => void;

interface AddCalendarPayload {
  id: string;
  url: string;
  maximumEntries?: number;
  maximumNumberOfDays?: number;
  fetchInterval?: number;
}

function makeFullDayTimestamps(year: number, monthIndex: number, day: number): { startDate: string; endDate: string } {
  const start = new Date(year, monthIndex, day, 0, 0, 0, 0);
  const end = new Date(year, monthIndex, day + 1, 0, 0, 0, 0);
  return {
    startDate: String(start.getTime()),
    endDate: String(end.getTime()),
  };
}

function buildBuiltinObservances(now: Date, language: 'en' | 'zh-cn'): MagicMirrorCalendarEvent[] {
  const isZh = language === 'zh-cn';
  const year = now.getFullYear();
  const candidates: Array<{ month: number; day: number; en: string; zh: string }> = [
    { month: 0, day: 1, en: "New Year's Day", zh: '元旦' },
    { month: 1, day: 14, en: "Valentine's Day", zh: '情人节' },
    { month: 2, day: 20, en: 'Spring Equinox', zh: '春分' },
    { month: 3, day: 22, en: 'Earth Day', zh: '世界地球日' },
    { month: 4, day: 1, en: 'International Workers Day', zh: '劳动节' },
    { month: 5, day: 21, en: 'Summer Solstice', zh: '夏至' },
    { month: 8, day: 22, en: 'Autumn Equinox', zh: '秋分' },
    { month: 9, day: 1, en: 'Golden Week', zh: '国庆节' },
    { month: 9, day: 31, en: 'Halloween', zh: '万圣节' },
    { month: 11, day: 21, en: 'Winter Solstice', zh: '冬至' },
    { month: 11, day: 25, en: 'Christmas Day', zh: '圣诞节' },
    { month: 11, day: 31, en: "New Year's Eve", zh: '跨年夜' },
  ];

  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const events: MagicMirrorCalendarEvent[] = [];

  for (const offsetYear of [year, year + 1]) {
    for (const item of candidates) {
      const { startDate, endDate } = makeFullDayTimestamps(offsetYear, item.month, item.day);
      if (Number(endDate) <= todayStart) continue;
      events.push({
        title: isZh ? item.zh : item.en,
        startDate,
        endDate,
        fullDayEvent: true,
        class: 'PUBLIC',
        location: false,
        geo: false,
        description: '',
      });
    }
  }

  return events.sort((a, b) => Number(a.startDate) - Number(b.startDate)).slice(0, 6);
}

function localEventsToMagicMirror(localEvents: readonly MirrorLocalEvent[], now: Date): MagicMirrorCalendarEvent[] {
  const cutoff = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const out: MagicMirrorCalendarEvent[] = [];

  for (const ev of localEvents) {
    const [y, m, d] = ev.dateIso.split('-').map(Number);
    if (!y || !m || !d) continue;

    let start: Date;
    let end: Date;
    if (!ev.fullDay && ev.time) {
      const [hh, mm] = ev.time.split(':').map(Number);
      start = new Date(y, m - 1, d, hh || 0, mm || 0, 0, 0);
      end = new Date(start.getTime() + 60 * 60 * 1000);
    } else {
      start = new Date(y, m - 1, d, 0, 0, 0, 0);
      end = new Date(y, m - 1, d + 1, 0, 0, 0, 0);
    }

    if (end.getTime() < cutoff) continue;
    out.push({
      title: ev.title,
      startDate: String(start.getTime()),
      endDate: String(end.getTime()),
      fullDayEvent: ev.fullDay,
      class: 'PUBLIC',
      location: ev.location || false,
      geo: false,
      description: '',
    });
  }

  return out;
}

function parseIcsDate(raw: string): { date: Date; fullDay: boolean } | null {
  const clean = raw.trim();
  if (/^\d{8}$/.test(clean)) {
    const y = Number(clean.slice(0, 4));
    const m = Number(clean.slice(4, 6)) - 1;
    const d = Number(clean.slice(6, 8));
    return { date: new Date(y, m, d, 0, 0, 0, 0), fullDay: true };
  }
  const match = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z)?$/.exec(clean);
  if (!match) return null;
  const [, ys, ms, ds, hs, mins, ss, utc] = match;
  const date = utc
    ? new Date(Date.UTC(Number(ys), Number(ms) - 1, Number(ds), Number(hs), Number(mins), Number(ss)))
    : new Date(Number(ys), Number(ms) - 1, Number(ds), Number(hs), Number(mins), Number(ss));
  return { date, fullDay: false };
}

export function parseSimpleIcs(icsText: string, now = new Date()): MagicMirrorCalendarEvent[] {
  const unfolded = icsText.replace(/\r\n[ \t]/g, '').replace(/\n[ \t]/g, '');
  const lines = unfolded.split(/\r?\n/);
  const cutoff = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const events: MagicMirrorCalendarEvent[] = [];

  let inEvent = false;
  let title = '';
  let dtStart = '';
  let dtEnd = '';
  let location = '';

  for (const line of lines) {
    if (line === 'BEGIN:VEVENT') {
      inEvent = true;
      title = '';
      dtStart = '';
      dtEnd = '';
      location = '';
      continue;
    }
    if (line === 'END:VEVENT') {
      if (inEvent && title && dtStart) {
        const parsedStart = parseIcsDate(dtStart);
        if (parsedStart) {
          const parsedEnd = dtEnd ? parseIcsDate(dtEnd) : null;
          const endMs = parsedEnd
            ? parsedEnd.date.getTime()
            : parsedStart.date.getTime() + (parsedStart.fullDay ? 86_400_000 : 3_600_000);
          if (endMs >= cutoff) {
            events.push({
              title: title.replace(/\\,/g, ',').replace(/\\n/g, ' '),
              startDate: String(parsedStart.date.getTime()),
              endDate: String(endMs),
              fullDayEvent: parsedStart.fullDay,
              class: 'PUBLIC',
              location: location ? location.replace(/\\,/g, ',') : false,
              geo: false,
              description: '',
            });
          }
        }
      }
      inEvent = false;
      continue;
    }
    if (!inEvent) continue;
    const colon = line.indexOf(':');
    if (colon === -1) continue;
    const key = line.slice(0, colon).split(';')[0].toUpperCase();
    const val = line.slice(colon + 1).trim();
    if (key === 'SUMMARY') title = val;
    else if (key === 'DTSTART') dtStart = val;
    else if (key === 'DTEND') dtEnd = val;
    else if (key === 'LOCATION') location = val;
  }

  return events.sort((a, b) => Number(a.startDate) - Number(b.startDate)).slice(0, 20);
}

export class BrowserCalendarBridge {
  private readonly controllers = new Set<AbortController>();
  private readonly timers = new Map<string, ReturnType<typeof setInterval>>();
  private getLocalEvents: () => readonly MirrorLocalEvent[];
  private getLanguage: () => 'en' | 'zh-cn';
  private lastDeliveredEvents: MagicMirrorCalendarEvent[] = [];

  constructor(
    getLocalEvents: () => readonly MirrorLocalEvent[],
    getLanguage: () => 'en' | 'zh-cn',
  ) {
    this.getLocalEvents = getLocalEvents;
    this.getLanguage = getLanguage;
  }

  private scheduleRefresh(key: string, fetchInterval: number | undefined, task: () => void): void {
    const existing = this.timers.get(key);
    if (existing) {
      clearInterval(existing);
    }
    const intervalMs = Math.max(60_000, Number(fetchInterval ?? 60 * 60 * 1000));
    const timer = setInterval(task, intervalMs);
    this.timers.set(key, timer);
  }

  private deliverLocalCalendar(req: AddCalendarPayload, emit: CalendarEmitter): void {
    const now = new Date();
    const userEvents = localEventsToMagicMirror(this.getLocalEvents(), now);
    const observances = buildBuiltinObservances(now, this.getLanguage());
    const combined = [...userEvents, ...observances]
      .sort((a, b) => Number(a.startDate) - Number(b.startDate))
      .slice(0, req.maximumEntries ?? 10);

    this.lastDeliveredEvents = combined;
    const checksum = combined.map((ev) => `${ev.title}:${ev.startDate}`).join('|');
    queueMicrotask(() => {
      emit('CALENDAR_EVENTS', {
        id: req.id,
        url: req.url,
        events: combined,
        checksum,
      });
    });
  }

  private fetchRemoteCalendar(req: AddCalendarPayload, emit: CalendarEmitter): void {
    const controller = new AbortController();
    this.controllers.add(controller);
    void (async () => {
      try {
        const res = await fetch(req.url, { signal: controller.signal });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const text = await res.text();
        if (controller.signal.aborted) return;
        const parsed = parseSimpleIcs(text);
        const checksum = parsed.map((ev) => `${ev.title}:${ev.startDate}`).join('|');
        emit('CALENDAR_EVENTS', {
          id: req.id,
          url: req.url,
          events: parsed,
          checksum,
        });
      } catch {
        if (controller.signal.aborted) return;
        emit('CALENDAR_EVENTS', {
          id: req.id,
          url: req.url,
          events: [],
          checksum: 'empty',
        });
      } finally {
        this.controllers.delete(controller);
      }
    })();
  }

  handleSocketNotification(notification: string, payload: unknown, emit: CalendarEmitter): void {
    if (notification !== 'ADD_CALENDAR' && notification !== 'FETCH_CALENDAR') {
      return;
    }
    const req = payload as AddCalendarPayload | null;
    if (!req?.id || !req.url) return;

    const timerKey = `${req.id}::${req.url}`;

    if (req.url === 'nimi://local-calendar') {
      this.deliverLocalCalendar(req, emit);
      if (notification === 'ADD_CALENDAR') {
        this.scheduleRefresh(timerKey, req.fetchInterval, () => {
          this.deliverLocalCalendar(req, emit);
        });
      }
      return;
    }

    if (/^https?:\/\//i.test(req.url)) {
      this.fetchRemoteCalendar(req, emit);
      if (notification === 'ADD_CALENDAR') {
        this.scheduleRefresh(timerKey, req.fetchInterval, () => {
          this.fetchRemoteCalendar(req, emit);
        });
      }
    }
  }

  getUpcomingTitles(limit = 4): string[] {
    return this.lastDeliveredEvents.slice(0, limit).map((e) => e.title);
  }

  dispose(): void {
    for (const timer of this.timers.values()) {
      clearInterval(timer);
    }
    this.timers.clear();
    for (const c of this.controllers) {
      c.abort();
    }
    this.controllers.clear();
  }
}
