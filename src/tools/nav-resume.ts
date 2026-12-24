/**
 * A navigation that ends before the arrival gives its route back: the plan opens again as it was, and
 * « Reprendre la route » goes on with it. The same is offered when the page closed under way.
 */
import { L } from '../i18n';
import type { AppContext } from '../app';
import { closeTool } from './measure';
import { NAV_RESUME_NOTICE, type Navigator } from './nav';
import { loadSession, type NavSession } from './nav-session';
import { CLOSED_NOTICE, reopenTrip } from './route';
import { routeTitle } from './route-store';

/** The plan is on screen with its own « Naviguer »: the offer need not stay over it. */
const AFTER_STOP_MS = 30_000;

export function keepRouteAtSea(ctx: AppContext, nav: Navigator): void {
  const offer = (s: NavSession, text: string, timeout: number) =>
    ctx.notices.show({
      id: NAV_RESUME_NOTICE,
      kind: 'info',
      text,
      timeout,
      actions: [{ label: L('Reprendre la route', 'Resume the route'), run: () => {
        closeTool();
        ctx.notices.dismiss(CLOSED_NOTICE);
        nav.start(s.points, s.plan, s.onRoute);
      } }]
    });
  nav.onStop = (s) => {
    if (s.plan?.trip && ctx.activeTool === null) reopenTrip(s.plan.trip);
    offer(s, L('Navigation arrêtée. La route est gardée.', 'Navigation stopped. The route is kept.'), AFTER_STOP_MS);
  };
  const left = loadSession(Date.now());
  if (!left) return;
  const name = left.plan?.trip ? routeTitle(left.plan.trip.points) : '';
  offer(left, name ? L(`Navigation interrompue : ${name}.`, `Navigation interrupted: ${name}.`) : L('Navigation interrompue.', 'Navigation interrupted.'), 0);
}
