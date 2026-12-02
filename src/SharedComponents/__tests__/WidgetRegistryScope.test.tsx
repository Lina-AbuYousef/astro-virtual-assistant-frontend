import React from 'react';
import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import AstroVirtualAssistant from '../AstroVirtualAssistant/AstroVirtualAssistant';
import VAEmbed from '../VAEmbed/VAEmbed';

jest.mock('../../aiClients/useStateManager', () => () => ({
  currentModel: 'MAS',
  managers: [{ model: 'MAS', stateManager: {} }],
  setCurrentModel: jest.fn(),
}));
jest.mock('../../utils/VirtualAssistantStateSingleton', () => ({ useIsOpen: () => [true, jest.fn()] }));
jest.mock('@redhat-cloud-services/ai-react-state', () => ({ AIStateProvider: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
jest.mock('@patternfly/chatbot', () => ({ ChatbotDisplayMode: { embedded: 'embedded' } }));
jest.mock('../../Components/UniversalChatbot/UniversalBadge', () => () => null);
jest.mock(
  '../../Components/UniversalChatbot/UniversalChatbot',
  () =>
    function MockChatbot() {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const { WidgetRegistryContext } = require('../../Components/MASClient/WidgetRegistryContext');
      return (
        <WidgetRegistryContext.Consumer>{(value: string | undefined) => <span>{value ?? 'not configured'}</span>}</WidgetRegistryContext.Consumer>
      );
    }
);

it('passes the host registry scope through both exposed entry points', () => {
  const { unmount } = render(<AstroVirtualAssistant showAssistant widgetRegistryScope="chromeRegistry" />);
  expect(screen.getByText('chromeRegistry')).toBeInTheDocument();
  unmount();
  render(<VAEmbed widgetRegistryScope="embeddedRegistry" />);
  expect(screen.getByText('embeddedRegistry')).toBeInTheDocument();
});
