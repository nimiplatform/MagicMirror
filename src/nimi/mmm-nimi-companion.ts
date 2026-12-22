export type CompanionBriefingStatus =
  | 'idle'
  | 'streaming'
  | 'completed'
  | 'canceled'
  | 'truncated'
  | 'error';

export interface CompanionDisplayState {
  text: string;
  mode: 'briefing' | 'note' | 'layout';
  status: CompanionBriefingStatus;
  streaming: boolean;
  updatedAt: string | null;
  visibleOnMirror: boolean;
}

const initialState: CompanionDisplayState = {
  text: '',
  mode: 'briefing',
  status: 'idle',
  streaming: false,
  updatedAt: null,
  visibleOnMirror: true,
};

let sharedState: CompanionDisplayState = { ...initialState };

export function getCompanionDisplayState(): CompanionDisplayState {
  return { ...sharedState };
}

export function setCompanionDisplayState(partial: Partial<CompanionDisplayState>): void {
  const nextText = partial.text !== undefined ? partial.text : sharedState.text;
  const nextStreaming = partial.streaming !== undefined ? partial.streaming : sharedState.streaming;
  const nextUpdatedAt = partial.updatedAt !== undefined ? partial.updatedAt : sharedState.updatedAt;
  let nextStatus: CompanionBriefingStatus;
  if (partial.status !== undefined) {
    nextStatus = partial.status;
  } else if (nextStreaming) {
    nextStatus = 'streaming';
  } else if (!nextText.trim()) {
    nextStatus = 'idle';
  } else if (partial.updatedAt) {
    nextStatus = 'completed';
  } else if (sharedState.status === 'streaming') {
    nextStatus = nextUpdatedAt ? 'completed' : 'idle';
  } else {
    nextStatus = sharedState.status;
  }

  sharedState = {
    ...sharedState,
    ...partial,
    status: nextStatus,
  };
  const mm = (globalThis as Record<string, unknown>).MM as
    | { sendNotification?: (name: string, payload: unknown, sender: null) => void }
    | undefined;
  mm?.sendNotification?.('NIMI_COMPANION_STATE', { ...sharedState }, null);
}

/**
 * Registers `MMM-Nimi-Companion` into MagicMirror²'s authentic `Module` registry.
 * Stays completely silent and uncluttered on the black glass until the user
 * requests an ambient briefing or reflection note. Incomplete (canceled, truncated,
 * or errored) briefings never masquerade as completed notes on the mirror glass.
 */
export function registerMmmNimiCompanionModule(): void {
  const ModuleCtor = (globalThis as Record<string, unknown>).Module as
    | { register?: (name: string, def: Record<string, unknown>) => void }
    | undefined;
  if (!ModuleCtor?.register) return;

  ModuleCtor.register('MMM-Nimi-Companion', {
    defaults: {
      language: 'en',
    },

    start(this: { state: CompanionDisplayState }) {
      this.state = getCompanionDisplayState();
    },

    notificationReceived(
      this: { state: CompanionDisplayState; updateDom: (speed?: number) => void },
      notification: string,
      payload: unknown,
    ) {
      if (notification === 'NIMI_COMPANION_STATE' && payload && typeof payload === 'object') {
        this.state = { ...(payload as CompanionDisplayState) };
        this.updateDom(0);
      }
    },

    getDom(this: { state?: CompanionDisplayState }) {
      const state = this.state ?? getCompanionDisplayState();
      const wrapper = document.createElement('div');
      wrapper.className = 'mmm-nimi-companion';

      const canDisplayOnMirror =
        state.visibleOnMirror
        && Boolean(state.text.trim())
        && (state.status === 'completed' || state.status === 'streaming');

      if (!canDisplayOnMirror) {
        wrapper.classList.add('mmm-nimi-companion--idle');
        return wrapper;
      }

      const body = document.createElement('p');
      body.className = 'mmm-nimi-companion__text light small bright';
      body.textContent = state.text;
      wrapper.appendChild(body);

      if (state.streaming) {
        const meta = document.createElement('div');
        meta.className = 'mmm-nimi-companion__meta xsmall dimmed';
        meta.textContent = 'Streaming ambient note…';
        wrapper.appendChild(meta);
      } else if (state.status === 'completed' && state.updatedAt) {
        const meta = document.createElement('div');
        meta.className = 'mmm-nimi-companion__meta xsmall dimmed';
        meta.textContent = `Ambient note · ${state.updatedAt}`;
        wrapper.appendChild(meta);
      }

      return wrapper;
    },
  });
}
