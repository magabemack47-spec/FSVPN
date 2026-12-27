'use strict';

function counterDelta(current, previous) {
  return current >= previous ? current - previous : current;
}

function heartbeatIsRecent(lastSeen, now = Date.now(), maxAgeMs = 90000) {
  if (!lastSeen) return false;
  const value = String(lastSeen);
  const timestamp = Date.parse(
    /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(value)
      ? `${value.replace(' ', 'T')}Z`
      : value
  );
  const age = now - timestamp;
  return Number.isFinite(timestamp) && age >= -15000 && age <= maxAgeMs;
}

module.exports = { counterDelta, heartbeatIsRecent };
