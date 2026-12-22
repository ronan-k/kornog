import { describe, expect, it } from 'vitest';
import { ensembleStats, exceedanceProbability, membersFromHourly } from '../../src/panels/ensemble';
import { peakIndex } from '../../src/panels/ensemble';
import fixture from '../fixtures/panels/ensemble-51.json';

/*
 * Fixture: 51 members (control + member01..member50) at three hourly steps.
 * temperature_2m
 *   step 0: member m holds (7m mod 51), a permutation of 0..50
 *           sorted 0..50, n = 51 -> median 25, p10 at rank 5 -> 5, p90 at rank 45 -> 45
 *   step 1: member m holds 2 * (13m mod 51) - 20, a permutation of -20, -18, ..., 80
 *           median rank 25 -> 30, p10 rank 5 -> -10, p90 rank 45 -> 70
 *   step 2: members 0..9 are null, member m >= 10 holds m - 10, i.e. 0..40 (41 values)
 *           median rank 20 -> 20, p10 rank 4 -> 4, p90 rank 36 -> 36
 * wind_speed_10m
 *   step 0: member m holds 0.4 m; above 10.29 m/s for m = 26..50 -> 25 / 51
 *   step 1: every member 5 m/s -> 0
 *   step 2: members 0..9 null, 10..29 hold exactly 10.29 (not above), 30..50 hold 12 -> 21 / 41
 */
const hourly = fixture.hourly as unknown as Record<string, (number | null)[]>;

describe('ensemble members', () => {
  it('collects the control run and the 50 perturbed members', () => {
    const members = membersFromHourly(hourly, 'temperature_2m');
    expect(members).toHaveLength(51);
    expect(members[0]).toEqual([0, -20, null]);
    expect(members[50]).toEqual([(50 * 7) % 51, 2 * ((50 * 13) % 51) - 20, 40]);
  });
});

describe('ensemble statistics', () => {
  const members = membersFromHourly(hourly, 'temperature_2m');
  const [p10, median, p90] = ensembleStats(members, [0.1, 0.5, 0.9]);

  it('gives the median at three time steps', () => {
    expect(median).toEqual([25, 30, 20]);
  });

  it('gives p10 and p90 at three time steps', () => {
    expect(p10).toEqual([5, -10, 4]);
    expect(p90).toEqual([45, 70, 36]);
  });

  it('ignores null members', () => {
    // Step 2 has only 41 values: with nulls counted as zeros the median would be 10, not 20.
    expect(median[2]).toBe(20);
  });

  it('returns null where every member is null', () => {
    expect(ensembleStats([[null], [null]], [0.5])).toEqual([[null]]);
  });

  it('interpolates between ranks', () => {
    // 4 values 0, 10, 20, 30: p25 at rank 0.75 -> 7.5
    expect(ensembleStats([[0], [10], [20], [30]], [0.25])[0][0]).toBeCloseTo(7.5, 10);
  });
});

describe('exceedance probability', () => {
  const wind = membersFromHourly(hourly, 'wind_speed_10m');

  it('equals the share of members above 10.29 m/s (20 kt)', () => {
    const p = exceedanceProbability(wind, 10.29);
    expect(p[0]).toBeCloseTo(25 / 51, 10);
    expect(p[1]).toBe(0);
  });

  it('ignores null members and is strict at the threshold', () => {
    expect(exceedanceProbability(wind, 10.29)[2]).toBeCloseTo(21 / 41, 10);
  });
});

describe('highest probability of the period on screen', () => {
  const time = [0, 3600, 7200, 10800];
  it('ignores the hours outside it', () => {
    expect(peakIndex([90, 10, 30, 80], time, 3600, 7200)).toBe(2);
    expect(peakIndex([90, 10, 30, 80], time, 3600, Infinity)).toBe(3);
  });
  it('says nothing when the period holds no value', () => {
    expect(peakIndex([90, null, null, 80], time, 3600, 7200)).toBe(-1);
  });
});
