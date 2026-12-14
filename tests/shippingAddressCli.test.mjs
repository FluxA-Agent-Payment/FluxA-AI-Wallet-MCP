import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../packages/fluxa-wallet/bin/fluxa-wallet.js', import.meta.url));
const jwt = `e30.${Buffer.from(JSON.stringify({ exp: 4102444800 })).toString('base64url')}.test`;
const profile = {
  email: 'alex@example.com',
  delivery: {
    first_name: 'Alex', last_name: 'Tan', address1: '123 Market St', city: 'San Francisco',
    province: 'CA', postal_code: '94105', country_code: 'US', phone: '+14155550101',
  },
};

test('shipping-address uses the bundled CLI against the agent-only Wallet API', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'wallet-shipping-'));
  const calls = [];
  let status = 200;
  let data = { source: null, profile: null };
  const server = createServer(async (req, res) => {
    let input = '';
    for await (const chunk of req) input += chunk;
    calls.push([req.method, req.url, req.headers.authorization, input && JSON.parse(input)]);
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(status === 200 ? { success: true, data } :
      { success: false, error: { code: 'NOT_FOUND', message: profile.email } }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  });
  const run = async (args, stdin = '') => {
    const child = spawn(process.execPath, [cli, 'shipping-address', ...args], {
      env: { ...process.env, FLUXA_DATA_DIR: dir, AGENT_ID: 'test', AGENT_TOKEN: 'test',
        AGENT_JWT: jwt, WALLET_API: `http://127.0.0.1:${server.address().port}` },
      timeout: 10000,
    });
    let stdout = '', stderr = '';
    child.stdout.on('data', value => { stdout += value; });
    child.stderr.on('data', value => { stderr += value; });
    child.stdin.end(stdin);
    const [code] = await once(child, 'close');
    return { code, stdout, stderr };
  };

  await t.test('help and invalid inputs make no requests', async () => {
    assert.match((await run(['set', '--help'])).stdout, /country_code/);
    for (const args of [['get', '--agent-id', 'other'], ['set'], ['set', '--file'], ['set', 'extra']]) {
      assert.equal((await run(args)).code, 1);
    }
    for (const invalid of [profile.email, JSON.stringify({ ...profile, agentId: 42 }),
      JSON.stringify({ ...profile, delivery: { ...profile.delivery, country_code: 'USA' } })]) {
      const result = await run(['set', '--file', '-'], invalid);
      assert.equal(result.code, 1);
      assert.doesNotMatch(result.stdout + result.stderr, /alex@example|Market St/);
    }
    assert.equal(calls.length, 0);
  });

  const endpoint = '/api/vic/agent/buyer-profile';
  await t.test('GET returns empty, inherited and overridden profiles', async () => {
    for (const source of [null, 'account_default', 'agent']) {
      data = { source, profile: source ? profile : null };
      const read = await run(['get']);
      assert.equal(read.code, 0);
      assert.deepEqual(JSON.parse(read.stdout), data);
      assert.deepEqual(calls.at(-1), ['GET', endpoint, 'Bearer ' + jwt, '']);
    }
  });

  await t.test('PUT accepts file and stdin without echoing or logging the address', async () => {
    const file = path.join(dir, 'profile.json');
    const input = JSON.stringify({ ...profile, delivery: { ...profile.delivery, country_code: 'us' } });
    await writeFile(file, input, { mode: 0o600 });
    data = { source: 'agent', profile };
    for (const source of [file, '-']) {
      const write = await run(['set', '--file', source], source === '-' ? input : '');
      assert.equal(write.code, 0);
      assert.deepEqual(JSON.parse(write.stdout), { saved: true, source: 'agent' });
      assert.deepEqual(calls.at(-1), ['PUT', endpoint, 'Bearer ' + jwt, profile]);
      assert.doesNotMatch(write.stderr, /alex@example|Market St/);
    }
    const audit = await readFile(path.join(dir, 'audit.log'), 'utf8');
    assert.match(audit, /shipping_address_set/);
    assert.doesNotMatch(audit, /alex@example|Market St|14155550101/);
  });

  await t.test('rollout errors preserve the code and suppress upstream personal data', async () => {
    status = 404;
    const failed = await run(['get']);
    assert.equal(failed.code, 1);
    assert.equal(JSON.parse(failed.stdout).code, 'NOT_FOUND');
    assert.doesNotMatch(failed.stdout + failed.stderr, /alex@example/);
  });
});
