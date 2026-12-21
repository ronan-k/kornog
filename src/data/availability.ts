/**
 * Which domain of a model serves a variable right now. A model can span several domains (GFS keeps
 * surface fields at 0.13° and upper air at 0.25°); the first domain whose published variables can
 * produce the variable wins, using the map library's own derivation rules (wind speed from u/v…).
 */
import { variableAvailable } from '@openmeteo/weather-map-layer';
import type { ModelInfo } from './catalogue';
import type { DomainRuns, RunResolver } from './runs';

export interface ResolvedSource {
  domain: string;
  runs: DomainRuns;
  variable: string;
}

export type Resolution = { ok: true; source: ResolvedSource } | { ok: false; reason: 'no-data' | 'no-variable' | 'network'; detail?: string };

/** True when the published variables can produce `variable`. */
export function provides(variables: ReadonlySet<string>, variable: string): boolean {
  if (variables.has(variable)) return true;
  try {
    return variableAvailable(variable, variables);
  } catch {
    return false;
  }
}

export async function resolveSource(resolver: RunResolver, model: ModelInfo, variable: string, signal?: AbortSignal): Promise<Resolution> {
  let anyData = false;
  let network = false;
  let detail: string | undefined;
  for (const domain of model.domains) {
    const runs = await resolver.resolve(domain, signal);
    if (!runs) {
      const s = resolver.state(domain);
      if (s?.status === 'unavailable') detail = s.reason;
      const failure = resolver.transientFailure(domain);
      if (failure !== undefined) {
        network = true;
        detail = failure;
      }
      continue;
    }
    anyData = true;
    if (provides(runs.variables, variable)) return { ok: true, source: { domain, runs, variable } };
  }
  // A domain that could not be reached may hold the variable and is not "not published": say so, so the user can retry
  return { ok: false, reason: network ? 'network' : anyData ? 'no-variable' : 'no-data', detail };
}

/** Synchronous check against already-resolved domains (for menus); undefined when not yet known. */
export function knownAvailability(resolver: RunResolver, model: ModelInfo, variable: string): boolean | undefined {
  let unknown = false;
  for (const domain of model.domains) {
    const s = resolver.state(domain);
    if (!s || s.status === 'loading') {
      unknown = true;
      continue;
    }
    if (s.status === 'ready' && provides(s.runs.variables, variable)) return true;
  }
  return unknown ? undefined : false;
}
