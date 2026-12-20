/**
 * Country lookup that never stores the visitor IP.
 *
 * Edge headers (Cloudflare, Vercel, Fly) win when present. Otherwise an optional
 * offline range table can be loaded from GEOIP_CSV: one `start,end,country` row
 * per IPv4 range. Without that file, country stays null rather than calling a
 * third-party API with the visitor's address.
 *
 * IPv6 rows in the table are skipped on purpose: Railway's public edge is IPv4-only
 * (3,860 of 3,860 collect requests on 2026-12-19/20 were IPv4), and behind Cloudflare
 * the cf-ipcountry header answers first. Parsing them would double the table's memory.
 */

import { readFileSync } from 'node:fs';

interface Range { start: number; end: number; country: string }

let ranges: Range[] | null = null;

function ipToInt(ip: string): number | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let n = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const octet = Number(part);
    if (octet > 255) return null;
    n = (n * 256) + octet;
  }
  return n;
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
    const text = readFileSync(path, 'utf8');
    const next: Range[] = [];
    let start = 0;
    while (start < text.length) {
      let end = text.indexOf('\n', start);
      if (end < 0) end = text.length;
      let line = text.slice(start, end);
      if (line.endsWith('\r')) line = line.slice(0, -1);
      start = end + 1;
      if (!line || line.charCodeAt(0) === 35) continue;
      const c1 = line.indexOf(',');
      const c2 = c1 < 0 ? -1 : line.indexOf(',', c1 + 1);
      if (c1 < 0 || c2 < 0) continue;
      const from = bound(line.slice(0, c1));
      const to = bound(line.slice(c1 + 1, c2));
      const country = line.slice(c2 + 1).trim().toUpperCase();
      if (!Number.isFinite(from) || !Number.isFinite(to) || !/^[A-Z]{2}$/.test(country) || country === 'ZZ') continue;
      next.push({ start: from, end: to, country });
    }
    next.sort((a, b) => a.start - b.start);
    ranges = next;
  } catch {
    ranges = [];
  }
  return ranges;
}

/** Parse the country table once, off the request path. */
export function loadGeoTable(): number {
  return loadRanges().length;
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
    else return row.country;
  }
  return null;
}
