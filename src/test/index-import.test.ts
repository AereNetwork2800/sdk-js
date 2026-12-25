// The package entry must load in plain Node ESM (no bundler): one extensionless re-export ("./testnet") broke
// `import "@aere/sdk"` for every Node user until 2026-12-25. This test imports the built entry the way a user does.
import { test } from 'node:test';
import assert from 'node:assert/strict';

test('the package entry loads in plain Node ESM', async () => {
  const sdk = await import('../index.js');
  const n = Object.keys(sdk).length;
  assert.ok(n > 100, 'only ' + n + ' exports');
});
