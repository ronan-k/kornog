import type { Mark } from '../src/layers/marks/marks';

export function markOf(e: { type?: string; id?: number; lat?: number; lon?: number; center?: { lat: number; lon: number }; tags?: Record<string, string> }): Mark | null;
export function cellFiles(elements: Parameters<typeof markOf>[0][], date: string, areas: number[][]): { files: Record<string, string>; index: { date: string; areas: number[][]; cells: string[] } };
