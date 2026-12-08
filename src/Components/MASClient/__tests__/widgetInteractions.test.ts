import { InteractiveWidget, WidgetInteractionController } from '../widgetInteractions';
import type { InteractionStatus, SessionInteractionEvent } from '@redhat-cloud-services/mas-client';

const unusedClient = () => ({ replyToInteraction: jest.fn(), getSessionInteractions: jest.fn() });

const widget: InteractiveWidget = {
  key: 'exec::inv::widget',
  executionId: 'exec',
  invocationId: 'inv',
  widgetId: 'widget',
  interaction: { interactionId: 'interaction', revision: 3, status: 'pending' },
};
const event = (revision: number, status: InteractionStatus, answer: unknown = null): SessionInteractionEvent => ({
  type: 'interaction.updated',
  event_id: 'event',
  node_uid: 'node',
  execution_id: 'exec',
  invocation_id: 'inv',
  payload: { type: 'widget', widgetId: 'widget', widget: 'multiple-choice', schemaVersion: '1.0', revision: 1, input: {} },
  interaction: {
    interaction_id: 'interaction',
    revision,
    status,
    answer,
    request: { key: 'key', prompt: 'prompt', answer_schema: {}, timeout_seconds: null },
    expires_at: null,
  },
});

it('submits the interaction revision and retains accepted state per session and widget', async () => {
  const client = {
    replyToInteraction: jest.fn().mockResolvedValue({ interaction_id: 'interaction', revision: 4, status: 'answered' }),
    getSessionInteractions: jest.fn(),
  };
  const controller = new WidgetInteractionController(client);
  await controller.submit('session', widget, { selected: 'API' });
  expect(client.replyToInteraction).toHaveBeenCalledWith({
    sessionId: 'session',
    executionId: 'exec',
    interactionId: 'interaction',
    revision: 3,
    answer: { selected: 'API' },
  });
  expect(controller.state('session', widget).interaction).toEqual({
    interactionId: 'interaction',
    revision: 4,
    status: 'answered',
    answer: { selected: 'API' },
  });
  expect(controller.state('other', widget).interaction?.status).toBe('pending');
  expect(controller.state('session', { ...widget, key: 'another' }).interaction?.status).toBe('pending');
  expect(
    controller.state('session', { ...widget, interaction: { interactionId: 'interaction', revision: 5, status: 'cancelled' } }).interaction?.status
  ).toBe('cancelled');
});

it('keeps a newer observed terminal state when an older snapshot is replayed', () => {
  const controller = new WidgetInteractionController(unusedClient());
  controller.observe('session', { ...widget, interaction: { interactionId: 'interaction', revision: 5, status: 'cancelled' } });
  controller.observe('session', widget);
  expect(controller.state('session', widget).interaction).toEqual({ interactionId: 'interaction', revision: 5, status: 'cancelled' });
});

it('does not overwrite a newer streamed revision with a late submission response', async () => {
  let resolve!: (value: { interaction_id: string; revision: number; status: 'answered' }) => void;
  const client = {
    replyToInteraction: jest.fn(
      () =>
        new Promise<{ interaction_id: string; revision: number; status: 'answered' }>((done) => {
          resolve = done;
        })
    ),
    getSessionInteractions: jest.fn(),
  };
  const controller = new WidgetInteractionController(client);
  const initial = { ...widget, interaction: { interactionId: 'interaction', revision: 2, status: 'pending' as const } };
  const pending = controller.submit('session', initial, { selected: 'API' });
  controller.observe('session', { ...initial, interaction: { ...initial.interaction, revision: 4, status: 'cancelled' } });
  resolve({ interaction_id: 'interaction', revision: 3, status: 'answered' });
  await pending;
  expect(controller.state('session', initial).interaction).toMatchObject({ revision: 4, status: 'cancelled' });
});

it('does not overwrite a newer stream revision with a late conflict refresh', async () => {
  let resolve!: (events: SessionInteractionEvent[]) => void;
  const client = {
    replyToInteraction: jest.fn().mockRejectedValue(Object.assign(new Error('Conflict'), { status: 409 })),
    getSessionInteractions: jest.fn(
      () =>
        new Promise<SessionInteractionEvent[]>((done) => {
          resolve = done;
        })
    ),
  };
  const controller = new WidgetInteractionController(client);
  const pending = controller.submit('session', widget, { selected: 'API' });
  await Promise.resolve();
  controller.observe('session', { ...widget, interaction: { interactionId: 'interaction', revision: 5, status: 'cancelled' } });
  resolve([event(4, 'pending')]);
  await expect(pending).rejects.toThrow('Conflict');
  expect(controller.state('session', widget).interaction).toMatchObject({ revision: 5, status: 'cancelled' });
});

it.each(['COMPLETED', 'FAILED', 'CANCELLED'] as const)('never dispatches a stale pending card after turn %s', async (status) => {
  const client = { replyToInteraction: jest.fn(), getSessionInteractions: jest.fn() };
  const controller = new WidgetInteractionController(client);
  controller.observeTurn('session', widget.executionId, status);
  await expect(controller.submit('session', widget, { selected: 'API' })).rejects.toThrow('cannot be submitted');
  expect(client.replyToInteraction).not.toHaveBeenCalled();
});

it('locks duplicate submissions and leaves a retryable failure on the owning card', async () => {
  let reject!: (reason: Error) => void;
  const client = {
    replyToInteraction: jest.fn(
      () =>
        new Promise<never>((_resolve, fail) => {
          reject = fail;
        })
    ),
    getSessionInteractions: jest.fn(),
  };
  const controller = new WidgetInteractionController(client);
  const first = controller.submit('session', widget, { selected: 'API' });
  expect(controller.state('session', widget).submitting).toBe(true);
  await expect(controller.submit('session', widget, { selected: 'API' })).rejects.toThrow('already in progress');
  expect(client.replyToInteraction).toHaveBeenCalledTimes(1);
  reject(new Error('Temporary failure'));
  await expect(first).rejects.toThrow('Temporary failure');
  expect(controller.state('session', widget)).toMatchObject({ submitting: false, error: 'Temporary failure', interaction: { status: 'pending' } });
});

it('refreshes a conflict before another submission and uses the refreshed interaction revision', async () => {
  const conflict = Object.assign(new Error('Conflict'), { status: 409 });
  const client = {
    replyToInteraction: jest
      .fn()
      .mockRejectedValueOnce(conflict)
      .mockResolvedValueOnce({ interaction_id: 'interaction', revision: 6, status: 'answered' }),
    getSessionInteractions: jest.fn().mockResolvedValue([event(5, 'pending')]),
  };
  const controller = new WidgetInteractionController(client);
  await expect(controller.submit('session', widget, { selected: 'API' })).rejects.toBe(conflict);
  expect(client.getSessionInteractions).toHaveBeenCalledWith('session', 'exec');
  expect(controller.state('session', widget).interaction?.revision).toBe(5);
  await controller.submit('session', widget, { selected: 'API' });
  expect(client.replyToInteraction).toHaveBeenLastCalledWith(expect.objectContaining({ revision: 5 }));
});

it('does not submit again when conflict refresh fails or returns unrelated data', async () => {
  const client = {
    replyToInteraction: jest.fn().mockRejectedValue(Object.assign(new Error('Conflict'), { status: 409 })),
    getSessionInteractions: jest
      .fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce([{ ...event(5, 'pending'), execution_id: 'other' }])
      .mockResolvedValueOnce([event(6, 'answered', { selected: 'API' })]),
  };
  const controller = new WidgetInteractionController(client);
  await expect(controller.submit('session', widget, { selected: 'API' })).rejects.toThrow('Conflict');
  await expect(controller.submit('session', widget, { selected: 'API' })).rejects.toThrow('Unable to refresh');
  await expect(controller.submit('session', widget, { selected: 'API' })).rejects.toThrow('Interaction refreshed');
  expect(client.replyToInteraction).toHaveBeenCalledTimes(1);
  expect(controller.state('session', widget).interaction).toMatchObject({ revision: 6, status: 'answered', answer: { selected: 'API' } });
});

it('rejects invalid or terminal submissions', async () => {
  const controller = new WidgetInteractionController(unusedClient());
  await expect(controller.submit('session', widget, null)).rejects.toThrow('cannot be submitted');
  await expect(
    controller.submit('session', { ...widget, interaction: { interactionId: 'interaction', revision: 4, status: 'expired' } }, {})
  ).rejects.toThrow('cannot be submitted');
});
