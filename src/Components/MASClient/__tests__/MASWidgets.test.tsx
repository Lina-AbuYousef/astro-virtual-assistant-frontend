import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { getModule, getScalprum } from '@scalprum/core';
import * as debug from '../MASDebug';
import { MASWidgets } from '../MASWidgets';
import { WidgetRegistryContext } from '../WidgetRegistryContext';
import { WidgetInteractionController } from '../widgetInteractions';

jest.mock('@scalprum/core', () => ({ getModule: jest.fn(), getScalprum: jest.fn() }));

const packet = {
  key: 'hello-1',
  executionId: 'turn',
  invocationId: 'inv',
  widgetId: 'hello-1',
  revision: 1,
  envelope: {
    type: 'widget',
    widgetId: 'hello-1',
    widget: 'frontendStarterApp.HelloWorld',
    schemaVersion: '1.0',
    revision: 1,
    input: { runId: 'FooBar', text: 'Hello from MAS' },
  },
};
const contract = { widget: packet.envelope.widget, schemaVersion: packet.envelope.schemaVersion, outputSchema: { type: 'object' } };
const identity = { widget: packet.envelope.widget, schemaVersion: packet.envelope.schemaVersion };
const mockGetModule = getModule as jest.Mock;
const mockGetNamespace = jest.fn();

beforeEach(() => {
  jest.clearAllMocks();
  (getScalprum as jest.Mock).mockReturnValue({ pluginStore: { getExposedModule: mockGetNamespace } });
  mockGetNamespace.mockReset();
  mockGetNamespace.mockImplementation(async (scope, module) => ({ getContract: await mockGetModule(scope, module, 'getContract') }));
  jest.spyOn(debug, 'isMASDebugEnabled').mockReturnValue(false);
});
afterEach(() => jest.restoreAllMocks());

it('loads the module and validates the contract before rendering unchanged input', async () => {
  const Widget = jest.fn(({ input }: { input: typeof packet.envelope.input }) => (
    <span>
      {input.text} {input.runId}
    </span>
  ));
  mockGetModule.mockImplementation(async (_scope, _module, name) => (name === 'getContract' ? () => contract : Widget));
  render(<MASWidgets widgets={[{ ...packet, scope: 'evil', module: './evil', manifest: 'https://evil' }]} />);
  expect(await screen.findByText('Hello from MAS FooBar')).toBeInTheDocument();
  expect(mockGetModule.mock.calls).toEqual([
    ['frontendStarterApp', './HelloWorld', 'default'],
    ['frontendStarterApp', './HelloWorld', 'getContract'],
  ]);
  expect(Widget.mock.calls[0][0]).toEqual({ input: packet.envelope.input, meta: { ...identity, turnId: 'turn', instanceId: 'hello-1' } });
});

it.each([
  ['undefined contract export', undefined],
  ['null contract export', null],
  ['non-function contract', {}],
  ['null contract', () => null],
  [
    'throwing contract',
    () => {
      throw new Error('bad');
    },
  ],
  ['rejecting contract', () => Promise.reject(new Error('bad'))],
])('shows an inline error for %s without rendering the component', async (_description, result) => {
  const Widget = jest.fn(() => <span>Widget</span>);
  mockGetModule.mockResolvedValue(Widget);
  mockGetNamespace.mockResolvedValue({ getContract: result });
  render(
    <>
      <span>Answer remains</span>
      <MASWidgets widgets={[packet]} />
    </>
  );
  expect(await screen.findByRole('alert')).toHaveTextContent('Unable to load widget');
  expect(screen.getByText('Answer remains')).toBeInTheDocument();
  expect(Widget).not.toHaveBeenCalled();
});

it('disables native picker controls and makes the resolved card inert', async () => {
  const Picker = ({ onAnswer }: { onAnswer?: (answer: unknown) => Promise<void> }) => {
    const [selected, setSelected] = React.useState('API');
    return (
      <>
        {['API', 'CLI'].map((option) => (
          <label key={option}>
            <input type="radio" name="choice" value={option} checked={selected === option} onChange={() => setSelected(option)} />
            {option}
          </label>
        ))}
        <button onClick={() => void onAnswer?.({ selected })}>Submit picker</button>
      </>
    );
  };
  mockGetModule.mockResolvedValue(Picker);
  const client = {
    replyToInteraction: jest.fn().mockResolvedValue({ interaction_id: 'interaction', revision: 3, status: 'answered' }),
    getSessionInteractions: jest.fn(),
  };
  const interactive = {
    ...packet,
    envelope: { ...packet.envelope, widget: 'multiple-choice' },
    interaction: { interactionId: 'interaction', revision: 2, status: 'pending' },
  };
  render(<MASWidgets widgets={[interactive]} sessionId="session" interactions={new WidgetInteractionController(client)} />);
  fireEvent.click(await screen.findByText('Submit picker'));
  expect(await screen.findByText('Response recorded: API')).toBeInTheDocument();
  const api = screen.getByLabelText('API');
  const cli = screen.getByLabelText('CLI');
  expect(api).toBeChecked();
  expect(cli).toBeDisabled();
  expect(cli.closest('fieldset')).toHaveAttribute('inert');
  (cli as HTMLInputElement).click();
  fireEvent.keyDown(cli, { key: ' ', code: 'Space' });
  expect(api).toBeChecked();
  expect(cli).not.toBeChecked();
});

it.each([false, true])('reports a nested widget ID mismatch with debug=%s and isolates the failure', async (enabled) => {
  jest.spyOn(debug, 'isMASDebugEnabled').mockReturnValue(enabled);
  const nested = { ...packet, envelope: { ...packet.envelope, widget: 'frontendStarterApp.widgets/HelloWorld' } };
  const Widget = jest.fn(() => <span>Matching widget</span>);
  mockGetModule.mockResolvedValue(Widget);
  mockGetNamespace.mockResolvedValue({ getContract: () => ({ ...contract, schemaVersion: '2.0' }) });
  render(
    <>
      <span>Answer remains</span>
      <MASWidgets widgets={[nested]} />
    </>
  );
  const alert = await screen.findByRole('alert');
  if (enabled) {
    expect(alert).toHaveTextContent('Widget ID mismatch.');
    expect(alert).toHaveTextContent('Requested by message: frontendStarterApp.widgets/HelloWorld');
    expect(alert).toHaveTextContent('Returned by getContract(): frontendStarterApp.HelloWorld');
    expect(alert).not.toHaveTextContent('schema version mismatch');
  } else {
    expect(alert).toHaveTextContent('This widget doesn’t match the reply’s contract.');
    expect(alert).not.toHaveTextContent('frontendStarterApp');
  }
  expect(screen.getByText('Answer remains')).toBeInTheDocument();
  expect(Widget).not.toHaveBeenCalled();
});

it.each([false, true])('reports a schema version mismatch with debug=%s', async (enabled) => {
  jest.spyOn(debug, 'isMASDebugEnabled').mockReturnValue(enabled);
  mockGetModule.mockResolvedValue(() => <span>Widget</span>);
  mockGetNamespace.mockResolvedValue({ getContract: () => ({ ...contract, schemaVersion: '2.0' }) });
  render(<MASWidgets widgets={[packet]} />);
  const alert = await screen.findByRole('alert');
  if (enabled) {
    expect(alert).toHaveTextContent('Widget schema version mismatch.');
    expect(alert).toHaveTextContent('Requested by message: 1.0');
    expect(alert).toHaveTextContent('Returned by getContract(): 2.0');
  } else {
    expect(alert).toHaveTextContent('This widget doesn’t match the reply’s contract.');
    expect(alert).not.toHaveTextContent('2.0');
  }
  expect(screen.queryByText('Widget')).not.toBeInTheDocument();
});

it.each([false, true])('renders an absent contract read-only with debug=%s', async (enabled) => {
  jest.spyOn(debug, 'isMASDebugEnabled').mockReturnValue(enabled);
  const Widget = jest.fn<React.ReactElement, [{ input: typeof packet.envelope.input; onOutput?: (event: unknown) => void }]>(() => (
    <span>Read-only widget</span>
  ));
  const log = jest.spyOn(console, 'info').mockImplementation(() => undefined);
  mockGetModule.mockResolvedValue(Widget);
  mockGetNamespace.mockResolvedValue({ default: Widget });
  render(
    <>
      <span>Answer remains</span>
      <MASWidgets widgets={[packet]} sessionId="session" />
    </>
  );
  expect(await screen.findByText('Read-only widget')).toBeInTheDocument();
  expect(screen.getByText('Answer remains')).toBeInTheDocument();
  expect(Widget.mock.calls[0][0]).toEqual({
    input: packet.envelope.input,
    meta: { ...identity, sessionId: 'session', turnId: 'turn', instanceId: 'hello-1' },
  });
  expect(Object.prototype.hasOwnProperty.call(Widget.mock.calls[0][0], 'onOutput')).toBe(false);
  expect(log).not.toHaveBeenCalled();
});

it.each([
  'https://evil/Widget',
  'app./Widget',
  'app.Widget.extra',
  '../Widget',
  'app.Widget/',
  'app.Widget//Other',
  'app.Widget/../Other',
  'app.Widget/./Other',
  'app.Widget/https://evil',
  'app.Widget/2invalid',
])('rejects unsafe widget ID %s', async (widget) => {
  render(<MASWidgets widgets={[{ ...packet, envelope: { ...packet.envelope, widget } }]} />);
  expect(await screen.findByRole('alert')).toHaveTextContent('Unable to load widget');
  expect(mockGetModule).not.toHaveBeenCalled();
});

it('loads nested exposure paths and checks the full widget ID', async () => {
  const widget = { ...packet, envelope: { ...packet.envelope, widget: 'frontendStarterApp.widgets/HelloWorld' } };
  mockGetModule.mockImplementation(async (_scope, _module, name) =>
    name === 'getContract' ? () => ({ ...contract, widget: widget.envelope.widget }) : () => <span>Nested widget</span>
  );
  const { rerender } = render(<MASWidgets widgets={[widget]} />);
  expect(await screen.findByText('Nested widget')).toBeInTheDocument();
  expect(mockGetModule.mock.calls).toEqual([
    ['frontendStarterApp', './widgets/HelloWorld', 'default'],
    ['frontendStarterApp', './widgets/HelloWorld', 'getContract'],
  ]);
  mockGetModule.mockImplementation(async (_scope, _module, name) => (name === 'getContract' ? () => contract : () => <span>Nested widget</span>));
  rerender(<MASWidgets widgets={[{ ...widget, key: 'other' }]} />);
  expect(await screen.findByRole('alert')).toHaveTextContent('This widget doesn’t match the reply’s contract.');
});

it('reports missing exports and registry failures', async () => {
  mockGetModule.mockImplementation(async (_scope, _module, name) => (name === 'getContract' ? () => contract : undefined));
  const { rerender } = render(<MASWidgets widgets={[packet]} />);
  expect(await screen.findByRole('alert')).toHaveTextContent('Unable to load widget');
  mockGetModule.mockRejectedValue(new Error('scope absent'));
  rerender(<MASWidgets widgets={[{ ...packet, key: 'two' }]} />);
  expect(await screen.findByRole('alert')).toHaveTextContent('Unable to load widget');
  expect(mockGetModule.mock.calls.every(([scope]) => scope === 'frontendStarterApp')).toBe(true);
});

it('does not mistake namespace load failures for an absent contract', async () => {
  mockGetModule.mockResolvedValue(() => <span>Widget</span>);
  mockGetNamespace.mockRejectedValue(new Error('module load failed'));
  render(
    <>
      <span>Answer remains</span>
      <MASWidgets widgets={[packet]} />
    </>
  );
  expect(await screen.findByRole('alert')).toHaveTextContent('Unable to load widget');
  expect(screen.getByText('Answer remains')).toBeInTheDocument();
  expect(screen.queryByText('Widget')).not.toBeInTheDocument();
});

it('rejects a throwing contract export getter', async () => {
  mockGetModule.mockResolvedValue(() => <span>Widget</span>);
  mockGetNamespace.mockResolvedValue({
    get getContract() {
      throw new Error('broken export');
    },
  });
  render(<MASWidgets widgets={[packet]} />);
  expect(await screen.findByRole('alert')).toHaveTextContent('Unable to load widget');
});

it('accepts an asynchronous matching contract', async () => {
  const Widget = jest.fn<React.ReactElement, [{ input: typeof packet.envelope.input; onOutput?: (event: unknown) => void }]>(() => (
    <span>Interactive widget</span>
  ));
  mockGetModule.mockResolvedValue(Widget);
  mockGetNamespace.mockResolvedValue({ getContract: async () => contract });
  render(<MASWidgets widgets={[packet]} />);
  expect(await screen.findByText('Interactive widget')).toBeInTheDocument();
  expect(Widget.mock.calls[0][0]).toEqual({
    input: packet.envelope.input,
    meta: { ...identity, turnId: 'turn', instanceId: 'hello-1' },
  });
});

it.each([undefined, null])('omits output when outputSchema is %s', async (outputSchema) => {
  const Widget = jest.fn<React.ReactElement, [{ input: unknown; meta: unknown }]>(() => <span>No output</span>);
  mockGetModule.mockResolvedValue(Widget);
  mockGetNamespace.mockResolvedValue({ getContract: () => ({ ...identity, outputSchema }) });
  render(<MASWidgets widgets={[packet]} />);
  expect(await screen.findByText('No output')).toBeInTheDocument();
  expect(Widget.mock.calls[0][0]).toEqual({
    input: packet.envelope.input,
    meta: { ...identity, turnId: 'turn', instanceId: 'hello-1' },
  });
});

it('does not give live widgets a debug output callback on a stage host', async () => {
  jest.spyOn(debug, 'isMASDebugEnabled').mockReturnValue(true);
  const Widget = jest.fn<React.ReactElement, [{ input: unknown; meta: unknown }]>(() => <span>Live widget</span>);
  mockGetModule.mockResolvedValue(Widget);
  mockGetNamespace.mockResolvedValue({ getContract: () => contract });
  render(<MASWidgets widgets={[packet]} />);
  expect(await screen.findByText('Live widget')).toBeInTheDocument();
  expect(Widget.mock.calls[0][0]).toEqual({ input: packet.envelope.input, meta: { ...identity, turnId: 'turn', instanceId: 'hello-1' } });
});

it('isolates widget render failures', async () => {
  const log = jest.spyOn(console, 'error').mockImplementation(() => undefined);
  mockGetModule.mockImplementation(async (_scope, _module, name) =>
    name === 'getContract'
      ? () => contract
      : () => {
          throw new Error('render');
        }
  );
  render(
    <>
      <span>Answer remains</span>
      <MASWidgets widgets={[packet]} />
    </>
  );
  expect(await screen.findByRole('alert')).toHaveTextContent('Unable to render widget');
  expect(screen.getByText('Answer remains')).toBeInTheDocument();
  log.mockRestore();
});

it('recovers a failed render on a newer revision without retrying the same revision', async () => {
  jest.spyOn(console, 'error').mockImplementation(() => undefined);
  const Widget = ({ input }: { input: Record<string, unknown> }) => {
    if (input.bad) throw new Error('bad input');
    return <span>Recovered</span>;
  };
  mockGetModule.mockResolvedValue(Widget);
  mockGetNamespace.mockResolvedValue({});
  const bad = { ...packet, envelope: { ...packet.envelope, input: { bad: true } } };
  const { rerender } = render(<MASWidgets widgets={[bad]} />);
  expect(await screen.findByRole('alert')).toHaveTextContent('Unable to render widget');
  rerender(<MASWidgets widgets={[{ ...packet }]} />);
  expect(screen.getByRole('alert')).toBeInTheDocument();
  rerender(<MASWidgets widgets={[{ ...packet, revision: 2 }]} />);
  expect(await screen.findByText('Recovered')).toBeInTheDocument();
});

it('loads a bare ID only from the host-configured registry and passes the unchanged envelope', async () => {
  const Registry = jest.fn<React.ReactElement, [{ payload: unknown }]>(() => <span>Registry card</span>);
  mockGetModule.mockResolvedValue(Registry);
  const card = { ...packet, scope: 'untrusted', envelope: { ...packet.envelope, widget: 'status', extra: { value: 1 } } };
  render(
    <WidgetRegistryContext.Provider value="trustedRegistry">
      <MASWidgets widgets={[card]} />
    </WidgetRegistryContext.Provider>
  );
  expect(await screen.findByText('Registry card')).toBeInTheDocument();
  expect(mockGetModule).toHaveBeenCalledWith('trustedRegistry', './DefaultWidgetRenderer', 'DefaultWidgetRenderer');
  expect(Registry.mock.calls[0][0]).toEqual({ payload: card.envelope });
  expect(Registry.mock.calls[0][0].payload).toBe(card.envelope);
  expect(mockGetNamespace).not.toHaveBeenCalled();
});

it('uses the default registry for a non-debug bare widget without a provider', async () => {
  const Registry = jest.fn<React.ReactElement, [{ payload: unknown }]>(() => <span>Multiple choice</span>);
  mockGetModule.mockResolvedValue(Registry);
  const card = { ...packet, envelope: { ...packet.envelope, widget: 'multiple-choice', input: { options: ['one', 'two'] } } };
  render(<MASWidgets widgets={[card]} />);
  expect(await screen.findByText('Multiple choice')).toBeInTheDocument();
  expect(mockGetModule).toHaveBeenCalledWith('masWidgetRegistry', './DefaultWidgetRenderer', 'DefaultWidgetRenderer');
  expect(Registry.mock.calls[0][0].payload).toBe(card.envelope);
  expect(mockGetNamespace).not.toHaveBeenCalled();
});

it.each(['', 'https://evil', 'bad.scope'])('rejects invalid host registry scope %s', async (scope) => {
  const card = { ...packet, envelope: { ...packet.envelope, widget: 'status' } };
  render(
    <WidgetRegistryContext.Provider value={scope}>
      <MASWidgets widgets={[card]} />
    </WidgetRegistryContext.Provider>
  );
  expect(await screen.findByRole('alert')).toHaveTextContent('Unable to load widget');
  expect(mockGetModule).not.toHaveBeenCalled();
});

it.each([undefined, new Error('registry unavailable')])('shows an inline error for a missing or failed registry renderer', async (failure) => {
  if (failure instanceof Error) mockGetModule.mockRejectedValue(failure);
  else mockGetModule.mockResolvedValue(undefined);
  const card = { ...packet, envelope: { ...packet.envelope, widget: 'status' } };
  render(
    <WidgetRegistryContext.Provider value="registry">
      <MASWidgets widgets={[card]} />
    </WidgetRegistryContext.Provider>
  );
  expect(await screen.findByRole('alert')).toHaveTextContent('Unable to load widget');
});

it('deduplicates replays within each turn but permits the same instance in a different turn', async () => {
  mockGetModule.mockImplementation(async (_scope, _module, name) => (name === 'getContract' ? () => contract : () => <span>Rendered widget</span>));
  const { rerender } = render(
    <>
      <MASWidgets widgets={[packet]} />
      <MASWidgets widgets={[packet]} />
    </>
  );
  expect(await screen.findAllByText('Rendered widget')).toHaveLength(2);
  rerender(
    <>
      <MASWidgets widgets={[packet, { ...packet }]} />
      <MASWidgets widgets={[packet]} />
    </>
  );
  await waitFor(() => expect(screen.getAllByText('Rendered widget')).toHaveLength(2));
  expect(mockGetModule).toHaveBeenCalledTimes(4);
});

it('passes structurally valid input without validating provider fields', async () => {
  const Widget = ({ input }: { input: Record<string, unknown> }) => <span>{String(input.runId)}</span>;
  mockGetModule.mockImplementation(async (_scope, _module, name) => (name === 'getContract' ? () => contract : Widget));
  render(
    <MASWidgets
      widgets={[
        { ...packet, envelope: { ...packet.envelope, input: { runId: 42 } } },
        null,
        { ...packet, envelope: { ...packet.envelope, input: null } },
      ]}
    />
  );
  expect(await screen.findByText('42')).toBeInTheDocument();
  expect(screen.getAllByRole('alert')).toHaveLength(2);
});

it('loads another configured widget without a catalog and does not promote input callbacks to host props', async () => {
  const other = { ...packet, key: 'other', envelope: { ...packet.envelope, widget: 'otherApp.OtherWidget', input: { onOutput: 'untrusted' } } };
  const Widget = jest.fn<React.ReactElement, [{ input: Record<string, unknown> }]>(() => <span>Other widget</span>);
  mockGetModule.mockImplementation(async (_scope, _module, name) =>
    name === 'getContract' ? () => ({ widget: other.envelope.widget, schemaVersion: other.envelope.schemaVersion }) : Widget
  );
  render(<MASWidgets widgets={[other]} />);
  expect(await screen.findByText('Other widget')).toBeInTheDocument();
  expect(mockGetModule).toHaveBeenCalledWith('otherApp', './OtherWidget', 'getContract');
  expect(mockGetModule).toHaveBeenCalledWith('otherApp', './OtherWidget', 'default');
  expect(Widget.mock.calls[0][0]).toEqual({
    input: { onOutput: 'untrusted' },
    meta: { widget: other.envelope.widget, schemaVersion: other.envelope.schemaVersion, turnId: 'turn', instanceId: 'other' },
  });
});

it('routes application output through the host and preserves its choice after a failure', async () => {
  const rejected = jest.fn();
  const Widget = ({ onOutput }: { onOutput?: (answer: unknown) => Promise<void> }) => {
    const [choice, setChoice] = React.useState('');
    return (
      <>
        <button onClick={() => setChoice('API')}>Choose API</button>
        <span>Choice: {choice}</span>
        {onOutput && (
          <button
            onClick={() => {
              void onOutput({ selected: choice }).catch(rejected);
            }}
          >
            Submit
          </button>
        )}
      </>
    );
  };
  mockGetModule.mockResolvedValue(Widget);
  mockGetNamespace.mockResolvedValue({ getContract: () => contract });
  const client = {
    replyToInteraction: jest
      .fn()
      .mockRejectedValueOnce(new Error('Temporary failure'))
      .mockResolvedValueOnce({ interaction_id: 'interaction', revision: 3, status: 'answered' }),
    getSessionInteractions: jest.fn(),
  };
  const interactions = new WidgetInteractionController(client);
  const interactive = { ...packet, interaction: { interactionId: 'interaction', revision: 2, status: 'pending' } };
  render(<MASWidgets widgets={[interactive]} sessionId="session" interactions={interactions} />);
  fireEvent.click(await screen.findByText('Choose API'));
  fireEvent.click(screen.getByText('Submit'));
  expect(await screen.findByRole('alert')).toHaveTextContent('Temporary failure');
  expect(rejected).toHaveBeenCalledWith(expect.objectContaining({ message: 'Temporary failure' }));
  expect(screen.getByText('Choice: API')).toBeInTheDocument();
  fireEvent.click(screen.getByText('Submit'));
  await waitFor(() => expect(screen.queryByText('Submit')).not.toBeInTheDocument());
  expect(client.replyToInteraction).toHaveBeenLastCalledWith({
    sessionId: 'session',
    executionId: 'turn',
    interactionId: 'interaction',
    revision: 2,
    answer: { selected: 'API' },
  });
});

it.each([undefined, null])('does not pass application output for a pending interaction with outputSchema %s', async (outputSchema) => {
  const Widget = jest.fn<React.ReactElement, [{ input: unknown; meta: unknown }]>(() => <span>Read only</span>);
  mockGetModule.mockResolvedValue(Widget);
  mockGetNamespace.mockResolvedValue({ getContract: () => ({ ...identity, outputSchema }) });
  const interactive = { ...packet, interaction: { interactionId: 'interaction', revision: 2, status: 'pending' } };
  render(
    <MASWidgets
      widgets={[interactive]}
      sessionId="session"
      interactions={new WidgetInteractionController({ replyToInteraction: jest.fn(), getSessionInteractions: jest.fn() })}
    />
  );
  expect(await screen.findByText('Read only')).toBeInTheDocument();
  expect(Widget.mock.calls[0][0]).not.toHaveProperty('onOutput');
});

it.each([undefined, 'answered', 'expired', 'cancelled'] as const)('keeps a registry card read-only for interaction state %s', async (status) => {
  const Widget = jest.fn<React.ReactElement, [{ payload: unknown; onAnswer?: unknown }]>(() => <span>Registry read only</span>);
  mockGetModule.mockResolvedValue(Widget);
  const card = {
    ...packet,
    envelope: { ...packet.envelope, widget: 'multiple-choice' },
    ...(status && { interaction: { interactionId: 'interaction', revision: 2, status, answer: { selected: 'API' } } }),
  };
  render(
    <MASWidgets
      widgets={[card]}
      sessionId="session"
      interactions={new WidgetInteractionController({ replyToInteraction: jest.fn(), getSessionInteractions: jest.fn() })}
    />
  );
  expect(await screen.findByText('Registry read only')).toBeInTheDocument();
  expect(Widget.mock.calls[0][0]).not.toHaveProperty('onAnswer');
  if (status === 'answered') expect(screen.getByText('Response recorded: API')).toBeInTheDocument();
  else expect(screen.queryByText('Response recorded: API')).not.toBeInTheDocument();
});

it.each(['COMPLETED', 'FAILED', 'CANCELLED'] as const)('does not offer or dispatch output after turn %s', async (turnStatus) => {
  const Widget = jest.fn(({ onOutput }: { onOutput?: (answer: unknown) => Promise<void> }) => <span>{onOutput ? 'interactive' : 'read only'}</span>);
  mockGetModule.mockResolvedValue(Widget);
  mockGetNamespace.mockResolvedValue({ getContract: () => contract });
  const client = { replyToInteraction: jest.fn(), getSessionInteractions: jest.fn() };
  const interactive = { ...packet, interaction: { interactionId: 'interaction', revision: 2, status: 'pending' } };
  render(<MASWidgets widgets={[interactive]} sessionId="session" interactions={new WidgetInteractionController(client)} turnStatus={turnStatus} />);
  expect(await screen.findByText('read only')).toBeInTheDocument();
  expect(Widget.mock.calls[0][0]).not.toHaveProperty('onOutput');
  expect(client.replyToInteraction).not.toHaveBeenCalled();
});

it('rejects an old callback when the owning turn becomes terminal', async () => {
  let callback: ((answer: unknown) => Promise<void>) | undefined;
  const Widget = ({ onOutput }: { onOutput?: (answer: unknown) => Promise<void> }) => {
    if (onOutput) callback = onOutput;
    return <span>Widget</span>;
  };
  mockGetModule.mockResolvedValue(Widget);
  mockGetNamespace.mockResolvedValue({ getContract: () => contract });
  const client = { replyToInteraction: jest.fn(), getSessionInteractions: jest.fn() };
  const interactive = { ...packet, interaction: { interactionId: 'interaction', revision: 2, status: 'pending' } };
  const interactions = new WidgetInteractionController(client);
  const { rerender } = render(<MASWidgets widgets={[interactive]} sessionId="session" interactions={interactions} turnStatus="RUNNING" />);
  await screen.findByText('Widget');
  expect(callback).toBeDefined();
  rerender(<MASWidgets widgets={[interactive]} sessionId="session" interactions={interactions} turnStatus="COMPLETED" />);
  await expect(callback?.({ selected: 'API' })).rejects.toThrow('cannot be submitted');
  expect(client.replyToInteraction).not.toHaveBeenCalled();
});

it('uses a chart provider formatter only after the answer is accepted', async () => {
  let accept!: (result: { interaction_id: string; revision: number; status: 'answered' }) => void;
  const client = {
    replyToInteraction: jest.fn(
      () =>
        new Promise<{ interaction_id: string; revision: number; status: 'answered' }>((resolve) => {
          accept = resolve;
        })
    ),
    getSessionInteractions: jest.fn(),
  };
  const Chart = ({ onOutput }: { onOutput?: (answer: unknown) => Promise<void> }) => (
    <button onClick={() => void onOutput?.({ threshold: 80, enabled: false })}>Save chart</button>
  );
  mockGetModule.mockResolvedValue(Chart);
  mockGetNamespace.mockResolvedValue({
    getContract: () => ({ ...contract, formatConfirmation: (answer: { threshold: number }) => `Saved: Notifications at ${answer.threshold}%` }),
  });
  const interactive = { ...packet, interaction: { interactionId: 'interaction', revision: 2, status: 'pending' } };
  render(<MASWidgets widgets={[interactive]} sessionId="session" interactions={new WidgetInteractionController(client)} />);
  fireEvent.click(await screen.findByText('Save chart'));
  expect(screen.queryByText('Saved: Notifications at 80%')).not.toBeInTheDocument();
  accept({ interaction_id: 'interaction', revision: 3, status: 'answered' });
  expect(await screen.findByText('Saved: Notifications at 80%')).toBeInTheDocument();
});

it.each([
  [{ threshold: 80, enabled: false }, 'Response recorded: threshold: 80, enabled: false'],
  [{ selected: 0 }, 'Response recorded: 0'],
  [undefined, 'Response recorded.'],
])('uses a generic confirmation for %s', async (answer, expected) => {
  mockGetModule.mockResolvedValue(() => <span>Card</span>);
  mockGetNamespace.mockResolvedValue({ getContract: () => ({ ...contract, formatConfirmation: () => '  ' }) });
  const interactive = { ...packet, interaction: { interactionId: 'interaction', revision: 2, status: 'answered', answer } };
  render(
    <MASWidgets
      widgets={[interactive]}
      sessionId="session"
      interactions={new WidgetInteractionController({ replyToInteraction: jest.fn(), getSessionInteractions: jest.fn() })}
    />
  );
  expect(await screen.findByText(expected)).toBeInTheDocument();
});
