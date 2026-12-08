import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { AIStateProvider } from '@redhat-cloud-services/ai-react-state';
import { createClientStateManager } from '@redhat-cloud-services/ai-client-state';
import { MASClient } from '@redhat-cloud-services/mas-client';
import { TextDecoder, TextEncoder } from 'util';
import { getModule, getScalprum } from '@scalprum/core';
import UniversalMessages from '../UniversalMessages';
import MASMessageEntry from '../../MASClient/MASMessageEntry';
import { chunk } from '../../MASClient/testFixtures/chunkFixture';
import { WidgetMeta } from '../../MASClient/types';
import { WidgetRegistryContext } from '../../MASClient/WidgetRegistryContext';
import { WidgetInteractionController } from '../../MASClient/widgetInteractions';
import { MASWidgets } from '../../MASClient/MASWidgets';

jest.unmock('@redhat-cloud-services/ai-react-state');
jest.unmock('@redhat-cloud-services/ai-client-state');
jest.unmock('@redhat-cloud-services/mas-client');
jest.mock('@scalprum/core', () => ({ getModule: jest.fn(), getScalprum: jest.fn() }));
jest.mock('../../MASClient/MASAgentStatusPanel', () => () => null);
jest.mock('../UniversalBanner', () => () => null);
jest.mock('@patternfly/chatbot', () => ({
  ChatbotContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  MessageBox: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  ChatbotWelcomePrompt: () => null,
  Message: ({ content, extraContent }: { content: string; extraContent?: { afterMainContent?: React.ReactNode } }) => (
    <div>
      {content}
      {extraContent?.afterMainContent}
    </div>
  ),
}));

it('renders processed chunks through the state manager, replaying and updating independent instances', async () => {
  jest.spyOn(console, 'error').mockImplementation(() => undefined);
  let handleChunk!: (value: typeof chunk) => void;
  let finish!: (value: typeof chunk) => void;
  const client = {
    getConversationHistory: jest.fn(async () => []),
    sendMessage: jest.fn((_session: string, _query: string, options: { handleChunk: typeof handleChunk }) => {
      handleChunk = options.handleChunk;
      return new Promise<typeof chunk>((resolve) => {
        finish = resolve;
      });
    }),
  };
  const manager = createClientStateManager(client as unknown as Parameters<typeof createClientStateManager>[0]);
  await manager.setActiveConversationId(chunk.conversationId);
  const Hello = jest.fn(({ input }: { input: { text: string; runId: string }; meta: WidgetMeta }) => (
    <span>
      {input.text} {input.runId}
    </span>
  ));
  const Registry = jest.fn(({ payload }: { payload: { widgetId: string; input: { text: string; bad?: boolean } } }) => {
    if (payload.input.bad) throw new Error('invalid card');
    return <div data-testid={payload.widgetId}>{payload.input.text}</div>;
  });
  (getModule as jest.Mock).mockImplementation(async (scope: string, module: string, name: string) => {
    if (scope === 'customRegistry' && module === './DefaultWidgetRenderer' && name === 'DefaultWidgetRenderer') return Registry;
    if (scope === 'frontendStarterApp' && module === './HelloWorld' && name === 'default') return Hello;
    throw new Error('unexpected lookup');
  });
  (getScalprum as jest.Mock).mockReturnValue({ pluginStore: { getExposedModule: async () => ({ default: Hello }) } });
  render(
    <WidgetRegistryContext.Provider value="customRegistry">
      <AIStateProvider stateManager={manager}>
        <UniversalMessages
          avatar=""
          setIsBannerOpen={() => undefined}
          isBannerOpen={false}
          scrollToBottomRef={React.createRef()}
          MessageEntryComponent={MASMessageEntry}
        />
      </AIStateProvider>
    </WidgetRegistryContext.Provider>
  );
  const original = chunk.additionalAttributes.widgets[0];
  const card = (id: string, text: string, bad = false) => ({
    ...original,
    key: `exec-7::inv-2::${id}`,
    widgetId: id,
    envelope: { ...original.envelope, widget: 'multiple-choice', widgetId: id, input: { runId: 'FooBar', text, bad } },
  });
  const first = card('first', 'First');
  const second = card('second', 'Second');
  const broken = card('broken', 'Broken', true);
  const snapshot = { ...chunk, additionalAttributes: { ...chunk.additionalAttributes, widgets: [original, first, second, broken] } };
  let sending!: Promise<unknown>;
  act(() => {
    sending = manager.sendMessage('Question', { stream: true });
  });
  await waitFor(() => expect(handleChunk).toBeDefined());
  act(() => handleChunk(snapshot));
  expect(await screen.findByText('Hello from MAS FooBar')).toBeInTheDocument();
  const firstNode = await screen.findByTestId('first');
  const secondNode = await screen.findByTestId('second');
  expect(await screen.findByRole('alert')).toHaveTextContent('Unable to render widget');
  expect(Hello.mock.calls[0][0]).toEqual({
    input: original.envelope.input,
    meta: {
      widget: original.envelope.widget,
      schemaVersion: '1.0',
      instanceId: original.key,
      turnId: original.executionId,
      sessionId: chunk.conversationId,
    },
  });
  expect(Registry.mock.calls.some(([props]) => props.payload === first.envelope)).toBe(true);
  act(() => handleChunk(snapshot));
  expect(screen.getAllByTestId('first')).toHaveLength(1);
  expect(screen.getAllByTestId('second')).toHaveLength(1);
  const updated = { ...first, revision: 2, envelope: { ...first.envelope, revision: 2, input: { ...first.envelope.input, text: 'Updated' } } };
  const corrected = {
    ...broken,
    revision: 2,
    envelope: { ...broken.envelope, revision: 2, input: { ...broken.envelope.input, bad: false, text: 'Recovered' } },
  };
  const next = { ...snapshot, additionalAttributes: { ...snapshot.additionalAttributes, widgets: [original, updated, second, corrected] } };
  act(() => handleChunk(next));
  expect(screen.getByTestId('first')).toBe(firstNode);
  expect(firstNode).toHaveTextContent('Updated');
  expect(screen.getByTestId('second')).toBe(secondNode);
  expect(secondNode).toHaveTextContent('Second');
  expect(await screen.findByTestId('broken')).toHaveTextContent('Recovered');
  await act(async () => {
    finish(next);
    await sending;
  });
  expect(manager.getActiveConversationMessages()).toHaveLength(2);
  jest.restoreAllMocks();
});

it('renders a restored widget using the default registry and the original envelope', async () => {
  const original = chunk.additionalAttributes.widgets[0];
  const widget = { ...original, envelope: { ...original.envelope, widget: 'multiple-choice' } };
  const client = {
    getConversationHistory: jest.fn(async () => [
      { message_id: 'history', input: 'Question', answer: 'Restored answer', date: new Date(), additionalAttributes: { widgets: [widget] } },
    ]),
    sendMessage: jest.fn(),
  };
  const manager = createClientStateManager(client as unknown as Parameters<typeof createClientStateManager>[0]);
  await manager.setActiveConversationId(chunk.conversationId);
  const Registry = jest.fn(({ payload }: { payload: typeof widget.envelope }) => <span>{payload.widget}</span>);
  (getModule as jest.Mock).mockReset().mockResolvedValue(Registry);
  render(
    <AIStateProvider stateManager={manager}>
      <UniversalMessages
        avatar=""
        setIsBannerOpen={() => undefined}
        isBannerOpen={false}
        scrollToBottomRef={React.createRef()}
        MessageEntryComponent={MASMessageEntry}
      />
    </AIStateProvider>
  );
  expect(await screen.findByText('Restored answer')).toBeInTheDocument();
  expect(await screen.findByText('multiple-choice')).toBeInTheDocument();
  expect(getModule).toHaveBeenCalledWith('masWidgetRegistry', './DefaultWidgetRenderer', 'DefaultWidgetRenderer');
  expect(Registry.mock.calls[0][0].payload).toBe(widget.envelope);
});

it('submits only the owning reply and retains the confirmed selection on remount', async () => {
  const original = chunk.additionalAttributes.widgets[0];
  const card = (id: string) => ({
    ...original,
    key: `exec-${id}::inv-${id}::widget`,
    executionId: `exec-${id}`,
    invocationId: `inv-${id}`,
    widgetId: 'widget',
    revision: 9,
    envelope: { ...original.envelope, widget: 'multiple-choice', widgetId: 'widget', revision: 9, input: { options: ['API', 'CLI'] } },
    interaction: { interactionId: `interaction-${id}`, revision: 2, status: 'pending' as const },
  });
  const first = card('first');
  const second = card('second');
  let accept!: (value: { interaction_id: string; status: 'answered'; revision: number }) => void;
  const interactionClient = {
    replyToInteraction: jest.fn(
      () =>
        new Promise<{ interaction_id: string; status: 'answered'; revision: number }>((resolve) => {
          accept = resolve;
        })
    ),
    getSessionInteractions: jest.fn(),
  };
  const interactions = new WidgetInteractionController(interactionClient);
  const client = {
    getConversationHistory: jest.fn(async () => [
      { message_id: 'first', input: 'Question 1', answer: 'Reply 1', date: new Date(), additionalAttributes: { widgets: [first] } },
      { message_id: 'second', input: 'Question 2', answer: 'Reply 2', date: new Date(), additionalAttributes: { widgets: [second] } },
    ]),
    sendMessage: jest.fn(),
  };
  const manager = createClientStateManager(client as unknown as Parameters<typeof createClientStateManager>[0]);
  await manager.setActiveConversationId(chunk.conversationId);
  const Registry = ({ payload, onAnswer }: { payload: typeof first.envelope; onAnswer?: (answer: unknown) => Promise<void> }) => {
    const [selected, setSelected] = React.useState('');
    return (
      <div data-testid={payload.widgetId + '-' + payload.revision}>
        <button onClick={() => setSelected('API')}>API</button>
        {onAnswer && (
          <button
            onClick={() => {
              void onAnswer({ selected }).catch(() => undefined);
            }}
          >
            Submit
          </button>
        )}
      </div>
    );
  };
  (getModule as jest.Mock).mockReset().mockResolvedValue(Registry);
  const Entry: typeof MASMessageEntry = (props) => <MASMessageEntry {...props} interactions={interactions} />;
  const rendered = render(
    <AIStateProvider stateManager={manager}>
      <UniversalMessages
        avatar=""
        setIsBannerOpen={() => undefined}
        isBannerOpen={false}
        scrollToBottomRef={React.createRef()}
        MessageEntryComponent={Entry}
      />
    </AIStateProvider>
  );
  const cards = await screen.findAllByTestId('widget-9');
  fireEvent.click(within(cards[0]).getByText('API'));
  expect(screen.queryByText('Response recorded: API')).not.toBeInTheDocument();
  fireEvent.click(within(cards[0]).getByText('Submit'));
  fireEvent.click(within(cards[0]).getByText('Submit'));
  expect(interactionClient.replyToInteraction).toHaveBeenCalledTimes(1);
  expect(interactionClient.replyToInteraction).toHaveBeenCalledWith({
    sessionId: chunk.conversationId,
    executionId: 'exec-first',
    interactionId: 'interaction-first',
    revision: 2,
    answer: { selected: 'API' },
  });
  expect(screen.queryByText('Response recorded: API')).not.toBeInTheDocument();
  await act(async () => accept({ interaction_id: 'interaction-first', status: 'answered', revision: 3 }));
  expect(screen.getAllByText('Response recorded: API')).toHaveLength(1);
  expect(within(cards[0]).queryByText('Submit')).not.toBeInTheDocument();
  expect(within(cards[1]).getByText('Submit')).toBeInTheDocument();
  rendered.unmount();
  render(<MASWidgets widgets={[first]} sessionId={chunk.conversationId} interactions={interactions} />);
  expect(await screen.findByText('Response recorded: API')).toBeInTheDocument();
  expect(screen.queryByText('Submit')).not.toBeInTheDocument();
  expect(interactionClient.replyToInteraction).toHaveBeenCalledTimes(1);
});

it('streams a pending card through the published MAS client and confirms only after its reply is accepted', async () => {
  const originalDecoder = global.TextDecoder;
  global.TextDecoder = TextDecoder as typeof global.TextDecoder;
  const timeout = Object.getOwnPropertyDescriptor(AbortSignal, 'timeout');
  const any = Object.getOwnPropertyDescriptor(AbortSignal, 'any');
  const randomUUID = Object.getOwnPropertyDescriptor(crypto, 'randomUUID');
  Object.defineProperty(AbortSignal, 'timeout', { configurable: true, value: () => new AbortController().signal });
  Object.defineProperty(AbortSignal, 'any', { configurable: true, value: () => new AbortController().signal });
  Object.defineProperty(crypto, 'randomUUID', { configurable: true, value: () => '00000000-0000-4000-8000-000000000001' });
  try {
    const event = {
      type: 'interaction.requested',
      event_id: 'event',
      execution_id: 'exec-clicked',
      invocation_id: 'inv-clicked',
      node_uid: 'node',
      payload: { type: 'widget', widgetId: 'card-clicked', widget: 'multiple-choice', schemaVersion: '1.0', revision: 9, input: {} },
      interaction: {
        interaction_id: 'interaction-clicked',
        revision: 2,
        status: 'pending',
        request: { key: 'choice', prompt: 'Pick', answer_schema: {}, timeout_seconds: null },
        expires_at: null,
        answer: null,
      },
    };
    const otherEvent = {
      ...event,
      event_id: 'other-event',
      invocation_id: 'inv-other',
      payload: { ...event.payload, widgetId: 'card-other' },
      interaction: { ...event.interaction, interaction_id: 'interaction-other', revision: 6 },
    };
    let finishStream!: () => void;
    const streamEnd = new Promise<{ done: true; value: undefined }>((resolve) => {
      finishStream = () => resolve({ done: true, value: undefined });
    });
    const read = jest
      .fn()
      .mockResolvedValueOnce({ done: false, value: new TextEncoder().encode(`${JSON.stringify(otherEvent)}\n${JSON.stringify(event)}\n`) })
      .mockImplementation(() => streamEnd);
    let accept!: () => void;
    const accepted = new Promise<Response>((resolve) => {
      accept = () =>
        resolve({ ok: true, json: async () => ({ interaction_id: 'interaction-clicked', status: 'answered', revision: 3 }) } as Response);
    });
    const fetchMock = jest.fn(async (url: RequestInfo | URL, _init?: RequestInit) => {
      void _init;
      const path = String(url);
      if (path.includes('session.interaction.reply')) return accepted;
      if (path.includes('session.subscribe'))
        return { ok: true, body: { getReader: () => ({ read, releaseLock: jest.fn() }) } } as unknown as Response;
      if (path.includes('session.chat.get')) return { ok: true, json: async () => ({ messages: [], status: 'RUNNING' }) } as Response;
      if (path.includes('user.session.submit')) return { ok: true, json: async () => ({}) } as Response;
      throw new Error(`Unexpected request: ${path}`);
    });
    const client = new MASClient({ baseUrl: 'https://mas.example', blueprintId: 'blueprint', fetchFunction: fetchMock as typeof fetch });
    const manager = createClientStateManager(client);
    const interactions = new WidgetInteractionController(client);
    await manager.setActiveConversationId('session-clicked');
    (getModule as jest.Mock)
      .mockReset()
      .mockResolvedValue(({ payload, onAnswer }: { payload: { widgetId: string }; onAnswer?: (answer: unknown) => Promise<void> }) => (
        <button
          onClick={() => {
            void onAnswer?.({ selected: 'API' });
          }}
        >
          Choose {payload.widgetId}
        </button>
      ));
    const Entry: typeof MASMessageEntry = (props) => <MASMessageEntry {...props} interactions={interactions} />;
    render(
      <AIStateProvider stateManager={manager}>
        <UniversalMessages
          avatar=""
          setIsBannerOpen={() => undefined}
          isBannerOpen={false}
          scrollToBottomRef={React.createRef()}
          MessageEntryComponent={Entry}
        />
      </AIStateProvider>
    );
    let sending!: Promise<unknown>;
    act(() => {
      sending = manager.sendMessage('Question', { stream: true });
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Choose card-clicked' }));
    await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => String(url).includes('session.interaction.reply'))).toBe(true));
    const reply = fetchMock.mock.calls.find(([url]) => String(url).includes('session.interaction.reply'));
    expect(reply?.[1]).toMatchObject({ method: 'POST' });
    expect(JSON.parse((reply?.[1] as RequestInit).body as string)).toEqual({
      sessionId: 'session-clicked',
      executionId: 'exec-clicked',
      interactionId: 'interaction-clicked',
      revision: 2,
      answer: { selected: 'API' },
    });
    expect(screen.queryByText('Response recorded: API')).not.toBeInTheDocument();
    await act(async () => {
      accept();
    });
    expect(await screen.findByText('Response recorded: API')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Choose card-other' })).toBeEnabled();
    await act(async () => {
      finishStream();
      await sending;
    });
  } finally {
    if (timeout) Object.defineProperty(AbortSignal, 'timeout', timeout);
    else Reflect.deleteProperty(AbortSignal, 'timeout');
    if (any) Object.defineProperty(AbortSignal, 'any', any);
    else Reflect.deleteProperty(AbortSignal, 'any');
    if (randomUUID) Object.defineProperty(crypto, 'randomUUID', randomUUID);
    else Reflect.deleteProperty(crypto, 'randomUUID');
    global.TextDecoder = originalDecoder;
  }
});
