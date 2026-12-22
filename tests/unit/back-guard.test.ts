import { describe, expect, it } from 'vitest';
import { BackGuard, holdWhile } from '../../src/ui/back-guard';

/** A browser history reduced to what the guard uses. Going back past the first entry leaves the page. */
function fakeWindow() {
  const entries: { state: unknown; url: string }[] = [{ state: null, url: '/?couche=wind' }];
  let at = 0;
  let left = false;
  const listeners: (() => void)[] = [];
  const win = {
    history: {
      get state() {
        return entries[at].state;
      },
      pushState: (state: unknown, _t: string, url?: string) => {
        entries.splice(at + 1);
        entries.push({ state, url: url ?? entries[at].url });
        at++;
      },
      replaceState: (state: unknown, _t: string, url?: string) => (entries[at] = { state, url: url ?? entries[at].url }),
      back: () => {
        if (at === 0) {
          left = true;
          return;
        }
        at--;
        listeners.forEach((l) => l());
      }
    },
    addEventListener: (_e: string, l: () => void) => void listeners.push(l)
  };
  return { win: win as unknown as Window, url: () => entries[at].url, hasLeft: () => left, count: () => entries.length };
}

function setup() {
  const w = fakeWindow();
  const open = new Set<string>();
  const layer = (name: string) => ({ isOpen: () => open.has(name), close: () => void open.delete(name) });
  const guard = new BackGuard(w.win, [layer('dialog'), layer('panel')], () => '/?couche=now');
  return { ...w, open, guard, back: () => w.win.history.back() };
}

describe('browser Back', () => {
  it('closes what is open, the top one first, and stays in the app', () => {
    const s = setup();
    s.open.add('panel').add('dialog');
    s.guard.check();
    s.back();
    expect([...s.open]).toEqual(['panel']);
    s.back();
    expect([...s.open]).toEqual([]);
    expect(s.hasLeft()).toBe(false);
  });

  it('leaves the app at the first press when nothing is open', () => {
    const s = setup();
    s.back();
    expect(s.hasLeft()).toBe(true);
  });

  it('leaves at the first press too after a panel was closed by its own button', () => {
    const s = setup();
    s.open.add('panel');
    s.guard.check();
    s.open.clear();
    s.back();
    expect(s.hasLeft()).toBe(true);
  });

  it('adds one history entry however many panels are opened, and keeps the link up to date', () => {
    const s = setup();
    for (let i = 0; i < 5; i++) {
      s.open.add('panel');
      s.guard.check();
      s.open.clear();
      s.guard.check();
    }
    expect(s.count()).toBe(2);
    s.open.add('panel');
    s.back();
    expect(s.url()).toBe('/?couche=now');
  });
});

describe('Back while something must not stop by accident', () => {
  it('warns first and stays, leaves on a second press, and guards again later', () => {
    const w = fakeWindow();
    let now = 0;
    let watching = true;
    const said: string[] = [];
    const hold = holdWhile(() => watching, () => void said.push('warned'), () => now);
    const guard = new BackGuard(w.win, [hold], () => '/');
    guard.check();
    w.win.history.back();
    expect(said).toEqual(['warned']);
    expect(w.hasLeft()).toBe(false);
    now = 3000;
    w.win.history.back();
    expect(w.hasLeft()).toBe(true);

    now = 10_000;
    expect(hold.isOpen()).toBe(true);
    watching = false;
    expect(hold.isOpen()).toBe(false);
  });
});
