import {
  getNimiShell,
  isNimiConnectionRequiredResult,
  isNimiSlotReady,
  requireNimiRuntime,
  type NimiAppScope,
  type NimiAppSessionSnapshot,
  type NimiRequireRuntimeReason,
  type NimiScopeChangeReason,
  type NimiShellElement,
} from '@nimiplatform/app-shell';
import type {
  NimiLocalAppScenarioJob,
  NimiLocalAppScenarioJobSpec,
  NimiLocalAppTextMessage,
} from '@nimiplatform/sdk/app';
import type { MirrorContextSnapshot } from '../mirror/runtime';

export const COMPANION_SLOT_ID = 'companion';
export const VOICE_SLOT_ID = 'voice';

export type CompanionMode = 'briefing' | 'note' | 'layout';

export interface StreamBriefingOptions {
  mode: CompanionMode;
  context: MirrorContextSnapshot;
  userPrompt?: string;
  signal?: AbortSignal;
  onDelta?: (delta: string, accumulated: string) => void;
}

export type StreamBriefingTruncationReason =
  | 'length'
  | 'content-filter'
  | 'tool-calls'
  | 'stream-ended';

export type StreamBriefingResult =
  | { readonly status: 'completed'; readonly text: string; readonly viewKey?: string }
  | { readonly status: 'canceled'; readonly text: string }
  | {
      readonly status: 'truncated';
      readonly text: string;
      readonly finishReason: StreamBriefingTruncationReason;
      readonly message: string;
    }
  | { readonly status: 'connection-required'; readonly reason: NimiRequireRuntimeReason }
  | { readonly status: 'error'; readonly message: string };

export interface SynthesizeVoiceOptions {
  text: string;
  language: 'en' | 'zh-cn';
  signal?: AbortSignal;
}

export type SynthesizeVoiceResult =
  | { readonly status: 'completed'; readonly bytes: Uint8Array; readonly mimeType: string }
  | { readonly status: 'canceled' }
  | { readonly status: 'connection-required'; readonly reason: NimiRequireRuntimeReason }
  | { readonly status: 'error'; readonly message: string };

export interface ShellLifecycleHandlers {
  onTransientDisconnect?: () => void;
  onNonRetainedDisconnect?: () => void;
  onRevoked?: () => void;
  onSignedOut?: () => void;
  onAccountChanged?: (nextViewKey: string | null, previousViewKey: string | null) => void;
  onScopeConnected?: (viewKey: string | null) => void;
  onScopeAbort?: () => void;
}

/**
 * Complete set of `@nimiplatform/app-shell@0.27.0` revocation/pause reason codes.
 */
export const NIMI_REVOCATION_REASON_CODES: ReadonlySet<string> = new Set([
  'RUNTIME_CLIENT_SOURCE_PAUSED',
  'RUNTIME_CLIENT_NOT_ADMITTED',
  'SOURCE_NOT_ALLOWED',
  'RUNTIME_CLIENT_CONTEXT_INVALID',
  'PRIMARY_RUNTIME_BINDING_CHANGED',
  'RUNTIME_CLIENT_SOURCE_CHANGED',
]);

/**
 * Extracts the active runtime scope from a session snapshot, matching `<nimi-shell>.scope`.
 */
export function getSnapshotScope(
  snapshot: NimiAppSessionSnapshot | null | undefined,
): NimiAppScope | null {
  if (!snapshot) return null;
  return snapshot.runtime.status === 'connected'
    ? snapshot.runtime.scope
    : (snapshot.webView?.scope ?? null);
}

/**
 * Checks revocation/pause indicators on a session snapshot (`pendingRevocation`
 * and all 6 `@nimiplatform/app-shell@0.27.0` revocation reason codes).
 * Always evaluated BEFORE treating `identity.status === 'signed-out'` as an
 * explicit user sign-out.
 */
export function isNimiSnapshotRevoked(
  snapshot: NimiAppSessionSnapshot | null | undefined,
): boolean {
  if (!snapshot) return false;
  if (snapshot.pendingRevocation === true) return true;
  const reasonCode = snapshot.issue?.reasonCode;
  return typeof reasonCode === 'string' && NIMI_REVOCATION_REASON_CODES.has(reasonCode);
}

/**
 * Unified stable viewKey resolver across Hosted Web (`webView.viewKey`: `web-*-*`)
 * and Desktop (`webView: null`, falling back to `scope.viewKey`: `connection-*`).
 * Never compares `scope.viewKey` (`connection-*`) against `webView.viewKey` (`web-*-*`)
 * or `identity.viewKey` (`identity-*`), and stays consistent between `nimi:scope-change`
 * and same-tick `nimi:state-change` on both carriers.
 */
export function resolveStableViewKey(options: {
  readonly detailViewKey?: string | null;
  readonly snapshot?: NimiAppSessionSnapshot | null;
  readonly scope?: NimiAppScope | null;
}): string | null {
  return (
    options.detailViewKey
    ?? options.snapshot?.webView?.viewKey
    ?? options.scope?.viewKey
    ?? null
  );
}

/**
 * Distinguishes transient disconnects (where retained session/user state must be
 * preserved) from explicit sign-out, revocation, or non-retained transitions
 * (where private account-scoped AI state must clear).
 */
export function isTransientNimiScopeLoss(detail: {
  readonly retained?: boolean;
  readonly reason?: NimiScopeChangeReason;
}): boolean {
  if (detail.reason === 'signed-out' || detail.reason === 'revoked') {
    return false;
  }
  if (detail.retained === true || detail.reason === 'transient-disconnect') {
    return true;
  }
  if (
    detail.retained === false
    || detail.reason === 'manual-disconnect'
    || detail.reason === 'session-changed'
  ) {
    return false;
  }
  return true;
}

/**
 * Passive readiness check for a declared AI slot via the official 0.27 helper.
 * Never opens Nimi Center or prompts sign-in.
 */
export function isCompanionSlotReady(
  slotId: string = COMPANION_SLOT_ID,
  shellOverride?: NimiShellElement | null,
): boolean {
  const shell = shellOverride ?? getNimiShell();
  return isNimiSlotReady(shell?.getSlotState(slotId));
}

/**
 * Passive lifecycle listener on `<nimi-shell>`.
 * Never calls `requireNimiRuntime({ silent: false })` on startup, and NEVER wipes
 * mirror widgets or local settings on transient disconnects (`retained: true`).
 * Clears account-scoped AI state on explicit `signed-out` (including
 * `nimi:state-change`-only transitions after `manual-disconnect` or `revoked`),
 * revocation (`pendingRevocation` or any of the 6 revocation reason codes),
 * non-retained disconnects (`retained: false`), or cross-account `viewKey` switches.
 */
export function attachPassiveNimiShellLifecycle(
  handlers: ShellLifecycleHandlers,
  shellOverride?: NimiShellElement | null,
): () => void {
  const shell = shellOverride ?? getNimiShell();
  if (!shell) {
    return () => {};
  }

  let detachScopeSignal: (() => void) | null = null;
  const initialSnapshot = shell.snapshot ?? null;
  const initialScope = shell.scope ?? getSnapshotScope(initialSnapshot);
  let lastViewKey: string | null = resolveStableViewKey({
    snapshot: initialSnapshot,
    scope: initialScope,
  });
  let lastIdentityStatus: NimiAppSessionSnapshot['identity']['status'] | null =
    initialSnapshot?.identity?.status ?? null;
  let revocationLatched = isNimiSnapshotRevoked(initialSnapshot);
  let signedOutHandled = false;

  const notifySignedOut = () => {
    if (handlers.onSignedOut) {
      handlers.onSignedOut();
    } else {
      handlers.onRevoked?.();
    }
  };

  const notifyNonRetainedDisconnect = () => {
    if (handlers.onNonRetainedDisconnect) {
      handlers.onNonRetainedDisconnect();
    } else {
      handlers.onRevoked?.();
    }
  };

  const triggerRevocation = (force = false) => {
    const wasLatched = revocationLatched;
    revocationLatched = true;
    signedOutHandled = false;
    lastViewKey = null;
    if (force || !wasLatched) {
      handlers.onRevoked?.();
    }
  };

  const bindScopeSignal = (scope: NimiAppScope | null) => {
    detachScopeSignal?.();
    detachScopeSignal = null;
    if (!scope?.signal) return;
    const onAbort = () => {
      handlers.onScopeAbort?.();
    };
    if (scope.signal.aborted) {
      onAbort();
      return;
    }
    scope.signal.addEventListener('abort', onAbort, { once: true });
    detachScopeSignal = () => {
      scope.signal.removeEventListener('abort', onAbort);
    };
  };

  // Bind passively if a scope is already attached, without triggering any login prompt.
  bindScopeSignal(initialScope);
  if (revocationLatched) {
    handlers.onRevoked?.();
  } else if (initialScope) {
    handlers.onScopeConnected?.(lastViewKey);
  }

  const onScopeChange = (ev: Event) => {
    const detail = (
      ev as CustomEvent<{
        scope?: NimiAppScope | null;
        viewKey?: string | null;
        retained?: boolean;
        reason?: NimiScopeChangeReason;
      }>
    ).detail;
    const nextScope = detail?.scope ?? null;
    const snapshot = shell.snapshot ?? null;
    const nextViewKey = resolveStableViewKey({
      detailViewKey: detail?.viewKey,
      snapshot,
      scope: nextScope,
    });
    const previousViewKey = lastViewKey;
    bindScopeSignal(nextScope);

    if (nextScope === null) {
      if (detail?.reason === 'revoked' || isNimiSnapshotRevoked(snapshot)) {
        triggerRevocation();
        return;
      }
      if (detail?.reason === 'signed-out') {
        revocationLatched = false;
        lastViewKey = null;
        lastIdentityStatus = 'signed-out';
        signedOutHandled = true;
        notifySignedOut();
        return;
      }
      if (isTransientNimiScopeLoss({ retained: detail?.retained, reason: detail?.reason })) {
        if (nextViewKey !== null) {
          lastViewKey = nextViewKey;
        }
        // Transient disconnect: ONLY cancel in-flight AI operations; preserve mirror state.
        handlers.onTransientDisconnect?.();
      } else {
        // manual-disconnect or non-retained session-changed: clear runtime-scoped state,
        // leaving signedOutHandled=false so a later nimi:state-change-only explicit
        // signed-out still clears account state and any revocation latch.
        lastViewKey = null;
        signedOutHandled = false;
        notifyNonRetainedDisconnect();
      }
      return;
    }

    signedOutHandled = false;
    if (!isNimiSnapshotRevoked(snapshot)) {
      revocationLatched = false;
    }

    const switchedAccount =
      (previousViewKey !== null && nextViewKey !== null && previousViewKey !== nextViewKey)
      || (detail?.reason === 'session-changed' && previousViewKey !== nextViewKey);

    lastViewKey = nextViewKey;
    if (switchedAccount) {
      if (handlers.onAccountChanged) {
        handlers.onAccountChanged(nextViewKey, previousViewKey);
      } else {
        handlers.onRevoked?.();
      }
    }
    handlers.onScopeConnected?.(nextViewKey);
  };

  const onStateChange = (ev: Event) => {
    const snapshot =
      (ev as CustomEvent<{ snapshot?: NimiAppSessionSnapshot }>).detail?.snapshot
      ?? shell.snapshot
      ?? null;
    if (!snapshot) return;

    // 1. Check snapshot.pendingRevocation and all 6 revocation reason codes FIRST.
    if (isNimiSnapshotRevoked(snapshot)) {
      lastIdentityStatus = snapshot.identity.status;
      triggerRevocation();
      return;
    }

    // 2. Clear revocation latch & private state on explicit signed-out, including
    //    nimi:state-change-only transitions after manual-disconnect or revoked.
    if (snapshot.identity.status === 'signed-out') {
      const isExplicitSignedOut =
        snapshot.runtime.status === 'disconnected' && snapshot.runtime.reason === 'signed-out';
      const shouldClear =
        revocationLatched
        || (!signedOutHandled && (
          isExplicitSignedOut
          || lastIdentityStatus === 'signed-in'
          || lastViewKey !== null
        ));
      revocationLatched = false;
      lastViewKey = null;
      lastIdentityStatus = 'signed-out';
      if (shouldClear) {
        signedOutHandled = true;
        notifySignedOut();
      }
      return;
    }

    // 3. Signed-in / checking / unavailable transitions:
    signedOutHandled = false;
    const previousIdentityStatus = lastIdentityStatus;
    lastIdentityStatus = snapshot.identity.status;

    if (
      snapshot.identity.status === 'signed-in'
      && (snapshot.runtime.status === 'connected' || previousIdentityStatus !== 'signed-in')
    ) {
      revocationLatched = false;
    }

    const snapshotScope = getSnapshotScope(snapshot);
    const nextViewKey = resolveStableViewKey({
      snapshot,
      scope: snapshotScope,
    });

    if (snapshotScope !== null) {
      const previousViewKey = lastViewKey;
      lastViewKey = nextViewKey;
      if (previousViewKey !== null && nextViewKey !== null && previousViewKey !== nextViewKey) {
        if (handlers.onAccountChanged) {
          handlers.onAccountChanged(nextViewKey, previousViewKey);
        } else {
          handlers.onRevoked?.();
        }
      }
    } else if (snapshot.webView?.viewKey) {
      lastViewKey = snapshot.webView.viewKey;
    } else if (
      snapshot.runtime.status === 'disconnected'
      && snapshot.runtime.reason === 'manual-disconnect'
    ) {
      lastViewKey = null;
    }
  };

  const onDisconnected = (ev: Event) => {
    const detail = (ev as CustomEvent<{ manual?: boolean; retained?: boolean }>).detail;
    if (detail?.retained === false || detail?.manual === true) {
      lastViewKey = null;
      signedOutHandled = false;
      notifyNonRetainedDisconnect();
    } else {
      handlers.onTransientDisconnect?.();
    }
  };

  const onRevoked = () => {
    triggerRevocation(true);
  };

  shell.addEventListener('nimi:scope-change', onScopeChange);
  shell.addEventListener('nimi:state-change', onStateChange);
  shell.addEventListener('nimi:disconnected', onDisconnected);
  shell.addEventListener('nimi:revoked', onRevoked);

  return () => {
    detachScopeSignal?.();
    shell.removeEventListener('nimi:scope-change', onScopeChange);
    shell.removeEventListener('nimi:state-change', onStateChange);
    shell.removeEventListener('nimi:disconnected', onDisconnected);
    shell.removeEventListener('nimi:revoked', onRevoked);
  };
}

export function buildMirrorCompanionMessages(
  mode: CompanionMode,
  context: MirrorContextSnapshot,
  userPrompt?: string,
): readonly NimiLocalAppTextMessage[] {
  const isZh = context.language === 'zh-cn';
  const eventsSummary = context.upcomingEvents.length > 0
    ? context.upcomingEvents.join('; ')
    : (isZh ? '暂无近期日程' : 'No upcoming events scheduled');
  const modulesSummary = context.activeModules
    .map((m) => `${m.name} (${m.position})`)
    .join(', ');

  const contextBlock = [
    `Date: ${context.formattedDate}`,
    `Time: ${context.formattedTime} (${context.timeOfDay})`,
    `Location & Weather: ${context.weatherSummary}`,
    `Upcoming Events: ${eventsSummary}`,
    `Visible Mirror Modules: ${modulesSummary || 'clock, weather, compliments'}`,
  ].join('\n');

  const systemText = isZh
    ? '你是 MagicMirror² 魔镜的极简静谧伴侣。输出简洁、温和、适合远距离阅读的纯文本，不要使用 Markdown 标题、项目符号或多余表情符号。'
    : 'You are the serene ambient companion for a MagicMirror² black-glass display. Write calm, concise plain text designed to be read at a glance on a mirror. Avoid Markdown headings, bullet markers, or noisy emojis.';

  let taskPrompt: string;
  if (mode === 'note') {
    taskPrompt = isZh
      ? '请结合当前时间、天气与氛围，写一句简短温柔的镜面寄语或鼓励（1至2句，不超过45字）。'
      : 'Write a calm, thoughtful 1-to-2 sentence ambient reflection or gentle mirror note tailored to this moment, time of day, and weather.';
  } else if (mode === 'layout') {
    taskPrompt = isZh
      ? '请根据当前已启用的 MagicMirror² 模块与位置，提出2至3条简洁实用的镜面布局与模块搭配建议（纯文本，简洁自然）。'
      : 'Based on the currently active MagicMirror² modules and regions, suggest 2 to 3 concise, practical improvements for mirror balance, typography density, or complementary modules in calm plain text.';
  } else {
    taskPrompt = isZh
      ? '请结合当前时间、天气与近期日程，生成一段平静清晰的镜面简报（2至4句，适合直接显示在魔镜下方并轻声朗读）。'
      : 'Compose a calm, concise 2-to-4 sentence ambient mirror briefing summarizing the current time of day, weather feel, and what is ahead on the schedule. Keep it natural to read at a glance or listen to aloud.';
  }

  const trimmedCustom = userPrompt?.trim();
  const userText = trimmedCustom
    ? `${contextBlock}\n\nTask: ${taskPrompt}\nPersonal focus: ${trimmedCustom}`
    : `${contextBlock}\n\nTask: ${taskPrompt}`;

  return [
    { role: 'system', text: systemText },
    { role: 'user', text: userText },
  ];
}

function isAbortLikeError(error: unknown): boolean {
  if (!error) return false;
  if (error instanceof DOMException && error.name === 'AbortError') return true;
  if (error instanceof Error) {
    return error.name === 'AbortError' || /abort|cancel/i.test(error.message);
  }
  return false;
}

export async function streamMirrorBriefing(options: StreamBriefingOptions): Promise<StreamBriefingResult> {
  if (options.signal?.aborted) {
    return { status: 'canceled', text: '' };
  }

  const runtimeResult = await requireNimiRuntime({
    feature: 'Mirror Companion Briefing',
    action: 'ai',
    slotId: COMPANION_SLOT_ID,
    signal: options.signal,
  });

  if (isNimiConnectionRequiredResult(runtimeResult)) {
    return { status: 'connection-required', reason: runtimeResult.reason };
  }

  const { scope } = runtimeResult;
  if (options.signal?.aborted || scope.signal.aborted) {
    return { status: 'canceled', text: '' };
  }

  const messages = buildMirrorCompanionMessages(options.mode, options.context, options.userPrompt);
  let accumulated = '';
  let canceled = false;
  let receivedCompleted = false;
  let finishReason: 'stop' | 'length' | 'tool-calls' | 'content-filter' | null = null;

  const stream = await scope.client.ai.text.streamTurn({
    selection: { slotId: COMPANION_SLOT_ID },
    messages,
    temperature: options.mode === 'layout' ? 0.5 : 0.7,
    maxTokens: options.mode === 'layout' ? 480 : 320,
  });

  const handleAbort = () => {
    if (canceled) return;
    canceled = true;
    void stream.cancel().catch(() => {});
  };

  options.signal?.addEventListener('abort', handleAbort, { once: true });
  scope.signal.addEventListener('abort', handleAbort, { once: true });

  if (options.signal?.aborted || scope.signal.aborted) {
    handleAbort();
  }

  try {
    for await (const event of stream) {
      if (canceled || options.signal?.aborted || scope.signal.aborted) {
        canceled = true;
        break;
      }
      if (event.type === 'delta' && event.text) {
        accumulated += event.text;
        options.onDelta?.(event.text, accumulated);
      } else if (event.type === 'failed') {
        const detail = event.actionHint || event.reasonCode || 'Unable to generate mirror briefing.';
        return { status: 'error', message: detail };
      } else if (event.type === 'completed') {
        receivedCompleted = true;
        finishReason = event.finishReason ?? 'stop';
        break;
      }
    }

    if (canceled || options.signal?.aborted || scope.signal.aborted) {
      return { status: 'canceled', text: accumulated.trim() };
    }

    if (!receivedCompleted) {
      return {
        status: 'truncated',
        text: accumulated.trim(),
        finishReason: 'stream-ended',
        message: 'Mirror briefing stream ended before completion.',
      };
    }

    if (finishReason && finishReason !== 'stop') {
      const message = finishReason === 'length'
        ? 'Mirror briefing was truncated at the response length limit.'
        : finishReason === 'content-filter'
          ? 'Mirror briefing was stopped by content filtering before completion.'
          : `Mirror briefing stopped before finishing (${finishReason}).`;
      return {
        status: 'truncated',
        text: accumulated.trim(),
        finishReason,
        message,
      };
    }

    const finalText = accumulated.trim();
    if (!finalText) {
      return {
        status: 'error',
        message: 'Model returned an empty mirror briefing.',
      };
    }

    const stableViewKey = resolveStableViewKey({
      snapshot: getNimiShell()?.snapshot ?? null,
      scope,
    });
    return { status: 'completed', text: finalText, viewKey: stableViewKey ?? undefined };
  } catch (error) {
    if (canceled || options.signal?.aborted || scope.signal.aborted || isAbortLikeError(error)) {
      return { status: 'canceled', text: accumulated.trim() };
    }
    return {
      status: 'error',
      message: error instanceof Error ? error.message : 'Unable to complete mirror briefing.',
    };
  } finally {
    options.signal?.removeEventListener('abort', handleAbort);
    scope.signal.removeEventListener('abort', handleAbort);
  }
}

async function resolveAudioFromJob(
  scope: NimiAppScope,
  job: NimiLocalAppScenarioJob,
): Promise<{ bytes: Uint8Array; mimeType: string } | null> {
  const artifact = job.artifacts?.[0];
  if (!artifact) return null;
  if (artifact.bytes && artifact.bytes.byteLength > 0) {
    return {
      bytes: artifact.bytes,
      mimeType: artifact.mimeType || 'audio/mpeg',
    };
  }
  if (artifact.artifactId) {
    const read = await scope.client.ai.artifacts.read(artifact.artifactId);
    if (read.bytes && read.bytes.byteLength > 0) {
      return {
        bytes: read.bytes,
        mimeType: read.mimeType || artifact.mimeType || 'audio/mpeg',
      };
    }
  }
  return null;
}

export async function synthesizeMirrorBriefingVoice(
  options: SynthesizeVoiceOptions,
): Promise<SynthesizeVoiceResult> {
  const trimmed = options.text.trim();
  if (!trimmed) {
    return { status: 'error', message: 'Generate a briefing before speaking it aloud.' };
  }
  if (options.signal?.aborted) {
    return { status: 'canceled' };
  }

  const runtimeResult = await requireNimiRuntime({
    feature: 'Spoken Mirror Briefing',
    action: 'ai',
    slotId: VOICE_SLOT_ID,
    signal: options.signal,
  });

  if (isNimiConnectionRequiredResult(runtimeResult)) {
    return { status: 'connection-required', reason: runtimeResult.reason };
  }

  const { scope } = runtimeResult;
  if (options.signal?.aborted || scope.signal.aborted) {
    return { status: 'canceled' };
  }

  const shell = getNimiShell();
  const voiceSlot = shell?.getSlotState(VOICE_SLOT_ID);
  const voiceId = isNimiSlotReady(voiceSlot) ? voiceSlot?.voiceId?.trim() : undefined;

  const spec: Extract<NimiLocalAppScenarioJobSpec, { type: 'speech-synthesize' }> = {
    type: 'speech-synthesize',
    text: trimmed.slice(0, 4000),
    language: options.language === 'zh-cn' ? 'zh' : 'en',
    audioFormat: 'mp3',
    emotion: 'calm',
    voiceRef: voiceId ? { type: 'preset', id: voiceId } : null,
    timingMode: 'none',
    voiceRenderHints: null,
  };

  let jobId = '';
  let canceled = false;
  let subscription: Awaited<ReturnType<typeof scope.client.ai.scenarioJobs.subscribe>> | null = null;

  const handleAbort = () => {
    if (canceled) return;
    canceled = true;
    void subscription?.cancel().catch(() => {});
    if (jobId) {
      void scope.client.ai.scenarioJobs.cancel(jobId, 'Canceled by mirror user').catch(() => {});
    }
  };

  options.signal?.addEventListener('abort', handleAbort, { once: true });
  scope.signal.addEventListener('abort', handleAbort, { once: true });

  try {
    const submitted = await scope.client.ai.scenarioJobs.submit(spec, {
      selection: { slotId: VOICE_SLOT_ID },
    });
    let finalJob = submitted.job;
    jobId = finalJob.jobId;

    if (canceled || options.signal?.aborted || scope.signal.aborted) {
      handleAbort();
      return { status: 'canceled' };
    }

    if (finalJob.status !== 'completed' && finalJob.status !== 'failed' && finalJob.status !== 'canceled' && finalJob.status !== 'timeout') {
      subscription = await scope.client.ai.scenarioJobs.subscribe(jobId);
      for await (const event of subscription) {
        if (canceled || options.signal?.aborted || scope.signal.aborted) {
          return { status: 'canceled' };
        }
        finalJob = event.job;
        if (
          event.eventType === 'completed'
          || event.eventType === 'failed'
          || event.eventType === 'canceled'
          || event.eventType === 'timeout'
        ) {
          break;
        }
      }
      if (finalJob.status !== 'completed' && finalJob.status !== 'failed' && finalJob.status !== 'canceled' && finalJob.status !== 'timeout') {
        const fetched = await scope.client.ai.scenarioJobs.get(jobId);
        finalJob = fetched.job;
      }
    }

    if (canceled || finalJob.status === 'canceled') {
      return { status: 'canceled' };
    }
    if (finalJob.status === 'failed' || finalJob.status === 'timeout') {
      return {
        status: 'error',
        message: finalJob.reasonDetail || finalJob.reasonCode || 'Spoken briefing synthesis failed.',
      };
    }

    const audio = await resolveAudioFromJob(scope, finalJob);
    if (!audio) {
      return { status: 'error', message: 'Voice model returned no playable audio.' };
    }
    return {
      status: 'completed',
      bytes: audio.bytes,
      mimeType: audio.mimeType,
    };
  } catch (error) {
    if (canceled || options.signal?.aborted || scope.signal.aborted || isAbortLikeError(error)) {
      return { status: 'canceled' };
    }
    return {
      status: 'error',
      message: error instanceof Error ? error.message : 'Unable to synthesize spoken briefing.',
    };
  } finally {
    options.signal?.removeEventListener('abort', handleAbort);
    scope.signal.removeEventListener('abort', handleAbort);
  }
}
