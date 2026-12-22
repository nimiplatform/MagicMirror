import moment from 'moment-timezone';
import 'moment/locale/zh-cn';
import nunjucks, { type Environment as NunjucksEnvironment } from 'nunjucks';
import * as SunCalc from 'suncalc';
import { Cron } from 'croner';
import { BrowserCalendarBridge } from './calendar-bridge';
import {
  buildMagicMirrorConfig,
  resolveMmBasePrefix,
  type MagicMirrorConfig,
  type MirrorSettings,
} from './config';
import { BrowserWeatherBridge } from './weather-bridge';

const MODULE_POSITIONS = [
  'top_bar',
  'top_left',
  'top_center',
  'top_right',
  'upper_third',
  'middle_center',
  'lower_third',
  'bottom_left',
  'bottom_center',
  'bottom_right',
  'bottom_bar',
  'fullscreen_above',
  'fullscreen_below',
] as const;

const DEFAULT_MODULES = [
  'alert',
  'calendar',
  'clock',
  'compliments',
  'helloworld',
  'newsfeed',
  'updatenotification',
  'weather',
] as const;

const PRELOADED_VENDOR_FILES = new Set([
  'moment.js',
  'moment-timezone.js',
  'suncalc.js',
  'croner.js',
  'nunjucks.js',
  'font-awesome.css',
  'weather-icons.css',
  'weather-icons-wind.css',
]);

export interface MirrorContextSnapshot {
  formattedDate: string;
  formattedTime: string;
  timeOfDay: 'morning' | 'afternoon' | 'evening' | 'night';
  language: 'en' | 'zh-cn';
  units: 'metric' | 'imperial';
  locationName: string;
  weatherSummary: string;
  upcomingEvents: string[];
  activeModules: Array<{ name: string; position: string }>;
}

interface MirrorModuleData {
  index: number;
  identifier: string;
  name: string;
  path: string;
  file: string;
  position?: string;
  header?: string;
  classes: string;
  order: number;
  configDeepMerge: boolean;
  config?: Record<string, unknown>;
  hiddenOnStartup?: boolean;
}

interface MirrorModuleInstance {
  name: string;
  identifier: string;
  data: MirrorModuleData;
  config: Record<string, unknown>;
  defaults?: Record<string, unknown>;
  hidden: boolean;
  lockStrings: string[];
  showHideTimer: ReturnType<typeof setTimeout> | null;
  _nunjucksEnvironment: NunjucksEnvironment | null;
  _socket?: BrowserMMSocket;
  init?(): void;
  start?(): void | Promise<void>;
  stop?(): void;
  getScripts(): string[];
  getStyles(): string[];
  getTranslations(): Record<string, string> | false;
  getDom(): HTMLElement | Promise<HTMLElement>;
  getHeader(): string;
  getTemplate(): string;
  getTemplateData(): Record<string, unknown>;
  notificationReceived(notification: string, payload: unknown, sender: MirrorModuleInstance | null): void;
  socketNotificationReceived(notification: string, payload: unknown): void;
  suspend(): void;
  resume(): void;
  setData(data: MirrorModuleData): void;
  setConfig(config: Record<string, unknown> | undefined, deep: boolean): void;
  file(file: string): string;
  loadScripts(): Promise<void>;
  loadStyles(): Promise<void>;
  loadTranslations(): Promise<void>;
  translate(key: string, defaultValueOrVariables?: string | Record<string, unknown>, defaultValue?: string): string;
  updateDom(updateOptions?: number | Record<string, unknown>): void;
  sendNotification(notification: string, payload?: unknown): void;
  sendSocketNotification(notification: string, payload?: unknown): void;
  hide(speed?: number, callback?: () => void): void;
  show(speed?: number, callback?: () => void): void;
  nunjucksEnvironment(): NunjucksEnvironment;
}

class BrowserMMSocket {
  private readonly moduleName: string;
  private callback: (notification: string, payload: unknown) => void = () => {};
  private readonly dispatch: (moduleName: string, notification: string, payload: unknown, emit: (n: string, p: unknown) => void) => void;

  constructor(
    moduleName: string,
    dispatch: (moduleName: string, notification: string, payload: unknown, emit: (n: string, p: unknown) => void) => void,
  ) {
    this.moduleName = moduleName;
    this.dispatch = dispatch;
  }

  setNotificationCallback(cb: (notification: string, payload: unknown) => void): void {
    this.callback = cb;
  }

  sendNotification(notification: string, payload: unknown = {}): void {
    this.dispatch(this.moduleName, notification, payload, (n, p) => {
      this.callback(n, p);
    });
  }
}

function cloneObject<T>(obj: T): T {
  if (obj === null || typeof obj !== 'object') return obj;
  if (Array.isArray(obj)) return obj.map((item) => cloneObject(item)) as unknown as T;
  if (obj instanceof RegExp) return new RegExp(obj) as unknown as T;
  if (obj instanceof Date) return new Date(obj.getTime()) as unknown as T;
  const proto = Object.getPrototypeOf(obj);
  if (proto !== null && Object.getPrototypeOf(proto) !== null) return obj;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(obj as Record<string, unknown>)) {
    out[key] = cloneObject((obj as Record<string, unknown>)[key]);
  }
  return out as T;
}

function configMerge(target: Record<string, unknown>, ...sources: Array<Record<string, unknown> | undefined>): Record<string, unknown> {
  const isPlain = (v: unknown): v is Record<string, unknown> => Boolean(v) && Object.getPrototypeOf(v) === Object.prototype;
  for (const source of sources) {
    for (const [k, v] of Object.entries(source ?? {})) {
      const existing = target[k];
      target[k] = isPlain(existing) && isPlain(v) ? configMerge({}, existing, v) : v;
    }
  }
  return target;
}

function formatTimeGlobal(config: { timezone?: string; timeFormat?: number; showPeriod?: boolean; showPeriodUpper?: boolean }, time: unknown): string {
  let date = moment(time as moment.MomentInput);
  if (config.timezone) {
    date = date.tz(config.timezone);
  }
  if (config.timeFormat !== 24) {
    if (config.showPeriod) {
      return config.showPeriodUpper ? date.format('h:mm A') : date.format('h:mm a');
    }
    return date.format('h:mm');
  }
  return date.format('HH:mm');
}

export class MagicMirrorBrowserRuntime {
  private readonly loadedScripts = new Set<string>();
  private readonly loadedStyles = new Set<string>();
  private readonly translations: Record<string, Record<string, string>> = {};
  private coreTranslations: Record<string, string> = {};
  private coreTranslationsFallback: Record<string, string> = {};
  private modules: MirrorModuleInstance[] = [];
  private settings: MirrorSettings;
  private weatherBridge: BrowserWeatherBridge;
  private calendarBridge: BrowserCalendarBridge;
  private generation = 0;

  constructor(initialSettings: MirrorSettings) {
    this.settings = initialSettings;
    this.weatherBridge = new BrowserWeatherBridge();
    this.calendarBridge = new BrowserCalendarBridge(
      () => this.settings.customEvents,
      () => this.settings.language,
    );
    this.installGlobals();
  }

  private installGlobals(): void {
    const g = globalThis as Record<string, unknown>;
    g.mmVersion = '2.38.0';
    g.mmTestMode = 'false';
    g.moment = moment;
    g.SunCalc = SunCalc;
    g.Cron = Cron;
    g.nunjucks = nunjucks;
    g.formatTime = formatTimeGlobal;
    g.defaultModules = [...DEFAULT_MODULES];
    g.modulePositions = [...MODULE_POSITIONS];
    g.vendor = {};

    g.Log = {
      debug: () => {},
      log: () => {},
      info: () => {},
      warn: (...args: unknown[]) => console.warn('[MagicMirror²]', ...args),
      error: (...args: unknown[]) => console.error('[MagicMirror²]', ...args),
      setLogLevel: () => {},
    };

    const runtime = this;

    class MMModule implements MirrorModuleInstance {
      name = '';
      identifier = '';
      data!: MirrorModuleData;
      config: Record<string, unknown> = {};
      defaults: Record<string, unknown> = {};
      hidden = false;
      lockStrings: string[] = [];
      showHideTimer: ReturnType<typeof setTimeout> | null = null;
      _nunjucksEnvironment: NunjucksEnvironment | null = null;
      _socket?: BrowserMMSocket;

      init(): void {}
      start(): void | Promise<void> {}
      getScripts(): string[] { return []; }
      getStyles(): string[] { return []; }
      getTranslations(): Record<string, string> | false { return false; }
      getHeader(): string { return this.data?.header ?? ''; }
      getTemplate(): string { return `<div class="normal">${this.name}</div>`; }
      getTemplateData(): Record<string, unknown> { return {}; }
      notificationReceived(_notification: string, _payload: unknown, _sender: MirrorModuleInstance | null): void {}
      socketNotificationReceived(_notification: string, _payload: unknown): void {}
      suspend(): void {}
      resume(): void {}

      getDom(): Promise<HTMLElement> {
        return new Promise((resolve) => {
          const div = document.createElement('div');
          const template = this.getTemplate();
          const data = this.getTemplateData();
          if (/(\.html|\.njk)$/i.test(template)) {
            this.nunjucksEnvironment().render(template, data, (err: unknown, res: string | null) => {
              if (err) {
                console.error('[MagicMirror²] template render error', template, err);
              }
              div.innerHTML = res || '';
              resolve(div);
            });
          } else {
            div.innerHTML = this.nunjucksEnvironment().renderString(template, data);
            resolve(div);
          }
        });
      }

      nunjucksEnvironment(): NunjucksEnvironment {
        if (this._nunjucksEnvironment !== null) {
          return this._nunjucksEnvironment;
        }
        const baseUrl = this.file('').replace(/\/+$/, '');
        const loader = new nunjucks.WebLoader(baseUrl, { async: true });
        this._nunjucksEnvironment = new nunjucks.Environment(loader, {
          trimBlocks: true,
          lstripBlocks: true,
        });
        this._nunjucksEnvironment.addFilter('translate', (str: string, vars?: Record<string, unknown>) => {
          return new nunjucks.runtime.SafeString(this.translate(str, vars));
        });
        return this._nunjucksEnvironment;
      }

      setData(data: MirrorModuleData): void {
        this.data = data;
        this.name = data.name;
        this.identifier = data.identifier;
        this.hidden = false;
        this.setConfig(data.config, data.configDeepMerge);
      }

      setConfig(config: Record<string, unknown> | undefined, deep: boolean): void {
        this.config = deep
          ? configMerge({}, this.defaults, config)
          : Object.assign({}, this.defaults, config);
      }

      file(file: string): string {
        return `${this.data.path}/${file}`.replace(/\/+/g, '/');
      }

      async loadScripts(): Promise<void> {
        for (const dep of this.getScripts()) {
          await runtime.loadFileForModule(dep, this);
        }
      }

      async loadStyles(): Promise<void> {
        for (const dep of this.getStyles()) {
          await runtime.loadFileForModule(dep, this);
        }
      }

      async loadTranslations(): Promise<void> {
        const map = this.getTranslations();
        if (!map) return;
        const lang = runtime.settings.language.toLowerCase();
        const file = map[lang] || map[Object.keys(map)[0]];
        if (!file) return;
        try {
          const res = await fetch(new URL(this.file(file), document.baseURI));
          if (res.ok) {
            runtime.translations[this.name] = (await res.json()) as Record<string, string>;
          }
        } catch {
          // Non-fatal fallback to key / core translations.
        }
      }

      translate(key: string, defaultValueOrVariables?: string | Record<string, unknown>, defaultValue?: string): string {
        const vars = typeof defaultValueOrVariables === 'object' && defaultValueOrVariables !== null
          ? defaultValueOrVariables
          : undefined;
        const fallback = typeof defaultValueOrVariables === 'string'
          ? defaultValueOrVariables
          : (defaultValue || '');
        return runtime.translate(this.name, key, vars) || fallback || key;
      }

      updateDom(updateOptions?: number | Record<string, unknown>): void {
        void runtime.updateModuleDom(this, updateOptions);
      }

      sendNotification(notification: string, payload?: unknown): void {
        runtime.sendNotification(notification, payload, this);
      }

      sendSocketNotification(notification: string, payload?: unknown): void {
        if (!this._socket) {
          this._socket = new BrowserMMSocket(this.name, (modName, n, p, emit) => {
            runtime.handleSocketNotification(modName, n, p, emit);
          });
          this._socket.setNotificationCallback((n, p) => {
            this.socketNotificationReceived(n, p);
          });
        }
        this._socket.sendNotification(notification, payload);
      }

      hide(speed = 0, callback?: () => void): void {
        this.hidden = true;
        runtime.hideModule(this, speed, callback);
      }

      show(speed = 0, callback?: () => void): void {
        this.hidden = false;
        runtime.showModule(this, speed, callback);
      }
    }

    const definitions: Record<string, Record<string, unknown>> = (g.Module as { definitions?: Record<string, Record<string, unknown>> } | undefined)?.definitions ?? {};

    (MMModule as unknown as Record<string, unknown>).definitions = definitions;
    (MMModule as unknown as Record<string, unknown>).register = (name: string, def: Record<string, unknown>) => {
      definitions[name] = def;
    };
    (MMModule as unknown as Record<string, unknown>).create = (name: string): MirrorModuleInstance | undefined => {
      const def = definitions[name];
      if (!def) return undefined;
      const cloned = cloneObject(def);
      const instance = new MMModule();
      Object.assign(instance, cloned);
      if (typeof instance.init === 'function') {
        instance.init();
      }
      return instance;
    };

    g.Module = MMModule;
    g.MM = {
      getModules: () => this.getModules(),
      updateDom: (module: MirrorModuleInstance, opts?: number | Record<string, unknown>) => this.updateModuleDom(module, opts),
      sendNotification: (notification: string, payload: unknown, sender: MirrorModuleInstance | null) =>
        this.sendNotification(notification, payload, sender),
      hideModule: (module: MirrorModuleInstance, speed?: number, cb?: () => void) => this.hideModule(module, speed, cb),
      showModule: (module: MirrorModuleInstance, speed?: number, cb?: () => void) => this.showModule(module, speed, cb),
      getAvailableModulePositions: [...MODULE_POSITIONS],
    };
  }

  private handleSocketNotification(
    moduleName: string,
    notification: string,
    payload: unknown,
    emit: (n: string, p: unknown) => void,
  ): void {
    const activeGen = this.generation;
    const guardedEmit = (n: string, p: unknown) => {
      if (activeGen !== this.generation) return;
      emit(n, p);
    };

    if (moduleName === 'weather') {
      this.weatherBridge.handleSocketNotification(notification, payload, guardedEmit);
    } else if (moduleName === 'calendar') {
      this.calendarBridge.handleSocketNotification(notification, payload, guardedEmit);
    }
  }

  private translate(moduleName: string, key: string, variables?: Record<string, unknown>): string {
    const template =
      this.translations[moduleName]?.[key]
      ?? this.coreTranslations[key]
      ?? this.coreTranslationsFallback[key]
      ?? key;

    if (!variables || typeof template !== 'string') {
      return template;
    }

    let source = template;
    if (typeof variables.fallback === 'string' && !/\{.+\}/.test(source)) {
      source = variables.fallback;
    }
    return source.replace(/\{([^}]+)\}/g, (_match, varName: string) => {
      return varName in variables ? String(variables[varName]) : `{${varName}}`;
    });
  }

  private async loadCoreTranslations(language: string): Promise<void> {
    const mmPrefix = resolveMmBasePrefix();
    const langFile = language === 'zh-cn'
      ? `${mmPrefix}/translations/zh-cn.json`
      : `${mmPrefix}/translations/en.json`;
    const fallbackFile = `${mmPrefix}/translations/en.json`;
    try {
      const res = await fetch(new URL(langFile, document.baseURI));
      if (res.ok) {
        this.coreTranslations = (await res.json()) as Record<string, string>;
      }
    } catch {
      this.coreTranslations = {};
    }
    if (langFile === fallbackFile) {
      this.coreTranslationsFallback = this.coreTranslations;
      return;
    }
    try {
      const res = await fetch(new URL(fallbackFile, document.baseURI));
      if (res.ok) {
        this.coreTranslationsFallback = (await res.json()) as Record<string, string>;
      }
    } catch {
      this.coreTranslationsFallback = {};
    }
  }

  private loadFileForModule(fileName: string, module: MirrorModuleInstance): Promise<void> {
    const lower = fileName.toLowerCase();
    if (PRELOADED_VENDOR_FILES.has(lower)) {
      return Promise.resolve();
    }
    const targetUrl = fileName.includes('://') || fileName.includes('/')
      ? fileName
      : module.file(fileName);
    return this.loadStaticFile(targetUrl);
  }

  private loadStaticFile(fileUrl: string): Promise<void> {
    const normalized = fileUrl.replace(/\/+/g, '/');
    if (normalized.endsWith('.css')) {
      if (this.loadedStyles.has(normalized)) return Promise.resolve();
      this.loadedStyles.add(normalized);
      return new Promise((resolve) => {
        const link = document.createElement('link');
        link.rel = 'stylesheet';
        link.type = 'text/css';
        link.href = normalized;
        link.onload = () => resolve();
        link.onerror = () => {
          link.remove();
          resolve();
        };
        document.head.appendChild(link);
      });
    }

    if (normalized.endsWith('.js') || normalized.endsWith('.mjs')) {
      if (this.loadedScripts.has(normalized)) return Promise.resolve();
      this.loadedScripts.add(normalized);
      return new Promise((resolve) => {
        const script = document.createElement('script');
        script.type = normalized.endsWith('.mjs') ? 'module' : 'text/javascript';
        script.src = normalized;
        script.onload = () => resolve();
        script.onerror = () => {
          script.remove();
          resolve();
        };
        document.body.appendChild(script);
      });
    }

    return Promise.resolve();
  }

  private selectWrapper(position: string): HTMLElement | null {
    const classes = position.replace(/_/g, ' ');
    const parent = document.getElementsByClassName(classes);
    if (!parent.length) return null;
    const container = parent[0].getElementsByClassName('container');
    return (container[0] as HTMLElement | undefined) ?? null;
  }

  private updateWrapperStates(): void {
    for (const position of MODULE_POSITIONS) {
      const wrapper = this.selectWrapper(position);
      if (!wrapper) continue;
      const items = wrapper.getElementsByClassName('module');
      let hasVisible = false;
      for (const el of Array.from(items)) {
        const htmlEl = el as HTMLElement;
        if (htmlEl.style.position === '' || htmlEl.style.position === 'static') {
          hasVisible = true;
        }
      }
      wrapper.className = hasVisible ? 'container' : 'container hidden';
    }
  }

  private async updateModuleDom(module: MirrorModuleInstance, _updateOptions?: number | Record<string, unknown>): Promise<void> {
    if (!this.modules.includes(module)) return;
    const wrapper = document.getElementById(module.identifier);
    if (!wrapper) return;
    const headerEl = wrapper.getElementsByClassName('module-header')[0] as HTMLElement | undefined;
    const contentEl = wrapper.getElementsByClassName('module-content')[0] as HTMLElement | undefined;
    if (!contentEl) return;

    const newHeader = module.getHeader();
    const newContent = await module.getDom();
    if (!this.modules.includes(module)) return;

    contentEl.innerHTML = '';
    contentEl.appendChild(newContent);

    if (headerEl) {
      headerEl.innerHTML = newHeader || '';
      headerEl.style.display = newHeader ? 'block' : 'none';
    }

    this.sendNotification('MODULE_DOM_UPDATED', null, null, module);
  }

  private hideModule(module: MirrorModuleInstance, _speed = 0, callback?: () => void): void {
    const el = document.getElementById(module.identifier);
    if (el) {
      el.style.opacity = '0';
      el.classList.add('hidden');
      el.style.position = 'fixed';
      this.updateWrapperStates();
    }
    module.suspend();
    callback?.();
  }

  private showModule(module: MirrorModuleInstance, _speed = 0, callback?: () => void): void {
    const el = document.getElementById(module.identifier);
    if (el) {
      el.style.position = 'static';
      el.classList.remove('hidden');
      el.style.opacity = '1';
      this.updateWrapperStates();
    }
    module.resume();
    callback?.();
  }

  sendNotification(
    notification: string,
    payload: unknown,
    sender: MirrorModuleInstance | null,
    sendTo?: MirrorModuleInstance,
  ): void {
    if (sender && !this.modules.includes(sender)) return;
    for (const mod of this.modules) {
      if (mod !== sender && (!sendTo || mod === sendTo)) {
        try {
          mod.notificationReceived(notification, payload, sender);
        } catch (err) {
          console.error('[MagicMirror²] notification handler error', mod.name, notification, err);
        }
      }
    }
  }

  getModules(): MirrorModuleInstance[] {
    return this.modules;
  }

  private clearRegionContainers(): void {
    for (const position of MODULE_POSITIONS) {
      const wrapper = this.selectWrapper(position);
      if (wrapper) {
        wrapper.innerHTML = '';
        wrapper.className = 'container hidden';
      }
    }
  }

  private teardownModules(): void {
    this.generation += 1;
    for (const mod of this.modules) {
      try {
        mod.stop?.();
      } catch {
        // Ignore teardown errors from third-party/default module cleanup.
      }
    }
    this.modules = [];
    this.weatherBridge.dispose();
    this.calendarBridge.dispose();
    this.clearRegionContainers();
  }

  async start(settings?: MirrorSettings): Promise<void> {
    if (settings) {
      this.settings = settings;
    }
    this.teardownModules();

    const activeGen = this.generation;
    const config: MagicMirrorConfig = buildMagicMirrorConfig(this.settings);
    (globalThis as Record<string, unknown>).config = config;
    moment.locale(config.language);

    await this.loadCoreTranslations(config.language);
    if (activeGen !== this.generation) return;

    const ModuleCtor = (globalThis as Record<string, unknown>).Module as {
      definitions: Record<string, Record<string, unknown>>;
      create(name: string): MirrorModuleInstance | undefined;
    };

    const instances: MirrorModuleInstance[] = [];
    for (let index = 0; index < config.modules.length; index++) {
      const entry = config.modules[index];
      const modName = entry.module;
      const isDefault = (DEFAULT_MODULES as readonly string[]).includes(modName);
      const folder = isDefault
        ? `${config.defaultModulesDir}/${modName}/`
        : `${config.foreignModulesDir}/${modName}/`;

      if (!ModuleCtor.definitions[modName]) {
        await this.loadStaticFile(`${folder}${modName}.js`);
      }

      if (activeGen !== this.generation) return;

      const instance = ModuleCtor.create(modName);
      if (!instance) continue;

      instance.setData({
        index,
        identifier: `module_g${activeGen}_${index}_${modName}`,
        name: modName,
        path: folder,
        file: `${modName}.js`,
        position: entry.position,
        header: entry.header,
        classes: entry.classes ? `${entry.classes} ${modName}` : modName,
        order: 0,
        configDeepMerge: false,
        config: entry.config,
      });

      await instance.loadScripts();
      await instance.loadStyles();
      await instance.loadTranslations();
      instances.push(instance);
    }

    if (activeGen !== this.generation) return;

    this.modules = instances;

    for (const mod of this.modules) {
      try {
        await mod.start?.();
      } catch (err) {
        console.error('[MagicMirror²] failed to start module', mod.name, err);
      }
    }

    if (activeGen !== this.generation) return;

    this.sendNotification('ALL_MODULES_STARTED', null, null);

    const domTasks: Promise<void>[] = [];
    for (const mod of this.modules) {
      if (!mod.data.position) continue;
      const wrapper = this.selectWrapper(mod.data.position);
      if (!wrapper) continue;

      const dom = document.createElement('div');
      dom.id = mod.identifier;
      dom.className = `module ${mod.data.classes}`;
      dom.style.order = String(mod.data.order);

      const header = document.createElement('header');
      header.className = 'module-header';
      header.innerHTML = mod.getHeader() || '';
      header.style.display = mod.getHeader() ? 'block' : 'none';
      dom.appendChild(header);

      const content = document.createElement('div');
      content.className = 'module-content';
      dom.appendChild(content);

      wrapper.appendChild(dom);
      domTasks.push(
        this.updateModuleDom(mod, 0).then(() => {
          this.sendNotification('MODULE_DOM_CREATED', null, null, mod);
        }),
      );
    }

    this.updateWrapperStates();
    await Promise.allSettled(domTasks);
    this.sendNotification('DOM_OBJECTS_CREATED', null, null);
  }

  getSettings(): MirrorSettings {
    return this.settings;
  }

  collectContextSnapshot(now = new Date()): MirrorContextSnapshot {
    const hour = now.getHours();
    const timeOfDay =
      hour >= 5 && hour < 12 ? 'morning'
      : hour >= 12 && hour < 17 ? 'afternoon'
      : hour >= 17 && hour < 22 ? 'evening'
      : 'night';

    const m = moment(now).locale(this.settings.language);
    const weather = this.weatherBridge.getLatestSummary();
    let weatherSummary = 'Weather data pending';
    if (weather) {
      const displayTemp = this.settings.units === 'imperial'
        ? `${Math.round(weather.temperatureC * 1.8 + 32)}°F`
        : `${weather.temperatureC}°C`;
      const condition = weather.weatherType.replace(/^(day|night|night-alt)-/, '').replace(/-/g, ' ');
      weatherSummary = `${displayTemp}, ${condition} in ${weather.locationName}`;
    }

    return {
      formattedDate: m.format('dddd, LL'),
      formattedTime: m.format(this.settings.timeFormat === 24 ? 'HH:mm' : 'h:mm A'),
      timeOfDay,
      language: this.settings.language,
      units: this.settings.units,
      locationName: weather?.locationName ?? this.settings.locationName,
      weatherSummary,
      upcomingEvents: this.calendarBridge.getUpcomingTitles(5),
      activeModules: this.modules
        .filter((mod) => Boolean(mod.data.position))
        .map((mod) => ({ name: mod.name, position: mod.data.position || 'unpositioned' })),
    };
  }

  dispose(): void {
    this.teardownModules();
  }
}
