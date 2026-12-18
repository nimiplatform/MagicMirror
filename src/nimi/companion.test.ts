import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { NimiAppScope, NimiRequireRuntimeResult, NimiShellElement } from '@nimiplatform/app-shell';
import type { MirrorContextSnapshot } from '../mirror/runtime';
import { createDefaultMirrorSettings } from '../mirror/config';

const mockRequireNimiRuntime = vi.fn();
const mockGetNimiShell = vi.fn();

vi.mock('@nimiplatform/app-shell', () => ({
  NIMI_CONNECTION_REQUIRED_REASON_CODE: 'NIMI_CONNECTION_REQUIRED',
  isNimiConnectionRequiredResult: (value: unknown) =>
    Boolean(value && typeof value === 'object' && (value as { ok?: boolean; reasonCode?: string }).ok === false && (value as { reasonCode?: string }).reasonCode === 'NIMI_CONNECTION_REQUIRED'),
  requireNimiRuntime: (...args: unknown[]) => mockRequireNimiRuntime(...args),
  getNimiShell: (...args: unknown[]) => mockGetNimiShell(...args),
}));

import { CompanionDrawerController } from './companion-drawer';
import {
  attachPassiveNimiShellLifecycle,
  streamMirrorBriefing,
  synthesizeMirrorBriefingVoice,
} from './companion-service';
import { getCompanionDisplayState, setCompanionDisplayState } from './mmm-nimi-companion';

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

function makeFakeShell(initialScope: NimiAppScope | null = null): NimiShellElement {
  const el = document.createElement('div') as unknown as NimiShellElement & {
    _scope: NimiAppScope | null;
    _slots: Record<string, { voiceId?: string }>;
  };
  el._scope = initialScope;
  el._slots = {};
  Object.defineProperty(el, 'scope', {
    get: () => el._scope,
    configurable: true,
  });
  (el as unknown as { getSlotState: (slotId: string) => unknown }).getSlotState = (slotId: string) =>
    el._slots[slotId] ?? null;
  return el;
}

describe('MagicMirror² Nimi Companion adapter', () => {
  let fakeShell: NimiShellElement;
  let mountRoot: HTMLDivElement;

  beforeEach(() => {
    vi.clearAllMocks();
    document.body.innerHTML = '';
    mountRoot = document.createElement('div');
    document.body.appendChild(mountRoot);
    fakeShell = makeFakeShell(null);
    mockGetNimiShell.mockReturnValue(fakeShell);
    setCompanionDisplayState({ text: '', streaming: false, updatedAt: null, visibleOnMirror: true });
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

  it('preserves existing mirror briefing on transient scope:null while aborting in-flight AI streams', async () => {
    const scopeAbort = new AbortController();
    const cancelSpy = vi.fn().mockResolvedValue(undefined);
    const gate = { release: () => {} };

    const mockStream = {
      cancel: cancelSpy,
      async *[Symbol.asyncIterator]() {
        yield { type: 'delta', sequence: '1', traceId: 't2', itemIndex: 0, text: 'Calm evening ahead. ' };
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
      expect(outputEl.textContent).toBe('Calm evening ahead. ');
    });

    // Simulate transient network disconnect: scope becomes null while view is retained.
    fakeShell.dispatchEvent(new CustomEvent('nimi:scope-change', { detail: { scope: null, viewKey: 'v1' } }));
    gate.release();

    await vi.waitFor(() => {
      expect(cancelSpy).toHaveBeenCalledTimes(1);
    });

    // Already-streamed mirror note MUST NOT be wiped on transient disconnect!
    await vi.waitFor(() => {
      expect(outputEl.textContent).toBe('Calm evening ahead.');
    });
    expect(getCompanionDisplayState().text).toBe('Calm evening ahead.');

    controller.dispose();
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

  it('invokes lifecycle callbacks accurately for scope abort and explicit revocation', async () => {
    const scopeAbort = new AbortController();
    const onTransientDisconnect = vi.fn();
    const onScopeAbort = vi.fn();
    const onRevoked = vi.fn();

    const detach = attachPassiveNimiShellLifecycle(
      { onTransientDisconnect, onScopeAbort, onRevoked },
      fakeShell,
    );

    const scope = { signal: scopeAbort.signal } as unknown as NimiAppScope;
    fakeShell.dispatchEvent(new CustomEvent('nimi:scope-change', { detail: { scope, viewKey: 'v1' } }));
    scopeAbort.abort();
    expect(onScopeAbort).toHaveBeenCalledTimes(1);

    fakeShell.dispatchEvent(new CustomEvent('nimi:scope-change', { detail: { scope: null, viewKey: 'v1' } }));
    expect(onTransientDisconnect).toHaveBeenCalledTimes(1);
    expect(onRevoked).not.toHaveBeenCalled();

    fakeShell.dispatchEvent(new CustomEvent('nimi:disconnected', { detail: { retained: false, manual: true } }));
    expect(onRevoked).toHaveBeenCalledTimes(1);

    detach();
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
});
