import React from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { AIStateProvider } from '@redhat-cloud-services/ai-react-state';
import { createClientStateManager } from '@redhat-cloud-services/ai-client-state';
import { getModule, getScalprum } from '@scalprum/core';
import UniversalMessages from '../UniversalMessages';
import MASMessageEntry from '../../MASClient/MASMessageEntry';
import { chunk } from '../../MASClient/testFixtures/chunkFixture';
import { WidgetMeta } from '../../MASClient/types';
import { WidgetRegistryContext } from '../../MASClient/WidgetRegistryContext';

jest.unmock('@redhat-cloud-services/ai-react-state');
jest.unmock('@redhat-cloud-services/ai-client-state');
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
