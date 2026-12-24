import {
  SESSION_CLEAR_EVENT,
  emitSessionClear,
  reportRefreshFailure,
  sessionGeneration,
} from './session-state.util';

describe('session-state util', () => {
  it('emitSessionClear removes user-scoped storage and fires the event', () => {
    localStorage.setItem('smart_parking_vehicles', '[]');
    localStorage.setItem('smart_parking_vehicles_v5', '[]');
    let fired = false;
    const listener = () => { fired = true; };
    window.addEventListener(SESSION_CLEAR_EVENT, listener);
    emitSessionClear();
    window.removeEventListener(SESSION_CLEAR_EVENT, listener);
    expect(localStorage.getItem('smart_parking_vehicles')).toBeNull();
    expect(localStorage.getItem('smart_parking_vehicles_v5')).toBeNull();
    expect(fired).toBeTrue();
  });

  it('emitSessionClear bumps the session generation for in-flight refreshes', () => {
    const before = sessionGeneration();
    emitSessionClear();
    expect(sessionGeneration()).toBe(before + 1);
  });

  it('reportRefreshFailure stays silent for 401 before any data loaded', () => {
    const message = { error: jasmine.createSpy('error') };
    reportRefreshFailure(message as never, { status: 401 }, false);
    expect(message.error).not.toHaveBeenCalled();
    reportRefreshFailure(message as never, { status: 500 }, true);
    expect(message.error).toHaveBeenCalled();
  });
});
