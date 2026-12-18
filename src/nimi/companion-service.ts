import {
  getNimiShell,
  isNimiConnectionRequiredResult,
  requireNimiRuntime,
  type NimiAppScope,
  type NimiRequireRuntimeReason,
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

export type StreamBriefingResult =
  | { readonly status: 'completed'; readonly text: string }
  | { readonly status: 'canceled'; readonly text: string }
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
  onRevoked?: () => void;
  onScopeAbort?: () => void;
}

/**
 * Passive lifecycle listener on `<nimi-shell>`.
 * Never calls `requireNimiRuntime({ silent: false })` on startup, and NEVER wipes
 * mirror widgets or local settings on transient `nimi:scope-change({ scope: null })`.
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
  bindScopeSignal(shell.scope);

  const onScopeChange = (ev: Event) => {
    const detail = (ev as CustomEvent<{ scope: NimiAppScope | null }>).detail;
    const nextScope = detail?.scope ?? null;
    bindScopeSignal(nextScope);
    if (nextScope === null) {
      // Transient disconnect: ONLY cancel in-flight AI operations; preserve mirror state.
      handlers.onTransientDisconnect?.();
    }
  };

  const onDisconnected = (ev: Event) => {
    const detail = (ev as CustomEvent<{ manual?: boolean; retained?: boolean }>).detail;
    if (detail?.retained === false || detail?.manual === true) {
      handlers.onRevoked?.();
    } else {
      handlers.onTransientDisconnect?.();
    }
  };

  const onRevoked = () => {
    handlers.onRevoked?.();
  };

  shell.addEventListener('nimi:scope-change', onScopeChange);
  shell.addEventListener('nimi:disconnected', onDisconnected);
  shell.addEventListener('nimi:revoked', onRevoked);

  return () => {
    detachScopeSignal?.();
    shell.removeEventListener('nimi:scope-change', onScopeChange);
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

  const stream = await scope.client.ai.text.streamTurn({
    selection: { slotId: COMPANION_SLOT_ID },
    messages,
    temperature: options.mode === 'layout' ? 0.5 : 0.7,
    maxTokens: 320,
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
        break;
      }
    }

    if (canceled) {
      return { status: 'canceled', text: accumulated.trim() };
    }
    return { status: 'completed', text: accumulated.trim() };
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
  const voiceId = voiceSlot?.voiceId?.trim();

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
