/** The boat as it is named on the radio: kept on this device only, and never needed to call for help. */
import { L } from '../i18n';
import { parseStoredObject, safeStorage, type KeyValueStorage } from '../state/storage';
import { h } from '../ui/dom';

export const BOAT_KEY = 'kornog.boat.v1';

export interface BoatId {
  name: string;
  callsign: string;
  /** Nine digits, or empty. */
  mmsi: string;
  persons: number | null;
}

const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

export function readBoat(v: Record<string, unknown>): BoatId {
  const mmsi = text(v.mmsi, 20).replace(/\s/g, '');
  const persons = Number(v.persons);
  return {
    name: text(v.name, 40),
    callsign: text(v.callsign, 12).toUpperCase(),
    mmsi: /^\d{9}$/.test(mmsi) ? mmsi : '',
    persons: Number.isInteger(persons) && persons > 0 && persons < 1000 ? persons : null
  };
}

export function loadBoat(storage: KeyValueStorage | undefined = safeStorage()): BoatId {
  try {
    return readBoat(parseStoredObject(storage?.getItem(BOAT_KEY)));
  } catch {
    return readBoat({});
  }
}

export function saveBoat(b: BoatId, storage: KeyValueStorage | undefined = safeStorage()): void {
  try {
    storage?.setItem(BOAT_KEY, JSON.stringify(b));
  } catch {
    // private mode: typed again next time
  }
}

/** « Bateau, pour l’appel de détresse »: to be filled in at the quay, not in an emergency. */
export function createBoatFields(onChange: () => void = () => {}): HTMLDetailsElement {
  const error = h('p.boat-id__error', { role: 'alert', hidden: true });
  const field = (key: keyof BoatId, label: string, attrs: Record<string, unknown>) => {
    const input = h('input.input', { type: 'text', autocomplete: 'off', 'data-boat': key, ...attrs });
    input.addEventListener('change', () => {
      const typed = input.value.trim();
      const next = readBoat({ ...loadBoat(), [key]: typed });
      const refused = typed !== '' && (key === 'mmsi' || key === 'persons') && !next[key];
      error.hidden = !refused;
      error.textContent = !refused ? '' : key === 'mmsi' ? L('Un MMSI compte 9 chiffres. Il n’est pas gardé tant qu’il est incomplet.', 'An MMSI has 9 digits. It is not kept while it is incomplete.') : L('Indiquez un nombre de personnes, au moins 1.', 'Give a number of people, at least 1.');
      if (refused) return;
      saveBoat(next);
      sync();
      onChange();
    });
    return { key, input, el: h('label.boat-id__field', null, h('span', null, label), input) };
  };
  const fields = [
    field('name', L('Nom du bateau', 'Name of the boat'), { maxlength: '40' }),
    field('callsign', L('Indicatif radio', 'Call sign'), { maxlength: '12', autocapitalize: 'characters' }),
    field('mmsi', L('MMSI (9 chiffres)', 'MMSI (9 digits)'), { inputmode: 'numeric', maxlength: '11' }),
    field('persons', L('Personnes à bord, vous compris', 'People on board, you included'), { inputmode: 'numeric', maxlength: '3' })
  ];
  function sync(): void {
    const b = loadBoat();
    for (const f of fields) f.input.value = String(b[f.key] ?? '');
  }
  sync();
  return h('details.boat-id.live__more', { ontoggle: sync }, h('summary', null, L('Bateau, pour l’appel de détresse', 'Boat, for the distress call')), h('div.boat-id__fields', null, ...fields.map((f) => f.el)), error, h('p.boat-id__note', null, L('Repris dans les mots à dire sur la VHF 16. Reste sur cet appareil.', 'Used in the words to say on VHF 16. Stays on this device.')));
}
