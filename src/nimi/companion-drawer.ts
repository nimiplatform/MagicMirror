import {
  CITY_PRESETS,
  createDefaultMirrorSettings,
  exportMagicMirrorConfigJs,
  saveMirrorSettings,
  type MirrorLocalEvent,
  type MirrorSettings,
} from '../mirror/config';
import type { MirrorContextSnapshot } from '../mirror/runtime';
import {
  attachPassiveNimiShellLifecycle,
  streamMirrorBriefing,
  synthesizeMirrorBriefingVoice,
  type CompanionMode,
} from './companion-service';
import {
  getCompanionDisplayState,
  setCompanionDisplayState,
  type CompanionBriefingStatus,
} from './mmm-nimi-companion';

export interface CompanionDrawerDeps {
  mountRoot: HTMLElement;
  getSettings: () => MirrorSettings;
  getContextSnapshot: () => MirrorContextSnapshot;
  onApplySettings: (next: MirrorSettings) => Promise<void>;
}

export class CompanionDrawerController {
  private readonly deps: CompanionDrawerDeps;
  private drawerOpen = false;
  private activeTab: 'companion' | 'setup' = 'companion';
  private mode: CompanionMode = 'briefing';
  private promptText = '';
  private briefingText = '';
  private briefingStatus: CompanionBriefingStatus = 'idle';
  private statusNotice = '';
  private showOnMirror = true;
  private isGenerating = false;
  private isSynthesizingVoice = false;
  private errorMessage = '';
  private audioUrl: string | null = null;
  private audioEl: HTMLAudioElement | null = null;
  private briefingAbort: AbortController | null = null;
  private voiceAbort: AbortController | null = null;
  private detachLifecycle: (() => void) | null = null;
  private sessionEpoch = 0;
  private revocationLatched = false;
  private briefingOwnerViewKey: string | null = null;
  private completedBriefingSnapshot: {
    text: string;
    updatedAt: string | null;
    mode: CompanionMode;
  } | null = null;

  // DOM references
  private toggleBtn!: HTMLButtonElement;
  private backdropEl!: HTMLDivElement;
  private drawerEl!: HTMLElement;
  private tabCompanionBtn!: HTMLButtonElement;
  private tabSetupBtn!: HTMLButtonElement;
  private companionPanel!: HTMLDivElement;
  private setupPanel!: HTMLDivElement;
  private modeButtons = new Map<CompanionMode, HTMLButtonElement>();
  private promptInput!: HTMLInputElement;
  private generateBtn!: HTMLButtonElement;
  private cancelBtn!: HTMLButtonElement;
  private statusEl!: HTMLDivElement;
  private outputEl!: HTMLDivElement;
  private showOnMirrorCheckbox!: HTMLInputElement;
  private clearNoteBtn!: HTMLButtonElement;
  private speakBtn!: HTMLButtonElement;
  private stopAudioBtn!: HTMLButtonElement;
  private audioStatusEl!: HTMLSpanElement;
  private errorEl!: HTMLDivElement;

  constructor(deps: CompanionDrawerDeps) {
    this.deps = deps;
    const existing = getCompanionDisplayState();
    this.briefingText = existing.text;
    this.briefingStatus = existing.status;
    this.showOnMirror = existing.visibleOnMirror;
    if (existing.status === 'completed' && existing.text.trim()) {
      this.completedBriefingSnapshot = {
        text: existing.text,
        updatedAt: existing.updatedAt,
        mode: existing.mode,
      };
    }
    this.buildDom();
    this.syncCompanionUi();
    this.detachLifecycle = attachPassiveNimiShellLifecycle({
      onTransientDisconnect: () => this.abortInFlightOnly(),
      onScopeAbort: () => this.abortInFlightOnly(),
      onNonRetainedDisconnect: () => this.clearAccountSessionState(),
      onRevoked: () => {
        this.revocationLatched = true;
        this.clearAccountSessionState();
      },
      onSignedOut: () => {
        this.revocationLatched = false;
        this.clearAccountSessionState();
      },
      onAccountChanged: () => {
        this.revocationLatched = false;
        this.clearAccountSessionState();
      },
      onScopeConnected: (viewKey) => {
        this.revocationLatched = false;
        if (
          this.briefingOwnerViewKey !== null
          && viewKey !== null
          && this.briefingOwnerViewKey !== viewKey
        ) {
          this.clearAccountSessionState();
        }
      },
    });
  }

  private abortInFlightOnly(): void {
    if (this.briefingAbort) {
      this.briefingAbort.abort();
      this.briefingAbort = null;
    }
    if (this.voiceAbort) {
      this.voiceAbort.abort();
      this.voiceAbort = null;
    }
  }

  /**
   * Clears private account-scoped AI outputs and synthesized audio on explicit
   * sign-out, revocation, non-retained disconnect, or cross-account switch.
   * Never wipes local mirror layout settings, modules, or local agenda events.
   */
  private clearAccountSessionState(): void {
    this.sessionEpoch += 1;
    this.abortInFlightOnly();
    this.isGenerating = false;
    this.isSynthesizingVoice = false;
    this.briefingText = '';
    this.briefingStatus = 'idle';
    this.statusNotice = '';
    this.errorMessage = '';
    this.briefingOwnerViewKey = null;
    this.completedBriefingSnapshot = null;
    this.revokeAudioUrl();
    setCompanionDisplayState({
      text: '',
      status: 'idle',
      streaming: false,
      updatedAt: null,
    });
    this.syncCompanionUi();
  }

  private revokeAudioUrl(): void {
    if (this.audioEl) {
      this.audioEl.pause();
      this.audioEl.removeAttribute('src');
      this.audioEl = null;
    }
    if (this.audioUrl) {
      URL.revokeObjectURL(this.audioUrl);
      this.audioUrl = null;
    }
    this.syncCompanionUi();
  }

  private buildDom(): void {
    const root = this.deps.mountRoot;
    root.innerHTML = '';

    // Discreet single corner trigger on the obsidian glass
    this.toggleBtn = document.createElement('button');
    this.toggleBtn.type = 'button';
    this.toggleBtn.className = 'mm-nimi-trigger';
    this.toggleBtn.setAttribute('data-testid', 'nimi-mirror-companion-btn');
    this.toggleBtn.setAttribute('aria-label', 'Open Mirror Companion');
    this.toggleBtn.setAttribute('aria-expanded', 'false');
    this.toggleBtn.innerHTML = '<span class="mm-nimi-trigger__dot" aria-hidden="true"></span><span>Companion</span>';
    this.toggleBtn.addEventListener('click', () => this.setOpen(!this.drawerOpen));
    root.appendChild(this.toggleBtn);

    // Subtle click-away backdrop (only visible when drawer is open)
    this.backdropEl = document.createElement('div');
    this.backdropEl.className = 'mm-nimi-backdrop';
    this.backdropEl.hidden = true;
    this.backdropEl.addEventListener('click', () => this.setOpen(false));
    root.appendChild(this.backdropEl);

    // Obsidian frosted glass slide-over drawer
    this.drawerEl = document.createElement('aside');
    this.drawerEl.className = 'mm-nimi-drawer';
    this.drawerEl.setAttribute('aria-label', 'MagicMirror Companion');
    this.drawerEl.hidden = true;

    const header = document.createElement('div');
    header.className = 'mm-nimi-drawer__header';

    const titleWrap = document.createElement('div');
    const title = document.createElement('h2');
    title.className = 'mm-nimi-drawer__title';
    title.textContent = 'Mirror Companion';
    const subtitle = document.createElement('p');
    subtitle.className = 'mm-nimi-drawer__subtitle';
    subtitle.textContent = 'Ambient briefings & local mirror layout';
    titleWrap.append(title, subtitle);

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'mm-nimi-icon-btn';
    closeBtn.setAttribute('aria-label', 'Close drawer');
    closeBtn.textContent = '×';
    closeBtn.addEventListener('click', () => this.setOpen(false));

    header.append(titleWrap, closeBtn);
    this.drawerEl.appendChild(header);

    // Tab bar
    const tabs = document.createElement('div');
    tabs.className = 'mm-nimi-tabs';
    tabs.setAttribute('role', 'tablist');

    this.tabCompanionBtn = document.createElement('button');
    this.tabCompanionBtn.type = 'button';
    this.tabCompanionBtn.className = 'mm-nimi-tab is-active';
    this.tabCompanionBtn.setAttribute('role', 'tab');
    this.tabCompanionBtn.textContent = 'AI Companion';
    this.tabCompanionBtn.addEventListener('click', () => this.switchTab('companion'));

    this.tabSetupBtn = document.createElement('button');
    this.tabSetupBtn.type = 'button';
    this.tabSetupBtn.className = 'mm-nimi-tab';
    this.tabSetupBtn.setAttribute('role', 'tab');
    this.tabSetupBtn.textContent = 'Mirror Setup';
    this.tabSetupBtn.addEventListener('click', () => this.switchTab('setup'));

    tabs.append(this.tabCompanionBtn, this.tabSetupBtn);
    this.drawerEl.appendChild(tabs);

    // Companion Panel
    this.companionPanel = document.createElement('div');
    this.companionPanel.className = 'mm-nimi-panel';
    this.buildCompanionPanel(this.companionPanel);
    this.drawerEl.appendChild(this.companionPanel);

    // Setup Panel
    this.setupPanel = document.createElement('div');
    this.setupPanel.className = 'mm-nimi-panel';
    this.setupPanel.hidden = true;
    this.drawerEl.appendChild(this.setupPanel);

    root.appendChild(this.drawerEl);
  }

  private buildCompanionPanel(panel: HTMLDivElement): void {
    // Mode selector
    const modeRow = document.createElement('div');
    modeRow.className = 'mm-nimi-mode-row';
    const modes: Array<{ id: CompanionMode; label: string }> = [
      { id: 'briefing', label: 'Ambient Briefing' },
      { id: 'note', label: 'Mirror Note' },
      { id: 'layout', label: 'Layout Tips' },
    ];
    for (const item of modes) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `mm-nimi-pill-btn${item.id === this.mode ? ' is-selected' : ''}`;
      btn.textContent = item.label;
      btn.addEventListener('click', () => {
        this.mode = item.id;
        this.syncCompanionUi();
      });
      this.modeButtons.set(item.id, btn);
      modeRow.appendChild(btn);
    }
    panel.appendChild(modeRow);

    // Optional prompt focus
    const promptGroup = document.createElement('div');
    promptGroup.className = 'mm-nimi-field';
    const promptLabel = document.createElement('label');
    promptLabel.className = 'mm-nimi-label';
    promptLabel.textContent = 'Optional focus';
    promptLabel.htmlFor = 'mm-nimi-prompt-input';

    this.promptInput = document.createElement('input');
    this.promptInput.id = 'mm-nimi-prompt-input';
    this.promptInput.type = 'text';
    this.promptInput.className = 'mm-nimi-input';
    this.promptInput.setAttribute('data-testid', 'nimi-briefing-prompt-input');
    this.promptInput.placeholder = 'e.g. Mention evening walk, or keep it under 20 words';
    this.promptInput.addEventListener('input', () => {
      this.promptText = this.promptInput.value;
    });
    promptGroup.append(promptLabel, this.promptInput);
    panel.appendChild(promptGroup);

    // Model slot pill (strictly inside the AI action drawer)
    const modelRow = document.createElement('div');
    modelRow.className = 'mm-nimi-slot-row';
    const modelLabel = document.createElement('span');
    modelLabel.className = 'mm-nimi-slot-label';
    modelLabel.textContent = 'Text model';
    const companionPill = document.createElement('nimi-model-pill');
    companionPill.setAttribute('slot-id', 'companion');
    modelRow.append(modelLabel, companionPill);
    panel.appendChild(modelRow);

    // Action row: natural UI copy, never rewritten based on connection state
    const actions = document.createElement('div');
    actions.className = 'mm-nimi-actions';

    this.generateBtn = document.createElement('button');
    this.generateBtn.type = 'button';
    this.generateBtn.className = 'mm-nimi-btn mm-nimi-btn--primary';
    this.generateBtn.setAttribute('data-testid', 'nimi-briefing-generate-btn');
    this.generateBtn.textContent = 'Refresh AI Briefing';
    this.generateBtn.addEventListener('click', () => {
      void this.handleGenerateBriefing();
    });

    this.cancelBtn = document.createElement('button');
    this.cancelBtn.type = 'button';
    this.cancelBtn.className = 'mm-nimi-btn mm-nimi-btn--ghost';
    this.cancelBtn.setAttribute('data-testid', 'nimi-briefing-cancel-btn');
    this.cancelBtn.textContent = 'Cancel';
    this.cancelBtn.addEventListener('click', () => {
      this.handleCancelGeneration();
    });

    actions.append(this.generateBtn, this.cancelBtn);
    panel.appendChild(actions);

    // Error notice (hidden unless real execution failure)
    this.errorEl = document.createElement('div');
    this.errorEl.className = 'mm-nimi-error';
    this.errorEl.setAttribute('role', 'alert');
    this.errorEl.hidden = true;
    panel.appendChild(this.errorEl);

    // Streamed output surface
    const outputCard = document.createElement('div');
    outputCard.className = 'mm-nimi-output-card';

    this.statusEl = document.createElement('div');
    this.statusEl.className = 'mm-nimi-status';
    this.statusEl.setAttribute('data-testid', 'nimi-briefing-status');
    this.statusEl.setAttribute('role', 'status');
    this.statusEl.hidden = true;
    outputCard.appendChild(this.statusEl);

    this.outputEl = document.createElement('div');
    this.outputEl.className = 'mm-nimi-output';
    this.outputEl.setAttribute('data-testid', 'nimi-briefing-output');
    this.outputEl.setAttribute('aria-live', 'polite');
    outputCard.appendChild(this.outputEl);

    const outputFooter = document.createElement('div');
    outputFooter.className = 'mm-nimi-output-footer';

    const mirrorToggleLabel = document.createElement('label');
    mirrorToggleLabel.className = 'mm-nimi-checkbox';
    this.showOnMirrorCheckbox = document.createElement('input');
    this.showOnMirrorCheckbox.type = 'checkbox';
    this.showOnMirrorCheckbox.checked = this.showOnMirror;
    this.showOnMirrorCheckbox.addEventListener('change', () => {
      this.showOnMirror = this.showOnMirrorCheckbox.checked;
      setCompanionDisplayState({ visibleOnMirror: this.showOnMirror });
    });
    const toggleSpan = document.createElement('span');
    toggleSpan.textContent = 'Show on mirror glass';
    mirrorToggleLabel.append(this.showOnMirrorCheckbox, toggleSpan);

    this.clearNoteBtn = document.createElement('button');
    this.clearNoteBtn.type = 'button';
    this.clearNoteBtn.className = 'mm-nimi-link-btn';
    this.clearNoteBtn.textContent = 'Clear';
    this.clearNoteBtn.addEventListener('click', () => {
      this.briefingText = '';
      this.briefingStatus = 'idle';
      this.statusNotice = '';
      this.errorMessage = '';
      this.completedBriefingSnapshot = null;
      this.briefingOwnerViewKey = null;
      this.revokeAudioUrl();
      setCompanionDisplayState({ text: '', status: 'idle', streaming: false, updatedAt: null });
      this.syncCompanionUi();
    });

    outputFooter.append(mirrorToggleLabel, this.clearNoteBtn);
    outputCard.appendChild(outputFooter);
    panel.appendChild(outputCard);

    // Optional Spoken Briefing section
    const voiceSection = document.createElement('div');
    voiceSection.className = 'mm-nimi-voice-box';

    const voiceHeader = document.createElement('div');
    voiceHeader.className = 'mm-nimi-slot-row';
    const voiceLabel = document.createElement('span');
    voiceLabel.className = 'mm-nimi-slot-label';
    voiceLabel.textContent = 'Spoken voice (optional)';
    const voicePill = document.createElement('nimi-model-pill');
    voicePill.setAttribute('slot-id', 'voice');
    voiceHeader.append(voiceLabel, voicePill);

    const voiceActions = document.createElement('div');
    voiceActions.className = 'mm-nimi-actions';

    this.speakBtn = document.createElement('button');
    this.speakBtn.type = 'button';
    this.speakBtn.className = 'mm-nimi-btn mm-nimi-btn--secondary';
    this.speakBtn.setAttribute('data-testid', 'nimi-briefing-speak-btn');
    this.speakBtn.textContent = 'Speak Briefing';
    this.speakBtn.addEventListener('click', () => {
      void this.handleSpeakBriefing();
    });

    this.stopAudioBtn = document.createElement('button');
    this.stopAudioBtn.type = 'button';
    this.stopAudioBtn.className = 'mm-nimi-btn mm-nimi-btn--ghost';
    this.stopAudioBtn.textContent = 'Stop';
    this.stopAudioBtn.hidden = true;
    this.stopAudioBtn.addEventListener('click', () => {
      this.voiceAbort?.abort();
      this.voiceAbort = null;
      this.isSynthesizingVoice = false;
      this.revokeAudioUrl();
    });

    voiceActions.append(this.speakBtn, this.stopAudioBtn);

    this.audioStatusEl = document.createElement('span');
    this.audioStatusEl.className = 'mm-nimi-hint';
    this.audioStatusEl.textContent = 'Reads your latest mirror briefing calmly aloud.';

    voiceSection.append(voiceHeader, voiceActions, this.audioStatusEl);
    panel.appendChild(voiceSection);
  }

  private renderSetupPanel(): void {
    const panel = this.setupPanel;
    panel.innerHTML = '';
    const settings = this.deps.getSettings();

    const applyPartial = (updater: (draft: MirrorSettings) => void) => {
      const latest = this.deps.getSettings();
      const next: MirrorSettings = {
        ...latest,
        modules: { ...latest.modules },
        customEvents: latest.customEvents.map((e) => ({ ...e })),
      };
      updater(next);
      saveMirrorSettings(next);
      void this.deps.onApplySettings(next).then(() => {
        if (this.activeTab === 'setup') {
          this.renderSetupPanel();
        }
      });
    };

    // Modules section
    const modSection = document.createElement('div');
    modSection.className = 'mm-nimi-setup-group';
    const modHeading = document.createElement('h3');
    modHeading.className = 'mm-nimi-group-title';
    modHeading.textContent = 'Visible Modules';
    modSection.appendChild(modHeading);

    const modItems: Array<{ key: keyof MirrorSettings['modules']; label: string }> = [
      { key: 'clock', label: 'Clock (Top Left)' },
      { key: 'calendar', label: 'Calendar (Top Left)' },
      { key: 'weatherCurrent', label: 'Current Weather (Top Right)' },
      { key: 'weatherForecast', label: '5-Day Forecast (Top Right)' },
      { key: 'compliments', label: 'Compliments (Lower Third)' },
      { key: 'companion', label: 'AI Companion Note (Bottom)' },
    ];

    for (const item of modItems) {
      const row = document.createElement('label');
      row.className = 'mm-nimi-checkbox mm-nimi-checkbox--row';
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.checked = settings.modules[item.key];
      input.addEventListener('change', () => {
        applyPartial((draft) => {
          draft.modules[item.key] = input.checked;
        });
      });
      const text = document.createElement('span');
      text.textContent = item.label;
      row.append(input, text);
      modSection.appendChild(row);
    }
    panel.appendChild(modSection);

    // Display & Format section
    const displaySection = document.createElement('div');
    displaySection.className = 'mm-nimi-setup-group';
    const dispHeading = document.createElement('h3');
    dispHeading.className = 'mm-nimi-group-title';
    dispHeading.textContent = 'Display & Region';
    displaySection.appendChild(dispHeading);

    const grid = document.createElement('div');
    grid.className = 'mm-nimi-grid-2';

    grid.appendChild(this.createSelectField('Language', settings.language, [
      { value: 'en', label: 'English' },
      { value: 'zh-cn', label: '简体中文' },
    ], (val) => applyPartial((d) => { d.language = val === 'zh-cn' ? 'zh-cn' : 'en'; })));

    grid.appendChild(this.createSelectField('Time Format', String(settings.timeFormat), [
      { value: '24', label: '24-hour' },
      { value: '12', label: '12-hour' },
    ], (val) => applyPartial((d) => { d.timeFormat = val === '12' ? 12 : 24; })));

    grid.appendChild(this.createSelectField('Units', settings.units, [
      { value: 'metric', label: 'Metric (°C)' },
      { value: 'imperial', label: 'Imperial (°F)' },
    ], (val) => applyPartial((d) => { d.units = val === 'imperial' ? 'imperial' : 'metric'; })));

    grid.appendChild(this.createSelectField('Clock Style', settings.clockDisplayType, [
      { value: 'digital', label: 'Digital' },
      { value: 'analog', label: 'Analog' },
      { value: 'both', label: 'Digital + Analog' },
    ], (val) => applyPartial((d) => {
      d.clockDisplayType = val === 'analog' || val === 'both' ? val : 'digital';
    })));

    displaySection.appendChild(grid);

    // City preset selector
    const matchedPreset = CITY_PRESETS.find(
      (c) => Math.abs(c.lat - settings.lat) < 0.05 && Math.abs(c.lon - settings.lon) < 0.05,
    );
    displaySection.appendChild(
      this.createSelectField(
        'Weather City',
        matchedPreset ? matchedPreset.id : 'custom',
        [
          ...CITY_PRESETS.map((c) => ({ value: c.id, label: c.name })),
          { value: 'custom', label: `Custom (${settings.lat.toFixed(2)}, ${settings.lon.toFixed(2)})` },
        ],
        (val) => {
          const preset = CITY_PRESETS.find((c) => c.id === val);
          if (!preset) return;
          applyPartial((d) => {
            d.locationName = preset.name;
            d.lat = preset.lat;
            d.lon = preset.lon;
          });
        },
      ),
    );
    panel.appendChild(displaySection);

    // Local Agenda section
    const agendaSection = document.createElement('div');
    agendaSection.className = 'mm-nimi-setup-group';
    const agendaHeading = document.createElement('h3');
    agendaHeading.className = 'mm-nimi-group-title';
    agendaHeading.textContent = 'Local Mirror Agenda';
    agendaSection.appendChild(agendaHeading);

    const addForm = document.createElement('form');
    addForm.className = 'mm-nimi-event-form';
    const evTitleInput = document.createElement('input');
    evTitleInput.type = 'text';
    evTitleInput.className = 'mm-nimi-input';
    evTitleInput.placeholder = 'Event title';
    evTitleInput.required = true;

    const evDateInput = document.createElement('input');
    evDateInput.type = 'date';
    evDateInput.className = 'mm-nimi-input';
    evDateInput.value = new Date().toISOString().slice(0, 10);
    evDateInput.required = true;

    const evAddBtn = document.createElement('button');
    evAddBtn.type = 'submit';
    evAddBtn.className = 'mm-nimi-btn mm-nimi-btn--secondary';
    evAddBtn.textContent = 'Add Event';

    addForm.append(evTitleInput, evDateInput, evAddBtn);
    addForm.addEventListener('submit', (e) => {
      e.preventDefault();
      const titleVal = evTitleInput.value.trim();
      const dateVal = evDateInput.value.trim();
      if (!titleVal || !dateVal) return;
      const newEv: MirrorLocalEvent = {
        id: `evt-${Date.now()}`,
        title: titleVal,
        dateIso: dateVal,
        fullDay: true,
        symbol: 'calendar-check',
      };
      applyPartial((d) => {
        d.customEvents = [newEv, ...d.customEvents].slice(0, 40);
      });
    });
    agendaSection.appendChild(addForm);

    if (settings.customEvents.length > 0) {
      const list = document.createElement('ul');
      list.className = 'mm-nimi-event-list';
      for (const ev of settings.customEvents) {
        const li = document.createElement('li');
        li.className = 'mm-nimi-event-item';
        const span = document.createElement('span');
        span.textContent = `${ev.dateIso} · ${ev.title}`;
        const del = document.createElement('button');
        del.type = 'button';
        del.className = 'mm-nimi-link-btn';
        del.textContent = 'Remove';
        del.addEventListener('click', () => {
          applyPartial((d) => {
            d.customEvents = d.customEvents.filter((item) => item.id !== ev.id);
          });
        });
        li.append(span, del);
        list.appendChild(li);
      }
      agendaSection.appendChild(list);
    }
    panel.appendChild(agendaSection);

    // Export config.js & Reset
    const footerActions = document.createElement('div');
    footerActions.className = 'mm-nimi-actions';

    const exportBtn = document.createElement('button');
    exportBtn.type = 'button';
    exportBtn.className = 'mm-nimi-btn mm-nimi-btn--secondary';
    exportBtn.textContent = 'Export config.js';
    exportBtn.addEventListener('click', () => {
      const blob = new Blob([exportMagicMirrorConfigJs(this.deps.getSettings())], {
        type: 'application/javascript;charset=utf-8',
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'config.js';
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    });

    const resetBtn = document.createElement('button');
    resetBtn.type = 'button';
    resetBtn.className = 'mm-nimi-btn mm-nimi-btn--ghost';
    resetBtn.textContent = 'Reset Defaults';
    resetBtn.addEventListener('click', () => {
      const defaults = createDefaultMirrorSettings();
      saveMirrorSettings(defaults);
      void this.deps.onApplySettings(defaults).then(() => this.renderSetupPanel());
    });

    footerActions.append(exportBtn, resetBtn);
    panel.appendChild(footerActions);
  }

  private createSelectField(
    label: string,
    currentValue: string,
    options: Array<{ value: string; label: string }>,
    onChange: (value: string) => void,
  ): HTMLElement {
    const wrap = document.createElement('div');
    wrap.className = 'mm-nimi-field';
    const lbl = document.createElement('label');
    lbl.className = 'mm-nimi-label';
    lbl.textContent = label;
    const select = document.createElement('select');
    select.className = 'mm-nimi-select';
    for (const opt of options) {
      const el = document.createElement('option');
      el.value = opt.value;
      el.textContent = opt.label;
      if (opt.value === currentValue) el.selected = true;
      select.appendChild(el);
    }
    select.addEventListener('change', () => onChange(select.value));
    wrap.append(lbl, select);
    return wrap;
  }

  setOpen(open: boolean): void {
    this.drawerOpen = open;
    this.drawerEl.hidden = !open;
    this.backdropEl.hidden = !open;
    this.toggleBtn.setAttribute('aria-expanded', String(open));
    if (open && this.activeTab === 'setup') {
      this.renderSetupPanel();
    }
  }

  private switchTab(tab: 'companion' | 'setup'): void {
    this.activeTab = tab;
    this.tabCompanionBtn.classList.toggle('is-active', tab === 'companion');
    this.tabSetupBtn.classList.toggle('is-active', tab === 'setup');
    this.companionPanel.hidden = tab !== 'companion';
    this.setupPanel.hidden = tab !== 'setup';
    if (tab === 'setup') {
      this.renderSetupPanel();
    }
  }

  private syncCompanionUi(): void {
    for (const [id, btn] of this.modeButtons.entries()) {
      btn.classList.toggle('is-selected', id === this.mode);
    }

    this.generateBtn.disabled = this.isGenerating;
    this.cancelBtn.disabled = !this.isGenerating;
    this.cancelBtn.hidden = !this.isGenerating;

    if (this.errorMessage) {
      this.errorEl.textContent = this.errorMessage;
      this.errorEl.hidden = false;
    } else {
      this.errorEl.textContent = '';
      this.errorEl.hidden = true;
    }

    if (this.statusNotice) {
      this.statusEl.textContent = this.statusNotice;
      this.statusEl.hidden = false;
    } else {
      this.statusEl.textContent = '';
      this.statusEl.hidden = true;
    }

    this.outputEl.setAttribute('data-briefing-status', this.briefingStatus);

    if (this.briefingText) {
      this.outputEl.textContent = this.briefingText;
      this.outputEl.classList.remove('is-empty');
    } else {
      this.outputEl.textContent = this.isGenerating
        ? 'Listening to your mirror context…'
        : 'Select Refresh AI Briefing to craft a calm mirror summary from your live time, weather, and schedule.';
      this.outputEl.classList.add('is-empty');
    }

    this.clearNoteBtn.disabled = !this.briefingText || this.isGenerating;
    this.speakBtn.disabled =
      this.briefingStatus !== 'completed'
      || !this.briefingText.trim()
      || this.isGenerating
      || this.isSynthesizingVoice;
    this.stopAudioBtn.hidden = !this.isSynthesizingVoice && !this.audioUrl;

    if (this.isSynthesizingVoice) {
      this.audioStatusEl.textContent = 'Synthesizing spoken briefing…';
    } else if (this.audioUrl) {
      this.audioStatusEl.textContent = 'Playing spoken mirror briefing.';
    } else {
      this.audioStatusEl.textContent = 'Reads your latest mirror briefing calmly aloud.';
    }
  }

  private restoreMirrorGlassAfterIncomplete(
    priorCompleted: { text: string; updatedAt: string | null; mode: CompanionMode } | null,
    incompleteStatus: 'canceled' | 'truncated' | 'error',
  ): void {
    if (priorCompleted) {
      setCompanionDisplayState({
        text: priorCompleted.text,
        mode: priorCompleted.mode,
        status: 'completed',
        streaming: false,
        updatedAt: priorCompleted.updatedAt,
        visibleOnMirror: this.showOnMirror,
      });
      return;
    }
    setCompanionDisplayState({
      text: '',
      status: incompleteStatus,
      streaming: false,
      updatedAt: null,
      visibleOnMirror: this.showOnMirror,
    });
  }

  private async handleGenerateBriefing(): Promise<void> {
    if (this.isGenerating) return;
    const runEpoch = this.sessionEpoch;
    this.errorMessage = '';
    this.statusNotice = '';
    this.isGenerating = true;
    this.briefingAbort = new AbortController();
    const signal = this.briefingAbort.signal;

    const priorCompleted = this.briefingStatus === 'completed' && this.briefingText.trim()
      ? {
          text: this.briefingText,
          updatedAt: getCompanionDisplayState().updatedAt,
          mode: getCompanionDisplayState().mode,
        }
      : this.completedBriefingSnapshot;

    this.briefingStatus = 'streaming';
    this.syncCompanionUi();

    const context = this.deps.getContextSnapshot();
    let streamedAny = false;

    const result = await streamMirrorBriefing({
      mode: this.mode,
      context,
      userPrompt: this.promptText,
      signal,
      onDelta: (_delta, accumulated) => {
        if (runEpoch !== this.sessionEpoch || signal.aborted) return;
        streamedAny = true;
        this.briefingText = accumulated;
        this.briefingStatus = 'streaming';
        setCompanionDisplayState({
          text: accumulated,
          mode: this.mode,
          status: 'streaming',
          streaming: true,
          updatedAt: null,
          visibleOnMirror: this.showOnMirror,
        });
        this.syncCompanionUi();
      },
    });

    if (runEpoch !== this.sessionEpoch) {
      return;
    }

    this.isGenerating = false;
    this.briefingAbort = null;

    if (result.status === 'connection-required') {
      // Nimi Center opens with contextual guidance; preserve prior completed text with zero error noise.
      this.briefingText = priorCompleted?.text ?? '';
      this.briefingStatus = priorCompleted ? 'completed' : 'idle';
      this.statusNotice = '';
      if (priorCompleted) {
        setCompanionDisplayState({
          text: priorCompleted.text,
          mode: priorCompleted.mode,
          status: 'completed',
          streaming: false,
          updatedAt: priorCompleted.updatedAt,
          visibleOnMirror: this.showOnMirror,
        });
      } else {
        setCompanionDisplayState({ text: '', status: 'idle', streaming: false, updatedAt: null });
      }
      this.syncCompanionUi();
      return;
    }

    if (result.status === 'canceled') {
      // Canceled briefings NEVER masquerade as complete briefings on the mirror glass or drawer.
      this.restoreMirrorGlassAfterIncomplete(priorCompleted, 'canceled');
      if (streamedAny && result.text) {
        this.briefingText = result.text;
        this.briefingStatus = 'canceled';
        this.statusNotice = 'Briefing canceled before completion — partial text is not complete.';
      } else if (priorCompleted) {
        this.briefingText = priorCompleted.text;
        this.briefingStatus = 'completed';
        this.statusNotice = 'Briefing refresh canceled; previous briefing kept.';
      } else {
        this.briefingText = '';
        this.briefingStatus = 'canceled';
        this.statusNotice = 'Briefing canceled.';
      }
      this.syncCompanionUi();
      return;
    }

    if (result.status === 'truncated') {
      // Truncated responses NEVER masquerade as complete briefings.
      this.restoreMirrorGlassAfterIncomplete(priorCompleted, 'truncated');
      this.briefingText = result.text;
      this.briefingStatus = 'truncated';
      this.errorMessage = result.message;
      this.statusNotice = 'Incomplete briefing (truncated) — refresh to generate a complete briefing.';
      this.syncCompanionUi();
      return;
    }

    if (result.status === 'error') {
      this.restoreMirrorGlassAfterIncomplete(priorCompleted, 'error');
      this.errorMessage = result.message;
      if (priorCompleted) {
        this.briefingText = priorCompleted.text;
        this.briefingStatus = 'completed';
      } else {
        this.briefingText = '';
        this.briefingStatus = 'error';
      }
      this.syncCompanionUi();
      return;
    }

    const timestamp = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    this.briefingText = result.text;
    this.briefingStatus = 'completed';
    this.statusNotice = '';
    if (result.viewKey) {
      this.briefingOwnerViewKey = result.viewKey;
    }
    this.completedBriefingSnapshot = {
      text: result.text,
      updatedAt: timestamp,
      mode: this.mode,
    };
    setCompanionDisplayState({
      text: this.briefingText,
      mode: this.mode,
      status: 'completed',
      streaming: false,
      updatedAt: timestamp,
      visibleOnMirror: this.showOnMirror,
    });
    this.syncCompanionUi();
  }

  private handleCancelGeneration(): void {
    if (!this.briefingAbort) return;
    this.briefingAbort.abort();
    this.briefingAbort = null;
  }

  private async handleSpeakBriefing(): Promise<void> {
    if (this.isSynthesizingVoice || this.briefingStatus !== 'completed' || !this.briefingText.trim()) return;
    const runEpoch = this.sessionEpoch;
    this.errorMessage = '';
    this.revokeAudioUrl();
    this.isSynthesizingVoice = true;
    this.voiceAbort = new AbortController();
    this.syncCompanionUi();

    const result = await synthesizeMirrorBriefingVoice({
      text: this.briefingText,
      language: this.deps.getSettings().language,
      signal: this.voiceAbort.signal,
    });

    if (runEpoch !== this.sessionEpoch) {
      return;
    }

    this.isSynthesizingVoice = false;
    this.voiceAbort = null;

    if (result.status === 'connection-required' || result.status === 'canceled') {
      this.syncCompanionUi();
      return;
    }

    if (result.status === 'error') {
      this.errorMessage = result.message;
      this.syncCompanionUi();
      return;
    }

    const audioBytes = new Uint8Array(result.bytes.byteLength);
    audioBytes.set(result.bytes);
    const blob = new Blob([audioBytes.buffer], { type: result.mimeType });
    this.audioUrl = URL.createObjectURL(blob);
    const audio = new Audio(this.audioUrl);
    this.audioEl = audio;
    audio.addEventListener('ended', () => {
      if (this.audioEl === audio) {
        this.revokeAudioUrl();
      }
    });
    this.syncCompanionUi();
    try {
      await audio.play();
    } catch {
      // Browser autoplay policy may require manual interaction; keep audio ready.
    }
  }

  isRevocationLatched(): boolean {
    return this.revocationLatched;
  }

  dispose(): void {
    this.abortInFlightOnly();
    this.revokeAudioUrl();
    this.detachLifecycle?.();
    this.detachLifecycle = null;
  }
}
