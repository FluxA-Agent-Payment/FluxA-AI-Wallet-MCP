import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const cli = fileURLToPath(new URL('../packages/fluxa-wallet/bin/fluxa-wallet.js', import.meta.url));
const jwt = `e30.${Buffer.from(JSON.stringify({ exp: 4102444800 })).toString('base64url')}.test`;
const base = '/api/mandates/agent/mand_order';
const checkoutUrl = 'https://merchant.example/cart/c/test?key=private_key&param=a%2Fb';
const checkoutToken = 'cpt_private_token';
const receipt = {
  status: 'ok', mandateId: 'mand_order', paymentId: 'bpp_test',
  paymentStatus: 'token_issued', expectedAmountMinor: '4250', currency: 'USD',
};
const issued = { ...receipt, checkoutToken, expiresAt: '2099-01-02T00:00:00Z' };

test('agentic-payment-token CLI for Checkout v3', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'wallet-checkout-'));
  const calls = [];
  let reply;
  const server = createServer(async (req, res) => {
    let text = '';
    for await (const chunk of req) text += chunk;
    calls.push([req.method, req.url, req.headers.authorization, text && JSON.parse(text)]);
    res.writeHead(reply.status, { 'Content-Type': 'application/json', ...reply.headers });
    res.end(JSON.stringify(reply.body));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  });
  const url = `http://127.0.0.1:${server.address().port}`;
  const env = { ...process.env, AGENT_ID: 'test', AGENT_TOKEN: 'test', AGENT_JWT: jwt, WALLET_API: url, FLUXA_DATA_DIR: dir };
  const run = async (...args) => {
    const result = await exec(process.execPath, [cli, 'agentic-payment-token', ...args], { env, timeout: 10000 }).catch(e => e);
    assert.doesNotMatch(result.stdout + result.stderr, /private_token|private_key|private_buyer|private_service/);
    return { exit: result.code ?? 0, ...JSON.parse(result.stdout) };
  };
  const tokenArgs = ['create', '--mandate', 'mand_order', '--amount', '4250', '--idempotency-key', 'order:1'];
  const token = (file, ...args) => run(...tokenArgs, '--output-file', file, ...args);
  const status = () => run('status', '--mandate', 'mand_order', '--payment-id', 'bpp_test');
  const output = path.join(dir, 'handoff.json');
  const missing = async file => assert.rejects(stat(file), { code: 'ENOENT' });

  await t.test('advertises create and status under agentic-payment-token only', async () => {
    const help = async (...args) => (await exec(process.execPath, [cli, ...args, '--help'], { env })).stdout;
    const global = await help();
    assert.match(global, /^  agentic-payment-token create /m);
    assert.match(global, /^  agentic-payment-token status /m);
    assert.doesNotMatch(global, /^  checkout (token|status) /m);
    assert.match(global, /^  headless-checkout /m);
    assert.match(await help('agentic-payment-token'), /<create \| status>/);
    for (const verb of ['create', 'status']) {
      const usage = await help('agentic-payment-token', verb);
      assert.ok(usage.startsWith('Usage: fluxa-wallet agentic-payment-token ' + verb + ' '));
    }
    assert.equal(calls.length, 0);
  });

  await t.test('validates parameters and reserves a fresh file before asking for a token', async () => {
    const exists = path.join(dir, 'existing');
    await writeFile(exists, 'original');
    for (const response of [
      await token(exists), await run(...tokenArgs), await token(output, '--currency', 'xx'),
      await token(output, '--checkout-url', 'http://example.com'), await token(output, '--unexpected'),
      await run('create', '--mandate', 'mand_order', '--amount', '0', '--idempotency-key', 'x', '--output-file', output),
      await run('create', '--mandate', 'mand_order', '--amount', '1', '--output-file', output),
      await run('status', '--mandate', 'mand_order', '--payment-id', '../wrong'),
    ]) assert.equal(response.exit, 1);
    assert.equal(await readFile(exists, 'utf8'), 'original');
    assert.equal(calls.length, 0);
  });

  await t.test('sends exact Agent JWT request and saves only the Checkout handoff to a 0600 file', async () => {
    reply = { status: 201, body: { ...issued, buyerProfile: 'private_buyer', redeem: 'private_service' } };
    const result = await token(output, '--currency', 'usd', '--checkout-url', checkoutUrl);
    assert.equal(result.exit, 0);
    assert.equal(result.paymentId, receipt.paymentId);
    assert.equal(result.expiresAt, issued.expiresAt);
    assert.deepEqual(calls.at(-1), ['POST', base + '/checkout-tokens', 'Bearer ' + jwt,
      { amount: '4250', idempotencyKey: 'order:1', currency: 'USD', checkoutUrl }]);
    assert.equal((await stat(result.outputFile)).mode & 0o777, 0o600);
    assert.deepEqual(JSON.parse(await readFile(output, 'utf8')), { checkoutToken, checkoutUrl });
    const audit = await readFile(path.join(dir, 'audit.log'), 'utf8');
    assert.match(audit, /bpp_test/);
    assert.doesNotMatch(audit, /private_|order:1|Bearer/);
  });

  await t.test('omits optional fields and returns existing payment on replay without leaving a file', async () => {
    const unbound = path.join(dir, 'unbound');
    reply = { status: 201, body: issued };
    assert.equal((await token(unbound)).exit, 0);
    assert.deepEqual(calls.at(-1)[3], { amount: '4250', idempotencyKey: 'order:1' });
    assert.deepEqual(JSON.parse(await readFile(unbound, 'utf8')), { checkoutToken });
    for (const [http, paymentStatus] of [[202, 'processing'], [200, 'expired'], [200, 'submitted']]) {
      const retry = path.join(dir, 'retry');
      reply = { status: http, body: { ...receipt, paymentStatus } };
      const result = await token(retry);
      assert.equal(result.paymentStatus, paymentStatus);
      assert.equal(result.outputFile, undefined);
      await missing(retry);
    }
  });

  await t.test('reads receipts, including order IDs, without leaking other response fields', async () => {
    const submitted = { ...receipt, paymentStatus: 'submitted', actualAmountMinor: '4200', merchantOrderId: 'gid://shopify/Order/42' };
    reply = { status: 200, body: { ...submitted, checkoutToken, buyerProfile: 'private_buyer' } };
    assert.deepEqual(await status(), { exit: 0, ...submitted });
    assert.deepEqual(calls.at(-1), ['GET', base + '/checkout-payments/bpp_test', 'Bearer ' + jwt, '']);
    reply = { status: 200, body: { ...receipt, paymentStatus: 'reconciliation_required', failureCode: 'timeout' } };
    assert.equal((await status()).failureCode, 'timeout');
    reply = { status: 200, body: { ...submitted, paymentId: 'bpp_other' } };
    assert.equal((await status()).exit, 1);
  });

  await t.test('preserves setup links, rejects malformed responses and never follows a redirect', async () => {
    const file = path.join(dir, 'failure');
    for (const [code, tab] of [['buyer_profile_required', 'addresses'], ['cardholder_name_required', 'cards']]) {
      const setupUrl = 'https://agentwallet.fluxapay.xyz/?tab=' + tab;
      reply = { status: 409, body: { status: 'error', code, setupUrl, message: checkoutToken } };
      const result = await token(file);
      assert.equal(result.exit, 1);
      assert.equal(result.code, code);
      assert.equal(result.details.setupUrl, setupUrl);
      await missing(file);
    }
    reply = { status: 201, body: receipt };
    assert.equal((await token(file)).exit, 1);
    await missing(file);
    reply = { status: 307, headers: { location: url + '/v1/browser-proxy/tokens/redeem' }, body: {} };
    assert.equal((await token(file)).exit, 1);
    await missing(file);
    assert.ok(calls.every(([, route]) => route.startsWith(base + '/checkout-')));
  });
});
