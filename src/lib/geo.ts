/**
 * Country lookup that never stores the visitor IP.
 *
 * Edge headers (Cloudflare, Vercel, Fly) win when present. Otherwise an optional
 * offline range table can be loaded from GEOIP_CSV: one `start,end,country` row
 * per IPv4 range, integers in host order. Without that file, country stays null
 * rather than calling a third-party API with the visitor's address.
 */

import { readFileSync } from 'node:fs';

interface Range { start: number; end: number; country: string }

let ranges: Range[] | null = null;

function ipToInt(ip: string): number | null {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  return ((parts[0] << 24) >>> 0) + (parts[1] << 16) + (parts[2] << 8) + parts[3];
}

function bound(raw: string): number {
  const t = raw.trim();
  if (t.includes('.')) return ipToInt(t) ?? NaN;
  return Number(t);
}

function loadRanges(): Range[] {
  if (ranges) return ranges;
  const path = process.env.GEOIP_CSV || 'data/geo-country.csv';
  try {
    ranges = readFileSync(path, 'utf8')
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith('#'))
      .map((line) => {
        const [start, end, country] = line.split(',');
        return { start: bound(start || ''), end: bound(end || ''), country: (country || '').trim().toUpperCase() };
      })
      .filter((r) => Number.isFinite(r.start) && Number.isFinite(r.end) && /^[A-Z]{2}$/.test(r.country) && r.country !== 'ZZ')
      .sort((a, b) => a.start - b.start);
  } catch {
    ranges = [];
  }
  return ranges;
}

export function countryFromIp(ip: string): string | null {
  const n = ipToInt(ip);
  if (n == null) return null;
  const table = loadRanges();
  let lo = 0;
  let hi = table.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const row = table[mid];
    if (n < row.start) hi = mid - 1;
    else if (n > row.end) lo = mid + 1;
    else return row.country === 'ZZ' ? null : row.country;
  }
  return null;
}
