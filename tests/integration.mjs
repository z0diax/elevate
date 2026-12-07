import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdtempSync, readdirSync, readFileSync, rmSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createHash, randomBytes, randomUUID } from 'node:crypto';

const root = resolve(import.meta.dirname, '..');
const database = process.env.TEST_DB_NAME?.trim();
if (!database || !/^[a-zA-Z0-9_]*_test(?:_[a-zA-Z0-9_]+)?$/.test(database) || database === 'tacloban_praise_db') {
  console.error('Set TEST_DB_NAME to an existing, empty, dedicated *_test MySQL database.');
  process.exit(2);
}
const run = randomBytes(8).toString('hex');
const id = name => `test-${run}-${name}`;
const password = randomBytes(24).toString('base64url');
const storage = mkdtempSync(join(tmpdir(), `praise-${run}-`));
const env = { ...process.env, DB_NAME: database, TEST_DB_NAME: database, TEST_RUN_ID: run, TEST_PASSWORD: password, PRIVATE_UPLOAD_DIR: storage };
const cloudStorage = process.env.TEST_CLOUD_STORAGE === '1';
if (cloudStorage) Object.assign(env, { FILE_STORAGE: 'database', SESSION_STORAGE: 'database' });
let server;
let setupComplete = false;
let serverErrors = '';
let failed = 0;
let checks = 0;
const sessions = new Map();

function php(...args) {
  const result = spawnSync('php', args, { cwd: root, env, encoding: 'utf8' });
  if (result.status !== 0) throw new Error((result.stderr || result.stdout || `php exited ${result.status}`).trim());
  return result.stdout.trim();
}
async function freePort() {
  const socket = createServer();
  await new Promise((ok, fail) => socket.once('error', fail).listen(0, '127.0.0.1', ok));
  const port = socket.address().port;
  await new Promise(ok => socket.close(ok));
  return port;
}
async function ready(url) {
  for (let i = 0; i < 80; i++) {
    try { if ((await fetch(`${url}/api/health.php`)).status !== 0) return; } catch { /* starting */ }
    await new Promise(ok => setTimeout(ok, 100));
  }
  throw new Error('PHP test server did not start.');
}
let base;
async function request(path, { method = 'GET', actor, json, form, csrf = 'valid', origin = base } = {}) {
  const session = actor ? sessions.get(actor) : undefined;
  const headers = {};
  if (session?.cookie) headers.cookie = session.cookie;
  if (session?.csrf && csrf === 'valid') headers['X-CSRF-Token'] = session.csrf;
  if (csrf === 'wrong') headers['X-CSRF-Token'] = 'incorrect-token';
  let body;
  if (json !== undefined) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(json); }
  if (form) body = form;
  const response = await fetch(origin + path, { method, headers, body, redirect: 'manual' });
  const raw = Buffer.from(await response.arrayBuffer());
  const cookie = response.headers.get('set-cookie')?.split(';')[0];
  if (actor && cookie && !cookie.endsWith('=')) sessions.set(actor, { ...session, cookie });
  let data;
  try { data = JSON.parse(raw.toString('utf8')); } catch { data = null; }
  return { status: response.status, data, raw, headers: response.headers };
}
function expect(response, status, message) {
  assert.equal(response.status, status, `${message}: HTTP ${response.status}, ${response.data?.message ?? response.raw.toString('utf8').slice(0, 200)}`);
  return response.data?.data;
}
async function test(name, body) {
  try { await body(); console.log(`PASS — ${name}`); checks++; }
  catch (error) { console.error(`FAIL — ${name}: ${error.message}`); failed++; }
}
async function login(name) {
  const response = await request('/api/auth.php?action=login', { method: 'POST', actor: name, json: { email: `${name}-${run}@example.invalid`, password } });
  const user = expect(response, 200, `${name} login`);
  assert.equal(user.id, id(name));
  assert.ok(user.csrf_token);
  assert.ok(!('password_hash' in user));
  sessions.set(name, { ...sessions.get(name), csrf: user.csrf_token });
  return user;
}
async function action(app, name, actor, data = {}) {
  if (name === 'finalize_submission') data = { signature_strokes: [[[0.1, 0.2], [0.3, 0.6], [0.7, 0.3]]], signature_confirmed: true, ...data };
  return request(`/api/applications.php?action=${name}&id=${encodeURIComponent(app)}`, { method: 'PUT', actor, json: data });
}
async function createNomination(actor = 'filer', overrides = {}) {
  const body = { nominator_name: 'Jack Doe', nominator_position: 'Staff', nominating_office_id: id('office-two'), self_nomination: false, position_title: 'Staff', contact_number: '09000000000', email: 'synthetic@example.invalid', award_id: id('award-one'), office_id: id('office-one'), nominee_name: 'Synthetic Test Nominee',
    justification: 'Synthetic test nomination', accomplishments: 'Synthetic test accomplishments',
    supporting_narrative: 'Synthetic test narrative', submission_id: randomUUID(), ...overrides };
  return expect(await request('/api/applications.php', { method: 'POST', actor, json: body }), 201, 'create nomination');
}
function makeForm(app, filename, bytes, requirement = id('requirement-one'), documentId = '') {
  const form = new FormData();
  form.set('application_id', app); form.set('requirement_id', requirement);
  form.set('document_id', documentId); form.set('document_name', filename);
  form.set('file', new Blob([bytes]), filename);
  return form;
}
const pdf = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\n%%EOF\n');
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lXcAAAAASUVORK5CYII=', 'base64');
const jpeg = Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////2wBDAf//////////////////////////////////////////////////////////////////////////////////////wAARCAABAAEDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAb/xAAVEAEBAAAAAAAAAAAAAAAAAAABAP/aAAwDAQACEAMQAAABlAD/xAAVEAEBAAAAAAAAAAAAAAAAAAABAP/aAAgBAQABBQJf/8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAgBAwEBPwF//8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAgBAgEBPwF//8QAFhABAQEAAAAAAAAAAAAAAAAAAQAR/9oACAEBAAY/AhJH/8QAFhABAQEAAAAAAAAAAAAAAAAAAQAR/9oACAEBAAE/IYhH/9k=', 'base64');
function crc32(bytes) {
  let value = 0xffffffff;
  for (const byte of bytes) { value ^= byte; for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ (value & 1 ? 0xedb88320 : 0); }
  return (value ^ 0xffffffff) >>> 0;
}
function zipFiles(files) {
  const local = [], central = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const filename = Buffer.from(name), body = Buffer.from(text), crc = crc32(body);
    const header = Buffer.alloc(30); header.writeUInt32LE(0x04034b50); header.writeUInt16LE(20, 4);
    header.writeUInt32LE(crc, 14); header.writeUInt32LE(body.length, 18); header.writeUInt32LE(body.length, 22); header.writeUInt16LE(filename.length, 26);
    local.push(header, filename, body);
    const record = Buffer.alloc(46); record.writeUInt32LE(0x02014b50); record.writeUInt16LE(20, 4); record.writeUInt16LE(20, 6);
    record.writeUInt32LE(crc, 16); record.writeUInt32LE(body.length, 20); record.writeUInt32LE(body.length, 24);
    record.writeUInt16LE(filename.length, 28); record.writeUInt32LE(offset, 42); central.push(record, filename);
    offset += header.length + filename.length + body.length;
  }
  const directory = Buffer.concat(central), end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(Object.keys(files).length, 8); end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, directory, end]);
}
const docx = zipFiles({
  '[Content_Types].xml': '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
  'word/document.xml': '<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p/></w:body></w:document>',
});

async function main() {
  console.log(php('tests/integration_db.php', 'setup'));
  setupComplete = true;
  const port = await freePort(); base = `http://127.0.0.1:${port}`;
  server = spawn('php', ['-S', `127.0.0.1:${port}`, '-t', root], { cwd: root, env, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
  server.stderr.on('data', chunk => { serverErrors = (serverErrors + chunk.toString()).slice(-8000); });
  await ready(base);

  await test('invalid and disabled credentials use a generic error', async () => {
    for (const name of ['filer', 'inactive']) {
      const result = await request('/api/auth.php?action=login', { method: 'POST', json: { email: `${name}-${run}@example.invalid`, password: name === 'filer' ? 'wrong-password' : password } });
      expect(result, 401, 'invalid login'); assert.equal(result.data.message, 'Invalid credentials.');
    }
  });
  await test('login creates a session and logout invalidates it', async () => {
    const before = await request('/api/auth.php?action=current', { actor: 'filer' });
    assert.equal(before.data.data, null);
    const anonymousCookie = sessions.get('filer')?.cookie;
    await login('filer');
    assert.notEqual(sessions.get('filer')?.cookie, anonymousCookie, 'session ID should rotate at login');
    expect(await request('/api/auth.php?action=current', { actor: 'filer' }), 200, 'current session');
    expect(await request('/api/auth.php?action=logout', { actor: 'filer', method: 'POST' }), 200, 'logout');
    assert.equal((await request('/api/auth.php?action=current', { actor: 'filer' })).data.data, null);
    await login('filer');
  });
  for (const name of ['admin', 'secretary', 'head', 'other-head', 'other-filer', 'A', 'B', 'C', 'D', 'E', 'F']) await login(name);
  await test('assigned roles grant their workspaces and removal takes effect during a session', async () => {
    const update = roles => request('/api/auth.php', {
      method: 'PUT', actor: 'admin', json: { id: id('filer'), roles },
    });
    const switchTo = role => request('/api/auth.php?action=switch_role', {
      method: 'POST', actor: 'filer', json: { role },
    });
    try {
      expect(await update([]), 400, 'require a role');
      expect(await update(['UNKNOWN']), 400, 'validate all roles');
      const user = expect(await update(['NOMINEE', 'ADMINISTRATOR', 'EVALUATOR']), 200, 'assign roles');
      assert.deepEqual(user.roles, ['NOMINEE', 'ADMINISTRATOR', 'EVALUATOR']);
      expect(await switchTo('SECRETARIAT'), 403, 'deny unassigned role');
      expect(await switchTo('ADMINISTRATOR'), 200, 'activate secondary administrator role');
      const evaluators = expect(await request('/api/auth.php?role=EVALUATOR', { actor: 'filer' }), 200, 'administrator user directory');
      assert.ok(evaluators.some(profile => profile.id === id('A')));
      assert.ok(evaluators.some(profile => profile.id === id('filer')));
    } finally {
      expect(await update(['NOMINEE']), 200, 'restore roles');
    }
    assert.equal(expect(await request('/api/auth.php?action=current', { actor: 'filer' }), 200, 'revoked workspace').role, 'NOMINEE');
    expect(await switchTo('ADMINISTRATOR'), 403, 'revoked role cannot be selected');
  });
  await test('login rate limits return generic errors, Retry-After and preserve existing sessions', async () => {
    const email = `missing-throttle-${run}@example.invalid`;
    for (let attempt = 1; attempt <= 8; attempt++) {
      const result = await request('/api/auth.php?action=login', { method: 'POST', json: { email, password: 'incorrect-password' } });
      expect(result, attempt < 8 ? 401 : 429, 'login failure limit');
      if (attempt < 8) assert.equal(result.data.message, 'Invalid credentials.');
      else assert.ok(Number(result.headers.get('retry-after')) > 0 && Number(result.headers.get('retry-after')) <= 300);
    }
    expect(await request('/api/auth.php?action=login', { method: 'POST', json: { email: email.toUpperCase(), password } }), 429, 'case variation remains blocked');
    expect(await request('/api/auth.php?action=current', { actor: 'filer' }), 200, 'existing session unaffected');
  });
  await test('public nominee registration lists active offices and persists a required office', async () => {
    const offices = expect(await request('/api/auth.php?action=registration_offices'), 200, 'public registration offices');
    assert.deepEqual(offices.map(office => office.id).sort(), [id('office-one'), id('office-two')].sort());
    assert.ok(offices.every(office => Object.keys(office).sort().join(',') === 'id,name'), 'only office IDs and names are public');
    const body = { full_name: 'Registered Test Nominee', email: `signup-${run}@example.invalid`, password };
    for (const office of [{}, { office_id: '' }, { office_id: null }, { office_id: [] }, { office_id: id('missing-office') }, { office_id: id('office-inactive') }]) {
      expect(await request('/api/auth.php?action=register_nominee', { method: 'POST', json: { ...body, ...office } }), 400, 'reject missing or invalid office');
    }
    const user = expect(await request('/api/auth.php?action=register_nominee', { method: 'POST', actor: 'signup', json: { ...body, office_id: id('office-two') } }), 201, 'register nominee');
    try {
      assert.equal(user.role, 'NOMINEE');
      assert.equal(user.office_id, id('office-two'));
      assert.equal(user.office_name, 'Automated Test Office two');
      assert.deepEqual(user.office_ids, [id('office-two')]);
      const current = expect(await request('/api/auth.php?action=current', { actor: 'signup' }), 200, 'registered session');
      assert.deepEqual(current.office_ids, [id('office-two')]);
      const loggedIn = expect(await request('/api/auth.php?action=login', { method: 'POST', actor: 'signup', json: { email: body.email, password } }), 200, 'registered nominee login');
      assert.equal(loggedIn.office_id, id('office-two'));
      assert.deepEqual(loggedIn.office_names, ['Automated Test Office two']);
    } finally {
      expect(await request('/api/auth.php', { method: 'DELETE', actor: 'admin', json: { id: user.id } }), 200, 'remove registered test nominee');
    }
  });
  if (cloudStorage) await test('chunked uploads preserve large files, enforce ownership and survive a server restart', async () => {
    const app = await createNomination();
    const bytes = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(6 * 1024 * 1024, 65), Buffer.from('\n%%EOF\n')]);
    const started = expect(await request('/api/uploads.php?action=start', { actor: 'filer', method: 'POST', json: {
      target: 'documents', file_name: 'large.pdf', file_size: bytes.length,
      fields: { application_id: app.id, document_name: 'Large attachment', requirement_id: id('requirement-one') },
    } }), 201, 'start chunked upload');
    expect(await request('/api/documents.php', { actor: 'filer', method: 'POST', json: { upload_id: started.upload_id } }), 409, 'incomplete upload');
    expect(await request('/api/documents.php', { actor: 'other-filer', method: 'POST', json: { upload_id: started.upload_id } }), 404, 'other account upload');
    for (let index = started.chunk_count - 1; index >= 0; index--) {
      const part = new FormData();
      part.append('upload_id', started.upload_id); part.append('part_no', String(index));
      part.append('chunk', new Blob([bytes.subarray(index * started.chunk_size, (index + 1) * started.chunk_size)]), 'chunk');
      expect(await request('/api/uploads.php?action=part', { actor: 'other-filer', method: 'POST', form: part }), 404, 'other account chunk');
      expect(await request('/api/uploads.php?action=part', { actor: 'filer', method: 'POST', form: part }), 200, 'upload chunk');
      expect(await request('/api/uploads.php?action=part', { actor: 'filer', method: 'POST', form: part }), 200, 'retry same chunk');
    }
    const uploaded = expect(await request('/api/documents.php', { actor: 'filer', method: 'POST', json: { upload_id: started.upload_id } }), 201, 'complete staged upload');
    expect(await request('/api/documents.php', { actor: 'filer', method: 'POST', json: { upload_id: started.upload_id } }), 404, 'consumed upload');
    const stopped = new Promise(ok => server.once('exit', ok)); server.kill(); await stopped;
    server = spawn('php', ['-S', `127.0.0.1:${port}`, '-t', root], { cwd: root, env, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
    server.stderr.on('data', chunk => { serverErrors = (serverErrors + chunk.toString()).slice(-8000); });
    await ready(base);
    assert.equal(expect(await request('/api/auth.php?action=current', { actor: 'filer' }), 200, 'session after restart').id, id('filer'));
    const downloaded = await request(`/api/documents.php?action=download&id=${uploaded.id}`, { actor: 'filer' });
    assert.equal(downloaded.status, 200); assert.deepEqual(downloaded.raw, bytes);
    expect(await request(`/api/documents.php?action=download&id=${uploaded.id}`, { actor: 'other-filer' }), 404, 'private download');
    expect(await request(`/api/applications.php?id=${app.id}`, { actor: 'admin', method: 'DELETE', json: {} }), 200, 'delete large fixture');
  });
  if (cloudStorage) await test('certificate images use durable storage and restricted upload permissions', async () => {
    const payload = { target: 'certificate', file_name: 'background.png', file_size: png.length, fields: {} };
    expect(await request('/api/uploads.php?action=start', { actor: 'filer', method: 'POST', json: payload }), 403, 'nominee certificate upload');
    const upload = expect(await request('/api/uploads.php?action=start', { actor: 'secretary', method: 'POST', json: payload }), 201, 'start certificate');
    const form = new FormData();
    form.append('upload_id', upload.upload_id); form.append('part_no', '0'); form.append('chunk', new Blob([png]), 'chunk');
    expect(await request('/api/uploads.php?action=part', { actor: 'secretary', method: 'POST', form }), 200, 'certificate chunk');
    const image = expect(await request('/api/report_settings.php', { actor: 'secretary', method: 'POST', json: { upload_id: upload.upload_id } }), 201, 'store certificate');
    env.TEST_FILE_REFERENCE = image.background_image_url;
    env.TEST_FILE_SHA256 = createHash('sha256').update(png).digest('hex');
    assert.equal(php('tests/integration_db.php', 'verify-cloud-file'), 'Stored file bytes verified.');
    delete env.TEST_FILE_REFERENCE; delete env.TEST_FILE_SHA256;
  });
  await test('multiple offices persist, govern head access, and can be removed', async () => {
    let user, app;
    try {
      user = expect(await request('/api/auth.php', { method: 'POST', actor: 'admin', json: {
        full_name: 'Multi Office Head', email: `multi-office-${run}@example.invalid`, roles: ['HEAD_OF_OFFICE', 'EVALUATOR'], password,
        office_ids: [id('office-one'), id('office-two'), id('office-one')], must_change_password: false,
      } }), 201, 'create multi-office account');
      assert.deepEqual(user.office_ids, [id('office-one'), id('office-two')]);
      assert.equal(user.office_id, id('office-one'));
      assert.equal(user.office_names.length, 2);
      const loggedIn = expect(await request('/api/auth.php?action=login', { method: 'POST', actor: 'multi-head', json: { email: user.email, password } }), 200, 'multi head login');
      sessions.set('multi-head', { ...sessions.get('multi-head'), csrf: loggedIn.csrf_token });
      assert.deepEqual(loggedIn.office_ids, user.office_ids);
      app = await createNomination('filer', { office_id: id('office-two') });
      expect(await request('/api/documents.php', { method: 'POST', actor: 'filer', form: makeForm(app.id, 'multiple-offices.pdf', pdf) }), 201, 'upload');
      expect(await action(app.id, 'finalize_submission', 'filer'), 200, 'finalize secondary office');
      const counts = async () => expect(await request('/api/applications.php?action=navigation_counts', { actor: 'multi-head' }), 200, 'navigation counts');
      const headCounts = await counts();
      assert.equal(headCounts.pendingEndorsement, 1);
      for (const role of ['EVALUATOR', 'HEAD_OF_OFFICE']) {
        expect(await request('/api/auth.php?action=switch_role', { method: 'POST', actor: 'multi-head', json: { role } }), 200, 'open workspace');
        assert.deepEqual(await counts(), headCounts, 'all assigned workspace counts remain visible');
      }
      const listed = expect(await request('/api/applications.php', { actor: 'multi-head' }), 200, 'multi office listing');
      assert.ok(listed.some(record => record.id === app.id));
      const documentId = listed.find(record => record.id === app.id).documents[0].id;
      expect(await action(app.id, 'inspect_document', 'multi-head', { document_id: documentId, status: 'Head Approved' }), 200, 'inspect secondary office');
      expect(await request('/api/auth.php', { method: 'PUT', actor: 'admin', json: { id: user.id, role: 'HEAD_OF_OFFICE' } }), 200, 'unrelated update');
      assert.deepEqual(expect(await request('/api/auth.php?action=current', { actor: 'multi-head' }), 200, 'current offices').office_ids, user.office_ids);
      for (const office_ids of [null, 'invalid', ['missing-office'], [id('office-inactive')]]) {
        expect(await request('/api/auth.php', { method: 'PUT', actor: 'admin', json: { id: user.id, office_ids } }), 400, 'reject invalid offices');
      }
      expect(await request('/api/auth.php', { method: 'PUT', actor: 'multi-head', json: { id: user.id, office_ids: [] } }), 403, 'only admin assigns offices');
      expect(await request('/api/auth.php', { method: 'PUT', actor: 'admin', json: { id: user.id, office_ids: [id('office-one')] } }), 200, 'remove secondary office');
      expect(await request(`/api/applications.php?id=${app.id}`, { actor: 'multi-head' }), 403, 'removed office inaccessible');
      expect(await action(app.id, 'endorse', 'multi-head'), 403, 'removed office cannot endorse');
      const cleared = expect(await request('/api/auth.php', { method: 'PUT', actor: 'admin', json: { id: user.id, office_ids: [] } }), 200, 'clear assignments');
      assert.deepEqual(cleared.office_ids, []);
      assert.equal(cleared.office_id, null);
    } finally {
      if (app) expect(await request(`/api/applications.php?id=${app.id}`, { method: 'DELETE', actor: 'admin', json: {} }), 200, 'delete multi-office nomination');
      if (user) expect(await request(`/api/auth.php?id=${user.id}`, { method: 'DELETE', actor: 'admin', json: {} }), 200, 'delete multi-office account');
    }
  });
  await test('self-registration still submits a signed nomination under the new account', async () => {
    let registered, app;
    try {
      registered = expect(await request('/api/auth.php?action=register_nominee', { method: 'POST', actor: 'registered', json: { full_name: 'New Registered Nominator', email: `registered-${run}@example.invalid`, password, office_id: id('office-one') } }), 201, 'registration');
      sessions.set('registered', { ...sessions.get('registered'), csrf: registered.csrf_token });
      assert.equal(registered.role, 'NOMINEE');
      app = await createNomination('registered');
      assert.equal(app.nominator_id, registered.id); assert.equal(app.nominee_id, null);
      expect(await request('/api/documents.php', { method: 'POST', actor: 'registered', form: makeForm(app.id, 'registered.pdf', pdf) }), 201, 'registered upload');
      const signed = expect(await action(app.id, 'finalize_submission', 'registered'), 200, 'registered signed submission');
      assert.equal(signed.submission_account_name, 'New Registered Nominator');
    } finally {
      if (app) expect(await request(`/api/applications.php?id=${app.id}`, { method: 'DELETE', actor: 'admin', json: {} }), 200, 'delete registered nomination');
      if (registered) expect(await request(`/api/auth.php?id=${registered.id}`, { method: 'DELETE', actor: 'admin', json: {} }), 200, 'delete synthetic registered account');
    }
  });
  await test('required password change permits only self-service update and logout', async () => {
    const account = await login('password-change');
    assert.equal(Boolean(account.must_change_password), true);
    expect(await request('/api/auth.php', { actor: 'password-change' }), 403, 'dashboard blocked');
    expect(await request('/api/auth.php?action=change_password', { method: 'POST', actor: 'password-change', csrf: 'missing', json: { current_password: password, new_password: `${password}-new` } }), 403, 'CSRF required');
    expect(await request('/api/auth.php?action=change_password', { method: 'POST', actor: 'password-change', json: { current_password: 'incorrect', new_password: `${password}-new` } }), 403, 'current password required');
    const updated = expect(await request('/api/auth.php?action=change_password', { method: 'POST', actor: 'password-change', json: { current_password: password, new_password: `${password}-new` } }), 200, 'change password');
    assert.equal(Boolean(updated.must_change_password), false);
    sessions.set('password-change', { ...sessions.get('password-change'), csrf: updated.csrf_token });
    expect(await request('/api/auth.php', { actor: 'password-change' }), 200, 'dashboard access restored');
    expect(await request('/api/auth.php?action=logout', { method: 'POST', actor: 'password-change' }), 200, 'logout after change');
    expect(await request('/api/auth.php?action=login', { method: 'POST', actor: 'password-change', json: { email: `password-change-${run}@example.invalid`, password } }), 401, 'old password rejected');
    expect(await request('/api/auth.php?action=login', { method: 'POST', actor: 'password-change', json: { email: `password-change-${run}@example.invalid`, password: `${password}-new` } }), 200, 'new password accepted');
  });
  await test('a disabled existing session loses protected access', async () => {
    expect(await request('/api/auth.php', { method: 'PUT', actor: 'admin', json: { id: id('inactive'), is_active: true } }), 200, 'enable test account');
    await login('inactive');
    expect(await request('/api/auth.php', { method: 'PUT', actor: 'admin', json: { id: id('inactive'), is_active: false } }), 200, 'disable test account');
    expect(await request('/api/applications.php', { actor: 'inactive' }), 401, 'disabled session');
  });
  await test('CSRF rejects missing and incorrect tokens but accepts valid token', async () => {
    for (const csrf of ['missing', 'wrong']) expect(await request('/api/applications.php', { method: 'POST', actor: 'filer', csrf, json: {} }), 403, csrf);
    expect(await request('/api/applications.php', { method: 'POST', actor: 'filer', json: {} }), 400, 'valid CSRF reached validation');
    expect(await request('/api/auth.php?action=current', { actor: 'filer' }), 200, 'GET remains available');
  });
  await test('route configuration enforces role, count, distinct and active evaluators', async () => {
    const path = `/api/award_routes.php?award_id=${id('award-one')}`;
    const route = ids => ({ required_evaluators: 3, evaluator_ids: ids.map(id), is_active: true });
    expect(await request(path, { method: 'PUT', actor: 'secretary', json: route(['A', 'B', 'C']) }), 403, 'secretary route edit');
    for (const ids of [['A', 'A', 'B'], ['A', 'B'], ['A', 'B', 'inactive'], ['A', 'B', 'head']])
      expect(await request(path, { method: 'PUT', actor: 'admin', json: route(ids) }), 400, 'invalid route');
    expect(await request(path, { method: 'PUT', actor: 'admin', json: route(['A', 'B', 'C']) }), 200, 'save route');
    const saved = expect(await request(path, { actor: 'secretary' }), 200, 'read route');
    assert.deepEqual(saved.evaluators.map(x => x.evaluator_id), ['A', 'B', 'C'].map(id));
  });
  await test('PDF, DOCX, JPG, JPEG and PNG uploads use private storage', async () => {
    const app = await createNomination();
    for (const [name, bytes] of [['pdf', pdf], ['docx', docx], ['jpg', jpeg], ['jpeg', jpeg], ['png', png]]) {
      const uploaded = expect(await request('/api/documents.php', { method: 'POST', actor: 'filer', form: makeForm(app.id, `synthetic.${name}`, bytes, '') }), 201, `${name} upload`);
      assert.ok(uploaded.file_url?.includes('api/documents.php?action=download'));
      const retrieved = await request(`/api/documents.php?action=download&id=${uploaded.id}`, { actor: 'filer' });
      assert.equal(retrieved.status, 200); assert.deepEqual(retrieved.raw, bytes);
    }
    expect(await request(`/api/applications.php?id=${app.id}`, { actor: 'admin', method: 'DELETE', json: {} }), 200, 'delete format fixture');
  });
  let first, firstDoc, second;
  await test('draft creation, ownership and required attachment', async () => {
    expect(await request('/api/applications.php', { method: 'POST', actor: 'filer', json: {} }), 400, 'invalid nomination');
    first = await createNomination();
    assert.equal(first.status, 'Draft'); assert.equal(first.processing_stage, 'Submitted'); assert.equal(first.nominator_id, id('filer'));
    assert.equal(first.award_id, id('award-one'));
    expect(await request(`/api/applications.php?id=${first.id}`, { actor: 'other-filer' }), 403, 'other filer draft');
    const draftForm = expect(await request(`/api/applications.php?action=form&id=${first.id}`, { actor: 'filer' }), 200, 'filer draft form');
    assert.equal(draftForm.application.status, 'Draft');
    for (const actor of ['admin', 'head', 'secretary', 'A', 'other-filer']) {
      expect(await request(`/api/applications.php?action=form&id=${first.id}`, { actor }), 403, `${actor} cannot view another account draft form`);
    }
    expect(await action(first.id, 'finalize_submission', 'filer', { expected_requirement_ids: [id('requirement-one')] }), 409, 'missing attachment');
    expect(await action(first.id, 'assign_evaluators', 'secretary'), 409, 'draft routing');
  });
  await test('nominator and nominee identities, self origin and account spoofing', async () => {
    assert.equal(first.nominee_id, null);
    assert.equal(first.nomination_origin, 'Nominated by Others');
    assert.equal(first.nominator_name, 'Jack Doe');
    assert.equal(first.submission_account_name, 'Automated Test filer');
    assert.equal(first.submission_account_role, 'NOMINEE');
    assert.equal(first.nominating_office_id, id('office-two'));
    assert.equal(first.office_id, id('office-one'));
    const self = await createNomination('filer', { self_nomination: true });
    assert.equal(self.nominee_id, id('filer'));
    assert.equal(self.nomination_origin, 'Self-Nominated');
    assert.equal(self.nominee_name, 'Automated Test filer');
    const linked = await createNomination('filer', { nominee_id: id('other-filer') });
    assert.equal(linked.nominee_id, id('other-filer'));
    assert.equal(linked.nomination_origin, 'Nominated by Others');
    const valid = { award_id: id('award-one'), office_id: id('office-one'), nominee_name: 'Test', nominator_name: 'Jack', nominating_office_id: id('office-two') };
    expect(await request('/api/applications.php', { method: 'POST', actor: 'filer', json: { ...valid, nominator_id: id('other-filer') } }), 400, 'spoof account');
    expect(await request('/api/applications.php', { method: 'POST', actor: 'filer', json: { ...valid, nominating_office_id: 'missing-office' } }), 400, 'invalid nominator office');
    expect(await request('/api/applications.php', { method: 'POST', actor: 'filer', json: { ...valid, nominating_office_id: id('office-inactive') } }), 400, 'inactive nominator office');
    expect(await request('/api/applications.php', { method: 'POST', actor: 'filer', json: { ...valid, office_id: id('office-inactive') } }), 400, 'inactive nominee office');
  });
  await test('upload validation rejects unsafe or unrelated documents', async () => {
    const variants = [
      ['bad.txt', pdf, 400], ['wrong.pdf', png, 400], ['fake.pdf', Buffer.from('%PDF-'), 400],
      ['invalid.docx', Buffer.from('not a docx'), 400], ['invalid.png', Buffer.from('not an image'), 400],
    ];
    for (const [name, bytes, status] of variants) expect(await request('/api/documents.php', { method: 'POST', actor: 'filer', form: makeForm(first.id, name, bytes) }), status, name);
    expect(await request('/api/documents.php', { method: 'POST', actor: 'filer', form: makeForm(first.id, 'test.pdf', pdf, 'bad-id') }), 400, 'invalid requirement');
    expect(await request('/api/documents.php', { method: 'POST', actor: 'filer', form: makeForm(first.id, 'test.pdf', pdf, id('requirement-two')) }), 400, 'other award requirement');
    expect(await request('/api/documents.php', { method: 'POST', actor: 'other-filer', form: makeForm(first.id, 'test.pdf', pdf) }), 403, 'other filer upload');
    expect(await request('/api/documents.php', { method: 'POST', actor: 'filer', form: makeForm(first.id, 'oversized.pdf', Buffer.alloc(10 * 1024 * 1024 + 1, 65)) }), 413, 'oversized upload');
  });
  await test('PDF upload, authorized download and replacement', async () => {
    firstDoc = expect(await request('/api/documents.php', { method: 'POST', actor: 'filer', form: makeForm(first.id, 'synthetic.pdf', pdf) }), 201, 'PDF upload');
    const docId = firstDoc.id;
    const download = await request(`/api/documents.php?action=download&id=${docId}`, { actor: 'filer' });
    assert.equal(download.status, 200); assert.deepEqual(download.raw, pdf);
    expect(await request(`/api/documents.php?action=download&id=${docId}`, { actor: 'other-filer' }), 404, 'unrelated download');
    expect(await request(`/api/documents.php?action=download&id=${docId}`), 401, 'anonymous download');
    const fileCount = readdirSync(storage).length;
    const replaced = expect(await request('/api/documents.php', { method: 'POST', actor: 'filer', form: makeForm(first.id, 'replacement.pdf', pdf, id('requirement-one'), docId) }), 201, 'replace document');
    assert.equal(replaced.id, docId);
    assert.equal(readdirSync(storage).length, fileCount, 'replacement should remove the old file');
    assert.equal((await request(`/api/documents.php?action=download&id=${docId}&preview=1`, { actor: 'filer' })).headers.get('content-disposition')?.startsWith('inline'), true);
    assert.match(readFileSync(join(root, 'uploads', '.htaccess'), 'utf8'), /Require all denied/);
  });
  await test('signing rejects missing, blank and unauthorized signatures', async () => {
    expect(await action(first.id, 'finalize_submission', 'other-filer'), 403, 'unauthorized signing');
    expect(await action(first.id, 'finalize_submission', 'filer', { signature_strokes: [] }), 400, 'empty signature');
    expect(await action(first.id, 'finalize_submission', 'filer', { signature_strokes: [[[0.2, 0.2], [0.2, 0.2]]] }), 400, 'no actual stroke');
    expect(await action(first.id, 'finalize_submission', 'filer', { signature_confirmed: false }), 400, 'confirmation required');
    expect(await request(`/api/applications.php?action=signature&id=${first.id}`), 401, 'anonymous signature');
  });
  await test('submission and office endorsement enforce stage and role', async () => {
    const submitted = expect(await action(first.id, 'finalize_submission', 'filer', { expected_requirement_ids: [id('requirement-one')] }), 200, 'submit');
    assert.equal(submitted.status, 'For Endorsement'); assert.equal(submitted.processing_stage, 'Endorsement');
    const signature = expect(await request(`/api/applications.php?action=signature&id=${first.id}`, { actor: 'filer' }), 200, 'signature read');
    assert.equal(signature.account_id, id('filer')); assert.ok(signature.signed_at); assert.match(signature.sha256, /^[a-f0-9]{64}$/);
    assert.equal(signature.signed_snapshot.nominator_name, 'Jack Doe');
    assert.ok(signature.signed_snapshot.documents[0].sha256);
    expect(await action(first.id, 'finalize_submission', 'filer', { signature_strokes: [[[0,0],[1,1]]] }), 200, 'idempotent submit');
    const retained = expect(await request(`/api/applications.php?action=signature&id=${first.id}`, { actor: 'filer' }), 200, 'retained signature');
    assert.equal(retained.sha256, signature.sha256);
    expect(await request('/api/documents.php', { method: 'POST', actor: 'filer', form: makeForm(first.id, 'after-signing.pdf', pdf, id('requirement-one'), firstDoc.id) }), 409, 'signed attachment replacement blocked');
    expect(await request(`/api/applications.php?action=signature&id=${first.id}`, { actor: 'other-filer' }), 403, 'unrelated signature read');

    expect(await action(first.id, 'assign_evaluators', 'secretary'), 409, 'unendorsed route');
    expect(await action(first.id, 'endorse', 'other-head', { decision: 'Endorsed' }), 403, 'other office');
    expect(await action(first.id, 'endorse', 'filer', { decision: 'Endorsed' }), 403, 'filer endorse');
    expect(await action(first.id, 'endorse', 'head', { decision: 'Endorsed' }), 409, 'must inspect document');
    expect(await action(first.id, 'inspect_document', 'head', { document_id: firstDoc.id, status: 'Head Approved' }), 200, 'inspect');
    const endorsed = expect(await action(first.id, 'endorse', 'head', { decision: 'Endorsed' }), 200, 'endorse');
    assert.equal(endorsed.processing_stage, 'Document Verification');
    expect(await action(first.id, 'endorse', 'head', { decision: 'Endorsed' }), 409, 'duplicate endorsement');
  });
  await test('rejected document requires revision and preserves the reason', async () => {
    const app = await createNomination();
    const doc = expect(await request('/api/documents.php', { method: 'POST', actor: 'filer', form: makeForm(app.id, 'revision.pdf', pdf) }), 201, 'revision fixture document');
    expect(await action(app.id, 'finalize_submission', 'filer', { expected_requirement_ids: [id('requirement-one')] }), 200, 'submit revision fixture');
    expect(await action(app.id, 'inspect_document', 'head', { document_id: doc.id, status: 'Head Approved' }), 200, 'head inspect');
    expect(await action(app.id, 'endorse', 'head', { decision: 'Endorsed' }), 200, 'endorse revision fixture');
    const incomplete = expect(await action(app.id, 'verify_document', 'secretary', { document_id: doc.id, status: 'Rejected', remarks: 'Synthetic correction required' }), 200, 'reject document');
    assert.equal(incomplete.status, 'Incomplete');
    expect(await action(app.id, 'assign_evaluators', 'secretary'), 409, 'incomplete routing');
    const originalSignature = expect(await request(`/api/applications.php?action=signature&id=${app.id}`, { actor: 'filer' }), 200, 'signature before revision');
    expect(await action(app.id, 'resubmit', 'filer'), 409, 'unreplaced document');
    expect(await request('/api/documents.php', { method: 'POST', actor: 'filer', form: makeForm(app.id, 'corrected.pdf', pdf, id('requirement-one'), doc.id) }), 201, 'replace rejected document');
    const resubmitted = expect(await action(app.id, 'resubmit', 'filer', { remarks: 'Synthetic correction completed' }), 200, 'resubmit');
    assert.equal(resubmitted.status, 'For Verification');
    const revisedSignature = expect(await request(`/api/applications.php?action=signature&id=${app.id}`, { actor: 'filer' }), 200, 'signature after revision');
    assert.equal(revisedSignature.sha256, originalSignature.sha256);
    assert.equal(revisedSignature.signed_at, originalSignature.signed_at);
    const returned = expect(await action(app.id, 'return_for_revision', 'secretary', { remarks: 'Second synthetic revision' }), 200, 'return');
    assert.equal(returned.status, 'Returned for Revision'); assert.equal(returned.remarks, 'Second synthetic revision');
    expect(await action(app.id, 'return_for_revision', 'filer', { remarks: 'Unauthorized' }), 403, 'filer return');
    expect(await request(`/api/applications.php?id=${app.id}`, { actor: 'admin', method: 'DELETE', json: {} }), 200, 'delete revision fixture');
  });

  await test('ordinary correction permits flagged endorsement rejections and retains signed file bytes', async () => {
    const app = await createNomination();
    const upload = (filename, bytes, documentId = '') => request('/api/documents.php', {
      method: 'POST', actor: 'filer', form: makeForm(app.id, filename, bytes, id('requirement-one'), documentId),
    });
    const document = expect(await upload('original.pdf', pdf), 201, 'original attachment');
    expect(await action(app.id, 'finalize_submission', 'filer'), 200, 'official submission');
    const original = expect(await request(`/api/applications.php?action=signature&id=${app.id}`, { actor: 'filer' }), 200, 'original signature');
    expect(await action(app.id, 'inspect_document', 'head', { document_id: document.id, status: 'Head Rejected', remarks: 'Please replace the attachment.' }), 200, 'flag for correction');
    const rejected = expect(await action(app.id, 'endorse', 'head', { decision: 'Rejected', remarks: 'The attachment needs correction.' }), 200, 'endorsement rejected');
    assert.equal(rejected.can_correct, undefined);
    const filerView = expect(await request(`/api/applications.php?id=${app.id}`, { actor: 'filer' }), 200, 'filer correction eligibility');
    assert.equal(filerView.can_correct, true);
    expect(await upload('new.pdf', pdf), 409, 'ordinary correction cannot add documents');
    expect(await upload('replacement.png', png, document.id), 201, 'replace flagged attachment');
    expect(await upload('another.png', png, document.id), 409, 'ordinary correction cannot replace unflagged attachments');
    const resubmitted = expect(await action(app.id, 'resubmit', 'filer', { remarks: 'Attachment replaced.' }), 200, 'ordinary resubmission');
    assert.equal(resubmitted.status, 'For Endorsement');
    assert.equal(resubmitted.documents[0].status, 'Submitted');
    const signature = expect(await request(`/api/applications.php?action=signature&id=${app.id}`, { actor: 'filer' }), 200, 'signed attachment archive');
    assert.equal(signature.sha256, original.sha256);
    assert.equal(signature.documents[0].matches_official, false);
    assert.equal(signature.documents[0].sha256, createHash('sha256').update(pdf).digest('hex'));
    const download = await request('/' + signature.documents[0].file_url, { actor: 'filer' });
    assert.equal(download.status, 200);
    assert.deepEqual(download.raw, pdf);
    expect(await request('/' + signature.documents[0].file_url, { actor: 'other-filer' }), 404, 'signed attachment authorization');
  });

  await test('administrator revision authorization, suspension, cancellation, and draft generation', async () => {
    const app = await createNomination('filer', { nominee_id: id('other-filer') });
    const payload = { scope: 'attachments', instructions: 'Replace the original supporting attachment.' };
    expect(await action(app.id, 'require_nomination_revision', 'admin', payload), 409, 'draft revision blocked');
    const document = expect(await request('/api/documents.php', { method: 'POST', actor: 'filer', form: makeForm(app.id, 'original.pdf', pdf) }), 201, 'initial attachment');
    expect(await action(app.id, 'finalize_submission', 'filer'), 200, 'initial submission');
    expect(await action(app.id, 'require_nomination_revision', 'head', payload), 403, 'non-admin request');
    expect(await action(app.id, 'require_nomination_revision', 'admin', { ...payload, instructions: ' ' }), 400, 'request instructions required');
    expect(await action(app.id, 'require_nomination_revision', 'admin', { ...payload, scope: 'anything' }), 400, 'unknown scope');
    const results = await Promise.all([action(app.id, 'require_nomination_revision', 'admin', payload), action(app.id, 'require_nomination_revision', 'admin', payload)]);
    assert.deepEqual(results.map(result => result.status).sort(), [200, 409]);
    const issued = results.find(result => result.status === 200).data.data.application;
    assert.equal(issued.status, 'Returned for Revision');
    const revision_id = issued.revision_request.id;
    const inbox = expect(await request('/api/notifications.php', { actor: 'filer' }), 200, 'filer notifications');
    assert.equal(inbox.filter(notification => notification.application_id === app.id && notification.title === 'Nomination Revision Required').length, 1);
    expect(await action(app.id, 'start_nomination_revision', 'other-filer', { revision_id }), 403, 'linked nominee cannot edit');
    expect(await action(app.id, 'cancel_nomination_revision', 'head', { revision_id, reason: 'No longer needed.' }), 403, 'non-admin cancellation');
    expect(await action(app.id, 'inspect_document', 'head', { document_id: document.id, status: 'Head Approved' }), 409, 'suspended head action');
    expect(await action(app.id, 'resubmit', 'filer'), 409, 'ordinary resubmission suspended');
    const started = expect(await action(app.id, 'start_nomination_revision', 'filer', { revision_id }), 200, 'start revision');
    assert.equal(started.draft.request.status, 'In Progress');
    expect(await action(app.id, 'save_nomination_revision', 'filer', { revision_id, generation: started.draft.generation, details: { justification: 'Unauthorized edit' } }), 403, 'attachments-only details restriction');
    const saved = expect(await action(app.id, 'save_nomination_revision', 'filer', {
      revision_id, generation: started.draft.generation, remarks: 'These are staged resubmission remarks.',
    }), 200, 'save remarks in an attachment-only draft').draft;
    assert.equal(saved.remarks, 'These are staged resubmission remarks.');
    const replacement = makeForm(app.id, 'cancelled.png', png);
    replacement.set('revision_id', revision_id);
    replacement.set('generation', String(saved.generation));
    const staged = expect(await request('/api/documents.php', { method: 'POST', actor: 'filer', form: replacement }), 201, 'stage attachment before cancellation');
    const stagedUrl = '/' + staged.attachments[id('requirement-one')].file_url;
    assert.deepEqual((await request(stagedUrl, { actor: 'filer' })).raw, png);
    const cancelled = expect(await action(app.id, 'cancel_nomination_revision', 'admin', { revision_id, reason: 'Attachment approved for continued processing.' }), 200, 'cancel active revision').application;
    assert.equal(cancelled.status, 'For Endorsement');
    assert.equal(cancelled.revision_active, false);
    assert.equal(cancelled.revision_request.status, 'Cancelled');
    expect(await request(stagedUrl, { actor: 'filer' }), 404, 'cancelled draft file inaccessible');
    expect(await action(app.id, 'start_nomination_revision', 'filer', { revision_id }), 409, 'cannot edit cancelled revision');
    expect(await action(app.id, 'inspect_document', 'head', { document_id: document.id, status: 'Head Approved' }), 200, 'head access restored');
  });

  await test('scoped revision stages changes, re-signs the same nomination, and preserves official history', async () => {
    const app = await createNomination();
    const document = expect(await request('/api/documents.php', { method: 'POST', actor: 'filer', form: makeForm(app.id, 'original.pdf', pdf) }), 201, 'original attachment');
    expect(await action(app.id, 'finalize_submission', 'filer'), 200, 'original submission');
    const original = expect(await request(`/api/applications.php?action=signature&id=${app.id}`, { actor: 'filer' }), 200, 'original signature');
    const requireRevision = async scope => expect(await action(app.id, 'require_nomination_revision', 'admin', { scope, instructions: 'Correct the award category and supporting evidence.' }), 200, 'require revision').application.revision_request.id;
    const upload = (revisionId, generation, requirement, file = 'revised.png', bytes = png, documentId = '') => {
      const form = makeForm(app.id, file, bytes, requirement, documentId);
      form.set('revision_id', revisionId);
      form.set('generation', String(generation));
      return request('/api/documents.php', { method: 'POST', actor: 'filer', form });
    };
    const save = (revision_id, generation, details) => action(app.id, 'save_nomination_revision', 'filer', { revision_id, generation, details });
    const finalize = (revision_id, generation, sign = true) => action(app.id, 'finalize_nomination_revision', 'filer', {
      revision_id, generation, signature_confirmed: sign, signature_strokes: [[[0.2, 0.3], [0.4, 0.5], [0.8, 0.2]]], remarks: 'Corrected award and evidence.',
    });
    const details = { award_id: id('award-two'), office_id: id('office-two'), position_title: 'Revised Position' };
    let revisionId = await requireRevision('details');
    expect(await upload(revisionId, 0, id('requirement-one')), 403, 'details-only attachment restriction');
    expect(await save(revisionId, 0, { ...details, nominator_id: id('other-filer') }), 400, 'ownership field rejected');
    const detailDraft = expect(await save(revisionId, 0, details), 200, 'save details-only award edit').draft;
    expect(await finalize(revisionId, detailDraft.generation), 409, 'incompatible award requires attachment authorization');
    expect(await action(app.id, 'cancel_nomination_revision', 'admin', { revision_id: revisionId, reason: 'Expanded to include attachments.' }), 200, 'cancel old scope');

    revisionId = await requireRevision('both');
    expect(await action(app.id, 'start_nomination_revision', 'filer', { revision_id: revisionId }), 200, 'start combined revision');
    const saved = expect(await save(revisionId, 0, details), 200, 'stage revised details').draft;
    expect(await save(revisionId, 0, { position_title: 'Overwritten' }), 409, 'stale draft rejected');
    expect(await upload(revisionId, saved.generation, id('requirement-one')), 400, 'previous award requirement disallowed');
    expect(await upload(revisionId, saved.generation, id('requirement-two'), 'unsafe.png', pdf), 400, 'MIME mismatch rejected');
    expect(await upload(revisionId, saved.generation, id('requirement-two'), 'wrong.png', png, document.id), 400, 'cannot pass an official document ID into staging');
    expect(await finalize(revisionId, saved.generation), 409, 'required new attachment cannot be omitted');
    const staged = expect(await upload(revisionId, saved.generation, id('requirement-two')), 201, 'stage required attachment');
    const stagedFile = staged.attachments[id('requirement-two')];
    assert.equal(stagedFile.file_name, 'revised.png');
    expect(await request('/' + stagedFile.file_url, { actor: 'admin' }), 404, 'administrator cannot download staged file');
    assert.deepEqual((await request('/' + stagedFile.file_url, { actor: 'filer' })).raw, png);
    const withOptional = expect(await upload(revisionId, staged.generation, id('requirement-optional')), 201, 'stage optional attachment');
    expect(await action(app.id, 'remove_revision_attachment', 'filer', { revision_id: revisionId, generation: withOptional.generation, requirement_id: id('requirement-two') }), 409, 'required attachment cannot be removed');
    const removal = expect(await action(app.id, 'remove_revision_attachment', 'filer', { revision_id: revisionId, generation: withOptional.generation, requirement_id: id('requirement-optional') }), 200, 'stage optional removal').draft;
    const resumed = expect(await action(app.id, 'start_nomination_revision', 'filer', { revision_id: revisionId }), 200, 'resume draft').draft;
    assert.equal(resumed.details.position_title, 'Revised Position');
    assert.equal(resumed.attachments[id('requirement-optional')], null);
    assert.equal(resumed.generation, removal.generation);
    const stillOfficial = expect(await request(`/api/applications.php?action=form&id=${app.id}`, { actor: 'filer' }), 200, 'official information untouched').application;
    assert.equal(stillOfficial.award_id, id('award-one'));
    assert.equal(stillOfficial.documents[0].id, document.id);
    expect(await finalize(revisionId, resumed.generation, false), 400, 'fresh signature confirmation required');
    php('tests/integration_db.php', 'block-revision-finalization', app.id);
    try {
      expect(await finalize(revisionId, resumed.generation), 500, 'simulated database failure after official writes');
      const afterFailure = expect(await request(`/api/applications.php?id=${app.id}`, { actor: 'admin' }), 200, 'official record after rollback');
      assert.equal(afterFailure.award_id, id('award-one'));
      assert.equal(afterFailure.nomination_version, 1);
      assert.equal(afterFailure.revision_active, true);
      assert.equal(afterFailure.documents[0].id, document.id);
      assert.deepEqual((await request('/' + stagedFile.file_url, { actor: 'filer' })).raw, png);
    } finally {
      php('tests/integration_db.php', 'unblock-revision-finalization');
    }
    const submitted = await Promise.all([finalize(revisionId, resumed.generation), finalize(revisionId, resumed.generation)]);
    assert.deepEqual(submitted.map(result => result.status).sort(), [200, 409]);
    const official = submitted.find(result => result.status === 200).data.data.application;
    assert.equal(official.id, app.id);
    assert.equal(official.application_number, app.application_number);
    assert.equal(official.nomination_version, 2);
    assert.equal(official.status, 'For Endorsement');
    assert.equal(official.award_id, id('award-two'));
    assert.equal(official.office_id, id('office-two'));
    assert.equal(official.documents[0].file_name, 'revised.png');
    assert.equal(official.documents.length, 1);
    expect(await action(app.id, 'cancel_nomination_revision', 'admin', { revision_id: revisionId, reason: 'Too late.' }), 409, 'completed revision cannot be cancelled');
    const latest = expect(await request(`/api/applications.php?action=signature&id=${app.id}`, { actor: 'filer' }), 200, 'new signature');
    assert.notEqual(latest.sha256, original.sha256);
    assert.equal(latest.signed_snapshot.version_number, 2);
    assert.equal(latest.signed_snapshot.signed_at, latest.signed_at);
    assert.equal(latest.documents[0].sha256, createHash('sha256').update(png).digest('hex'));
    const history = expect(await request(`/api/applications.php?action=revision_history&id=${app.id}`, { actor: 'admin' }), 200, 'admin history');
    assert.deepEqual(history.versions.map(Number), [1]);
    assert.deepEqual(history.requests.map(item => item.status), ['Completed', 'Cancelled']);
    const historical = expect(await request(`/api/applications.php?action=signature&version=1&id=${app.id}`, { actor: 'admin' }), 200, 'historical signature');
    assert.equal(historical.sha256, original.sha256);
    assert.deepEqual(historical.signed_snapshot, original.signed_snapshot);
    assert.deepEqual((await request('/' + historical.documents[0].file_url, { actor: 'admin' })).raw, pdf);
    expect(await request(`/api/applications.php?action=form&version=1&id=${app.id}`, { actor: 'filer' }), 403, 'version history is administrator only');
    expect(await action(app.id, 'archive_nomination', 'filer'), 403, 'only administrators archive');
    expect(await action(app.id, 'archive_nomination', 'admin'), 200, 'archive a revised nomination');
    expect(await action(app.id, 'archive_nomination', 'admin'), 200, 'archive retry is idempotent');
    const archived = expect(await request('/api/applications.php', { actor: 'admin' }), 200, 'list with admin archive metadata').find(item => item.id === app.id);
    assert.ok(archived.archived_at);
    assert.equal(archived.updated_at, official.updated_at);
    assert.equal(archived.status, official.status);
    assert.equal(archived.application_number, official.application_number);
    assert.equal(archived.can_require_revision, false);
    expect(await action(app.id, 'require_nomination_revision', 'admin', { scope: 'details', instructions: 'Update details.' }), 409, 'restore before requesting a revision');
    assert.equal((await createNomination()).application_number === official.application_number, false, 'new nomination gets a distinct reference');
    const archivedSignature = expect(await request(`/api/applications.php?action=signature&version=1&id=${app.id}`, { actor: 'admin' }), 200, 'archived historical signature');
    assert.equal(archivedSignature.sha256, original.sha256);
    assert.deepEqual((await request('/' + archivedSignature.documents[0].file_url, { actor: 'admin' })).raw, pdf);
    const filerRecord = expect(await request(`/api/applications.php?id=${app.id}`, { actor: 'filer' }), 200, 'original filer can still view nomination');
    assert.ok(!('archived_at' in filerRecord));
    expect(await action(app.id, 'restore_nomination', 'secretary'), 403, 'only administrators restore');
    expect(await action(app.id, 'restore_nomination', 'admin'), 200, 'restore nomination');
    expect(await action(app.id, 'restore_nomination', 'admin'), 200, 'restore retry is idempotent');
    const restored = expect(await request(`/api/applications.php?action=form&id=${app.id}`, { actor: 'admin' }), 200, 'restored nomination');
    assert.equal(restored.application.archived_at, null);
    assert.equal(restored.application.nomination_version, 2);
    assert.equal(restored.history.filter(entry => entry.action === 'Nomination Archived').length, 1);
    assert.equal(restored.history.filter(entry => entry.action === 'Nomination Restored').length, 1);
    expect(await action(app.id, 'inspect_document', 'head', { document_id: official.documents[0].id, status: 'Head Approved' }), 403, 'old office cannot review');
    expect(await action(app.id, 'inspect_document', 'other-head', { document_id: official.documents[0].id, status: 'Head Approved' }), 200, 'new office reviews revised nomination');
  });
  await test('verification and initial assignment create a three-person snapshot', async () => {
    expect(await action(first.id, 'assign_evaluators', 'secretary'), 409, 'unverified route');
    expect(await action(first.id, 'verify_document', 'filer', { document_id: firstDoc.id, status: 'Verified' }), 403, 'filer verification');
    const verified = expect(await action(first.id, 'verify_document', 'secretary', { document_id: firstDoc.id, status: 'Verified' }), 200, 'verify');
    assert.equal(verified.status, 'Verified');
    const assigned = expect(await action(first.id, 'assign_evaluators', 'secretary'), 200, 'assign');
    assert.equal(assigned.status, 'For Evaluation');
    assert.deepEqual(assigned.evaluator_assignments.map(x => [x.evaluator_id, x.status]), ['A', 'B', 'C'].map(x => [id(x), 'Pending']));
    expect(await request(`/api/applications.php?id=${first.id}`, { actor: 'D' }), 403, 'unassigned evaluator view');
    expect(await request(`/api/applications.php?id=${first.id}`, { actor: 'A' }), 200, 'assigned evaluator view');
    assert.equal((await request(`/api/documents.php?action=download&id=${firstDoc.id}`, { actor: 'A' })).status, 200);
    expect(await request(`/api/documents.php?action=download&id=${firstDoc.id}`, { actor: 'D' }), 404, 'unassigned evaluator document');
  });
  await test('global form fetch preserves role access, fresh data, documents and history redaction', async () => {
    const path = `/api/applications.php?action=form&id=${first.id}`;
    expect(await request(path), 401, 'anonymous form denied');
    for (const actor of ['admin', 'secretary', 'head', 'filer', 'A']) {
      const response = await request(path, { actor });
      const form = expect(response, 200, `${actor} form`);
      assert.equal(form.application.id, first.id);
      assert.equal(form.application.status, 'For Evaluation');
      assert.equal(form.application.documents[0].id, firstDoc.id);
      assert.ok(form.history.some(log => log.action === 'Nomination Submitted'));
      assert.match(response.headers.get('cache-control'), /no-store/);
      if (actor === 'A') {
        assert.ok(!('nominator_name' in form.application));
        assert.ok(!('signature_signed_at' in form.application));
        assert.ok(!form.history.some(log => log.user_id === id('filer')));
      } else assert.equal(form.application.nominator_name, 'Jack Doe');
    }
    for (const actor of ['D', 'other-filer', 'other-head']) {
      expect(await request(path, { actor }), 403, `${actor} form denied`);
    }
  });
  await test('route edits affect future nominations only', async () => {
    const path = `/api/award_routes.php?award_id=${id('award-one')}`;
    expect(await request(path, { method: 'PUT', actor: 'admin', json: { required_evaluators: 3, evaluator_ids: ['D', 'E', 'F'].map(id), is_active: true } }), 200, 'edit route');
    const old = expect(await request(`/api/applications.php?id=${first.id}`, { actor: 'admin' }), 200, 'old nomination');
    assert.deepEqual(old.evaluator_assignments.map(x => x.evaluator_id), ['A', 'B', 'C'].map(id));
    second = await createNomination();
    const document = expect(await request('/api/documents.php', { method: 'POST', actor: 'filer', form: makeForm(second.id, 'second.pdf', pdf) }), 201, 'second document');
    expect(await action(second.id, 'finalize_submission', 'filer', { expected_requirement_ids: [id('requirement-one')] }), 200, 'second submit');
    expect(await action(second.id, 'inspect_document', 'head', { document_id: document.id, status: 'Head Approved' }), 200, 'second inspect');
    expect(await action(second.id, 'endorse', 'head', { decision: 'Endorsed' }), 200, 'second endorse');
    expect(await action(second.id, 'verify_document', 'secretary', { document_id: document.id, status: 'Verified' }), 200, 'second verify');
    const assigned = expect(await action(second.id, 'assign_evaluators', 'secretary'), 200, 'second assign');
    assert.deepEqual(assigned.evaluator_assignments.map(x => x.evaluator_id), ['D', 'E', 'F'].map(id));
  });
  await test('reassignment preserves history, active count and access', async () => {
    expect(await request('/api/evaluations.php?action=start', { actor: 'B', method: 'POST', json: { application_id: first.id } }), 200, 'start B');
    expect(await action(first.id, 'reassign_evaluator', 'secretary', { old_evaluator_id: id('C'), new_evaluator_id: id('D') }), 403, 'non-admin reassignment');
    const changed = expect(await action(first.id, 'reassign_evaluator', 'admin', { old_evaluator_id: id('C'), new_evaluator_id: id('D') }), 200, 'reassign C');
    assert.deepEqual(Object.fromEntries(changed.evaluator_assignments.map(x => [x.evaluator_id, x.status])),
      Object.fromEntries([['A', 'Pending'], ['B', 'In Progress'], ['C', 'Reassigned'], ['D', 'Pending']].map(([name, status]) => [id(name), status])));
    assert.equal(changed.evaluator_assignments.filter(x => x.status !== 'Reassigned').length, 3);
    expect(await request(`/api/applications.php?id=${first.id}`, { actor: 'C' }), 403, 'old evaluator view');
    expect(await request(`/api/applications.php?action=form&id=${first.id}`, { actor: 'C' }), 403, 'reassigned evaluator form denied');
    expect(await request(`/api/applications.php?id=${first.id}`, { actor: 'D' }), 200, 'new evaluator view');
    assert.equal((await request(`/api/documents.php?action=download&id=${firstDoc.id}`, { actor: 'D' })).status, 200);
    expect(await request(`/api/documents.php?action=download&id=${firstDoc.id}`, { actor: 'C' }), 404, 'old evaluator document');
    assert.equal((await request('/api/applications.php', { actor: 'C' })).data.data.some(x => x.id === first.id), false);
    assert.equal((await request('/api/applications.php', { actor: 'D' })).data.data.some(x => x.id === first.id), true);
    expect(await request('/api/evaluations.php?action=start', { actor: 'C', method: 'POST', json: { application_id: first.id } }), 403, 'old evaluator start');
    expect(await action(first.id, 'return_for_revision', 'C', { remarks: 'test' }), 403, 'old evaluator return');
    const route = expect(await request(`/api/award_routes.php?award_id=${id('award-one')}`, { actor: 'admin' }), 200, 'route unchanged');
    assert.deepEqual(route.evaluators.map(x => x.evaluator_id), ['D', 'E', 'F'].map(id));
  });
  await test('only an active assigned evaluator may return an evaluation nomination', async () => {
    expect(await action(second.id, 'return_for_revision', 'A', { remarks: 'Not assigned' }), 403, 'unassigned evaluator return');
    const returned = expect(await action(second.id, 'return_for_revision', 'D', { remarks: 'Synthetic evaluator revision' }), 200, 'active evaluator return');
    assert.equal(returned.status, 'Returned for Revision');
    assert.equal(returned.remarks, 'Synthetic evaluator revision');
    const resumed = expect(await action(second.id, 'resubmit', 'filer', { remarks: 'Clarification for the assigned evaluators.' }), 200, 'ordinary evaluator correction');
    assert.equal(resumed.status, 'For Evaluation');
    assert.equal(resumed.processing_stage, 'Evaluation');
    expect(await request(`/api/applications.php?id=${second.id}`, { actor: 'admin', method: 'DELETE', json: {} }), 200, 'delete returned nomination');
  });
  await test('scoring completes only after every active evaluator submits', async () => {
    const submit = async (actor, score) => request('/api/evaluations.php', { actor, method: 'POST', json: { application_id: first.id, scores: [{ criterion_id: id('criterion-one'), score }], general_remarks: 'Synthetic test evaluation' } });
    expect(await action(first.id, 'deliberation', 'secretary', { decision: 'Approved' }), 409, 'early decision');
    for (const [name, score] of [['A', 90], ['B', 80]]) {
      expect(await submit(name, score), 201, `submit ${name}`);
      const app = expect(await request(`/api/applications.php?id=${first.id}`, { actor: 'admin' }), 200, 'progress');
      assert.equal(app.status, 'Under Evaluation'); assert.equal(app.final_weighted_score, null);
    }
    expect(await submit('A', 90), 409, 'duplicate completed submission');
    expect(await action(first.id, 'reassign_evaluator', 'admin', { old_evaluator_id: id('A'), new_evaluator_id: id('E') }), 409, 'completed reassignment');
    expect(await submit('D', 85), 201, 'replacement evaluation');
    const app = expect(await request(`/api/applications.php?id=${first.id}`, { actor: 'admin' }), 200, 'completion');
    assert.equal(app.status, 'Evaluation Completed'); assert.equal(app.processing_stage, 'Evaluation');
    assert.equal(app.final_weighted_score, 85);
    assert.equal(app.evaluations.length, 3);
  });
  await test('nominees cannot retrieve scores through records, lists, forms, history or submission retries', async () => {
    const paths = ['/api/applications.php', `/api/applications.php?id=${first.id}`, `/api/applications.php?action=form&id=${first.id}`];
    for (const path of paths) {
      const response = await request(path, { actor: 'filer' });
      const data = expect(response, 200, 'private nominee view');
      const app = Array.isArray(data) ? data.find(row => row.id === first.id) : data.application ?? data;
      assert.equal(app.status, 'Evaluation Completed');
      assert.equal(app.documents[0].id, firstDoc.id);
      for (const field of ['evaluations', 'evaluator_assignments', 'final_weighted_score', 'deliberation_remarks', 'deliberation_decision', 'deliberation_date']) assert.ok(!(field in app), `${path} exposes ${field}`);
      assert.ok(!response.raw.includes(Buffer.from('Synthetic test evaluation')));
      assert.ok(!response.raw.includes(Buffer.from('Weighted score:')));
      assert.ok(!response.raw.includes(Buffer.from('Final consolidated evaluator score:')));
    }
    const historyResponse = await request(`/api/audit_logs.php?application_id=${first.id}`, { actor: 'filer' });
    const history = expect(historyResponse, 200, 'private nominee history');
    assert.ok(history.some(log => log.action === 'Nomination Submitted'));
    assert.ok(!historyResponse.raw.includes(Buffer.from('Weighted score:')));
    assert.ok(!historyResponse.raw.includes(Buffer.from('Final consolidated evaluator score:')));
    const retry = expect(await action(first.id, 'finalize_submission', 'filer'), 200, 'already submitted retry');
    assert.ok(!('evaluations' in retry) && !('final_weighted_score' in retry));
    const staff = expect(await request(`/api/applications.php?id=${first.id}`, { actor: 'secretary' }), 200, 'staff view remains complete');
    assert.equal(staff.final_weighted_score, 85);
    assert.equal(staff.evaluations.length, 3);
  });
  await test('controlled revision preserves versions, completion, aggregate and deliberation lock', async () => {
    const view = async () => expect(await request(`/api/applications.php?id=${first.id}`, { actor: 'B' }), 200, 'B evaluation');
    const original = await view();
    assert.ok(!('nominator_name' in original));
    assert.ok(!('submission_account_name' in original));
    assert.ok(!('signature_signed_at' in original));
    expect(await request(`/api/applications.php?action=signature&id=${first.id}`, { actor: 'B' }), 403, 'evaluator signature denied');
    const nominationHistory = expect(await request(`/api/audit_logs.php?application_id=${first.id}`, { actor: 'B' }), 200, 'evaluator history');
    assert.ok(!nominationHistory.some(log => log.user_name === 'Automated Test filer' || log.user_id === id('filer')));
    const own = original.evaluations.find(x => x.evaluator_id === id('B'));
    const revise = (actor, score, reason, version = 1, evaluationId = own.id) => request('/api/evaluations.php?action=revise', {
      actor, method: 'POST', json: { application_id: first.id, evaluation_id: evaluationId, expected_version: version, revision_reason: reason,
        scores: [{ criterion_id: id('criterion-one'), score, remarks: 'Corrected evidence' }], general_remarks: 'Corrected assessment' },
    });
    for (const reason of [undefined, '', '   ']) expect(await revise('B', 92, reason), 400, 'revision reason required');
    expect(await revise('A', 92, 'Wrong owner'), 409, 'other evaluator ownership');
    expect(await revise('C', 92, 'Old assignment'), 403, 'reassigned evaluator revision');
    expect(await revise('admin', 92, 'Admin edit'), 403, 'administrator cannot revise');
    expect(await revise('secretary', 92, 'Secretariat edit'), 403, 'secretariat cannot revise');
    const unchanged = await view();
    assert.equal(unchanged.final_weighted_score, 85);
    assert.equal(unchanged.evaluations.find(x => x.id === own.id).version_number, 1);
    assert.equal(unchanged.evaluator_assignments.filter(x => x.status === 'Completed').length, 3);
    assert.deepEqual(expect(await request(`/api/evaluations.php?action=history&evaluation_id=${own.id}`, { actor: 'B' }), 200, 'empty history'), []);
    expect(await revise('B', 92, 'Incorrect score entered for one criterion.'), 200, 'version 2');
    const revised = await view();
    assert.equal(revised.processing_stage, 'Evaluation');
    assert.equal(revised.final_weighted_score, 89);
    assert.equal(revised.evaluations.find(x => x.id === own.id).weighted_percentage, 92);
    assert.equal(revised.evaluations.find(x => x.id === own.id).version_number, 2);
    assert.equal(revised.evaluator_assignments.filter(x => x.status === 'Completed').length, 3);
    expect(await revise('B', 91, 'Stale browser submission'), 409, 'stale version');
    expect(await revise('B', 76, 'Corrected high score', 2), 200, 'version 3');
    assert.equal((await view()).final_weighted_score, 83.67);
    expect(await revise('B', 80, 'Corrected low score', 3), 200, 'version 4');
    const history = expect(await request(`/api/evaluations.php?action=history&evaluation_id=${own.id}`, { actor: 'B' }), 200, 'revision history');
    assert.deepEqual(history.map(x => x.revision_number), [2, 3, 4]);
    assert.deepEqual(history.map(x => Number(x.previous_snapshot.scores[0].score)), [80, 92, 76]);
    assert.deepEqual(history.map(x => Number(x.new_snapshot.scores[0].score)), [92, 76, 80]);
    assert.deepEqual(history.map(x => x.reason), ['Incorrect score entered for one criterion.', 'Corrected high score', 'Corrected low score']);
    expect(await request(`/api/evaluations.php?action=history&evaluation_id=${own.id}`, { actor: 'A' }), 403, 'other evaluator cannot inspect history');
    expect(await request(`/api/evaluations.php?action=history&evaluation_id=${own.id}`, { actor: 'filer' }), 403, 'nominee cannot inspect history');
    const applicationHistory = expect(await request(`/api/audit_logs.php?application_id=${first.id}`, { actor: 'secretary' }), 200, 'application history');
    assert.equal(applicationHistory.filter(x => x.action === 'Evaluation Revised').length, 3);
    assert.equal(applicationHistory.filter(x => x.action === 'All Evaluations Completed').length, 1);
    assert.equal((await view()).final_weighted_score, 85);
    expect(await action(first.id, 'begin_deliberation', 'filer'), 403, 'unauthorized deliberation start');
    expect(await action(first.id, 'begin_deliberation', 'secretary'), 200, 'start deliberation');
    expect(await revise('B', 92, 'Too late', 4), 409, 'deliberation lock');
    assert.equal((await view()).final_weighted_score, 85);
  });
  await test('qualification boundary, final decision, export and deletion', async () => {
    expect(await action(first.id, 'deliberation', 'filer', { decision: 'Approved' }), 403, 'filer decision');
    const approved = expect(await action(first.id, 'deliberation', 'secretary', { decision: 'Approved', remarks: 'Synthetic approval' }), 200, 'approve at threshold');
    assert.equal(approved.status, 'Approved'); assert.equal(approved.processing_stage, 'Final Decision');
    expect(await action(first.id, 'require_nomination_revision', 'admin', { scope: 'both', instructions: 'Check previous nomination details.' }), 409, 'approved nomination cannot be reopened');
    expect(await action(first.id, 'deliberation', 'secretary', { decision: 'Approved' }), 409, 'duplicate decision');
    const awarded = expect(await action(first.id, 'deliberation', 'secretary', { decision: 'Approved', award_now: true }), 200, 'confer award');
    assert.equal(awarded.status, 'Awarded'); assert.equal(awarded.processing_stage, 'Awarded');
    expect(await action(first.id, 'require_nomination_revision', 'admin', { scope: 'both', instructions: 'Check previous supporting documents.' }), 409, 'awarded nomination cannot be reopened');
    const nomineeFormResponse = await request(`/api/applications.php?action=form&id=${first.id}`, { actor: 'filer' });
    const nomineeForm = expect(nomineeFormResponse, 200, 'nominee published outcome');
    assert.equal(nomineeForm.application.status, 'Awarded');
    assert.ok(!('deliberation_remarks' in nomineeForm.application));
    assert.ok(!('deliberation_decision' in nomineeForm.application));
    for (const privateText of ['Synthetic approval', 'Corrected low score', 'Corrected assessment', 'Weighted score:', 'Final consolidated evaluator score:']) assert.ok(!nomineeFormResponse.raw.includes(Buffer.from(privateText)), `Nominee form/history exposes ${privateText}`);
    const nomineeHistory = await request(`/api/audit_logs.php?application_id=${first.id}`, { actor: 'filer' });
    expect(nomineeHistory, 200, 'nominee committee history');
    assert.ok(!nomineeHistory.raw.includes(Buffer.from('Synthetic approval')));
    expect(await request('/api/export.php?format=json', { actor: 'secretary' }), 403, 'non-admin export');
    const exported = await request('/api/export.php?format=json', { actor: 'admin' });
    assert.equal(exported.status, 200);
    assert.ok(!('password_hash' in exported.data.profiles[0]));
    assert.ok(!exported.raw.toString('utf8').includes('"password_hash"'));
    expect(await request(`/api/applications.php?id=${first.id}`, { actor: 'secretary', method: 'DELETE', json: {} }), 403, 'non-admin deletion');
    expect(await request(`/api/applications.php?id=${first.id}`, { actor: 'admin', method: 'DELETE', json: {} }), 409, 'conferred nomination keeps its award record');
    expect(await request(`/api/documents.php?action=download&id=${firstDoc.id}`, { actor: 'admin' }), 200, 'winner document remains available');
    const removable = await createNomination();
    const removableDoc = expect(await request('/api/documents.php', { method: 'POST', actor: 'filer', form: makeForm(removable.id, 'removable.pdf', pdf) }), 201, 'upload to removable draft');
    expect(await request(`/api/applications.php?id=${removable.id}`, { actor: 'admin', method: 'DELETE', json: {} }), 200, 'admin can delete the draft');
    expect(await request(`/api/documents.php?action=download&id=${removableDoc.id}`, { actor: 'admin' }), 404, 'deleted document');
  });
  await test('below-threshold score blocks approval; above threshold allows it', async () => {
    async function evaluated(score) {
      const app = await createNomination();
      const doc = expect(await request('/api/documents.php', { method: 'POST', actor: 'filer', form: makeForm(app.id, 'threshold.pdf', pdf) }), 201, 'threshold upload');
      expect(await action(app.id, 'finalize_submission', 'filer', { expected_requirement_ids: [id('requirement-one')] }), 200, 'threshold submit');
      expect(await action(app.id, 'inspect_document', 'head', { document_id: doc.id, status: 'Head Approved' }), 200, 'threshold inspect');
      expect(await action(app.id, 'endorse', 'head', { decision: 'Endorsed' }), 200, 'threshold endorse');
      expect(await action(app.id, 'verify_document', 'secretary', { document_id: doc.id, status: 'Verified' }), 200, 'threshold verify');
      expect(await action(app.id, 'assign_evaluators', 'secretary'), 200, 'threshold assign');
      for (const actor of ['D', 'E', 'F']) expect(await request('/api/evaluations.php', { actor, method: 'POST', json: { application_id: app.id, scores: [{ criterion_id: id('criterion-one'), score }], general_remarks: 'Synthetic threshold test' } }), 201, 'threshold score');
      expect(await action(app.id, 'begin_deliberation', 'secretary'), 200, 'threshold deliberation start');
      return app.id;
    }
    const below = await evaluated(84);
    expect(await action(below, 'deliberation', 'secretary', { decision: 'Approved' }), 409, 'below minimum');
    assert.equal(expect(await action(below, 'deliberation', 'secretary', { decision: 'Not Approved' }), 200, 'reject below minimum').status, 'Not Approved');
    expect(await action(below, 'require_nomination_revision', 'admin', { scope: 'both', instructions: 'Check a terminal rejection.' }), 409, 'deliberation rejection cannot be reopened');
    expect(await action(below, 'resubmit', 'filer'), 409, 'deliberation rejection cannot use ordinary correction');
    const above = await evaluated(86);
    assert.equal(expect(await action(above, 'deliberation', 'secretary', { decision: 'Approved' }), 200, 'approve above minimum').status, 'Approved');
  });

  const conferral = (name, actor = 'secretary', origin = base, data = {}) => request(
    `/api/applications.php?action=deliberation&id=${id(name)}`,
    { method: 'PUT', actor, origin, json: { decision: 'Approved', award_now: true, ...data } },
  );
  const conferralForm = async (name, actor = 'secretary') => expect(await request(
    `/api/applications.php?action=form&id=${id(name)}`, { actor },
  ), 200, 'read conferral fixture');

  await test('manual selection may confer the lower-ranked nominee and protects approval, evidence and audit history', async () => {
    php('tests/integration_db.php', 'seed-conferrals');
    const unapproved = await conferral('higher');
    expect(unapproved, 409, 'conferral requires prior approval');
    expect(await action(id('higher'), 'deliberation', 'secretary', { decision: 'Approved' }), 200, 'approve higher-ranked nominee');
    const before = await conferralForm('higher');
    assert.equal(before.application.status, 'Approved');
    assert.equal(before.application.award_date, null);
    assert.equal(before.application.final_weighted_score, 99);
    assert.equal(before.application.documents[0].document_name, 'Synthetic evidence');
    const lower = (await conferralForm('lower')).application;
    assert.ok(lower.final_weighted_score < before.application.final_weighted_score);
    assert.equal(lower.status, 'Approved');
    for (const actor of ['filer', 'A', 'head']) expect(await conferral('lower', actor), 403, 'existing conferral permissions');
    expect(await conferral('lower', 'admin', base, { award_year: 2027, is_on_the_spot: true }), 400, 'reject forged nomination fields');
    expect(await conferral('lower'), 200, 'manually confer to lower-ranked nominee');
    const winner = await conferralForm('lower');
    assert.equal(winner.application.status, 'Awarded');
    assert.equal(winner.history.filter(entry => entry.new_status === 'Awarded' && entry.user_id === id('secretary')).length, 1);
    const conflict = await conferral('higher', 'admin');
    expect(conflict, 409, 'direct request for second regular winner');
    assert.match(conflict.data.message, /Synthetic manual award.*Synthetic lower.*2026/);
    assert.deepEqual(await conferralForm('higher'), before);
    expect(await request('/api/awards.php', { method: 'PUT', actor: 'admin', json: { id: id('manual'), is_on_the_spot: true } }), 409, 'category type cannot reopen eligibility');
    expect(await action(id('lower'), 'archive_nomination', 'admin'), 200, 'archive awarded nomination');
    expect(await request('/api/auth.php?action=logout', { actor: 'secretary', method: 'POST' }), 200, 'log out');
    await login('secretary');
    const list = expect(await request('/api/applications.php', { actor: 'secretary' }), 200, 'load ranking data in new session');
    assert.equal(list.find(row => row.id === id('lower')).status, 'Awarded');
    assert.equal(list.find(row => row.id === id('higher')).status, 'Approved');
    expect(await conferral('higher'), 409, 'archived winner remains a blocker after re-login');
    assert.deepEqual(await conferralForm('higher'), before);
  });

  await test('other categories, later years, and multiple on-the-spot recipients remain eligible', async () => {
    const below = await conferral('low-score');
    expect(below, 409, 'score is verified even for an existing Approved record');
    assert.match(below.data.message, /84\.00%.*85\.00%/);
    for (const name of ['next-year', 'other-nominee', 'spot-one', 'spot-two']) {
      assert.equal(expect(await conferral(name), 200, name).status, 'Awarded');
    }
  });

  await test('historical winners, including archived duplicates, are recognized without rewriting records', async () => {
    expect(await request('/api/awards.php', { method: 'PUT', actor: 'admin', json: { id: id('legacy'), is_active: false } }), 200, 'an existing category can be retired');
    const catalogue = expect(await request('/api/awards.php'), 200, 'active award catalogue');
    assert.ok(catalogue.every(award => award.id !== id('legacy')));
    const list = expect(await request('/api/applications.php', { actor: 'secretary' }), 200, 'committee can still review inactive-category nominations');
    assert.equal(list.find(row => row.id === id('legacy-single')).award_is_on_the_spot, false);
    assert.equal(list.find(row => row.id === id('spot-one')).award_is_on_the_spot, true);
    const names = ['legacy-winner', 'legacy-winner-two', 'legacy-single', 'legacy-hopeful', 'legacy-runner-up'];
    const before = await Promise.all(names.map(name => conferralForm(name, 'admin')));
    const single = await conferral('legacy-runner-up');
    expect(single, 409, 'historical single winner');
    assert.match(single.data.message, /Synthetic legacy-single.*2025/);
    const duplicates = await conferral('legacy-hopeful');
    expect(duplicates, 409, 'historical duplicate winners');
    assert.match(duplicates.data.message, /multiple recorded winners.*2024/);
    const report = JSON.parse(php('tests/integration_db.php', 'audit-conferrals'));
    assert.deepEqual(report.map(row => row.application_number), [id('ref-legacy-winner'), id('ref-legacy-winner-two')]);
    assert.ok(report[0].archived_at);
    assert.deepEqual(await Promise.all(names.map(name => conferralForm(name, 'admin'))), before);
  });

  await test('two sessions waiting on the same category can commit exactly one conferral', async () => {
    const port = await freePort();
    const secondBase = `http://127.0.0.1:${port}`;
    const second = spawn('php', ['-S', `127.0.0.1:${port}`, '-t', root], { cwd: root, env, stdio: 'ignore', windowsHide: true });
    let blocker;
    let requests = [];
    try {
      await ready(secondBase);
      blocker = spawn('php', ['tests/integration_db.php', 'hold-conferral-lock'], { cwd: root, env, windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'] });
      await new Promise((ok, fail) => {
        blocker.once('error', fail);
        blocker.once('exit', code => fail(Error(`Category lock helper exited with ${code}`)));
        blocker.stdout.once('data', data => data.toString().trim() === 'ready' ? ok() : fail(Error('Unexpected lock helper output')));
      });
      requests = [conferral('race-one', 'admin'), conferral('race-two', 'secretary', secondBase)];
      let waiters = 0;
      for (let attempt = 0; attempt < 40 && waiters < 2; attempt++) {
        await new Promise(ok => setTimeout(ok, 100));
        waiters = Number(php('tests/integration_db.php', 'count-conferral-waits'));
      }
      assert.equal(waiters, 2, 'both HTTP workers are waiting on the same category row');
      blocker.stdin.end('\n');
      const results = await Promise.all(requests);
      assert.deepEqual(results.map(result => result.status).sort(), [200, 409]);
      const records = await Promise.all(['race-one', 'race-two'].map(name => conferralForm(name, 'admin')));
      const winnerIndex = records.findIndex(record => record.application.status === 'Awarded');
      assert.equal(winnerIndex, results.findIndex(result => result.status === 200));
      const [winner, loser] = [records[winnerIndex], records[1 - winnerIndex]];
      assert.match(results[1 - winnerIndex].data.message, new RegExp(winner.application.nominee_name));
      assert.equal(winner.history.filter(entry => entry.new_status === 'Awarded' && entry.user_id === id(winnerIndex === 0 ? 'admin' : 'secretary')).length, 1);
      assert.equal(loser.application.status, 'Approved');
      assert.equal(loser.application.award_date, null);
      assert.deepEqual(loser.history, []);
    } finally {
      if (blocker && !blocker.stdin.writableEnded) blocker.stdin.end('\n');
      await Promise.allSettled(requests);
      if (second.exitCode === null && second.signalCode === null) {
        const stopped = new Promise(ok => second.once('exit', ok));
        second.kill();
        await stopped;
      }
    }
  });

  await test('revisions route by endorsement dependency and supersede historical evaluation scores', async () => {
    const app = await createNomination();
    const document = expect(await request('/api/documents.php', { method: 'POST', actor: 'filer', form: makeForm(app.id, 'evaluation.pdf', pdf) }), 201, 'original evidence');
    expect(await action(app.id, 'finalize_submission', 'filer'), 200, 'official submission');
    expect(await action(app.id, 'inspect_document', 'head', { document_id: document.id, status: 'Head Approved' }), 200, 'inspect attachment');
    expect(await action(app.id, 'endorse', 'head', { decision: 'Endorsed' }), 200, 'endorse first version');
    expect(await action(app.id, 'verify_document', 'secretary', { document_id: document.id, status: 'Verified' }), 200, 'verify first version');
    expect(await action(app.id, 'assign_evaluators', 'secretary'), 200, 'assign first version');
    const score = actor => request('/api/evaluations.php', { method: 'POST', actor, json: {
      application_id: app.id, scores: [{ criterion_id: id('criterion-one'), score: 90 }], general_remarks: 'Synthetic evaluation of version one',
    } });
    expect(await score('D'), 201, 'submit original evaluation');
    const issue = async scope => expect(await action(app.id, 'require_nomination_revision', 'admin', { scope, instructions: 'Review the supporting evidence and attest to the corrections.' }), 200, 'administrator request').application.revision_request.id;
    const finish = (revision_id, generation) => action(app.id, 'finalize_nomination_revision', 'filer', {
      revision_id, generation, signature_confirmed: true, signature_strokes: [[[0.2, 0.3], [0.7, 0.8]]], remarks: 'Evidence reviewed.',
    });
    const firstRevision = await issue('attachments');
    expect(await score('E'), 409, 'score submission suspended');
    expect(await action(app.id, 'verify_document', 'secretary', { document_id: document.id, status: 'Verified' }), 409, 'verification suspended');
    expect(await action(app.id, 'reassign_evaluator', 'admin', { old_evaluator_id: id('E'), new_evaluator_id: id('B') }), 409, 'assignment suspended');
    expect(await action(app.id, 'begin_deliberation', 'secretary'), 409, 'deliberation suspended');
    const unchanged = expect(await finish(firstRevision, 0), 200, 'attachment-only revision with unchanged evidence').application;
    assert.equal(unchanged.status, 'For Verification');
    assert.equal(unchanged.endorsement.decision, 'Endorsed');
    assert.equal(unchanged.documents[0].id, document.id);
    const active = expect(await request(`/api/applications.php?id=${app.id}`, { actor: 'admin' }), 200, 'current workflow');
    assert.equal(active.final_weighted_score, null);
    assert.deepEqual(active.evaluator_assignments, []);
    assert.deepEqual(active.evaluations, []);
    expect(await request(`/api/applications.php?id=${app.id}`, { actor: 'D' }), 403, 'superseded evaluator loses access');
    const previous = expect(await request(`/api/applications.php?action=form&version=1&id=${app.id}`, { actor: 'admin' }), 200, 'archived workflow').application;
    assert.equal(previous.historical_workflow.assignments.length, 3);
    assert.equal(previous.historical_workflow.evaluations.length, 1);
    assert.equal(Number(previous.historical_workflow.scores[0].score), 90);
    assert.equal(previous.documents[0].status, 'Verified');
    assert.deepEqual((await request('/' + previous.documents[0].file_url, { actor: 'admin' })).raw, pdf);

    const secondRevision = await issue('attachments');
    const fields = { application_id: app.id, revision_id: secondRevision, generation: '0', requirement_id: id('requirement-one'), document_name: 'replacement.png' };
    let staged;
    if (cloudStorage) {
      const upload = expect(await request('/api/uploads.php?action=start', { method: 'POST', actor: 'filer', json: { target: 'documents', file_name: 'replacement.png', file_size: png.length, fields } }), 201, 'start chunked revision attachment');
      const part = new FormData();
      part.set('upload_id', upload.upload_id);
      part.set('part_no', '0');
      part.set('chunk', new Blob([png]), 'chunk');
      expect(await request('/api/uploads.php?action=part', { method: 'POST', actor: 'filer', form: part }), 200, 'upload revision part');
      staged = expect(await request('/api/documents.php', { method: 'POST', actor: 'filer', json: { upload_id: upload.upload_id } }), 201, 'stage chunked attachment');
    } else {
      const form = makeForm(app.id, 'replacement.png', png);
      for (const [key, value] of Object.entries(fields)) form.set(key, value);
      staged = expect(await request('/api/documents.php', { method: 'POST', actor: 'filer', form }), 201, 'stage replacement');
    }
    const replaced = expect(await finish(secondRevision, staged.generation), 200, 'finalize changed evidence').application;
    assert.equal(replaced.nomination_version, 3);
    assert.equal(replaced.status, 'For Endorsement');
    assert.equal(replaced.endorsement, null);
    assert.equal(replaced.documents[0].status, 'Submitted');
    expect(await request('/' + staged.attachments[id('requirement-one')].file_url, { actor: 'filer' }), 404, 'staging reference deactivated');
    const secondSignature = expect(await request(`/api/applications.php?action=signature&version=2&id=${app.id}`, { actor: 'admin' }), 200, 'version two signature');
    assert.equal(secondSignature.signed_snapshot.version_number, 2);
    assert.deepEqual((await request('/' + secondSignature.documents[0].file_url, { actor: 'admin' })).raw, pdf);
  });
}

try { await main(); }
catch (error) { failed++; console.error(`FAIL — integration setup or workflow: ${error.message}`); }
finally {
  if (server && server.exitCode === null && server.signalCode === null) {
    const stopped = new Promise(ok => server.once('exit', ok)); server.kill(); await stopped;
  }
  if (setupComplete) try { console.log(php('tests/integration_db.php', 'cleanup')); } catch (error) { failed++; console.error(`FAIL — database cleanup: ${error.message}`); }
  const created = readdirSync(storage);
  for (const name of created) rmSync(join(storage, name), { force: true });
  rmdirSync(storage);
  console.log(`${checks} integration groups passed; ${failed} failed.`);
  if (failed && serverErrors) console.error(serverErrors.split('\n').filter(line => /error|exception|fatal/i.test(line)).slice(-8).join('\n'));
  if (failed) process.exitCode = 1;
}
