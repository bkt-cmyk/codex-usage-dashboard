import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isValidTimeZone, systemTimeZone, zonedParts, zoneOffsetMs, zonedTimeToUtc } from '../src/time.js';

test('isValidTimeZone', () => {
  assert.equal(isValidTimeZone('Asia/Bangkok'), true);
  assert.equal(isValidTimeZone('UTC'), true);
  assert.equal(isValidTimeZone('Mars/Olympus'), false);
  assert.equal(isValidTimeZone(''), false);
  assert.equal(isValidTimeZone(undefined), false);
});

test('systemTimeZone returns a valid zone', () => {
  assert.equal(isValidTimeZone(systemTimeZone()), true);
});

test('zonedParts and zoneOffsetMs', () => {
  const ts = Date.UTC(2026, 11, 18, 20, 30);
  assert.deepEqual(zonedParts(ts, 'Asia/Bangkok'), { year: 2026, month: 12, day: 19, hour: 3, minute: 30, second: 0 });
  assert.equal(zoneOffsetMs(ts, 'Asia/Bangkok'), 7 * 3600_000);
  assert.equal(zoneOffsetMs(ts, 'UTC'), 0);
});

test('zonedTimeToUtc handles fixed zones and daylight saving', () => {
  assert.equal(zonedTimeToUtc({ year: 2026, month: 12, day: 19, hour: 3, minute: 30 }, 'Asia/Bangkok'), Date.UTC(2026, 11, 18, 20, 30));
  // Los Angeles: PDT (UTC-7) in August, PST (UTC-8) in December.
  assert.equal(zonedTimeToUtc({ year: 2026, month: 8, day: 25, hour: 14, minute: 29 }, 'America/Los_Angeles'), Date.UTC(2026, 7, 25, 21, 29));
  assert.equal(zonedTimeToUtc({ year: 2026, month: 12, day: 25, hour: 14, minute: 29 }, 'America/Los_Angeles'), Date.UTC(2026, 11, 25, 22, 29));
  // The day DST ends (Nov 1 2026): 9am is already PST.
  assert.equal(zonedTimeToUtc({ year: 2026, month: 11, day: 1, hour: 9 }, 'America/Los_Angeles'), Date.UTC(2026, 10, 1, 17, 0));
});
