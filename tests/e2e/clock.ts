/**
 * `KORNOG_E2E_AT=23:20` runs the tests as if it were the next 23:20 in Paris, in the pages and in the
 * tests themselves: what passes in the afternoon must pass at night. Without it, the real time.
 */
const wanted = process.env.KORNOG_E2E_AT;

function aheadMs(at: string): number {
  const m = /^(\d\d):(\d\d)$/.exec(at);
  if (!m) throw new Error('KORNOG_E2E_AT is an hour of the day, such as 23:20');
  const paris = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Paris', hourCycle: 'h23', hour: 'numeric', minute: 'numeric' }).format(Date.now());
  const [hours, minutes] = paris.split(':').map(Number);
  return (((Number(m[1]) - hours) * 60 + Number(m[2]) - minutes + 1440) % 1440) * 60_000;
}

/** How far ahead of the real clock the tests live. */
export const AHEAD_MS = wanted ? aheadMs(wanted) : 0;

/** Moves `Date` ahead. The same code runs here and in the pages, so it uses nothing from outside. */
export function moveClock(ms: number): void {
  const Real = Date;
  const real = Real.now.bind(Real);
  Real.now = () => real() + ms;
  globalThis.Date = new Proxy(Real, {
    construct: (_, given: unknown[], target) => Reflect.construct(Real, given.length ? given : [real() + ms], target),
    apply: () => new Real(real() + ms).toString()
  });
  // The positions of the browser are dated by the machine
  const position = (globalThis as { GeolocationPosition?: { prototype: object } }).GeolocationPosition?.prototype;
  const dated = position && Object.getOwnPropertyDescriptor(position, 'timestamp')?.get;
  if (dated) Object.defineProperty(position, 'timestamp', { get: function (this: unknown) { return dated.call(this) + ms; }, configurable: true, enumerable: true });
}

if (AHEAD_MS) moveClock(AHEAD_MS);
