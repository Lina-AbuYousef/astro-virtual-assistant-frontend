export function isMASDebugEnabled(): boolean {
  return ['stage.foo.redhat.com', 'console.stage.redhat.com'].includes(window.location.hostname);
}
