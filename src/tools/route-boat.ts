/**
 * The boat of a route received by link. The hours on screen are always those of the reader's boat: when
 * the sender had another one, it is said, or the reader takes the hours for those announced to him. The
 * address carries the model or the generic profile, never the name given to a polar of one's own.
 */
import { L } from '../i18n';
import { h } from '../ui/dom';
import { loadBoats } from './boats';
import { boatChosen, BUILTIN_POLARS, knownBoats, MODEL_PREFIX, profilePolar, type PolarPrefs } from './polars';

/** A polar of one's own: only that it is one. */
const OWN = 'perso';

/** The boat as the address writes it. */
export function boatToken(prefs: PolarPrefs): string {
  const { id } = profilePolar(prefs);
  return id.startsWith(MODEL_PREFIX) || BUILTIN_POLARS.some((p) => p.id === id) ? id : OWN;
}

async function labelOf(token: string, prefs: PolarPrefs): Promise<string | null> {
  if (token === OWN) return L('polaire personnelle', 'a polar of their own');
  const known = knownBoats(prefs).find((p) => p.id === token && p.id !== 'custom');
  if (known || !token.startsWith(MODEL_PREFIX)) return known?.label ?? null;
  return (await loadBoats().catch(() => [])).find((b) => b.id === token)?.label ?? null;
}

export interface SenderNote {
  root: HTMLElement;
  /** `sent`: the boat written in the link, undefined when it has none; null when the route is not one received. */
  show(sent: string | undefined | null, prefs: PolarPrefs): void;
}

export function createSenderNote(): SenderNote {
  const root = h('p.route-sender', { hidden: true, 'data-testid': 'route-sender-boat' });
  let turn = 0;
  return {
    root,
    show(sent, prefs) {
      const mine = ++turn;
      root.hidden = sent === null || (sent !== OWN && sent === boatToken(prefs));
      if (root.hidden || sent === null) return;
      const { label } = profilePolar(prefs);
      const own = boatChosen(prefs);
      if (!sent) {
        root.textContent = own ? L(`Durée et heures calculées pour votre bateau (${label}), pas forcément celui de qui a envoyé la route.`, `Duration and times calculated for your boat (${label}), not necessarily the one of whoever sent the route.`) : L(`Durée et heures calculées pour le profil par défaut (${label}), pas forcément le bateau de qui a envoyé la route.`, `Duration and times calculated for the default profile (${label}), not necessarily the boat of whoever sent the route.`);
        return;
      }
      const say = (name: string | null) => {
        const their = name ? ` (${name})` : '';
        root.textContent = own ? L(`Route envoyée pour un autre bateau${their}. Ici, durée et heures sont calculées pour le vôtre : ${label}.`, `Route sent for another boat${their}. Here, duration and times are calculated for yours: ${label}.`) : L(`Route envoyée pour un autre bateau${their}. Ici, durée et heures sont calculées pour le profil par défaut : ${label}.`, `Route sent for another boat${their}. Here, duration and times are calculated for the default profile: ${label}.`);
      };
      say(null);
      void labelOf(sent, prefs).then((name) => {
        if (name && mine === turn) say(name);
      });
    }
  };
}
