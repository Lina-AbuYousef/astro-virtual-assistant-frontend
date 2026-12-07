import React from 'react';
import { AIStateProvider } from '@redhat-cloud-services/ai-react-state';
import { ChatbotDisplayMode } from '@patternfly/chatbot';
import { Bullseye, Content, Spinner } from '@patternfly/react-core';
import classnames from 'classnames';

import UniversalChatbot from '../../Components/UniversalChatbot/UniversalChatbot';
import useStateManager from '../../aiClients/useStateManager';
import { WidgetRegistryContext } from '../../Components/MASClient/WidgetRegistryContext';

import './VAEmbed.scss';

export interface VAEmbedProps {
  /** Callback function called when the virtual assistant should be closed */
  onClose?: () => void;
  /** Additional CSS class name for custom styling */
  className?: string;
  /** Chrome-registered federation scope for the shared MAS widget registry. */
  widgetRegistryScope?: string;
}

/**
 * VAEmbed - A version of the Virtual Assistant that can be embedded
 * within other components (e.g., help panels, sidebars) rather than rendered as a floating overlay.
 *
 * Unlike AstroVirtualAssistant which uses createPortal to render to document.body,
 * this component renders inline and can be placed anywhere in the component tree.
 */
const VAEmbed: React.FC<VAEmbedProps> = ({ onClose, className, widgetRegistryScope }) => {
  const { currentModel, managers, setCurrentModel } = useStateManager(true);
  const stateManager = managers && currentModel ? managers.find((m) => m.model === currentModel)?.stateManager : undefined;

  // Managers still loading (undefined = hooks not yet resolved)
  if (managers === undefined) {
    return (
      <Bullseye>
        <Spinner size="lg" aria-label="Loading Virtual Assistant" />
      </Bullseye>
    );
  }

  // Managers resolved but none available
  if (managers.length === 0 || !currentModel || !stateManager) {
    return (
      <Bullseye>
        <Content component="p">No assistant is currently available.</Content>
      </Bullseye>
    );
  }

  return (
    <AIStateProvider stateManager={stateManager}>
      <div className="virtualAssistant pf-v6-u-h-100">
        <div className={classnames('va-embed', className)}>
          <WidgetRegistryContext.Provider value={widgetRegistryScope}>
            <UniversalChatbot
              managers={managers}
              currentModel={currentModel}
              setCurrentModel={setCurrentModel}
              setOpen={() => onClose?.()}
              displayMode={ChatbotDisplayMode.embedded}
            />
          </WidgetRegistryContext.Provider>
        </div>
      </div>
    </AIStateProvider>
  );
};

export default VAEmbed;
