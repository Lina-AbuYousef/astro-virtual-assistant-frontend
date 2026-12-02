import React from 'react';

// Set by the embedding host, never by a MAS message.
export const WidgetRegistryContext = React.createContext<string | undefined>(undefined);
