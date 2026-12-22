import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  NimiAppScope,
  NimiAppSessionSnapshot,
  NimiRequireRuntimeResult,
  NimiShellElement,
  NimiShellSlotState,
} from '@nimiplatform/app-shell';
import type { MirrorContextSnapshot } from '../mirror/runtime';
import {
  createDefaultMirrorSettings,
  loadMirrorSettings,
  MIRROR_SETTINGS_STORAGE_KEY,
  type MirrorSettings,
} from '../mirror/config';

const mockRequireNimiRuntime = vi.fn();
const mockGetNimiShell = vi.fn();

vi.mock('@nimiplatform/app-shell', () => ({
  NIMI_CONNECTION_REQUIRED_REASON_CODE: 'NIMI_CONNECTION_REQUIRED',
  isNimiConnectionRequiredResult: (value: unknown) =>
    Boolean(
      value
      && typeof value === 'object'
      && (value as { ok?: boolean; reasonCode?: string }).ok === false
      && (value as { reasonCode?: string }).reasonCode === 'NIMI_CONNECTION_REQUIRED',
    ),
  isNimiSlotReady: (slot: NimiShellSlotState | null | undefined) => slot?.ready === true,
  requireNimiRuntime: (...args: unknown[]) => mockRequireNimiRuntime(...args),
  getNimiShell: (...args: unknown[]) => mockGetNimiShell(...args),
}));

import { CompanionDrawerController } from './companion-drawer';
import {
  attachPassiveNimiShellLifecycle,
  isCompanionSlotReady,
  isNimiSnapshotRevoked,
  isTransientNimiScopeLoss,
  resolveStableViewKey,
  streamMirrorBriefing,
  synthesizeMirrorBriefingVoice,
} from './companion-service';
import {
  getCompanionDisplayState,
  registerMmmNimiCompanionModule,
  setCompanionDisplayState,
} from './mmm-nimi-companion';

function makeContext(): MirrorContextSnapshot {
  return {
    formattedDate: 'Friday, December 18, 2026',
    formattedTime: '08:15',
    timeOfDay: 'morning',
    language: 'en',
    units: 'metric',
    locationName: 'New York',
    weatherSummary: '18°C, partly cloudy in New York',
    upcomingEvents: ['Winter Solstice', 'Morning Standup'],
    activeModules: [
      { name: 'clock', position: 'top_left' },
      { name: 'calendar', position: 'top_left' },
      { name: 'weather', position: 'top_right' },
      { name: 'compliments', position: 'lower_third' },
      { name: 'MMM-Nimi-Companion', position: 'bottom_bar' },
    ],
  };
}

function makeFakeShell(
  initialScope: NimiAppScope | null = null,
  initialSnapshot: NimiAppSessionSnapshot | null = null,
): NimiShellElement & {
  _scope: NimiAppScope | null;
  _snapshot: NimiAppSessionSnapshot | null;
  _slots: Record<string, Partial<NimiShellSlotState>>;
} {
  const el = document.createElement('div') as unknown as NimiShellElement & {
    _scope: NimiAppScope | null;
    _snapshot: NimiAppSessionSnapshot | null;
    _slots: Record<string, Partial<NimiShellSlotState>>;
  };
  el._scope = initialScope;
  el._snapshot = initialSnapshot;
  el._slots = {};
  Object.defineProperty(el, 'scope', {
    get: () => el._scope,
    configurable: true,
  });
  Object.defineProperty(el, 'snapshot', {
    get: () => el._snapshot,
    configurable: true,
  });
  (el as unknown as { getSlotState: (slotId: string) => unknown }).getSlotState = (slotId: string) =>
    el._slots[slotId] ?? null;
  return el;
}

function makeSnapshot(
  overrides: Partial<NimiAppSessionSnapshot> = {},
): NimiAppSessionSnapshot {
  return {
    webView: null,
    pendingRevocation: false,
    identity: { status: 'signed-out' },
    runtime: { status: 'disconnected' },
    busy: 'none',
    issue: null,
    revoked: false,
    view: null,
    ...overrides,
  };
}

describe('MagicMirror² Nimi Companion adapter', () => {
  let fakeShell: ReturnType<typeof makeFakeShell>;
  let mountRoot: HTMLDivElement;

  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
    document.body.innerHTML = '';
    mountRoot = document.createElement('div');
    document.body.appendChild(mountRoot);
    fakeShell = makeFakeShell(null);
    mockGetNimiShell.mockReturnValue(fakeShell);
    setCompanionDisplayState({
      text: '',
      status: 'idle',
      streaming: false,
      updatedAt: null,
      visibleOnMirror: true,
    });
  });

  it('starts passively without calling requireNimiRuntime or adding status banners', () => {
    const controller = new CompanionDrawerController({
      mountRoot,
      getSettings: () => createDefaultMirrorSettings(),
      getContextSnapshot: () => makeContext(),
      onApplySettings: async () => {},
    });

    expect(mockRequireNimiRuntime).not.toHaveBeenCalled();

    const trigger = mountRoot.querySelector<HTMLButtonElement>('[data-testid="nimi-mirror-companion-btn"]');
    const generateBtn = mountRoot.querySelector<HTMLButtonElement>('[data-testid="nimi-briefing-generate-btn"]');
    const speakBtn = mountRoot.querySelector<HTMLButtonElement>('[data-testid="nimi-briefing-speak-btn"]');

    expect(trigger).not.toBeNull();
    expect(generateBtn?.textContent).toBe('Refresh AI Briefing');
    expect(speakBtn?.textContent).toBe('Speak Briefing');
    expect(mountRoot.textContent).not.toMatch(/guest mode|connected|disconnected/i);

    controller.dispose();
  });

  it('handles NIMI_CONNECTION_REQUIRED quietly without mutating button labels or showing error alerts', async () => {
    mockRequireNimiRuntime.mockResolvedValueOnce({
      ok: false,
      reason: 'signed-out',
      reasonCode: 'NIMI_CONNECTION_REQUIRED',
      prompted: true,
      slotId: 'companion',
    } satisfies NimiRequireRuntimeResult);

    setCompanionDisplayState({ text: 'Existing serene morning note.', updatedAt: '08:00' });

    const controller = new CompanionDrawerController({
      mountRoot,
      getSettings: () => createDefaultMirrorSettings(),
      getContextSnapshot: () => makeContext(),
      onApplySettings: async () => {},
    });

    const generateBtn = mountRoot.querySelector<HTMLButtonElement>('[data-testid="nimi-briefing-generate-btn"]')!;
    generateBtn.click();
    await vi.waitFor(() => {
      expect(mockRequireNimiRuntime).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'ai',
          slotId: 'companion',
        }),
      );
    });

    await new Promise((r) => setTimeout(r, 10));

    const alertEl = mountRoot.querySelector<HTMLDivElement>('[role="alert"]')!;
    const outputEl = mountRoot.querySelector<HTMLDivElement>('[data-testid="nimi-briefing-output"]')!;

    expect(alertEl.hidden).toBe(true);
    expect(generateBtn.textContent).toBe('Refresh AI Briefing');
    expect(outputEl.textContent).toBe('Existing serene morning note.');

    controller.dispose();
  });

  it('streams companion text deltas into UI and updates MMM-Nimi-Companion display state', async () => {
    const scopeAbort = new AbortController();
    const cancelSpy = vi.fn().mockResolvedValue(undefined);

    const mockStream = {
      cancel: cancelSpy,
      async *[Symbol.asyncIterator]() {
        yield { type: 'delta', sequence: '1', traceId: 't1', itemIndex: 0, text: 'Good morning. ' };
        yield { type: 'delta', sequence: '2', traceId: 't1', itemIndex: 0, text: 'Skies are mild at 18°C.' };
        yield { type: 'completed', sequence: '3', traceId: 't1', finishReason: 'stop' };
      },
    };

    const scope = {
      signal: scopeAbort.signal,
      viewKey: 'v1',
      features: { modelSettings: true, localAgents: false, agentManagement: false },
      client: {
        ai: {
          text: {
            streamTurn: vi.fn().mockResolvedValue(mockStream),
          },
        },
      },
    } as unknown as NimiAppScope;

    mockRequireNimiRuntime.mockResolvedValueOnce({ ok: true, scope });

    const controller = new CompanionDrawerController({
      mountRoot,
      getSettings: () => createDefaultMirrorSettings(),
      getContextSnapshot: () => makeContext(),
      onApplySettings: async () => {},
    });

    const generateBtn = mountRoot.querySelector<HTMLButtonElement>('[data-testid="nimi-briefing-generate-btn"]')!;
    const outputEl = mountRoot.querySelector<HTMLDivElement>('[data-testid="nimi-briefing-output"]')!;

    generateBtn.click();

    await vi.waitFor(() => {
      expect(outputEl.textContent).toBe('Good morning. Skies are mild at 18°C.');
    });

    expect(getCompanionDisplayState().text).toBe('Good morning. Skies are mild at 18°C.');
    expect(getCompanionDisplayState().streaming).toBe(false);
    expect(cancelSpy).not.toHaveBeenCalled();

    controller.dispose();
  });

  it('preserves existing completed briefing on transient disconnect while marking interrupted in-flight streams incomplete', async () => {
    const scopeAbort = new AbortController();
    const cancelSpy = vi.fn().mockResolvedValue(undefined);
    const gate = { release: () => {} };

    const mockStream = {
      cancel: cancelSpy,
      async *[Symbol.asyncIterator]() {
        yield { type: 'delta', sequence: '1', traceId: 't2', itemIndex: 0, text: 'Partial draft ' };
        await new Promise<void>((resolve) => {
          gate.release = resolve;
        });
        yield { type: 'delta', sequence: '2', traceId: 't2', itemIndex: 0, text: 'Should not arrive.' };
      },
    };

    const scope = {
      signal: scopeAbort.signal,
      viewKey: 'v1',
      features: { modelSettings: true, localAgents: false, agentManagement: false },
      client: {
        ai: {
          text: {
            streamTurn: vi.fn().mockResolvedValue(mockStream),
          },
        },
      },
    } as unknown as NimiAppScope;

    setCompanionDisplayState({
      text: 'Prior completed morning briefing.',
      status: 'completed',
      updatedAt: '08:00',
    });

    mockRequireNimiRuntime.mockResolvedValueOnce({ ok: true, scope });

    const controller = new CompanionDrawerController({
      mountRoot,
      getSettings: () => createDefaultMirrorSettings(),
      getContextSnapshot: () => makeContext(),
      onApplySettings: async () => {},
    });

    const generateBtn = mountRoot.querySelector<HTMLButtonElement>('[data-testid="nimi-briefing-generate-btn"]')!;
    const speakBtn = mountRoot.querySelector<HTMLButtonElement>('[data-testid="nimi-briefing-speak-btn"]')!;
    const outputEl = mountRoot.querySelector<HTMLDivElement>('[data-testid="nimi-briefing-output"]')!;
    const statusEl = mountRoot.querySelector<HTMLDivElement>('[data-testid="nimi-briefing-status"]')!;

    // First verify idle transient disconnect preserves prior completed briefing intact.
    fakeShell.dispatchEvent(
      new CustomEvent('nimi:scope-change', {
        detail: { scope: null, viewKey: 'v1', retained: true, reason: 'transient-disconnect' },
      }),
    );
    expect(outputEl.textContent).toBe('Prior completed morning briefing.');
    expect(outputEl.getAttribute('data-briefing-status')).toBe('completed');
    expect(getCompanionDisplayState().text).toBe('Prior completed morning briefing.');
    expect(getCompanionDisplayState().status).toBe('completed');

    // Now start streaming and trigger a transient disconnect mid-stream.
    generateBtn.click();

    await vi.waitFor(() => {
      expect(outputEl.textContent).toBe('Partial draft ');
    });

    fakeShell.dispatchEvent(
      new CustomEvent('nimi:scope-change', {
        detail: { scope: null, viewKey: 'v1', retained: true, reason: 'transient-disconnect' },
      }),
    );
    gate.release();

    await vi.waitFor(() => {
      expect(cancelSpy).toHaveBeenCalledTimes(1);
      expect(outputEl.getAttribute('data-briefing-status')).toBe('canceled');
    });

    // Interrupted partial text MUST NEVER masquerade as complete!
    expect(statusEl.hidden).toBe(false);
    expect(statusEl.textContent).toMatch(/canceled/i);
    expect(speakBtn.disabled).toBe(true);
    // Mirror glass restores prior completed briefing rather than showing partial fragment.
    expect(getCompanionDisplayState().text).toBe('Prior completed morning briefing.');
    expect(getCompanionDisplayState().status).toBe('completed');
    expect(getCompanionDisplayState().updatedAt).toBe('08:00');

    controller.dispose();
  });

  it('never lets canceled or truncated AI briefings masquerade as complete briefings', async () => {
    const scopeAbort = new AbortController();
    const cancelSpy = vi.fn().mockResolvedValue(undefined);
    const gate = { release: () => {} };

    const canceledStream = {
      cancel: cancelSpy,
      async *[Symbol.asyncIterator]() {
        yield { type: 'delta', sequence: '1', traceId: 't-cancel', itemIndex: 0, text: 'Half-written note' };
        await new Promise<void>((resolve) => {
          gate.release = resolve;
        });
      },
    };

    const lengthTruncatedStream = {
      cancel: vi.fn().mockResolvedValue(undefined),
      async *[Symbol.asyncIterator]() {
        yield { type: 'delta', sequence: '1', traceId: 't-len', itemIndex: 0, text: 'Cut off mid-sent' };
        yield { type: 'completed', sequence: '2', traceId: 't-len', finishReason: 'length' };
      },
    };

    const prematureEndStream = {
      cancel: vi.fn().mockResolvedValue(undefined),
      async *[Symbol.asyncIterator]() {
        yield { type: 'delta', sequence: '1', traceId: 't-eof', itemIndex: 0, text: 'Dropped before terminal' };
      },
    };

    const streamTurn = vi.fn()
      .mockResolvedValueOnce(canceledStream)
      .mockResolvedValueOnce(lengthTruncatedStream)
      .mockResolvedValueOnce(prematureEndStream);

    const scope = {
      signal: scopeAbort.signal,
      viewKey: 'v1',
      features: { modelSettings: true, localAgents: false, agentManagement: false },
      client: { ai: { text: { streamTurn } } },
    } as unknown as NimiAppScope;

    mockRequireNimiRuntime.mockResolvedValue({ ok: true, scope });

    const controller = new CompanionDrawerController({
      mountRoot,
      getSettings: () => createDefaultMirrorSettings(),
      getContextSnapshot: () => makeContext(),
      onApplySettings: async () => {},
    });

    const generateBtn = mountRoot.querySelector<HTMLButtonElement>('[data-testid="nimi-briefing-generate-btn"]')!;
    const cancelBtn = mountRoot.querySelector<HTMLButtonElement>('[data-testid="nimi-briefing-cancel-btn"]')!;
    const speakBtn = mountRoot.querySelector<HTMLButtonElement>('[data-testid="nimi-briefing-speak-btn"]')!;
    const outputEl = mountRoot.querySelector<HTMLDivElement>('[data-testid="nimi-briefing-output"]')!;
    const statusEl = mountRoot.querySelector<HTMLDivElement>('[data-testid="nimi-briefing-status"]')!;
    const alertEl = mountRoot.querySelector<HTMLDivElement>('[role="alert"]')!;

    // 1. Mid-stream cancel without prior completed briefing
    generateBtn.click();
    await vi.waitFor(() => {
      expect(cancelBtn.disabled).toBe(false);
    });
    cancelBtn.click();
    gate.release();

    await vi.waitFor(() => {
      expect(outputEl.getAttribute('data-briefing-status')).toBe('canceled');
    });
    expect(statusEl.hidden).toBe(false);
    expect(speakBtn.disabled).toBe(true);
    expect(getCompanionDisplayState().status).toBe('canceled');
    expect(getCompanionDisplayState().text).toBe('');
    expect(getCompanionDisplayState().updatedAt).toBeNull();

    // 2. Truncated by finishReason === 'length'
    generateBtn.click();
    await vi.waitFor(() => {
      expect(outputEl.getAttribute('data-briefing-status')).toBe('truncated');
    });
    expect(alertEl.hidden).toBe(false);
    expect(alertEl.textContent).toMatch(/truncated/i);
    expect(statusEl.hidden).toBe(false);
    expect(speakBtn.disabled).toBe(true);
    expect(getCompanionDisplayState().status).toBe('truncated');
    expect(getCompanionDisplayState().text).toBe('');

    // 3. Premature EOF without completed event
    generateBtn.click();
    await vi.waitFor(() => {
      expect(alertEl.textContent).toMatch(/ended before completion/i);
    });
    expect(outputEl.getAttribute('data-briefing-status')).toBe('truncated');
    expect(speakBtn.disabled).toBe(true);
    expect(getCompanionDisplayState().status).toBe('truncated');
    expect(getCompanionDisplayState().text).toBe('');

    // Also verify MMM-Nimi-Companion module DOM hides non-completed states on the mirror glass.
    const registered: Record<string, { getDom: () => HTMLElement }> = {};
    (globalThis as Record<string, unknown>).Module = {
      register: (name: string, def: { getDom: () => HTMLElement }) => {
        registered[name] = def;
      },
    };
    registerMmmNimiCompanionModule();
    setCompanionDisplayState({ text: 'Leaked partial', status: 'truncated', streaming: false, updatedAt: null });
    const mirrorDom = registered['MMM-Nimi-Companion'].getDom();
    expect(mirrorDom.classList.contains('mmm-nimi-companion--idle')).toBe(true);
    expect(mirrorDom.textContent).toBe('');

    controller.dispose();
  });

  it('rejects empty completed stream outputs as errors instead of faking completion', async () => {
    const scopeAbort = new AbortController();
    const emptyStream = {
      cancel: vi.fn().mockResolvedValue(undefined),
      async *[Symbol.asyncIterator]() {
        yield { type: 'completed', sequence: '1', traceId: 't-empty', finishReason: 'stop' };
      },
    };
    const scope = {
      signal: scopeAbort.signal,
      viewKey: 'v1',
      features: { modelSettings: true, localAgents: false, agentManagement: false },
      client: { ai: { text: { streamTurn: vi.fn().mockResolvedValue(emptyStream) } } },
    } as unknown as NimiAppScope;
    mockRequireNimiRuntime.mockResolvedValueOnce({ ok: true, scope });

    const res = await streamMirrorBriefing({
      mode: 'briefing',
      context: makeContext(),
    });
    expect(res.status).toBe('error');
  });

  it('cancels an active briefing stream when clicking Cancel and surfaces stream failure errors cleanly', async () => {
    const scopeAbort = new AbortController();
    const cancelSpy = vi.fn().mockResolvedValue(undefined);
    const gate = { release: () => {} };

    const slowStream = {
      cancel: cancelSpy,
      async *[Symbol.asyncIterator]() {
        yield { type: 'delta', sequence: '1', traceId: 't3', itemIndex: 0, text: 'Starting briefing…' };
        await new Promise<void>((resolve) => {
          gate.release = resolve;
        });
      },
    };

    const failingStream = {
      cancel: vi.fn().mockResolvedValue(undefined),
      async *[Symbol.asyncIterator]() {
        yield {
          type: 'failed',
          sequence: '1',
          traceId: 't4',
          reasonCode: 'MODEL_UNAVAILABLE',
          actionHint: 'Selected text model is temporarily unavailable.',
        };
      },
    };

    const streamTurn = vi.fn()
      .mockResolvedValueOnce(slowStream)
      .mockResolvedValueOnce(failingStream);

    const scope = {
      signal: scopeAbort.signal,
      viewKey: 'v1',
      features: { modelSettings: true, localAgents: false, agentManagement: false },
      client: { ai: { text: { streamTurn } } },
    } as unknown as NimiAppScope;

    mockRequireNimiRuntime.mockResolvedValue({ ok: true, scope });

    const controller = new CompanionDrawerController({
      mountRoot,
      getSettings: () => createDefaultMirrorSettings(),
      getContextSnapshot: () => makeContext(),
      onApplySettings: async () => {},
    });

    const generateBtn = mountRoot.querySelector<HTMLButtonElement>('[data-testid="nimi-briefing-generate-btn"]')!;
    const cancelBtn = mountRoot.querySelector<HTMLButtonElement>('[data-testid="nimi-briefing-cancel-btn"]')!;
    const alertEl = mountRoot.querySelector<HTMLDivElement>('[role="alert"]')!;

    generateBtn.click();
    await vi.waitFor(() => {
      expect(cancelBtn.disabled).toBe(false);
    });

    cancelBtn.click();
    gate.release();

    await vi.waitFor(() => {
      expect(cancelSpy).toHaveBeenCalledTimes(1);
      expect(generateBtn.disabled).toBe(false);
    });

    // Next attempt yields a failed stream event -> visible alert notice
    generateBtn.click();
    await vi.waitFor(() => {
      expect(alertEl.hidden).toBe(false);
      expect(alertEl.textContent).toContain('temporarily unavailable');
    });

    controller.dispose();
  });

  it('synthesizes optional spoken briefing via voice slot scenarioJobs and returns audio bytes', async () => {
    const scopeAbort = new AbortController();
    const audioBytes = new Uint8Array([0x49, 0x44, 0x33, 0x03]);
    const submitSpy = vi.fn().mockResolvedValue({
      job: {
        jobId: 'job-voice-1',
        scenarioType: 'speech-synthesize',
        status: 'running',
        artifacts: [],
      },
    });
    const subscribeSpy = vi.fn().mockResolvedValue({
      cancel: vi.fn().mockResolvedValue(undefined),
      async *[Symbol.asyncIterator]() {
        yield {
          eventType: 'completed',
          sequence: '1',
          traceId: 'tv1',
          timestamp: null,
          job: {
            jobId: 'job-voice-1',
            scenarioType: 'speech-synthesize',
            status: 'completed',
            artifacts: [
              {
                artifactId: 'art-1',
                mimeType: 'audio/mpeg',
                bytes: audioBytes,
                sizeBytes: audioBytes.byteLength,
              },
            ],
          },
        };
      },
    });

    const scope = {
      signal: scopeAbort.signal,
      viewKey: 'v1',
      features: { modelSettings: true, localAgents: false, agentManagement: false },
      client: {
        ai: {
          scenarioJobs: {
            submit: submitSpy,
            subscribe: subscribeSpy,
            get: vi.fn(),
            cancel: vi.fn().mockResolvedValue({}),
          },
          artifacts: {
            read: vi.fn(),
          },
        },
      },
    } as unknown as NimiAppScope;

    mockRequireNimiRuntime.mockResolvedValueOnce({ ok: true, scope });

    const res = await synthesizeMirrorBriefingVoice({
      text: 'Good morning. Clear skies ahead.',
      language: 'en',
    });

    expect(mockRequireNimiRuntime).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'ai',
        slotId: 'voice',
      }),
    );
    expect(submitSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'speech-synthesize',
        text: 'Good morning. Clear skies ahead.',
        language: 'en',
        audioFormat: 'mp3',
        emotion: 'calm',
        timingMode: 'none',
        voiceRenderHints: null,
      }),
      { selection: { slotId: 'voice' } },
    );
    expect(res).toEqual({
      status: 'completed',
      bytes: audioBytes,
      mimeType: 'audio/mpeg',
    });
  });

  it('invokes lifecycle callbacks accurately for 0.27 retained/reason, explicit signed-out, and cross-account viewKey switches', async () => {
    expect(isTransientNimiScopeLoss({ retained: true, reason: 'transient-disconnect' })).toBe(true);
    expect(isTransientNimiScopeLoss({ retained: false, reason: 'signed-out' })).toBe(false);
    expect(isTransientNimiScopeLoss({ retained: false, reason: 'revoked' })).toBe(false);
    expect(isTransientNimiScopeLoss({ retained: false, reason: 'manual-disconnect' })).toBe(false);
    expect(isTransientNimiScopeLoss({ retained: false, reason: 'session-changed' })).toBe(false);

    const scopeAbortA = new AbortController();
    const scopeAbortB = new AbortController();
    const onTransientDisconnect = vi.fn();
    const onScopeAbort = vi.fn();
    const onRevoked = vi.fn();
    const onAccountChanged = vi.fn();

    const detach = attachPassiveNimiShellLifecycle(
      { onTransientDisconnect, onScopeAbort, onRevoked, onAccountChanged },
      fakeShell,
    );

    const scopeA = { signal: scopeAbortA.signal, viewKey: 'acct-a' } as unknown as NimiAppScope;
    const scopeB = { signal: scopeAbortB.signal, viewKey: 'acct-b' } as unknown as NimiAppScope;

    fakeShell.dispatchEvent(
      new CustomEvent('nimi:scope-change', {
        detail: { scope: scopeA, viewKey: 'acct-a', retained: false, reason: 'connected' },
      }),
    );
    scopeAbortA.abort();
    expect(onScopeAbort).toHaveBeenCalledTimes(1);

    // Transient disconnect -> transient handler only, NOT revoked
    fakeShell.dispatchEvent(
      new CustomEvent('nimi:scope-change', {
        detail: { scope: null, viewKey: 'acct-a', retained: true, reason: 'transient-disconnect' },
      }),
    );
    expect(onTransientDisconnect).toHaveBeenCalledTimes(1);
    expect(onRevoked).not.toHaveBeenCalled();

    // Cross-account viewKey switch (acct-a -> acct-b) -> triggers onAccountChanged
    fakeShell.dispatchEvent(
      new CustomEvent('nimi:scope-change', {
        detail: { scope: scopeB, viewKey: 'acct-b', retained: false, reason: 'connected' },
      }),
    );
    expect(onAccountChanged).toHaveBeenCalledWith('acct-b', 'acct-a');

    // Explicit signed-out -> triggers onRevoked (clears private state)
    fakeShell.dispatchEvent(
      new CustomEvent('nimi:scope-change', {
        detail: { scope: null, viewKey: null, retained: false, reason: 'signed-out' },
      }),
    );
    expect(onRevoked).toHaveBeenCalledTimes(1);

    fakeShell.dispatchEvent(new CustomEvent('nimi:disconnected', { detail: { retained: false, manual: true } }));
    expect(onRevoked).toHaveBeenCalledTimes(2);

    detach();
  });

  it('clears private AI briefing on explicit signed-out and cross-account switch while preserving local mirror settings', async () => {
    const scopeAbortA = new AbortController();
    const scopeAbortB = new AbortController();
    const completedStream = {
      cancel: vi.fn().mockResolvedValue(undefined),
      async *[Symbol.asyncIterator]() {
        yield { type: 'delta', sequence: '1', traceId: 't-acct-a', itemIndex: 0, text: 'Private briefing for Alice.' };
        yield { type: 'completed', sequence: '2', traceId: 't-acct-a', finishReason: 'stop' };
      },
    };
    const scopeA = {
      signal: scopeAbortA.signal,
      viewKey: 'alice',
      features: { modelSettings: true, localAgents: false, agentManagement: false },
      client: { ai: { text: { streamTurn: vi.fn().mockResolvedValue(completedStream) } } },
    } as unknown as NimiAppScope;
    const scopeB = {
      signal: scopeAbortB.signal,
      viewKey: 'bob',
      features: { modelSettings: true, localAgents: false, agentManagement: false },
      client: { ai: { text: { streamTurn: vi.fn() } } },
    } as unknown as NimiAppScope;

    mockRequireNimiRuntime.mockResolvedValue({ ok: true, scope: scopeA });

    let currentSettings: MirrorSettings = createDefaultMirrorSettings();
    currentSettings.locationName = 'Tokyo';
    window.localStorage.setItem(MIRROR_SETTINGS_STORAGE_KEY, JSON.stringify(currentSettings));

    const controller = new CompanionDrawerController({
      mountRoot,
      getSettings: () => currentSettings,
      getContextSnapshot: () => makeContext(),
      onApplySettings: async (next) => {
        currentSettings = next;
      },
    });

    const generateBtn = mountRoot.querySelector<HTMLButtonElement>('[data-testid="nimi-briefing-generate-btn"]')!;
    const outputEl = mountRoot.querySelector<HTMLDivElement>('[data-testid="nimi-briefing-output"]')!;

    generateBtn.click();
    await vi.waitFor(() => {
      expect(outputEl.textContent).toBe('Private briefing for Alice.');
    });

    // Cross-account switch to Bob must wipe Alice's AI briefing immediately
    fakeShell.dispatchEvent(
      new CustomEvent('nimi:scope-change', {
        detail: { scope: scopeB, viewKey: 'bob', retained: false, reason: 'connected' },
      }),
    );
    expect(getCompanionDisplayState().text).toBe('');
    expect(getCompanionDisplayState().status).toBe('idle');
    expect(outputEl.getAttribute('data-briefing-status')).toBe('idle');
    // Local device mirror settings stay intact
    expect(loadMirrorSettings().locationName).toBe('Tokyo');

    // Re-generate and test explicit signed-out clears AI state too
    const completedStream2 = {
      cancel: vi.fn().mockResolvedValue(undefined),
      async *[Symbol.asyncIterator]() {
        yield { type: 'delta', sequence: '1', traceId: 't-acct-a2', itemIndex: 0, text: 'Second private note.' };
        yield { type: 'completed', sequence: '2', traceId: 't-acct-a2', finishReason: 'stop' };
      },
    };
    (scopeA.client.ai.text.streamTurn as ReturnType<typeof vi.fn>).mockResolvedValueOnce(completedStream2);
    generateBtn.click();
    await vi.waitFor(() => {
      expect(outputEl.textContent).toBe('Second private note.');
    });

    fakeShell.dispatchEvent(
      new CustomEvent('nimi:scope-change', {
        detail: { scope: null, viewKey: null, retained: false, reason: 'signed-out' },
      }),
    );
    expect(getCompanionDisplayState().text).toBe('');
    expect(getCompanionDisplayState().status).toBe('idle');
    expect(loadMirrorSettings().locationName).toBe('Tokyo');

    controller.dispose();
  });

  it('uses official isNimiSlotReady before forwarding voiceId during spoken briefing synthesis', async () => {
    const scopeAbort = new AbortController();
    const audioBytes = new Uint8Array([0x49, 0x44, 0x33, 0x03]);
    const submitSpy = vi.fn().mockResolvedValue({
      job: {
        jobId: 'job-voice-2',
        scenarioType: 'speech-synthesize',
        status: 'completed',
        artifacts: [{ artifactId: 'a2', mimeType: 'audio/mpeg', bytes: audioBytes, sizeBytes: 4 }],
      },
    });
    const scope = {
      signal: scopeAbort.signal,
      viewKey: 'v1',
      features: { modelSettings: true, localAgents: false, agentManagement: false },
      client: {
        ai: {
          scenarioJobs: { submit: submitSpy, subscribe: vi.fn(), get: vi.fn(), cancel: vi.fn() },
          artifacts: { read: vi.fn() },
        },
      },
    } as unknown as NimiAppScope;

    mockRequireNimiRuntime.mockResolvedValue({ ok: true, scope });

    // Unready voice slot must NOT pass stale voiceId
    fakeShell._slots.voice = { slotId: 'voice', ready: false, voiceId: 'stale-voice' };
    expect(isCompanionSlotReady('voice', fakeShell)).toBe(false);
    await synthesizeMirrorBriefingVoice({ text: 'Calm skies.', language: 'en' });
    expect(submitSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({ voiceRef: null }),
      { selection: { slotId: 'voice' } },
    );

    // Ready voice slot forwards configured preset voiceId
    fakeShell._slots.voice = { slotId: 'voice', ready: true, voiceId: 'calm-en-1' };
    expect(isCompanionSlotReady('voice', fakeShell)).toBe(true);
    await synthesizeMirrorBriefingVoice({ text: 'Calm skies.', language: 'en' });
    expect(submitSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({ voiceRef: { type: 'preset', id: 'calm-en-1' } }),
      { selection: { slotId: 'voice' } },
    );
  });

  it('supports live module layout editing and reopen persistence without forcing Nimi login', async () => {
    let settings = createDefaultMirrorSettings();
    const appliedSnapshots: MirrorSettings[] = [];
    const controller = new CompanionDrawerController({
      mountRoot,
      getSettings: () => settings,
      getContextSnapshot: () => makeContext(),
      onApplySettings: async (next) => {
        settings = next;
        appliedSnapshots.push(next);
      },
    });

    // Open drawer and switch to Mirror Setup
    mountRoot.querySelector<HTMLButtonElement>('[data-testid="nimi-mirror-companion-btn"]')!.click();
    const setupTab = Array.from(mountRoot.querySelectorAll<HTMLButtonElement>('[role="tab"]'))
      .find((btn) => btn.textContent === 'Mirror Setup')!;
    setupTab.click();

    const checkboxes = Array.from(mountRoot.querySelectorAll<HTMLInputElement>('.mm-nimi-setup-group input[type="checkbox"]'));
    expect(checkboxes.length).toBeGreaterThanOrEqual(5);

    // Toggle two modules back-to-back quickly; both edits must persist cleanly without clobbering
    checkboxes[0].click(); // clock -> false
    checkboxes[2].click(); // weatherCurrent -> false

    await vi.waitFor(() => {
      expect(appliedSnapshots.length).toBe(2);
    });

    const reopened = loadMirrorSettings();
    expect(reopened.modules.clock).toBe(false);
    expect(reopened.modules.weatherCurrent).toBe(false);
    expect(reopened.modules.calendar).toBe(true);
    expect(mockRequireNimiRuntime).not.toHaveBeenCalled();

    controller.dispose();
  });

  it('aborts streamMirrorBriefing cleanly if signal is already aborted before requesting runtime', async () => {
    const controller = new AbortController();
    controller.abort();
    const res = await streamMirrorBriefing({
      mode: 'briefing',
      context: makeContext(),
      signal: controller.signal,
    });
    expect(res).toEqual({ status: 'canceled', text: '' });
    expect(mockRequireNimiRuntime).not.toHaveBeenCalled();
  });

  it('resolves unified stable viewKey across Hosted Web (web-1-1, connection-1 -> connection-2) and Desktop (scope-backed view) without comparing identity-1', async () => {
    const idAbort = new AbortController();
    const conn1Abort = new AbortController();
    const conn2Abort = new AbortController();
    const conn3Abort = new AbortController();
    const completedStream = {
      cancel: vi.fn().mockResolvedValue(undefined),
      async *[Symbol.asyncIterator]() {
        yield { type: 'delta', sequence: '1', traceId: 't-web', itemIndex: 0, text: 'Hosted web briefing for Alice.' };
        yield { type: 'completed', sequence: '2', traceId: 't-web', finishReason: 'stop' };
      },
    };
    const scopeConn1 = {
      signal: conn1Abort.signal,
      viewKey: 'connection-1',
      features: { modelSettings: true, localAgents: false, agentManagement: false },
      client: { ai: { text: { streamTurn: vi.fn().mockResolvedValue(completedStream) } } },
    } as unknown as NimiAppScope;
    const scopeConn2 = {
      signal: conn2Abort.signal,
      viewKey: 'connection-2',
      features: { modelSettings: true, localAgents: false, agentManagement: false },
      client: { ai: { text: { streamTurn: vi.fn() } } },
    } as unknown as NimiAppScope;
    const scopeConn3 = {
      signal: conn3Abort.signal,
      viewKey: 'connection-3',
      features: { modelSettings: true, localAgents: false, agentManagement: false },
      client: { ai: { text: { streamTurn: vi.fn() } } },
    } as unknown as NimiAppScope;

    // Direct helper verification across distinct 0.27.0 key namespaces
    const webConnectedSnap = makeSnapshot({
      webView: null,
      pendingRevocation: false,
      revoked: false,
      identity: { status: 'signed-in', user: { displayName: 'Alice', accountId: 'u1' }, viewKey: 'identity-1', signal: idAbort.signal },
      runtime: { status: 'connected', scope: scopeConn1 },
      view: { viewKey: 'web-1-1', scope: scopeConn1 },
    });
    expect(resolveStableViewKey({ snapshot: webConnectedSnap, scope: scopeConn1 })).toBe('web-1-1');
    expect(resolveStableViewKey({ detailViewKey: 'web-1-1', snapshot: webConnectedSnap, scope: scopeConn2 })).toBe('web-1-1');

    const desktopConnectedSnap = makeSnapshot({
      webView: null,
      pendingRevocation: false,
      revoked: false,
      identity: { status: 'signed-in', user: { displayName: 'Alice', accountId: 'u1' }, viewKey: 'identity-1', signal: idAbort.signal },
      runtime: { status: 'connected', scope: scopeConn1 },
      view: { viewKey: scopeConn1.viewKey, scope: scopeConn1 },
    });
    // Desktop (scope-backed view): never uses identity-1; both scope-change and state-change yield connection-1
    expect(resolveStableViewKey({ detailViewKey: 'connection-1', snapshot: desktopConnectedSnap, scope: scopeConn1 })).toBe('connection-1');
    expect(resolveStableViewKey({ snapshot: desktopConnectedSnap, scope: scopeConn1 })).toBe('connection-1');

    // Full Hosted Web flow: connect (connection-1 / web-1-1) -> generate -> transient disconnect -> reconnect (connection-2 / web-1-1)
    fakeShell._scope = scopeConn1;
    fakeShell._snapshot = webConnectedSnap;
    mockRequireNimiRuntime.mockResolvedValue({ ok: true, scope: scopeConn1 });

    const onAccountChanged = vi.fn();
    const onRevoked = vi.fn();
    const detach = attachPassiveNimiShellLifecycle({ onAccountChanged, onRevoked }, fakeShell);

    const controller = new CompanionDrawerController({
      mountRoot,
      getSettings: () => createDefaultMirrorSettings(),
      getContextSnapshot: () => makeContext(),
      onApplySettings: async () => {},
    });

    const generateBtn = mountRoot.querySelector<HTMLButtonElement>('[data-testid="nimi-briefing-generate-btn"]')!;
    const outputEl = mountRoot.querySelector<HTMLDivElement>('[data-testid="nimi-briefing-output"]')!;

    generateBtn.click();
    await vi.waitFor(() => {
      expect(outputEl.textContent).toBe('Hosted web briefing for Alice.');
    });

    // Transient disconnect on web-1-1 (scope: null, retained: true)
    const webRecoveringSnap = makeSnapshot({
      webView: null,
      pendingRevocation: false,
      revoked: false,
      identity: { status: 'signed-in', user: { displayName: 'Alice', accountId: 'u1' }, viewKey: 'identity-1', signal: idAbort.signal },
      runtime: { status: 'recovering' },
      view: { viewKey: 'web-1-1', scope: null },
    });
    fakeShell._scope = null;
    fakeShell._snapshot = webRecoveringSnap;
    fakeShell.dispatchEvent(new CustomEvent('nimi:scope-change', {
      detail: { scope: null, viewKey: 'web-1-1', retained: true, reason: 'transient-disconnect' },
    }));
    fakeShell.dispatchEvent(new CustomEvent('nimi:state-change', {
      detail: { snapshot: webRecoveringSnap },
    }));

    // Reconnect on same web-1-1 with a new runtime connection scope (connection-1 -> connection-2)
    const webReconnectedSnap = makeSnapshot({
      webView: null,
      pendingRevocation: false,
      revoked: false,
      identity: { status: 'signed-in', user: { displayName: 'Alice', accountId: 'u1' }, viewKey: 'identity-1', signal: idAbort.signal },
      runtime: { status: 'connected', scope: scopeConn2 },
      view: { viewKey: 'web-1-1', scope: scopeConn2 },
    });
    fakeShell._scope = scopeConn2;
    fakeShell._snapshot = webReconnectedSnap;
    fakeShell.dispatchEvent(new CustomEvent('nimi:scope-change', {
      detail: { scope: scopeConn2, viewKey: 'web-1-1', retained: true, reason: 'connected' },
    }));
    fakeShell.dispatchEvent(new CustomEvent('nimi:state-change', {
      detail: { snapshot: webReconnectedSnap },
    }));

    // Briefing MUST survive connection-1 -> connection-2 under the same web-1-1 viewKey!
    expect(onAccountChanged).not.toHaveBeenCalled();
    expect(onRevoked).not.toHaveBeenCalled();
    expect(outputEl.textContent).toBe('Hosted web briefing for Alice.');
    expect(getCompanionDisplayState().text).toBe('Hosted web briefing for Alice.');

    // Cross-account switch to web-2-1 MUST clear private briefing
    const webOtherAccountSnap = makeSnapshot({
      webView: null,
      pendingRevocation: false,
      revoked: false,
      identity: { status: 'signed-in', user: { displayName: 'Bob', accountId: 'u2' }, viewKey: 'identity-2', signal: idAbort.signal },
      runtime: { status: 'connected', scope: scopeConn3 },
      view: { viewKey: 'web-2-1', scope: scopeConn3 },
    });
    fakeShell._scope = scopeConn3;
    fakeShell._snapshot = webOtherAccountSnap;
    fakeShell.dispatchEvent(new CustomEvent('nimi:scope-change', {
      detail: { scope: scopeConn3, viewKey: 'web-2-1', retained: false, reason: 'connected' },
    }));
    fakeShell.dispatchEvent(new CustomEvent('nimi:state-change', {
      detail: { snapshot: webOtherAccountSnap },
    }));

    expect(onAccountChanged).toHaveBeenCalledWith('web-2-1', 'web-1-1');
    expect(getCompanionDisplayState().text).toBe('');
    expect(getCompanionDisplayState().status).toBe('idle');

    detach();
    controller.dispose();
  });

  it('keeps Desktop (scope-backed view) consistent across nimi:scope-change and same-tick nimi:state-change', async () => {
    const idAbort = new AbortController();
    const connAbort = new AbortController();
    const completedStream = {
      cancel: vi.fn().mockResolvedValue(undefined),
      async *[Symbol.asyncIterator]() {
        yield { type: 'delta', sequence: '1', traceId: 't-desk', itemIndex: 0, text: 'Desktop mirror briefing.' };
        yield { type: 'completed', sequence: '2', traceId: 't-desk', finishReason: 'stop' };
      },
    };
    const desktopScope = {
      signal: connAbort.signal,
      viewKey: 'connection-1',
      features: { modelSettings: true, localAgents: false, agentManagement: false },
      client: { ai: { text: { streamTurn: vi.fn().mockResolvedValue(completedStream) } } },
    } as unknown as NimiAppScope;

    const desktopSnap = makeSnapshot({
      webView: null,
      pendingRevocation: false,
      revoked: false,
      identity: { status: 'signed-in', user: { displayName: 'Desktop User', accountId: 'u1' }, viewKey: 'identity-1', signal: idAbort.signal },
      runtime: { status: 'connected', scope: desktopScope },
      view: { viewKey: desktopScope.viewKey, scope: desktopScope },
    });

    const onAccountChanged = vi.fn();
    const onRevoked = vi.fn();
    const detach = attachPassiveNimiShellLifecycle({ onAccountChanged, onRevoked }, fakeShell);

    const controller = new CompanionDrawerController({
      mountRoot,
      getSettings: () => createDefaultMirrorSettings(),
      getContextSnapshot: () => makeContext(),
      onApplySettings: async () => {},
    });

    // Desktop connect: nimi:scope-change followed synchronously on same tick by nimi:state-change (view: null, identity-1)
    fakeShell._scope = desktopScope;
    fakeShell._snapshot = desktopSnap;
    fakeShell.dispatchEvent(new CustomEvent('nimi:scope-change', {
      detail: { scope: desktopScope, viewKey: 'connection-1', retained: false, reason: 'connected' },
    }));
    fakeShell.dispatchEvent(new CustomEvent('nimi:state-change', {
      detail: { snapshot: desktopSnap },
    }));

    expect(onAccountChanged).not.toHaveBeenCalled();
    expect(onRevoked).not.toHaveBeenCalled();

    mockRequireNimiRuntime.mockResolvedValueOnce({ ok: true, scope: desktopScope });
    const generateBtn = mountRoot.querySelector<HTMLButtonElement>('[data-testid="nimi-briefing-generate-btn"]')!;
    const outputEl = mountRoot.querySelector<HTMLDivElement>('[data-testid="nimi-briefing-output"]')!;

    generateBtn.click();
    await vi.waitFor(() => {
      expect(outputEl.textContent).toBe('Desktop mirror briefing.');
    });

    // Repeat same-tick nimi:state-change on Desktop must NOT falsely detect identity-1 vs connection-1 mismatch
    fakeShell.dispatchEvent(new CustomEvent('nimi:state-change', {
      detail: { snapshot: desktopSnap },
    }));
    expect(onAccountChanged).not.toHaveBeenCalled();
    expect(outputEl.textContent).toBe('Desktop mirror briefing.');
    expect(getCompanionDisplayState().text).toBe('Desktop mirror briefing.');

    detach();
    controller.dispose();
  });

  it('checks Shell revocation FIRST and clears revocation latch & private state on nimi:state-change-only explicit signed-out', async () => {
    const expectedReasonCodes = [
      'RUNTIME_CLIENT_SOURCE_PAUSED',
      'RUNTIME_CLIENT_NOT_ADMITTED',
      'SOURCE_NOT_ALLOWED',
      'RUNTIME_CLIENT_CONTEXT_INVALID',
      'PRIMARY_RUNTIME_BINDING_CHANGED',
      'RUNTIME_CLIENT_SOURCE_CHANGED',
    ];
    for (const code of expectedReasonCodes) {
      expect(isNimiSnapshotRevoked(makeSnapshot({
        revoked: true,
        issue: { area: 'runtime', message: 'Revoked', reasonCode: code },
      }))).toBe(true);
    }
    expect(isNimiSnapshotRevoked(makeSnapshot({ revoked: true }))).toBe(true);
    expect(isNimiSnapshotRevoked(makeSnapshot())).toBe(false);

    const idAbort = new AbortController();
    const connAbort = new AbortController();
    const scope = {
      signal: connAbort.signal,
      viewKey: 'connection-1',
      features: { modelSettings: true, localAgents: false, agentManagement: false },
      client: {
        ai: {
          text: {
            streamTurn: vi.fn().mockResolvedValue({
              cancel: vi.fn().mockResolvedValue(undefined),
              async *[Symbol.asyncIterator]() {
                yield { type: 'delta', sequence: '1', traceId: 't-rev', itemIndex: 0, text: 'Sensitive mirror note.' };
                yield { type: 'completed', sequence: '2', traceId: 't-rev', finishReason: 'stop' };
              },
            }),
          },
        },
      },
    } as unknown as NimiAppScope;

    // Part A: manual-disconnect -> nimi:state-change-only explicit signed-out
    const onRevoked = vi.fn();
    const onSignedOut = vi.fn();
    const onNonRetainedDisconnect = vi.fn();
    const detach = attachPassiveNimiShellLifecycle(
      { onRevoked, onSignedOut, onNonRetainedDisconnect },
      fakeShell,
    );

    const controller = new CompanionDrawerController({
      mountRoot,
      getSettings: () => createDefaultMirrorSettings(),
      getContextSnapshot: () => makeContext(),
      onApplySettings: async () => {},
    });

    const connectedSnap = makeSnapshot({
      webView: null,
      pendingRevocation: false,
      revoked: false,
      identity: { status: 'signed-in', user: { displayName: 'Alice', accountId: 'u1' }, viewKey: 'identity-1', signal: idAbort.signal },
      runtime: { status: 'connected', scope },
      view: { viewKey: 'web-1-1', scope },
    });
    fakeShell._scope = scope;
    fakeShell._snapshot = connectedSnap;
    fakeShell.dispatchEvent(new CustomEvent('nimi:scope-change', {
      detail: { scope, viewKey: 'web-1-1', retained: false, reason: 'connected' },
    }));
    fakeShell.dispatchEvent(new CustomEvent('nimi:state-change', { detail: { snapshot: connectedSnap } }));

    // Manual disconnect leaves scope=null, identity still signed-in, revocation latch false
    const manualDisconnectSnap = makeSnapshot({
      webView: null,
      pendingRevocation: false,
      revoked: false,
      identity: { status: 'signed-in', user: { displayName: 'Alice', accountId: 'u1' }, viewKey: 'identity-1', signal: idAbort.signal },
      runtime: { status: 'disconnected', reason: 'manual-disconnect' },
      view: null,
    });
    fakeShell._scope = null;
    fakeShell._snapshot = manualDisconnectSnap;
    fakeShell.dispatchEvent(new CustomEvent('nimi:scope-change', {
      detail: { scope: null, viewKey: null, retained: false, reason: 'manual-disconnect' },
    }));
    fakeShell.dispatchEvent(new CustomEvent('nimi:state-change', { detail: { snapshot: manualDisconnectSnap } }));
    expect(onNonRetainedDisconnect).toHaveBeenCalledTimes(1);
    expect(onRevoked).not.toHaveBeenCalled();
    expect(controller.isRevocationLatched()).toBe(false);

    // Explicit signed-out arrives ONLY via nimi:state-change (scope stays null -> null, so no nimi:scope-change!)
    const explicitSignedOutSnap = makeSnapshot({
      webView: null,
      pendingRevocation: false,
      identity: { status: 'signed-out' },
      runtime: { status: 'disconnected', reason: 'signed-out' },
      view: null,
      revoked: false,
      issue: null,
    });
    fakeShell._snapshot = explicitSignedOutSnap;
    fakeShell.dispatchEvent(new CustomEvent('nimi:state-change', { detail: { snapshot: explicitSignedOutSnap } }));
    expect(onSignedOut).toHaveBeenCalledTimes(1);
    expect(controller.isRevocationLatched()).toBe(false);

    // Part B: Reconnect, generate briefing, trigger revocation (revoked: true + signed-out), then explicit signed-out
    fakeShell._scope = scope;
    fakeShell._snapshot = connectedSnap;
    fakeShell.dispatchEvent(new CustomEvent('nimi:scope-change', {
      detail: { scope, viewKey: 'web-1-1', retained: false, reason: 'connected' },
    }));
    fakeShell.dispatchEvent(new CustomEvent('nimi:state-change', { detail: { snapshot: connectedSnap } }));

    mockRequireNimiRuntime.mockResolvedValueOnce({ ok: true, scope });
    mountRoot.querySelector<HTMLButtonElement>('[data-testid="nimi-briefing-generate-btn"]')!.click();
    await vi.waitFor(() => {
      expect(getCompanionDisplayState().text).toBe('Sensitive mirror note.');
    });

    // revoked: true with identity.status='signed-out' MUST be treated as revoked FIRST (latch stays true, onSignedOut NOT called)
    const pendingRevocationSnap = makeSnapshot({
      webView: null,
      pendingRevocation: false,
      identity: { status: 'signed-out' },
      runtime: { status: 'disconnected', reason: 'signed-out' },
      busy: 'sign-out',
      revoked: true,
      view: null,
    });
    fakeShell._scope = null;
    fakeShell._snapshot = pendingRevocationSnap;
    fakeShell.dispatchEvent(new CustomEvent('nimi:state-change', { detail: { snapshot: pendingRevocationSnap } }));

    expect(onRevoked).toHaveBeenCalledTimes(1);
    expect(onSignedOut).toHaveBeenCalledTimes(1); // unchanged!
    expect(controller.isRevocationLatched()).toBe(true);
    expect(getCompanionDisplayState().text).toBe('');
    expect(getCompanionDisplayState().status).toBe('idle');

    // Now server confirms sign-out -> revoked clears to false via nimi:state-change ONLY
    fakeShell._snapshot = explicitSignedOutSnap;
    fakeShell.dispatchEvent(new CustomEvent('nimi:state-change', { detail: { snapshot: explicitSignedOutSnap } }));

    expect(onSignedOut).toHaveBeenCalledTimes(2);
    expect(controller.isRevocationLatched()).toBe(false);
    expect(getCompanionDisplayState().text).toBe('');

    // Verify revocation latch truly cleared: a later revocation reason code re-triggers onRevoked
    const pausedSnap = makeSnapshot({
      revoked: true,
      webView: null,
      pendingRevocation: false,
      identity: { status: 'signed-in', user: { displayName: 'Alice', accountId: 'u1' }, viewKey: 'identity-2', signal: idAbort.signal },
      runtime: { status: 'unavailable' },
      issue: { area: 'runtime', message: 'Source paused', reasonCode: 'RUNTIME_CLIENT_SOURCE_PAUSED' },
      view: null,
    });
    fakeShell._snapshot = pausedSnap;
    fakeShell.dispatchEvent(new CustomEvent('nimi:state-change', { detail: { snapshot: pausedSnap } }));
    expect(onRevoked).toHaveBeenCalledTimes(2);
    expect(controller.isRevocationLatched()).toBe(true);

    detach();
    controller.dispose();
  });

  it('refuses content-filter truncated briefings as incomplete instead of complete', async () => {
    const scopeAbort = new AbortController();
    const filteredStream = {
      cancel: vi.fn().mockResolvedValue(undefined),
      async *[Symbol.asyncIterator]() {
        yield { type: 'delta', sequence: '1', traceId: 't-filter', itemIndex: 0, text: 'Partially filtered' };
        yield { type: 'completed', sequence: '2', traceId: 't-filter', finishReason: 'content-filter' };
      },
    };
    const scope = {
      signal: scopeAbort.signal,
      viewKey: 'connection-1',
      features: { modelSettings: true, localAgents: false, agentManagement: false },
      client: { ai: { text: { streamTurn: vi.fn().mockResolvedValue(filteredStream) } } },
    } as unknown as NimiAppScope;
    mockRequireNimiRuntime.mockResolvedValueOnce({ ok: true, scope });

    const res = await streamMirrorBriefing({
      mode: 'briefing',
      context: makeContext(),
    });
    expect(res).toEqual({
      status: 'truncated',
      text: 'Partially filtered',
      finishReason: 'content-filter',
      message: 'Mirror briefing was stopped by content filtering before completion.',
    });
  });
});
