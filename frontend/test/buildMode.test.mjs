import assert from 'node:assert/strict';
import test from 'node:test';
import config from '../vite.config.js';

test('Vite build rejects missing or invalid robot client mode without blocking dev', () => {
  const previous = process.env.VITE_ROBOT_CLIENT;
  try {
    process.env.VITE_ROBOT_CLIENT = '';
    assert.throws(() => config({ command: 'build', mode: 'production' }), /VITE_ROBOT_CLIENT/);
    assert.doesNotThrow(() => config({ command: 'serve', mode: 'development' }));

    process.env.VITE_ROBOT_CLIENT = 'invalid';
    assert.throws(() => config({ command: 'build', mode: 'production' }), /VITE_ROBOT_CLIENT/);

    for (const mode of ['mock', 'remote']) {
      process.env.VITE_ROBOT_CLIENT = mode;
      assert.ok(config({ command: 'build', mode: 'production' }).plugins.length > 0);
    }
  } finally {
    if (previous === undefined) delete process.env.VITE_ROBOT_CLIENT;
    else process.env.VITE_ROBOT_CLIENT = previous;
  }
});
