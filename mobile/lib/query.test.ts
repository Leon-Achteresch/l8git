import { QueryClient } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const appState = vi.hoisted(() => ({
  currentState: 'active',
  listeners: new Set<(state: string) => void>(),
}));
const hostEvents = vi.hoisted(() => new Map<string, (payload: unknown) => void>());

vi.mock('./connections', () => ({
  appIsActive: () => appState.currentState === 'active',
  onAppActiveChange: (listener: (active: boolean) => void) => {
    const wrapped = (state: string) => listener(state === 'active');
    appState.listeners.add(wrapped);
    return () => appState.listeners.delete(wrapped);
  },
  getClient: () => undefined,
  useConnections: () => undefined,
  subscribeHostEvent: (_: string, name: string, handler: (payload: unknown) => void) => {
    hostEvents.set(name, handler);
    return () => hostEvents.delete(name);
  },
}));

const { wireHostInvalidation } = await import('./query');

function setAppState(state: string) {
  appState.currentState = state;
  for (const listener of [...appState.listeners]) {
    listener(state);
  }
}

describe('wireHostInvalidation', () => {
  beforeEach(() => {
    appState.currentState = 'active';
    appState.listeners.clear();
    hostEvents.clear();
  });

  it('defers background repo events until the app is active again', () => {
    const client = new QueryClient();
    const invalidate = vi.spyOn(client, 'invalidateQueries').mockResolvedValue(undefined);
    const off = wireHostInvalidation(client, 'host');

    hostEvents.get('repo-changed')?.('/repo');
    expect(invalidate).toHaveBeenCalledTimes(1);
    expect(invalidate).toHaveBeenLastCalledWith({ queryKey: ['host', '/repo'] }, { cancelRefetch: true });

    setAppState('background');
    hostEvents.get('repo-changed')?.('/repo');
    hostEvents.get('repo-changed')?.('/repo');
    hostEvents.get('git-progress-done')?.({ repoPath: '/other' });
    expect(invalidate).toHaveBeenCalledTimes(1);

    setAppState('active');
    expect(invalidate).toHaveBeenCalledTimes(3);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['host', '/repo'] }, { cancelRefetch: false });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['host', '/other'] }, { cancelRefetch: false });

    off();
    expect(appState.listeners.size).toBe(0);
    expect(hostEvents.size).toBe(0);
  });
});
