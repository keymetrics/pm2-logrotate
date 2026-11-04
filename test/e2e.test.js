// End-to-end tests: run a real, isolated PM2 daemon and the module against it.
// Usage: npm test   (override the PM2 binary with PM2_BIN=/path/to/pm2)
const { test, beforeEach, after } = require('node:test');
const assert = require('node:assert');
const { execFileSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const ROOT = path.resolve(__dirname, '..');
const PM2_HOME = '/private/tmp/pm2_lr';
const LOGS = PM2_HOME + '/logs';
const PM2_BIN = process.env.PM2_BIN || path.join(ROOT, 'node_modules/.bin/pm2');
const WRITER = path.join(__dirname, 'fixtures/writer.js');

function pm2(args) {
  return execFileSync(PM2_BIN, args, {
    env: Object.assign({}, process.env, { PM2_HOME: PM2_HOME }),
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe']
  });
}

function startEcosystem(apps) {
  const file = PM2_HOME + '/ecosystem.json';
  fs.writeFileSync(file, JSON.stringify({ apps: apps }));
  pm2(['start', file]);
}

// Same path as a real user: `pm2 set pm2-logrotate:<key> <value>`, then PM2
// injects the module conf into the env of the process named pm2-logrotate
function startLogrotate(conf) {
  conf = Object.assign({ workerInterval: '1' }, conf);
  Object.keys(conf).forEach((k) => pm2(['set', 'pm2-logrotate:' + k, conf[k]]));
  startEcosystem([{ name: 'pm2-logrotate', script: path.join(ROOT, 'app.js') }]);
}

function writer(name, extra) {
  return Object.assign({ name: name, script: WRITER }, extra);
}

function archives(prefix) {
  return fs.readdirSync(LOGS).filter((f) => f.startsWith(prefix + '__'));
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(fn, timeout = 10000) {
  const start = Date.now();
  let last;
  while (Date.now() - start < timeout) {
    last = fn();
    if (last) return last;
    await sleep(250);
  }
  return last;
}

function reset() {
  try { pm2(['kill']); } catch (e) {}
  fs.rmSync('/private/tmp/pm2_lr', { recursive: true, force: true });
  fs.mkdirSync(LOGS, { recursive: true });
}

beforeEach(reset);
after(() => { try { pm2(['kill']); } catch (e) {} });

test('rotates the logs of every cluster instance', async () => {
  startEcosystem([writer('clu', { instances: 2, exec_mode: 'cluster' })]);
  startLogrotate({ max_size: '1K' });

  const ok = await waitFor(() =>
    archives('clu-out-0').length > 0 && archives('clu-out-1').length > 0);
  assert.ok(ok, 'archives: ' + fs.readdirSync(LOGS).join(', '));
});

test('a log file shared by cluster instances is rotated once per cycle', async () => {
  startEcosystem([writer('mrg', { instances: 2, exec_mode: 'cluster', merge_logs: true })]);
  startLogrotate({ max_size: '1K', dateFormat: 'YYYY-MM-DD_HH-mm-ss-SSS' });

  await sleep(4500);
  const n = archives('mrg-out').length;
  // workerInterval is 1s: one rotation per cycle, not one per instance
  assert.ok(n >= 2 && n <= 5, 'archives: ' + archives('mrg-out'));
});

test('compress: true produces gzip archives', async () => {
  startEcosystem([writer('gz')]);
  // `pm2 set pm2-logrotate:compress true` stores the string "true"
  startLogrotate({ max_size: '1K', compress: 'true' });

  const files = await waitFor(() => archives('gz-out').length > 0 && archives('gz-out'));
  assert.ok(files, 'no archive created');
  assert.ok(files.every((f) => f.endsWith('.gz')), 'not compressed: ' + files.join(', '));
  await sleep(500);
  const content = zlib.gunzipSync(fs.readFileSync(path.join(LOGS, files[0]))).toString();
  assert.match(content, /^x+\n/);
});

test('rotateModule: false skips modules but still rotates apps', async () => {
  startEcosystem([writer('plain')]);
  startLogrotate({ max_size: '1K', rotateModule: 'false' });

  assert.ok(await waitFor(() => archives('plain-out').length > 0), 'app not rotated');
  // the module logs a "has been created" line per rotation: wait until its
  // own log has been over max_size for a few worker cycles
  const moduleLog = LOGS + '/pm2-logrotate-out.log';
  await waitFor(() => archives('pm2-logrotate-out').length > 0 ||
    fs.statSync(moduleLog).size > 4096, 20000);
  await sleep(2000);
  assert.deepStrictEqual(archives('pm2-logrotate-out'), []);
});

test('retention does not delete archives of another app sharing a suffix', async () => {
  const foreign = ['my-api-out__2020-01-01_00-00-00.log', 'my-api-out__2020-01-02_00-00-00.log'];
  foreign.forEach((f) => fs.writeFileSync(path.join(LOGS, f), 'old'));

  startEcosystem([writer('api')]);
  startLogrotate({ max_size: '1K', retain: '1' });

  await sleep(5000);
  assert.deepStrictEqual(archives('my-api-out').sort(), foreign);
  assert.strictEqual(archives('api-out').length, 1, 'api archives: ' + archives('api-out'));
});

test('keeps the file extension and applies retention to non-.log files', async () => {
  startEcosystem([writer('ext', {
    out_file: LOGS + '/ext.out',
    error_file: LOGS + '/ext.err'
  })]);
  startLogrotate({ max_size: '1K', retain: '2' });

  assert.ok(await waitFor(() => archives('ext').length > 0), 'not rotated: ' + fs.readdirSync(LOGS));
  await sleep(5000);
  const out = archives('ext').filter((f) => f.endsWith('.out'));
  const err = archives('ext').filter((f) => f.endsWith('.err'));
  assert.ok(out.length >= 1 && out.length <= 2, 'out archives: ' + archives('ext'));
  assert.ok(err.length >= 1 && err.length <= 2, 'err archives: ' + archives('ext'));
});

test('a slow rotation is not started twice for the same file', async () => {
  startEcosystem([writer('big', { env: { CHUNK: '64', INTERVAL: '1000' } })]);
  await waitFor(() => fs.existsSync(LOGS + '/big-out.log'));

  // ~150MB of incompressible data: gzip takes several worker intervals
  const fd = fs.openSync(LOGS + '/big-out.log', 'a');
  for (let i = 0; i < 150; i++) fs.writeSync(fd, crypto.randomBytes(1024 * 1024));
  fs.closeSync(fd);

  startLogrotate({ max_size: '10M', compress: 'true', dateFormat: 'YYYY-MM-DD_HH-mm-ss-SSS' });

  await waitFor(() => fs.statSync(LOGS + '/big-out.log').size < 1024 * 1024, 60000);
  await sleep(2000);
  assert.strictEqual(archives('big-out').length, 1, 'archives: ' + archives('big-out').join(', '));
});
