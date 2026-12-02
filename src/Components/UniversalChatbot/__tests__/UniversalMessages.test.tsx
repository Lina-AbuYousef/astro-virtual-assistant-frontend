import React from 'react';
import { act, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { useActiveConversation, useInitLimitation, useIsInitializing, useMessages, useSendMessage } from '@redhat-cloud-services/ai-react-state';
import { getModule } from '@scalprum/core';
import UniversalMessages from '../UniversalMessages';
import MASMessageEntry from '../../MASClient/MASMessageEntry';
import { chunk } from '../../MASClient/testFixtures/chunkFixture';

jest.mock('@redhat-cloud-services/ai-react-state', () => ({
  useMessages: jest.fn(),
  useInitLimitation: jest.fn(),
  useActiveConversation: jest.fn(),
  useIsInitializing: jest.fn(),
  useSendMessage: jest.fn(),
}));
jest.mock('@scalprum/core', () => ({ getModule: jest.fn(), getScalprum: jest.fn() }));
jest.mock('../../MASClient/MASAgentStatusPanel', () => () => null);
jest.mock('../../ARHClient/useArhMessageQuota', () => () => undefined);
jest.mock('../UniversalBanner', () => () => null);
jest.mock('@patternfly/chatbot', () => ({
  ChatbotContent: ({ children }: { children: React.ReactNode }) => <div data-testid="chatbot-content">{children}</div>,
  MessageBox: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  ChatbotWelcomePrompt: () => null,
  Message: ({ content, extraContent }: { content: string; extraContent?: { afterMainContent?: React.ReactNode } }) => (
    <div>
      {content}
      {extraContent?.afterMainContent}
    </div>
  ),
}));

const props = { avatar: '', setIsBannerOpen: jest.fn(), isBannerOpen: false, scrollToBottomRef: React.createRef<HTMLDivElement>() };
beforeEach(() => {
  jest.clearAllMocks();
  (useMessages as jest.Mock).mockReturnValue([]);
  (useInitLimitation as jest.Mock).mockReturnValue(undefined);
  (useActiveConversation as jest.Mock).mockReturnValue({ id: 'session-1' });
  (useIsInitializing as jest.Mock).mockReturnValue(false);
  (useSendMessage as jest.Mock).mockReturnValue(jest.fn());
});

it('renders chat and loading state', () => {
  const { rerender } = render(<UniversalMessages {...props} />);
  expect(screen.getByTestId('chatbot-content')).toBeInTheDocument();
  (useIsInitializing as jest.Mock).mockReturnValue(true);
  rerender(<UniversalMessages {...props} />);
  expect(screen.queryByTestId('chatbot-content')).not.toBeInTheDocument();
});

it('does not accept the removed debug event', () => {
  render(<UniversalMessages {...props} MessageEntryComponent={MASMessageEntry} />);
  act(() => window.dispatchEvent(new CustomEvent('mas-debug-message', { detail: chunk })));
  expect(screen.queryByText(chunk.answer)).not.toBeInTheDocument();
  expect(getModule).not.toHaveBeenCalled();
});

it('never loads widgets from user messages or invalid widget data', () => {
  const widget = chunk.additionalAttributes.widgets[0];
  (useMessages as jest.Mock).mockReturnValue([
    { id: 'user', role: 'user', answer: 'User', date: new Date(), additionalAttributes: { widgets: [widget] } },
    {
      id: 'bot',
      role: 'bot',
      answer: 'Bot',
      date: new Date(),
      additionalAttributes: { widgets: [null, { ...widget, envelope: { ...widget.envelope, input: null } }] },
    },
  ]);
  render(<UniversalMessages {...props} MessageEntryComponent={MASMessageEntry} />);
  expect(getModule).not.toHaveBeenCalled();
});
