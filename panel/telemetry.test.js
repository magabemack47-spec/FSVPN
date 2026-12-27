'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { counterDelta, heartbeatIsRecent } = require('./telemetry');

test('cumulative traffic counters account for resets on a new tunnel session', () => {
  assert.equal(counterDelta(12.5, 10), 2.5);
  assert.equal(counterDelta(3, 10), 3);
});

test('online status requires a connected tunnel and a fresh heartbeat timestamp', () => {
  const now = Date.parse('2026-12-27T14:00:00Z');
  assert.equal(heartbeatIsRecent('2026-12-27 13:59:30', now), true);
  assert.equal(heartbeatIsRecent('2026-12-27 13:57:00', now), false);
  assert.equal(heartbeatIsRecent(null, now), false);
});
