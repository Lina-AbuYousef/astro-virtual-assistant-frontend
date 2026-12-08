import React, { useContext, useEffect, useState } from 'react';
import { getModule, getScalprum } from '@scalprum/core';
import { isMASDebugEnabled } from './MASDebug';
import { WidgetMeta } from './types';
import { WidgetRegistryContext } from './WidgetRegistryContext';
import { InteractiveWidget, TurnStatus, WidgetInteractionController, isTerminalTurn } from './widgetInteractions';

// The fields consumed from mas-client's StoredWidgetInstance. The installed
// client predates its export; use its published type when that version lands.
interface StoredWidgetInstance extends InteractiveWidget {
  key: string;
  executionId: string;
  revision?: number;
  envelope: {
    widget: string;
    schemaVersion: string;
    input: Record<string, unknown>;
    [key: string]: unknown;
  };
}

// Provider-owned contract: input/output schemas and validation remain with the widget.
export interface MASWidgetContract {
  widget: string;
  schemaVersion: string;
  formatConfirmation?: (answer: unknown) => string;
}

interface WidgetProps {
  input: Record<string, unknown>;
  meta: WidgetMeta;
  onOutput?: (answer: unknown) => Promise<void>;
}

interface RegistryWidgetProps {
  payload: StoredWidgetInstance['envelope'];
  onAnswer?: (answer: unknown) => Promise<void>;
}

type WidgetLoadError = { kind: 'load' } | { kind: 'mismatch'; field: 'widget' | 'schemaVersion'; requested: string; returned: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function confirmation(answer: unknown, formatter?: (answer: unknown) => string): string {
  try {
    const label = formatter?.(answer);
    if (typeof label === 'string' && label.trim()) return label;
  } catch {
    // A provider formatter must not prevent the host's fallback confirmation.
  }
  const scalar = (value: unknown) =>
    typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' ? String(value) : undefined;
  if (isRecord(answer)) {
    const entries = Object.entries(answer).flatMap(([key, value]) => {
      const text = scalar(value);
      return text !== undefined && text !== '' ? [[key, text]] : [];
    });
    if (entries.length === 1 && entries[0][0] === 'selected') return `Response recorded: ${entries[0][1]}`;
    if (entries.length) return `Response recorded: ${entries.map(([key, value]) => `${key}: ${value}`).join(', ')}`;
  }
  return 'Response recorded.';
}

function isMASWidget(value: unknown): value is StoredWidgetInstance {
  return (
    isRecord(value) &&
    typeof value.key === 'string' &&
    value.key.length > 0 &&
    typeof value.executionId === 'string' &&
    value.executionId.length > 0 &&
    isRecord(value.envelope) &&
    typeof value.envelope.widget === 'string' &&
    value.envelope.widget.length > 0 &&
    typeof value.envelope.schemaVersion === 'string' &&
    value.envelope.schemaVersion.length > 0 &&
    isRecord(value.envelope.input)
  );
}

// The qualified ID selects only an existing Chrome-configured scope and exposed module.
// It cannot provide a URL, manifest, or separate federation coordinates.
function resolveWidgetId(id: string): { scope: string; module: string } | undefined {
  const match = /^([A-Za-z_$][\w$-]*)\.([A-Za-z_$][\w$-]*(?:\/[A-Za-z_$][\w$-]*)*)$/.exec(id);
  return match ? { scope: match[1], module: `./${match[2]}` } : undefined;
}

class WidgetErrorBoundary extends React.Component<React.PropsWithChildren<{ revision?: number }>, { failed: boolean; revision?: number }> {
  state: { failed: boolean; revision?: number } = { failed: false, revision: this.props.revision };

  static getDerivedStateFromProps(props: { revision?: number }, state: { failed: boolean; revision?: number }) {
    if (props.revision !== state.revision) {
      return {
        revision: props.revision,
        failed: state.failed && !(props.revision !== undefined && state.revision !== undefined && props.revision > state.revision),
      };
    }
    return null;
  }

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    return this.state.failed ? <span role="alert">Unable to render widget.</span> : this.props.children;
  }
}

function MASWidgetLoader({
  widget,
  sessionId,
  interactions,
  turnStatus,
}: {
  widget: StoredWidgetInstance;
  sessionId?: string;
  interactions?: WidgetInteractionController;
  turnStatus?: TurnStatus;
}) {
  const { envelope, key: instanceId, executionId: turnId } = widget;
  const registryScope = useContext(WidgetRegistryContext);
  const [loadedWidget, setLoadedWidget] = useState<
    | { kind: 'application'; component: React.ComponentType<WidgetProps>; supportsOutput: boolean; formatConfirmation?: (answer: unknown) => string }
    | { kind: 'registry'; component: React.ComponentType<RegistryWidgetProps> }
  >();
  const [error, setError] = useState<WidgetLoadError>();
  const [, update] = React.useReducer((value: number) => value + 1, 0);
  useEffect(() => interactions?.subscribe(update), [interactions]);
  useEffect(() => {
    if (sessionId && interactions) {
      interactions.observeTurn(sessionId, widget.executionId, turnStatus);
      interactions.observe(sessionId, widget);
    }
  }, [sessionId, interactions, widget, turnStatus]);
  const state = sessionId && interactions ? interactions.state(sessionId, widget) : undefined;
  const onAnswer =
    sessionId && interactions && !isTerminalTurn(turnStatus) && !state?.terminal && state?.interaction?.status === 'pending'
      ? (answer: unknown) => interactions.submit(sessionId, widget, answer)
      : undefined;

  useEffect(() => {
    let mounted = true;
    setLoadedWidget(undefined);
    setError(undefined);
    const load = async () => {
      if (/^[A-Za-z_$][\w$-]*$/.test(envelope.widget)) {
        const scope = registryScope ?? 'masWidgetRegistry';
        if (!/^[A-Za-z_$][\w$-]*$/.test(scope)) throw new Error('Invalid registry scope');
        const component = await getModule<React.ComponentType<RegistryWidgetProps> | undefined>(
          scope,
          './DefaultWidgetRenderer',
          'DefaultWidgetRenderer'
        );
        if (!component) throw new Error('Missing registry renderer');
        if (mounted) setLoadedWidget({ kind: 'registry', component });
        return;
      }
      const target = resolveWidgetId(envelope.widget);
      if (!target) throw new Error('Invalid widget ID');
      // getModule selects one export; inspect the actual namespace to distinguish an absent
      // contract from an explicitly exported undefined value, without hiding load errors.
      const component = await getModule<React.ComponentType<WidgetProps> | undefined>(target.scope, target.module, 'default');
      if (!component) throw new Error('Missing widget component');
      const namespace: unknown = await getScalprum().pluginStore.getExposedModule(target.scope, target.module);
      if (!isRecord(namespace)) throw new Error('Invalid widget module');
      let supportsOutput = false;
      let formatConfirmation: ((answer: unknown) => string) | undefined;
      if (Object.prototype.hasOwnProperty.call(namespace, 'getContract')) {
        const getContract: unknown = namespace.getContract;
        if (typeof getContract !== 'function') throw new Error('Invalid widget contract');
        const contract: unknown = await getContract();
        if (!isRecord(contract) || typeof contract.widget !== 'string') throw new Error('Invalid widget contract');
        if (contract.widget !== envelope.widget) {
          if (mounted) setError({ kind: 'mismatch', field: 'widget', requested: envelope.widget, returned: contract.widget });
          return;
        }
        if (typeof contract.schemaVersion !== 'string') throw new Error('Invalid widget contract');
        if (contract.schemaVersion !== envelope.schemaVersion) {
          if (mounted) setError({ kind: 'mismatch', field: 'schemaVersion', requested: envelope.schemaVersion, returned: contract.schemaVersion });
          return;
        }
        supportsOutput = contract.outputSchema !== undefined && contract.outputSchema !== null;
        if (typeof contract.formatConfirmation === 'function') formatConfirmation = contract.formatConfirmation as (answer: unknown) => string;
      }
      if (mounted) setLoadedWidget({ kind: 'application', component, supportsOutput, formatConfirmation });
    };
    load().catch(() => {
      if (mounted) setError({ kind: 'load' });
    });
    return () => {
      mounted = false;
    };
  }, [envelope.widget, envelope.schemaVersion, registryScope]);

  if (error) {
    if (error.kind === 'load') return <span role="alert">Unable to load widget.</span>;
    if (!isMASDebugEnabled()) return <span role="alert">This widget doesn’t match the reply’s contract.</span>;
    return (
      <span role="alert">
        {error.field === 'widget' ? 'Widget ID mismatch.' : 'Widget schema version mismatch.'}
        <br />
        Requested by message: {error.requested}
        <br />
        Returned by getContract(): {error.returned}
      </span>
    );
  }
  if (!loadedWidget) return <span>Loading widget...</span>;
  const resolved = !!state?.interaction && (state.interaction.status !== 'pending' || !!state.terminal || isTerminalTurn(turnStatus));
  const meta: WidgetMeta = {
    widget: envelope.widget,
    schemaVersion: envelope.schemaVersion,
    instanceId,
    ...(sessionId !== undefined && { sessionId }),
    ...(turnId !== undefined && { turnId }),
  };
  return (
    <>
      <fieldset
        disabled={resolved}
        ref={(element) => {
          if (element) {
            if (resolved) element.setAttribute('inert', '');
            else element.removeAttribute('inert');
          }
        }}
        style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}
      >
        {loadedWidget.kind === 'registry'
          ? React.createElement(loadedWidget.component, { payload: envelope, ...(onAnswer && { onAnswer }) })
          : React.createElement(loadedWidget.component, {
              input: envelope.input,
              meta,
              ...(loadedWidget.supportsOutput && onAnswer && { onOutput: onAnswer }),
            })}
      </fieldset>
      {state?.interaction?.status === 'answered' && (
        <p>{confirmation(state.interaction.answer, loadedWidget.kind === 'application' ? loadedWidget.formatConfirmation : undefined)}</p>
      )}
      {state?.error && <span role="alert">{state.error}</span>}
    </>
  );
}

export function MASWidgets({
  widgets,
  sessionId,
  interactions,
  turnStatus,
}: {
  widgets: unknown;
  sessionId?: string;
  interactions?: WidgetInteractionController;
  turnStatus?: TurnStatus;
}) {
  if (!Array.isArray(widgets)) return null;
  const seen = new Set<string>();
  return (
    <>
      {widgets.map((widget, index) => {
        if (!isMASWidget(widget))
          return (
            <span key={`invalid-${index}`} role="alert">
              Unable to load widget.
            </span>
          );
        if (seen.has(widget.key)) return null;
        seen.add(widget.key);
        return (
          <WidgetErrorBoundary key={`${widget.key}-${widget.envelope.widget}-${widget.envelope.schemaVersion}`} revision={widget.revision}>
            <MASWidgetLoader widget={widget} sessionId={sessionId} interactions={interactions} turnStatus={turnStatus} />
          </WidgetErrorBoundary>
        );
      })}
    </>
  );
}
