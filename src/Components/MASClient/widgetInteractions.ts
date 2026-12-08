import type { MASClient, StoredInteractionState } from '@redhat-cloud-services/mas-client';

export type WidgetInteraction = Pick<StoredInteractionState, 'interactionId' | 'revision' | 'status'> &
  Partial<Pick<StoredInteractionState, 'answer'>>;

export interface InteractiveWidget {
  key: string;
  executionId: string;
  invocationId?: string;
  widgetId?: string;
  interaction?: WidgetInteraction;
}

export type TurnStatus = 'PENDING' | 'QUEUED' | 'RUNNING' | 'COMPLETED' | 'FAILED' | 'CANCELLED' | 'LOCKED' | 'IN_USE';

export function isTerminalTurn(status?: TurnStatus): boolean {
  return status === 'COMPLETED' || status === 'FAILED' || status === 'CANCELLED';
}

type InteractionClient = Pick<MASClient, 'replyToInteraction' | 'getSessionInteractions'>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function isInteraction(value: unknown): value is WidgetInteraction {
  return (
    isRecord(value) &&
    typeof value.interactionId === 'string' &&
    value.interactionId.length > 0 &&
    typeof value.revision === 'number' &&
    Number.isFinite(value.revision) &&
    (value.status === 'pending' || value.status === 'answered' || value.status === 'expired' || value.status === 'cancelled')
  );
}

function keyFor(sessionId: string, widget: InteractiveWidget, interactionId: string): string {
  return JSON.stringify([sessionId, widget.executionId, widget.key, interactionId]);
}

/** Manager-owned state survives message rerenders and card remounts. */
export class WidgetInteractionController {
  private readonly states = new Map<string, WidgetInteraction>();
  private readonly pending = new Set<string>();
  private readonly conflicts = new Set<string>();
  private readonly errors = new Map<string, string>();
  private readonly listeners = new Set<() => void>();
  private readonly terminalTurns = new Set<string>();

  constructor(private readonly client: InteractionClient) {}

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private notify() {
    this.listeners.forEach((listener) => listener());
  }

  observeTurn(sessionId: string, executionId: string, status?: TurnStatus) {
    const key = JSON.stringify([sessionId, executionId]);
    if (isTerminalTurn(status) && !this.terminalTurns.has(key)) {
      this.terminalTurns.add(key);
      this.notify();
    }
  }

  private merge(key: string, incoming: WidgetInteraction) {
    const previous = this.states.get(key);
    if (!previous || incoming.revision > previous.revision) {
      this.states.set(key, incoming);
      this.notify();
    }
  }

  observe(sessionId: string, widget: InteractiveWidget) {
    const incoming = widget.interaction;
    if (!isInteraction(incoming)) return;
    const key = keyFor(sessionId, widget, incoming.interactionId);
    this.merge(key, incoming);
  }

  state(sessionId: string, widget: InteractiveWidget) {
    const incoming = isInteraction(widget.interaction) ? widget.interaction : undefined;
    const terminal = this.terminalTurns.has(JSON.stringify([sessionId, widget.executionId]));
    if (!incoming) return { interaction: undefined, submitting: false, error: undefined, terminal };
    const key = keyFor(sessionId, widget, incoming.interactionId);
    const stored = this.states.get(key);
    return {
      interaction: stored && stored.revision >= incoming.revision ? stored : incoming,
      submitting: this.pending.has(key),
      error: this.errors.get(key),
      terminal,
    };
  }

  private async refresh(client: InteractionClient, sessionId: string, widget: InteractiveWidget, interaction: WidgetInteraction, key: string) {
    const events = await client.getSessionInteractions(sessionId, widget.executionId);
    let latest: WidgetInteraction | undefined;
    for (const event of events) {
      if (!isRecord(event) || (event.type !== 'interaction.requested' && event.type !== 'interaction.updated')) continue;
      if (event.execution_id !== widget.executionId || event.invocation_id !== widget.invocationId || !isRecord(event.interaction)) continue;
      if (event.payload !== null && (!isRecord(event.payload) || event.payload.widgetId !== widget.widgetId)) continue;
      const raw = event.interaction;
      const candidate = { interactionId: raw.interaction_id, revision: raw.revision, status: raw.status, answer: raw.answer };
      if (!isInteraction(candidate) || candidate.interactionId !== interaction.interactionId || candidate.revision < interaction.revision) continue;
      if (!latest || candidate.revision > latest.revision) latest = candidate;
    }
    if (!latest) throw new Error('Unable to refresh this interaction. Please retry.');
    this.merge(key, latest);
    this.conflicts.delete(key);
    this.notify();
  }

  async submit(sessionId: string, widget: InteractiveWidget, answer: unknown): Promise<void> {
    const state = this.state(sessionId, widget);
    const initial = state.interaction;
    if (state.terminal || !initial || initial.status !== 'pending' || !isRecord(answer)) throw new Error('This interaction cannot be submitted.');
    const key = keyFor(sessionId, widget, initial.interactionId);
    if (this.pending.has(key)) throw new Error('Submission is already in progress.');
    this.merge(key, initial);
    this.pending.add(key);
    this.errors.delete(key);
    this.notify();
    try {
      if (this.conflicts.has(key)) {
        await this.refresh(this.client, sessionId, widget, initial, key);
        throw new Error('Interaction refreshed. Please review it before retrying.');
      }
      const result = await this.client.replyToInteraction({
        sessionId,
        executionId: widget.executionId,
        interactionId: initial.interactionId,
        revision: initial.revision,
        answer,
      });
      if (
        result.interaction_id !== initial.interactionId ||
        result.revision < initial.revision ||
        !isInteraction({ interactionId: result.interaction_id, revision: result.revision, status: result.status })
      ) {
        throw new Error('Invalid interaction response.');
      }
      this.merge(key, {
        ...initial,
        revision: result.revision,
        status: result.status,
        answer: result.status === 'answered' ? answer : undefined,
      });
    } catch (error) {
      if (isRecord(error) && error.status === 409) {
        this.conflicts.add(key);
        try {
          await this.refresh(this.client, sessionId, widget, initial, key);
        } catch {
          // Keep the conflict marker: no further submission until refresh succeeds.
        }
      }
      this.errors.set(key, error instanceof Error ? error.message : 'Unable to submit answer. Please retry.');
      throw error;
    } finally {
      this.pending.delete(key);
      this.notify();
    }
  }
}
