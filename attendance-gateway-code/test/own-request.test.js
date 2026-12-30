const test = require('node:test');
const assert = require('node:assert');
const { isOwnRequest } = require('../request-notes');

test('a manager cannot decide their own request', () => {
  assert.strictEqual(isOwnRequest({ role: 'manager', employeeId: 'EMP-002' }, 'EMP-002'), true);
  assert.strictEqual(isOwnRequest({ role: 'manager', employeeId: 'EMP-002' }, 'EMP-003'), false);
});

test('the main admin has no employee profile, so decides anything', () => {
  assert.strictEqual(isOwnRequest({ role: 'admin', employeeId: null }, 'EMP-002'), false);
  assert.strictEqual(isOwnRequest({ role: 'admin' }, undefined), false);
});
