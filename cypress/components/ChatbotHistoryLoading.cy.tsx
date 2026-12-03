import React from 'react';
import { ScalprumProvider } from '@scalprum/react-core';
import { AIStateProvider } from '@redhat-cloud-services/ai-react-state';
import { createClientStateManager } from '@redhat-cloud-services/ai-client-state';
import { IAIClient } from '@redhat-cloud-services/ai-client-common';
import { ChatbotDisplayMode } from '@patternfly/chatbot';

import UniversalChatbot from '../../src/Components/UniversalChatbot/UniversalChatbot';
import { Models, StateManagerConfiguration } from '../../src/aiClients/types';

const mockChromeApi = {
  auth: {
    getToken: () => Promise.resolve('mock-token'),
    getUser: () =>
      Promise.resolve({
        identity: {
          user: {
            username: 'testuser',
          },
        },
      }),
  },
  getEnvironment: () => 'stage',
  isBeta: () => false,
};

const conversations = [
  { id: 'conv-1', title: 'First conversation', locked: false, createdAt: new Date('2026-01-01') },
  { id: 'conv-2', title: 'Second conversation', locked: false, createdAt: new Date('2026-01-02') },
];

// Client whose init() stays pending until the test resolves it.
const createDeferredClient = () => {
  let resolve!: (value: { conversations: typeof conversations }) => void;
  const promise = new Promise<{ conversations: typeof conversations }>((res) => {
    resolve = res;
  });

  const client = {
    init: () => promise,
    getConversationHistory: cy.stub().resolves([]),
    createNewConversation: cy.stub().resolves(conversations[0]),
    sendMessage: cy.stub().resolves({ messageId: 'm1', answer: 'ok', conversationId: 'conv-1' }),
    healthCheck: cy.stub().resolves({ status: 'ok' }),
  };

  return { client, resolve };
};

const mountChatbot = (stateManager: ReturnType<typeof createClientStateManager>) => {
  const manager = {
    model: Models.ASK_RED_HAT,
    historyManagement: true,
    streamMessages: false,
    modelName: 'Ask Red Hat',
    docsUrl: '',
    selectionTitle: 'Ask Red Hat',
    selectionDescription: 'Ask Red Hat',
    stateManager,
  } as unknown as StateManagerConfiguration<IAIClient>;

  cy.mount(
    <ScalprumProvider config={{}} api={{ chrome: mockChromeApi }}>
      <AIStateProvider stateManager={stateManager}>
        {/* Embedded inside a sized panel so the drawer is laid out and visible in the test. */}
        <div className="virtualAssistant" style={{ width: 420, height: 600 }}>
          <div className="va-embed" style={{ height: '100%' }}>
            <UniversalChatbot
              managers={[manager]}
              currentModel={Models.ASK_RED_HAT}
              setCurrentModel={() => undefined}
              setOpen={() => undefined}
              displayMode={ChatbotDisplayMode.embedded}
            />
          </div>
        </div>
      </AIStateProvider>
    </ScalprumProvider>
  );
};

describe('Chat history loading state', () => {
  it('shows the loading state while initialization is pending, then the conversations', () => {
    const { client, resolve } = createDeferredClient();
    const stateManager = createClientStateManager(client as unknown as IAIClient);
    mountChatbot(stateManager);

    // Kick off initialization without awaiting it, so the drawer can open mid-flight.
    cy.then(() => {
      void stateManager.init();
    });

    cy.get('button[aria-label="Chat history menu"]').click();
    cy.get('.pf-chatbot__history-loading').should('be.visible');
    // The not-yet-populated list must not be presented as the final state.
    cy.get('.pf-chatbot__history').contains('First conversation').should('not.exist');

    cy.then(() => resolve({ conversations }));

    cy.get('.pf-chatbot__history-loading').should('not.exist');
    cy.get('.pf-chatbot__history').contains('First conversation').should('be.visible');
    cy.get('.pf-chatbot__history').contains('Second conversation').should('be.visible');
  });
});
