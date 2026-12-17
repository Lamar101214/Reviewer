const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');

const ROOT_DIR = path.resolve(__dirname, '..');
const DATA_DIR = path.join(ROOT_DIR, 'data');
const DB_FILE = path.join(DATA_DIR, 'db.json');

const TEST_ADMIN_USERNAME = 'admin';
const TEST_ADMIN_PASSWORD = 'TestSovereignAdmin!2026';
const TEST_SESSION_SECRET = 'test-isolated-session-secret-0123456789abcdef';

// Snapshot existing data/db.json before tests so running `npm test` never mutates real local state
const dataDirExistedBefore = fs.existsSync(DATA_DIR);
const dbFileExistedBefore = fs.existsSync(DB_FILE);
const originalDbBackup = dbFileExistedBefore ? fs.readFileSync(DB_FILE) : null;

function cleanTestDataDir() {
  if (fs.existsSync(DB_FILE)) {
    fs.unlinkSync(DB_FILE);
  }
  if (fs.existsSync(DATA_DIR)) {
    for (const entry of fs.readdirSync(DATA_DIR)) {
      if (entry.endsWith('.tmp')) {
        fs.unlinkSync(path.join(DATA_DIR, entry));
      }
    }
  }
}

function restoreOriginalDataState() {
  if (fs.existsSync(DATA_DIR)) {
    for (const entry of fs.readdirSync(DATA_DIR)) {
      if (entry.endsWith('.tmp')) {
        try {
          fs.unlinkSync(path.join(DATA_DIR, entry));
        } catch {
          // Ignore temp cleanup failure
        }
      }
    }
  }

  if (dbFileExistedBefore && originalDbBackup !== null) {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    fs.writeFileSync(DB_FILE, originalDbBackup);
  } else {
    if (fs.existsSync(DB_FILE)) {
      fs.unlinkSync(DB_FILE);
    }
    if (!dataDirExistedBefore && fs.existsSync(DATA_DIR)) {
      try {
        if (fs.readdirSync(DATA_DIR).length === 0) {
          fs.rmdirSync(DATA_DIR);
        }
      } catch {
        // Ignore if directory is non-empty
      }
    }
  }
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

function extractSessionCookie(res) {
  const rawList =
    typeof res.headers.getSetCookie === 'function'
      ? res.headers.getSetCookie()
      : (res.headers.get('set-cookie') ? [res.headers.get('set-cookie')] : []);

  for (const header of rawList) {
    const match = String(header).match(/syntax_error_3b_sid=([^;]*)/);
    if (match) {
      return {
        raw: header,
        pair: `syntax_error_3b_sid=${match[1]}`,
        value: match[1]
      };
    }
  }
  return null;
}

async function apiFetch(baseUrl, pathname, { method = 'GET', body, cookie, headers = {} } = {}) {
  const reqHeaders = { ...headers };
  if (body !== undefined && !reqHeaders['Content-Type']) {
    reqHeaders['Content-Type'] = 'application/json';
  }
  if (cookie) {
    reqHeaders.Cookie = cookie;
  }

  const res = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers: reqHeaders,
    body: body !== undefined ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined
  });

  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }

  return {
    status: res.status,
    headers: res.headers,
    text,
    json,
    cookieInfo: extractSessionCookie(res)
  };
}

async function waitForServerReady(baseUrl, child, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`Server exited early with code ${child.exitCode}`);
    }
    try {
      const res = await fetch(`${baseUrl}/api/health`);
      if (res.ok) return;
    } catch {
      // Server still booting
    }
    await new Promise((r) => setTimeout(r, 80));
  }
  throw new Error('Timed out waiting for server /api/health to become ready.');
}

async function stopChildProcess(child) {
  if (!child || child.exitCode !== null) return;
  await new Promise((resolve) => {
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        // Ignore
      }
      resolve();
    }, 3000);

    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });

    try {
      child.kill();
    } catch {
      clearTimeout(timer);
      resolve();
    }
  });
}

function makeSampleQuestions(prefix = 'Q', count = 2) {
  const list = [];
  for (let i = 1; i <= count; i++) {
    list.push({
      number: i,
      question: `${prefix} question #${i}`,
      options: {
        A: `${prefix} option A${i}`,
        B: `${prefix} option B${i}`,
        C: `${prefix} option C${i}`,
        D: `${prefix} option D${i}`
      },
      answer: i % 2 === 1 ? 'A' : 'B'
    });
  }
  return list;
}

function assertNoSecretKeysDeep(value, forbiddenKeys, currentPath = '$') {
  if (Array.isArray(value)) {
    value.forEach((item, idx) => assertNoSecretKeysDeep(item, forbiddenKeys, `${currentPath}[${idx}]`));
    return;
  }
  if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      assert.ok(
        !forbiddenKeys.includes(k),
        `Forbidden secret field "${k}" leaked at ${currentPath}.${k}`
      );
      assertNoSecretKeysDeep(v, forbiddenKeys, `${currentPath}.${k}`);
    }
  }
}

let serverProcess = null;
let baseUrl = '';
let serverStdout = '';
let serverStderr = '';

after(async () => {
  await stopChildProcess(serverProcess);
  restoreOriginalDataState();
});

describe('HTTP API & End-to-End Integration', () => {
  let adminCookie = '';
  let adminUser = null;

  before(async () => {
    cleanTestDataDir();
    const port = await getFreePort();
    baseUrl = `http://127.0.0.1:${port}`;

    // Explicitly blank Supabase env vars so dotenv cannot pull real cloud credentials during tests
    const childEnv = {
      ...process.env,
      PORT: String(port),
      NODE_ENV: 'test',
      ADMIN_USERNAME: TEST_ADMIN_USERNAME,
      ADMIN_PASSWORD: TEST_ADMIN_PASSWORD,
      SESSION_SECRET: TEST_SESSION_SECRET,
      SUPABASE_URL: '',
      SUPABASE_SERVICE_ROLE_KEY: ''
    };

    serverProcess = spawn(process.execPath, [path.join(ROOT_DIR, 'server.js')], {
      cwd: ROOT_DIR,
      env: childEnv,
      stdio: ['ignore', 'pipe', 'pipe']
    });

    serverProcess.stdout.on('data', (chunk) => {
      serverStdout += chunk.toString('utf8');
    });
    serverProcess.stderr.on('data', (chunk) => {
      serverStderr += chunk.toString('utf8');
    });

    await waitForServerReady(baseUrl, serverProcess);
  });

  after(async () => {
    await stopChildProcess(serverProcess);
    serverProcess = null;
  });

  it('a. GET /api/health returns local status with no leaked secrets and stdout hides ADMIN_PASSWORD', async () => {
    const res = await apiFetch(baseUrl, '/api/health');
    assert.equal(res.status, 200);
    assert.equal(res.json.ok, true);
    assert.equal(res.json.storage, 'local');
    assert.equal(typeof res.json.uptimeSeconds, 'number');
    assert.ok(res.json.uptimeSeconds >= 0);

    // Ensure no secret values or sensitive keys appear in health response or startup output
    assert.deepEqual(Object.keys(res.json).sort(), ['ok', 'storage', 'uptimeSeconds']);
    assert.ok(!res.text.includes(TEST_ADMIN_PASSWORD), 'Health response must not leak ADMIN_PASSWORD');
    assert.ok(!res.text.includes(TEST_SESSION_SECRET), 'Health response must not leak SESSION_SECRET');
    assert.ok(!serverStdout.includes(TEST_ADMIN_PASSWORD), 'Startup stdout must not print ADMIN_PASSWORD');
    assert.ok(!serverStderr.includes(TEST_ADMIN_PASSWORD), 'Startup stderr must not print ADMIN_PASSWORD');
    assert.ok(serverStdout.includes('(password hidden)'), 'Startup stdout should indicate password is hidden');
  });

  it('b. sets security headers, returns JSON 404 on unknown /api/*, and SPA HTML fallback on unknown routes', async () => {
    const healthRes = await apiFetch(baseUrl, '/api/health');
    assert.equal(healthRes.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(healthRes.headers.get('x-frame-options'), 'DENY');
    assert.equal(healthRes.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');

    const notFoundApi = await apiFetch(baseUrl, '/api/nonexistent-endpoint-check');
    assert.equal(notFoundApi.status, 404);
    assert.match(notFoundApi.headers.get('content-type') || '', /application\/json/i);
    assert.equal(typeof notFoundApi.json?.error, 'string');

    const spaFallback = await apiFetch(baseUrl, '/some/unmatched/frontend-route');
    assert.equal(spaFallback.status, 200);
    assert.match(spaFallback.headers.get('content-type') || '', /text\/html/i);
    assert.ok(spaFallback.text.includes('<!DOCTYPE html>'));
    assert.ok(spaFallback.text.includes('Syntax Error'));
    const indexHtmlSrc = fs.readFileSync(path.join(ROOT_DIR, 'public', 'index.html'), 'utf8');
    const quizJsSrc = fs.readFileSync(path.join(ROOT_DIR, 'public', 'js', 'quiz.js'), 'utf8');
    assert.ok(indexHtmlSrc.includes('Syntax Error'), 'public/index.html must include Syntax Error branding');
    assert.equal(/sa 3b/i.test(quizJsSrc), false, 'public/js/quiz.js must not contain "sa 3B"');
    assert.equal(spaFallback.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(spaFallback.headers.get('x-frame-options'), 'DENY');
    assert.equal(spaFallback.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
  });

  it('c. auth lifecycle: register, login session regeneration, change-password, and logout cookie clearing', async () => {
    const username = 'auth_tester';
    const initialPass = 'InitialPass123!';
    const updatedPass = 'UpdatedPass456!';

    // 1. Register
    const reg = await apiFetch(baseUrl, '/api/auth/register', {
      method: 'POST',
      body: { username, displayName: 'Auth Tester', password: initialPass }
    });
    assert.equal(reg.status, 201);
    assert.equal(reg.json.user.username, username);
    assert.equal(reg.json.user.role, 'user');
    assert.ok(reg.cookieInfo?.value, 'Register must set session cookie');
    const regCookie = reg.cookieInfo.pair;

    // Confirm registered session works
    const sess1 = await apiFetch(baseUrl, '/api/session', { cookie: regCookie });
    assert.equal(sess1.status, 200);
    assert.equal(sess1.json.user.username, username);

    // 2. Login while sending previous session cookie -> must regenerate session & invalidate old cookie
    const login = await apiFetch(baseUrl, '/api/auth/login', {
      method: 'POST',
      cookie: regCookie,
      body: { username, password: initialPass }
    });
    assert.equal(login.status, 200);
    assert.ok(login.cookieInfo?.value, 'Login must set a new session cookie');
    const loginCookie = login.cookieInfo.pair;
    assert.notEqual(loginCookie, regCookie, 'Login must regenerate session ID');

    const oldSessAfterLogin = await apiFetch(baseUrl, '/api/reviewers', { cookie: regCookie });
    assert.equal(oldSessAfterLogin.status, 401, 'Old cookie must be invalidated after login regeneration');

    // 3. Change Password validation & success
    const wrongCurrent = await apiFetch(baseUrl, '/api/auth/change-password', {
      method: 'POST',
      cookie: loginCookie,
      body: { currentPassword: 'WrongPassword!', newPassword: updatedPass }
    });
    assert.equal(wrongCurrent.status, 401);

    const samePassword = await apiFetch(baseUrl, '/api/auth/change-password', {
      method: 'POST',
      cookie: loginCookie,
      body: { currentPassword: initialPass, newPassword: initialPass }
    });
    assert.equal(samePassword.status, 400);

    const shortPassword = await apiFetch(baseUrl, '/api/auth/change-password', {
      method: 'POST',
      cookie: loginCookie,
      body: { currentPassword: initialPass, newPassword: '123' }
    });
    assert.equal(shortPassword.status, 400);

    const validChange = await apiFetch(baseUrl, '/api/auth/change-password', {
      method: 'POST',
      cookie: loginCookie,
      body: { currentPassword: initialPass, newPassword: updatedPass }
    });
    assert.equal(validChange.status, 200);
    assert.equal(validChange.json.ok, true);
    assert.ok(validChange.cookieInfo?.value, 'Change password must issue regenerated session cookie');
    const postChangeCookie = validChange.cookieInfo.pair;
    assert.notEqual(postChangeCookie, loginCookie, 'Change password must regenerate session ID');

    // Old session cookie invalidated; new regenerated cookie stays authenticated
    const staleAfterChange = await apiFetch(baseUrl, '/api/reviewers', { cookie: loginCookie });
    assert.equal(staleAfterChange.status, 401);
    const activeAfterChange = await apiFetch(baseUrl, '/api/session', { cookie: postChangeCookie });
    assert.equal(activeAfterChange.json.user.username, username);

    // Old password fails login, new password works
    const oldPassLogin = await apiFetch(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { username, password: initialPass }
    });
    assert.equal(oldPassLogin.status, 401);

    const newPassLogin = await apiFetch(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { username, password: updatedPass }
    });
    assert.equal(newPassLogin.status, 200);
    const freshCookie = newPassLogin.cookieInfo.pair;

    // 4. Logout clears cookie and destroys session
    const logout = await apiFetch(baseUrl, '/api/auth/logout', {
      method: 'POST',
      cookie: freshCookie
    });
    assert.equal(logout.status, 200);
    assert.equal(logout.json.ok, true);
    assert.ok(logout.cookieInfo, 'Logout must emit Set-Cookie clearing syntax_error_3b_sid');
    assert.ok(
      logout.cookieInfo.value === '' || /Expires=Thu, 01 Jan 1970|Max-Age=0/i.test(logout.cookieInfo.raw),
      `Expected cleared cookie header, got: ${logout.cookieInfo.raw}`
    );

    const postLogoutCheck = await apiFetch(baseUrl, '/api/session', { cookie: freshCookie });
    assert.equal(postLogoutCheck.json.user, null);
  });

  it('d. Admin Vault (30 Q&As intact), user lock/unlock with DOOM3B, and user deletion preserves reviewers', async () => {
    // Admin login
    const adminLogin = await apiFetch(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { username: TEST_ADMIN_USERNAME, password: TEST_ADMIN_PASSWORD }
    });
    assert.equal(adminLogin.status, 200);
    adminCookie = adminLogin.cookieInfo.pair;
    adminUser = adminLogin.json.user;
    assert.equal(adminUser.role, 'admin');

    // Admin accesses pre-seeded Doom Vault (all 30 Q&As intact)
    const adminVault = await apiFetch(baseUrl, '/api/reviewers/rev-it1814-doom-vault', {
      cookie: adminCookie
    });
    assert.equal(adminVault.status, 200);
    assert.equal(adminVault.json.reviewer.id, 'rev-it1814-doom-vault');
    assert.equal(adminVault.json.reviewer.questions.length, 30);
    for (let i = 0; i < 30; i++) {
      const q = adminVault.json.reviewer.questions[i];
      assert.equal(q.number, i + 1);
      assert.ok(q.question && q.options.A && q.options.B && q.options.C && q.options.D);
      assert.ok(['A', 'B', 'C', 'D'].includes(q.answer));
    }

    // Register regular user
    const regUser = await apiFetch(baseUrl, '/api/auth/register', {
      method: 'POST',
      body: { username: 'vault_member', displayName: 'Vault Member', password: 'MemberPass123' }
    });
    assert.equal(regUser.status, 201);
    const memberCookie = regUser.cookieInfo.pair;
    const memberId = regUser.json.user.id;

    // Regular user locked out (403) before unlock
    const lockedAttempt = await apiFetch(baseUrl, '/api/reviewers/rev-it1814-doom-vault', {
      cookie: memberCookie
    });
    assert.equal(lockedAttempt.status, 403);
    assert.equal(lockedAttempt.json.error, 'REVIEWER_LOCKED');

    // Wrong unlock password -> 401
    const wrongUnlock = await apiFetch(baseUrl, '/api/reviewers/rev-it1814-doom-vault/unlock', {
      method: 'POST',
      cookie: memberCookie,
      body: { password: 'WRONG' }
    });
    assert.equal(wrongUnlock.status, 401);

    // Correct unlock password DOOM3B -> 200 and full 30 Q&As accessible
    const goodUnlock = await apiFetch(baseUrl, '/api/reviewers/rev-it1814-doom-vault/unlock', {
      method: 'POST',
      cookie: memberCookie,
      body: { password: 'DOOM3B' }
    });
    assert.equal(goodUnlock.status, 200);

    const unlockedVault = await apiFetch(baseUrl, '/api/reviewers/rev-it1814-doom-vault', {
      cookie: memberCookie
    });
    assert.equal(unlockedVault.status, 200);
    assert.equal(unlockedVault.json.reviewer.questions.length, 30);

    // Regular user creates a personal reviewer, then admin deletes the user
    const createdQuestions = makeSampleQuestions('Preserved', 3);
    const createdRev = await apiFetch(baseUrl, '/api/reviewers', {
      method: 'POST',
      cookie: memberCookie,
      body: {
        title: 'User Personal Reviewer To Preserve',
        subject: 'CS101',
        questions: createdQuestions
      }
    });
    assert.equal(createdRev.status, 201);
    const preservedRevId = createdRev.json.reviewer.id;

    const delUserRes = await apiFetch(baseUrl, `/api/admin/users/${encodeURIComponent(memberId)}`, {
      method: 'DELETE',
      cookie: adminCookie
    });
    assert.equal(delUserRes.status, 200);
    assert.equal(delUserRes.json.ok, true);

    // Verify reviewer and all its Q&As are preserved and reassigned to admin
    const preservedFetch = await apiFetch(baseUrl, `/api/reviewers/${encodeURIComponent(preservedRevId)}`, {
      cookie: adminCookie
    });
    assert.equal(preservedFetch.status, 200);
    assert.equal(preservedFetch.json.reviewer.ownerId, adminUser.id);
    assert.deepEqual(preservedFetch.json.reviewer.questions, createdQuestions);
  });

  it('e. PUT /api/reviewers/:id enforces RBAC, validates questions, and preserves distribution metadata & unlocks', async () => {
    const u1 = await apiFetch(baseUrl, '/api/auth/register', {
      method: 'POST',
      body: { username: 'editor_owner', displayName: 'Editor Owner', password: 'OwnerPass123' }
    });
    assert.equal(u1.status, 201);
    const ownerCookie = u1.cookieInfo.pair;

    const u2 = await apiFetch(baseUrl, '/api/auth/register', {
      method: 'POST',
      body: { username: 'other_user', displayName: 'Other User', password: 'OtherPass123' }
    });
    assert.equal(u2.status, 201);
    const otherCookie = u2.cookieInfo.pair;

    // Owner creates personal reviewer
    const createPersonal = await apiFetch(baseUrl, '/api/reviewers', {
      method: 'POST',
      cookie: ownerCookie,
      body: {
        title: 'Original Personal Title',
        subject: 'Math 101',
        questions: makeSampleQuestions('Orig', 2)
      }
    });
    assert.equal(createPersonal.status, 201);
    const personalId = createPersonal.json.reviewer.id;

    // Owner can edit
    const ownerQuestions = makeSampleQuestions('OwnerEdit', 3);
    const ownerEdit = await apiFetch(baseUrl, `/api/reviewers/${encodeURIComponent(personalId)}`, {
      method: 'PUT',
      cookie: ownerCookie,
      body: {
        title: 'Owner Updated Title',
        subject: 'Math 202',
        questions: ownerQuestions
      }
    });
    assert.equal(ownerEdit.status, 200);
    assert.equal(ownerEdit.json.reviewer.title, 'Owner Updated Title');
    assert.equal(ownerEdit.json.reviewer.subject, 'Math 202');
    assert.equal(ownerEdit.json.reviewer.questionCount, 3);

    // Non-owner regular user gets 403
    const forbiddenEdit = await apiFetch(baseUrl, `/api/reviewers/${encodeURIComponent(personalId)}`, {
      method: 'PUT',
      cookie: otherCookie,
      body: {
        title: 'Unauthorized Hack',
        subject: 'Hacked',
        questions: makeSampleQuestions('Hack', 1)
      }
    });
    assert.equal(forbiddenEdit.status, 403);

    // Admin can edit owner's reviewer
    const adminEdit = await apiFetch(baseUrl, `/api/reviewers/${encodeURIComponent(personalId)}`, {
      method: 'PUT',
      cookie: adminCookie,
      body: {
        title: 'Admin Polished Title',
        subject: 'Math 303',
        questions: makeSampleQuestions('AdminEdit', 2)
      }
    });
    assert.equal(adminEdit.status, 200);
    assert.equal(adminEdit.json.reviewer.title, 'Admin Polished Title');

    // Invalid question returns 400 naming question #
    const badQuestions = makeSampleQuestions('Valid', 2);
    badQuestions[1].options.C = '   ';
    const invalidEdit = await apiFetch(baseUrl, `/api/reviewers/${encodeURIComponent(personalId)}`, {
      method: 'PUT',
      cookie: ownerCookie,
      body: {
        title: 'Bad Question Update',
        subject: 'Math',
        questions: badQuestions
      }
    });
    assert.equal(invalidEdit.status, 400);
    assert.match(invalidEdit.json.error, /Question #2/i);

    // Create a distributed reviewer as admin, unlock for otherUser, then edit via PUT
    const distCreate = await apiFetch(baseUrl, '/api/reviewers', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        title: 'Distributed Vault V1',
        subject: 'SEC101',
        questions: makeSampleQuestions('DistV1', 2),
        isDistributed: true,
        distributionPassword: 'VAULTKEY77'
      }
    });
    assert.equal(distCreate.status, 201);
    const distRev = distCreate.json.reviewer;

    // otherUser unlocks distributed reviewer
    const otherUnlock = await apiFetch(baseUrl, `/api/reviewers/${encodeURIComponent(distRev.id)}/unlock`, {
      method: 'POST',
      cookie: otherCookie,
      body: { password: 'VAULTKEY77' }
    });
    assert.equal(otherUnlock.status, 200);

    // Admin edits the distributed reviewer in place
    const distV2Questions = makeSampleQuestions('DistV2', 4);
    const distEdit = await apiFetch(baseUrl, `/api/reviewers/${encodeURIComponent(distRev.id)}`, {
      method: 'PUT',
      cookie: adminCookie,
      body: {
        title: 'Distributed Vault V2',
        subject: 'SEC202',
        questions: distV2Questions
      }
    });
    assert.equal(distEdit.status, 200);
    assert.equal(distEdit.json.reviewer.isDistributed, true);
    assert.equal(distEdit.json.reviewer.ownerId, distRev.ownerId);
    assert.equal(distEdit.json.reviewer.createdAt, distRev.createdAt);

    // Existing unlocked user retains unlockedAccess and immediately sees updated content
    const otherAccessAfterEdit = await apiFetch(baseUrl, `/api/reviewers/${encodeURIComponent(distRev.id)}`, {
      cookie: otherCookie
    });
    assert.equal(otherAccessAfterEdit.status, 200);
    assert.equal(otherAccessAfterEdit.json.reviewer.title, 'Distributed Vault V2');
    assert.deepEqual(otherAccessAfterEdit.json.reviewer.questions, distV2Questions);

    // distributionPasswordHash is preserved: ownerCookie (not yet unlocked) is still 403, then unlocks with original VAULTKEY77
    const lockedBefore = await apiFetch(baseUrl, `/api/reviewers/${encodeURIComponent(distRev.id)}`, {
      cookie: ownerCookie
    });
    assert.equal(lockedBefore.status, 403);

    const ownerUnlockWithOriginalKey = await apiFetch(baseUrl, `/api/reviewers/${encodeURIComponent(distRev.id)}/unlock`, {
      method: 'POST',
      cookie: ownerCookie,
      body: { password: 'VAULTKEY77' }
    });
    assert.equal(ownerUnlockWithOriginalKey.status, 200);
  });

  it('f. GET /api/admin/backup restricts regular users (403) and returns accurate sanitized JSON for admin', async () => {
    const regUser = await apiFetch(baseUrl, '/api/auth/register', {
      method: 'POST',
      body: { username: 'backup_nonadmin', displayName: 'Regular User', password: 'RegularPass123' }
    });
    assert.equal(regUser.status, 201);
    const userCookie = regUser.cookieInfo.pair;

    const unauthBackup = await apiFetch(baseUrl, '/api/admin/backup');
    assert.equal(unauthBackup.status, 401);

    const userBackup = await apiFetch(baseUrl, '/api/admin/backup', { cookie: userCookie });
    assert.equal(userBackup.status, 403);

    const adminBackup = await apiFetch(baseUrl, '/api/admin/backup', { cookie: adminCookie });
    assert.equal(adminBackup.status, 200);

    const payload = adminBackup.json;
    assert.equal(payload.version, 1);
    assert.ok(!Number.isNaN(Date.parse(payload.exportedAt)), 'exportedAt must be a valid ISO date');
    assert.ok(Array.isArray(payload.reviewers) && payload.reviewers.length >= 2);

    const usersRes = await apiFetch(baseUrl, '/api/admin/users', { cookie: adminCookie });
    const expectedDistributed = payload.reviewers.filter((r) => r.isDistributed).length;
    const expectedTotalQuestions = payload.reviewers.reduce((sum, r) => sum + r.questions.length, 0);

    assert.equal(payload.stats.userCount, usersRes.json.users.length);
    assert.equal(payload.stats.reviewerCount, payload.reviewers.length);
    assert.equal(payload.stats.distributedCount, expectedDistributed);
    assert.equal(payload.stats.totalQuestions, expectedTotalQuestions);

    // Seeded vault with all 30 questions must be present
    const doomVault = payload.reviewers.find((r) => r.id === 'rev-it1814-doom-vault');
    assert.ok(doomVault, 'Seeded Doom Vault must be included in backup');
    assert.equal(doomVault.questions.length, 30);

    // Zero password hashes anywhere in the backup JSON
    assertNoSecretKeysDeep(payload, ['distributionPasswordHash', 'passwordHash']);
    assert.ok(!adminBackup.text.includes('distributionPasswordHash'));
    assert.ok(!adminBackup.text.includes('passwordHash'));
  });

  it('g. POST /api/reviewers/:id/score rejects invalid scores (400) and persists valid best scores', async () => {
    const revId = 'rev-it1814-doom-vault'; // 30 questions

    // Invalid payloads -> 400
    const badPayloads = [
      { score: -1, total: 30 },
      { score: 31, total: 30 },
      { score: 10, total: 29 },
      { score: 10.5, total: 30 },
      { score: '20', total: 30 },
      {}
    ];
    for (const payload of badPayloads) {
      const res = await apiFetch(baseUrl, `/api/reviewers/${revId}/score`, {
        method: 'POST',
        cookie: adminCookie,
        body: payload
      });
      assert.equal(res.status, 400, `Expected 400 for payload ${JSON.stringify(payload)}, got ${res.status}`);
    }

    // Valid first score -> 200 and saved
    const first = await apiFetch(baseUrl, `/api/reviewers/${revId}/score`, {
      method: 'POST',
      cookie: adminCookie,
      body: { score: 24, total: 30 }
    });
    assert.equal(first.status, 200);
    assert.equal(first.json.bestScore.score, 24);
    assert.equal(first.json.bestScore.total, 30);
    assert.equal(first.json.bestScore.pct, 80);

    // Lower score does not overwrite higher best score
    const lower = await apiFetch(baseUrl, `/api/reviewers/${revId}/score`, {
      method: 'POST',
      cookie: adminCookie,
      body: { score: 12, total: 30 }
    });
    assert.equal(lower.status, 200);
    assert.equal(lower.json.bestScore.score, 24);
    assert.equal(lower.json.bestScore.pct, 80);

    // Higher score replaces best score
    const higher = await apiFetch(baseUrl, `/api/reviewers/${revId}/score`, {
      method: 'POST',
      cookie: adminCookie,
      body: { score: 29, total: 30 }
    });
    assert.equal(higher.status, 200);
    assert.equal(higher.json.bestScore.score, 29);
    assert.equal(higher.json.bestScore.pct, 97);
  });
});

describe('h. storage/db.js updateDB rollback safety', () => {
  it('rolls back in-memory cache and disk state when persistence throws, and stays healthy afterward', async () => {
    const prevSupabaseUrl = process.env.SUPABASE_URL;
    const prevSupabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    process.env.SUPABASE_URL = '';
    process.env.SUPABASE_SERVICE_ROLE_KEY = '';

    // Clear module cache for env/db to guarantee clean local-mode initialization
    delete require.cache[require.resolve('../config/env')];
    delete require.cache[require.resolve('../storage/db')];

    const { initDB, loadDB, updateDB } = require('../storage/db');
    await initDB();

    const snapshotBefore = JSON.parse(JSON.stringify(loadDB()));
    const diskBefore = fs.readFileSync(DB_FILE, 'utf8');

    const originalWriteFileSync = fs.writeFileSync;
    fs.writeFileSync = () => {
      throw new Error('EIO: simulated disk persistence failure');
    };

    try {
      await assert.rejects(
        () =>
          updateDB((draft) => {
            draft.users.push({
              id: 'usr-should-rollback',
              username: 'ghost',
              displayName: 'Ghost',
              passwordHash: 'x',
              role: 'user',
              status: 'approved'
            });
          }),
        /simulated disk persistence failure/
      );
    } finally {
      fs.writeFileSync = originalWriteFileSync;
    }

    // In-memory state and on-disk JSON must remain untouched
    assert.deepEqual(loadDB(), snapshotBefore);
    assert.equal(fs.readFileSync(DB_FILE, 'utf8'), diskBefore);

    // No dangling .tmp files
    const leftoverTmps = fs.readdirSync(DATA_DIR).filter((f) => f.endsWith('.tmp'));
    assert.deepEqual(leftoverTmps, []);

    // Subsequent writes succeed normally (write queue recovered)
    await updateDB((draft) => {
      draft.scores['__rollback_test__'] = { ok: true };
    });
    assert.deepEqual(loadDB().scores['__rollback_test__'], { ok: true });

    // Restore env vars
    if (prevSupabaseUrl === undefined) delete process.env.SUPABASE_URL;
    else process.env.SUPABASE_URL = prevSupabaseUrl;
    if (prevSupabaseKey === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    else process.env.SUPABASE_SERVICE_ROLE_KEY = prevSupabaseKey;
  });
});

describe('i. Frontend Static & Security Checks', () => {
  const publicJsDir = path.join(ROOT_DIR, 'public', 'js');
  const jsFiles = fs.readdirSync(publicJsDir).filter((f) => f.endsWith('.js')).sort();

  it('all public/js/*.js ES modules parse cleanly with node --check', () => {
    assert.ok(jsFiles.length >= 8);
    for (const file of jsFiles) {
      const fullPath = path.join(publicJsDir, file);
      assert.doesNotThrow(() => {
        execFileSync(process.execPath, ['--check', '--experimental-default-type=module', fullPath], {
          stdio: 'pipe'
        });
      }, `Syntax check failed for public/js/${file}`);
    }
  });

  it('offline HTML export script escaping in public/js/quiz.js neutralizes <, >, </script, U+2028, and U+2029', () => {
    const quizSrc = fs.readFileSync(path.join(publicJsDir, 'quiz.js'), 'utf8');

    // Verify all 4 required escape replacements exist in quiz.js
    assert.ok(quizSrc.includes(".replace(/</g, '\\\\u003c')"), 'quiz.js must escape < as \\u003c');
    assert.ok(quizSrc.includes(".replace(/>/g, '\\\\u003e')"), 'quiz.js must escape > as \\u003e');
    assert.ok(quizSrc.includes(".replace(/\\u2028/g, '\\\\u2028')"), 'quiz.js must escape U+2028');
    assert.ok(quizSrc.includes(".replace(/\\u2029/g, '\\\\u2029')"), 'quiz.js must escape U+2029');
    assert.ok(quizSrc.includes("'<' + '/script>"), 'quiz.js must split closing script tag literal');
    assert.equal(/<\/script>/i.test(quizSrc), false, 'quiz.js must not embed a raw </script> literal');

    // Execute the exact escaping pipeline on a hostile XSS/line-separator payload
    const hostileQuestions = [
      {
        number: 1,
        question: 'Breakout </script><script>alert("xss")</script>\u2028line\u2029sep',
        options: {
          A: '<img src=x onerror=alert(1)>',
          B: 'a > b && b < c',
          C: '<!-- comment -->',
          D: 'normal'
        },
        answer: 'A'
      }
    ];

    const escaped = JSON.stringify(hostileQuestions)
      .replace(/</g, '\\u003c')
      .replace(/>/g, '\\u003e')
      .replace(/\u2028/g, '\\u2028')
      .replace(/\u2029/g, '\\u2029');

    assert.ok(!escaped.includes('<'), 'Escaped payload must contain zero raw < characters');
    assert.ok(!escaped.includes('>'), 'Escaped payload must contain zero raw > characters');
    assert.ok(!/<\/script/i.test(escaped), 'Escaped payload must contain zero raw </script sequences');
    assert.ok(!escaped.includes('\u2028'), 'Escaped payload must contain zero raw U+2028 characters');
    assert.ok(!escaped.includes('\u2029'), 'Escaped payload must contain zero raw U+2029 characters');

    // Verify escaped string remains valid JS & round-trips identically
    const parsedBack = new Function(`return (${escaped});`)();
    assert.deepEqual(parsedBack, hostileQuestions);

    // Also verify the embedded offline <script> lines in quiz.js compile cleanly as JS
    const scriptBlockMatch = quizSrc.match(
      /'<div id="app"><\/div><script>',([\s\S]*?)'<' \+ '\/script><\/body><\/html>'/
    );
    assert.ok(scriptBlockMatch, 'Could not locate offline export embedded script in quiz.js');
    const embeddedLines = scriptBlockMatch[1]
      .split('\n')
      .map((line) => line.trim().replace(/,$/, ''))
      .filter(Boolean)
      .map((expr) => {
        if (expr.includes('${qJson}')) {
          return expr.slice(1, -1).replace('${qJson}', escaped);
        }
        return new Function(`return (${expr});`)();
      });
    assert.doesNotThrow(() => new Function(embeddedLines.join('\n')), 'Offline export embedded script must parse cleanly');

    // Verify offline export markup includes Normal/Random order controls and no stale Shuffle button
    assert.ok(quizSrc.includes('id="btn-normal"'), 'Offline export must include Normal Order button');
    assert.ok(quizSrc.includes('id="btn-random"'), 'Offline export must include Random Order button');
    assert.ok(quizSrc.includes('id="btn-study"'), 'Offline export must include Study Mode button');
    assert.ok(quizSrc.includes('id="btn-reset"'), 'Offline export must include Reset button');
    assert.equal(quizSrc.includes('id="btn-shuffle"'), false, 'Offline export must not contain legacy btn-shuffle');

    // Behaviorally run the extracted offline script in a minimal fake DOM harness
    const sampleOfflineQuestions = [
      {
        number: 10,
        question: 'First </script><img src=x onerror=alert(1)>',
        options: { A: 'Alpha <1>', B: 'Beta', C: 'Gamma', D: 'Delta' },
        answer: 'A'
      },
      {
        number: 20,
        question: 'Second question',
        options: { A: 'One', B: 'Two', C: 'Three', D: 'Four' },
        answer: 'B'
      },
      {
        number: 30,
        question: 'Third question',
        options: { A: 'Red', B: 'Green', C: 'Blue', D: 'Gold' },
        answer: 'C'
      }
    ];
    const escapedSample = JSON.stringify(sampleOfflineQuestions)
      .replace(/</g, '\\u003c')
      .replace(/>/g, '\\u003e')
      .replace(/\u2028/g, '\\u2028')
      .replace(/\u2029/g, '\\u2029');

    const runnableLines = scriptBlockMatch[1]
      .split('\n')
      .map((line) => line.trim().replace(/,$/, ''))
      .filter(Boolean)
      .map((expr) => {
        if (expr.includes('${qJson}')) {
          return expr.slice(1, -1).replace('${qJson}', escapedSample);
        }
        return new Function(`return (${expr});`)();
      });

    function createFakeEl(tag = 'div', id = '') {
      const classes = new Set();
      const el = {
        tagName: tag.toUpperCase(),
        id,
        children: [],
        textContent: '',
        disabled: false,
        onclick: null,
        get className() {
          return [...classes].join(' ');
        },
        set className(val) {
          classes.clear();
          String(val || '').split(/\s+/).filter(Boolean).forEach((c) => classes.add(c));
        },
        set innerHTML(val) {
          if (val === '') this.children = [];
        },
        classList: {
          add: (...names) => names.forEach((n) => classes.add(n)),
          remove: (...names) => names.forEach((n) => classes.delete(n)),
          contains: (name) => classes.has(name),
          toggle: (name, force) => {
            if (force === undefined) {
              if (classes.has(name)) classes.delete(name);
              else classes.add(name);
            } else if (force) {
              classes.add(name);
            } else {
              classes.delete(name);
            }
          }
        },
        appendChild(child) {
          this.children.push(child);
          return child;
        }
      };
      return el;
    }

    const fakeElements = {
      app: createFakeEl('div', 'app'),
      sc: createFakeEl('span', 'sc'),
      'btn-normal': createFakeEl('button', 'btn-normal'),
      'btn-random': createFakeEl('button', 'btn-random'),
      'btn-study': createFakeEl('button', 'btn-study'),
      'btn-reset': createFakeEl('button', 'btn-reset')
    };
    const fakeDocument = {
      getElementById: (id) => fakeElements[id] || null,
      createElement: (tag) => createFakeEl(tag)
    };

    new Function('document', runnableLines.join('\n'))(fakeDocument);

    // Initial state: Normal Order with original question numbers (10, 20, 30)
    assert.ok(fakeElements['btn-normal'].classList.contains('primary'));
    assert.ok(!fakeElements['btn-random'].classList.contains('gold'));
    assert.equal(fakeElements.app.children.length, 3);
    assert.ok(fakeElements.app.children[0].children[0].textContent.startsWith('10. First '));
    assert.ok(fakeElements.sc.textContent.includes('Normal Order'));

    // Answer question 1 incorrectly (click option B -> index 2 child) and verify inline feedback
    fakeElements.app.children[0].children[2].onclick();
    const firstCardChildren = fakeElements.app.children[0].children;
    const feedbackEl = firstCardChildren[firstCardChildren.length - 1];
    assert.ok(feedbackEl.classList.contains('fb') && feedbackEl.classList.contains('no'));
    assert.ok(feedbackEl.textContent.includes('Incorrect'));
    assert.ok(feedbackEl.textContent.includes('Alpha <1>'));

    // Switch to Random Order -> sequential anti-memorization numbering 1..3
    fakeElements['btn-random'].onclick();
    assert.ok(fakeElements['btn-random'].classList.contains('gold'));
    assert.ok(fakeElements.sc.textContent.includes('Random Order'));
    assert.ok(fakeElements.app.children[0].children[0].textContent.startsWith('1. '));
    assert.ok(fakeElements.app.children[1].children[0].textContent.startsWith('2. '));
    assert.ok(fakeElements.app.children[2].children[0].textContent.startsWith('3. '));

    // Reset in Random Order reshuffles with a non-repeating first question
    const firstBeforeReset = fakeElements.app.children[0].children[0].textContent;
    fakeElements['btn-reset'].onclick();
    const firstAfterReset = fakeElements.app.children[0].children[0].textContent;
    assert.notEqual(firstAfterReset, firstBeforeReset, 'Offline Reset in Random Order must not repeat the first question');

    // Switch back to Normal Order restores original question numbers
    fakeElements['btn-normal'].onclick();
    assert.ok(fakeElements['btn-normal'].classList.contains('primary'));
    assert.ok(fakeElements.app.children[0].children[0].textContent.startsWith('10. First '));
  });

  it('Quiz QoL controls, state persistence, flagging/drill gating, timer cleanup, and no stale btn-shuffle-quiz', () => {
    const html = fs.readFileSync(path.join(ROOT_DIR, 'public', 'index.html'), 'utf8');
    const stateSrc = fs.readFileSync(path.join(publicJsDir, 'state.js'), 'utf8');
    const quizSrc = fs.readFileSync(path.join(publicJsDir, 'quiz.js'), 'utf8');

    // Required Quiz QoL DOM IDs exist in index.html
    for (const requiredId of [
      'btn-order-normal',
      'btn-order-random',
      'btn-auto-next',
      'btn-review-flagged',
      'quiz-timer'
    ]) {
      assert.ok(
        new RegExp(`id=["']${requiredId}["']`).test(html),
        `public/index.html must contain #${requiredId}`
      );
    }

    // Legacy btn-shuffle-quiz must be completely removed from HTML and all frontend JS
    assert.equal(html.includes('btn-shuffle-quiz'), false, 'public/index.html must not reference btn-shuffle-quiz');
    for (const file of jsFiles) {
      const src = fs.readFileSync(path.join(publicJsDir, file), 'utf8');
      assert.equal(src.includes('btn-shuffle-quiz'), false, `public/js/${file} must not reference btn-shuffle-quiz`);
    }

    // State & localStorage persistence keys for order mode and Auto-Next
    assert.ok(stateSrc.includes('syntax3b_quiz_order'), 'state.js must persist quiz order preference');
    assert.ok(stateSrc.includes('syntax3b_auto_next'), 'state.js must persist auto-next preference');
    assert.ok(stateSrc.includes('flaggedQuestions'), 'state.js must track flaggedQuestions');
    assert.ok(stateSrc.includes('drillMode'), 'state.js must track drillMode');
    assert.ok(stateSrc.includes('quizElapsedSec'), 'state.js must track quizElapsedSec');

    // Quiz player features: order modes, auto-next, flagging, Review Flagged drill, inline feedback, timer cleanup, score gating
    assert.ok(quizSrc.includes('btn-order-normal') && quizSrc.includes('btn-order-random'));
    assert.ok(quizSrc.includes('btn-auto-next') && quizSrc.includes('clearAutoNextTimer'));
    assert.ok(quizSrc.includes('toggleFlagForOrigIndex') && quizSrc.includes('startFlaggedDrill'));
    assert.ok(quizSrc.includes('btn-review-flagged') && quizSrc.includes('btn-review-flagged-summary'));
    assert.ok(quizSrc.includes('q-feedback correct') && quizSrc.includes('q-feedback wrong'));
    assert.ok(quizSrc.includes('quiz-timer') && quizSrc.includes('stopQuizTimer') && quizSrc.includes('resetAndStartQuizTimer'));
    assert.ok(quizSrc.includes('app:session-expired'), 'quiz.js must stop timers on session expiry');
    assert.ok(
      quizSrc.includes('!isDrillRun() && items.length === totalOriginal'),
      'Score submission must be gated to full non-drill attempts'
    );
    assert.ok(
      quizSrc.includes('prevFirstOrig') && quizSrc.includes('Original #'),
      'quiz.js must prevent repeating first question on random reshuffle and use anti-memorization numbering'
    );
  });

  it('UX polish controls: Next Unanswered, in-quiz search, streak, library sort/counts, password toggles, creator dup-check, and progress key consistency', () => {
    const html = fs.readFileSync(path.join(ROOT_DIR, 'public', 'index.html'), 'utf8');
    const css = fs.readFileSync(path.join(ROOT_DIR, 'public', 'css', 'doom-theme.css'), 'utf8');
    const quizSrc = fs.readFileSync(path.join(publicJsDir, 'quiz.js'), 'utf8');
    const librarySrc = fs.readFileSync(path.join(publicJsDir, 'library.js'), 'utf8');
    const authSrc = fs.readFileSync(path.join(publicJsDir, 'auth.js'), 'utf8');
    const creatorSrc = fs.readFileSync(path.join(publicJsDir, 'creator.js'), 'utf8');

    // 1. Required polish DOM IDs exist in index.html
    for (const requiredId of [
      'btn-next-unanswered',
      'quiz-search-wrap',
      'quiz-search',
      'sort-library'
    ]) {
      assert.ok(
        new RegExp(`id=["']${requiredId}["']`).test(html),
        `public/index.html must contain #${requiredId}`
      );
    }

    // 2. Every .password-toggle[data-toggle-pass] targets an existing password input in index.html
    const toggleMatches = [
      ...html.matchAll(/<button[^>]*class=["'][^"']*\bpassword-toggle\b[^"']*["'][^>]*data-toggle-pass=["']([^"']+)["'][^>]*>/g)
    ];
    const toggleTargets = toggleMatches.map((m) => m[1]);
    const expectedTargets = [
      'login-password',
      'reg-password',
      'unlock-password-input',
      'cur-password',
      'new-password',
      'confirm-new-password',
      'admin-new-password',
      'admin-reset-pass-input'
    ];
    assert.deepEqual(
      toggleTargets.slice().sort(),
      expectedTargets.slice().sort(),
      `Expected all 8 password-toggle targets, got: ${JSON.stringify(toggleTargets)}`
    );
    for (const targetId of toggleTargets) {
      assert.ok(
        new RegExp(`<input[^>]*type=["']password["'][^>]*id=["']${targetId}["']|<input[^>]*id=["']${targetId}["'][^>]*type=["']password["']`).test(html),
        `data-toggle-pass="${targetId}" must target an <input type="password" id="${targetId}">`
      );
    }

    // Auth toggle delegation and modal/tab reset to type="password"
    assert.ok(authSrc.includes('button.password-toggle[data-toggle-pass]'), 'auth.js must delegate .password-toggle clicks');
    assert.ok(authSrc.includes('resetPasswordFields'), 'auth.js must reset password fields on modal/tab transitions');
    assert.ok(authSrc.includes("'unlock-modal'") && authSrc.includes("'password-modal'"), 'auth.js must observe unlock and password modals for reset');

    // 3. localStorage progress key & schema consistency between quiz.js and library.js
    assert.ok(
      quizSrc.includes("STORAGE_KEY_PROG_PREFIX = 'syntax3b_prog_'") &&
        quizSrc.includes('${STORAGE_KEY_PROG_PREFIX}${userId}_${reviewerId}'),
      'quiz.js must use syntax3b_prog_${userId}_${reviewerId} progress key'
    );
    assert.ok(
      librarySrc.includes('`syntax3b_prog_${userId}_${rev.id}`') &&
        librarySrc.includes('`syntax3b_prog_${userId}_${reviewerId}`'),
      'library.js must use matching syntax3b_prog_${userId}_${reviewerId} progress key'
    );
    for (const field of ['questionCount', 'itemSpecs', 'userAnswers']) {
      assert.ok(quizSrc.includes(field), `quiz.js progress schema must include ${field}`);
      assert.ok(librarySrc.includes(field), `library.js progress reader must validate ${field}`);
    }
    assert.ok(quizSrc.includes('saveQuizProgress') && quizSrc.includes('loadQuizProgress') && quizSrc.includes('clearQuizProgress'));
    assert.ok(librarySrc.includes('Resume Reviewer') && librarySrc.includes('In Progress:'));

    // 4. Quiz Next Unanswered, streak pill, in-quiz search
    assert.ok(quizSrc.includes('btn-next-unanswered') && quizSrc.includes('findNextUnansweredIndex'));
    assert.ok(quizSrc.includes('quiz-streak-pill') && quizSrc.includes('answerStreak'));
    assert.ok(quizSrc.includes('quiz-search-wrap') && quizSrc.includes('quiz-search') && quizSrc.includes('No matching questions.'));

    // 5. Library sort options & live tab counts
    assert.ok(librarySrc.includes('sort-library'));
    assert.ok(librarySrc.includes('Admin Distributed Vault (${state.distributedReviewers.length})'));
    assert.ok(librarySrc.includes('My Personal Library (${state.myReviewers.length})'));

    // 6. Creator duplicate-question warning & CSS polish primitives
    assert.ok(creatorSrc.includes('countDuplicateQuestions') && creatorSrc.includes('warnIfDuplicateQuestions'));
    assert.ok(css.includes('.password-toggle') && css.includes('.quiz-streak-pill') && css.includes('prefers-reduced-motion'));
  });

  it('responsive Phone/Tablet/PC UI checks: favicon, new DOM hooks, admin data-label cards, and CSS breakpoints', () => {
    const html = fs.readFileSync(path.join(ROOT_DIR, 'public', 'index.html'), 'utf8');
    const css = fs.readFileSync(path.join(ROOT_DIR, 'public', 'css', 'doom-theme.css'), 'utf8');
    const faviconPath = path.join(ROOT_DIR, 'public', 'favicon.svg');
    const librarySrc = fs.readFileSync(path.join(publicJsDir, 'library.js'), 'utf8');
    const quizSrc = fs.readFileSync(path.join(publicJsDir, 'quiz.js'), 'utf8');
    const mainSrc = fs.readFileSync(path.join(publicJsDir, 'main.js'), 'utf8');
    const adminSrc = fs.readFileSync(path.join(publicJsDir, 'admin.js'), 'utf8');

    // 1. Favicon exists, is valid SVG, and is linked in index.html
    assert.ok(fs.existsSync(faviconPath), 'public/favicon.svg must exist');
    const faviconSvg = fs.readFileSync(faviconPath, 'utf8').trim();
    assert.ok(
      faviconSvg.startsWith('<svg') && faviconSvg.endsWith('</svg>') && faviconSvg.includes('viewBox='),
      'public/favicon.svg must be valid SVG markup'
    );
    assert.ok(
      /<link[^>]*rel=["']icon["'][^>]*href=["']\/favicon\.svg["'][^>]*>/i.test(html),
      'public/index.html must reference /favicon.svg'
    );

    // 2. Zero duplicate DOM IDs in public/index.html
    const allHtmlIds = [...html.matchAll(/(?<![A-Za-z0-9_-])id=["']([^"']+)["']/g)].map((m) => m[1]);
    const seenIds = new Set();
    const duplicateIds = [];
    for (const id of allHtmlIds) {
      if (seenIds.has(id)) duplicateIds.push(id);
      seenIds.add(id);
    }
    assert.deepEqual(duplicateIds, [], `Found duplicate DOM IDs in public/index.html: ${JSON.stringify(duplicateIds)}`);

    // 3. New responsive hooks exist in index.html and are wired in library.js, quiz.js, and main.js
    for (const hookId of ['library-stats', 'btn-toggle-pills', 'btn-scroll-top']) {
      assert.ok(
        new RegExp(`id=["']${hookId}["']`).test(html),
        `public/index.html must contain #${hookId}`
      );
    }
    assert.ok(
      librarySrc.includes("getElementById('library-stats')") && librarySrc.includes('renderLibraryStats'),
      'public/js/library.js must wire #library-stats via renderLibraryStats()'
    );
    assert.ok(
      quizSrc.includes("getElementById('btn-toggle-pills')") &&
        quizSrc.includes('syncPillsCollapse') &&
        quizSrc.includes('collapsed-mobile'),
      'public/js/quiz.js must wire #btn-toggle-pills and .collapsed-mobile'
    );
    assert.ok(
      mainSrc.includes("getElementById('btn-scroll-top')"),
      'public/js/main.js must wire #btn-scroll-top'
    );

    // 4. admin.js includes data-label attributes on all 6 table cells for mobile stacked cards
    for (const label of ['Display Name', 'Username', 'Role', 'Status', 'Reviewers', 'Actions']) {
      assert.ok(
        adminSrc.includes(`data-label="${label}"`),
        `public/js/admin.js must include data-label="${label}" on user table cells`
      );
    }

    // 5. Responsive CSS breakpoints, zero-overflow grid, custom select arrow suppression, and mobile hooks
    for (const bp of ['640px', '720px', '960px']) {
      assert.ok(css.includes(bp), `public/css/doom-theme.css must define ${bp} responsive breakpoint`);
    }
    assert.ok(
      css.includes('minmax(min(100%,'),
      'public/css/doom-theme.css must use zero-overflow minmax(min(100%, ...) grid sizing'
    );
    assert.ok(
      css.includes('appearance: none') && css.includes('select::picker-icon'),
      'public/css/doom-theme.css must suppress native <select> arrows via appearance: none and select::picker-icon'
    );
    assert.ok(
      css.includes('.collapsed-mobile') && css.includes('attr(data-label)'),
      'public/css/doom-theme.css must style .collapsed-mobile and mobile admin card attr(data-label)'
    );
  });

  it('every getElementById(...) ID in public/js/*.js exists in public/index.html or is dynamically generated in JS, and all module imports resolve', () => {
    const html = fs.readFileSync(path.join(ROOT_DIR, 'public', 'index.html'), 'utf8');
    const htmlIds = new Set(
      [...html.matchAll(/(?<![A-Za-z0-9_-])id=["']([^"']+)["']/g)].map((m) => m[1])
    );

    const dynamicJsIds = new Set();
    const refs = [];
    const exportsByFile = new Map();
    const imports = [];

    for (const file of jsFiles) {
      const src = fs.readFileSync(path.join(publicJsDir, file), 'utf8');

      // No lingering browser alert() dialogs
      assert.equal(/\balert\s*\(/.test(src), false, `Found blocking alert() in public/js/${file}`);

      // Dynamic IDs assigned via id="..." in template strings or .id = '...'
      for (const m of src.matchAll(/(?<![A-Za-z0-9_-])id\s*=\s*["']([^"']+)["']|\.id\s*=\s*["']([^"']+)["']/g)) {
        dynamicJsIds.add(m[1] || m[2]);
      }

      // All static getElementById('...') / getElementById("...") calls
      for (const m of src.matchAll(/getElementById\(\s*(['"])([^'"]+)\1\s*\)/g)) {
        refs.push({ file, id: m[2] });
      }

      // Track ES module exports & relative imports
      const fileExports = new Set();
      for (const m of src.matchAll(/export\s+(?:async\s+)?(?:function|const|let|var|class)\s+([A-Za-z0-9_$]+)/g)) {
        fileExports.add(m[1]);
      }
      exportsByFile.set(file, fileExports);

      for (const m of src.matchAll(/import\s*\{([^}]+)\}\s*from\s*['"]\.\/([^'"]+)['"]/g)) {
        const names = m[1]
          .split(',')
          .map((s) => s.trim().split(/\s+as\s+/)[0])
          .filter(Boolean);
        imports.push({ file, from: m[2], names });
      }
    }

    assert.ok(refs.length > 0, 'Expected getElementById references in frontend JS');

    const missingIds = refs.filter((r) => !htmlIds.has(r.id) && !dynamicJsIds.has(r.id));
    assert.deepEqual(missingIds, [], `Found missing DOM IDs: ${JSON.stringify(missingIds)}`);

    const brokenImports = [];
    for (const imp of imports) {
      const targetExports = exportsByFile.get(imp.from);
      for (const name of imp.names) {
        if (!targetExports || !targetExports.has(name)) {
          brokenImports.push({ file: imp.file, from: imp.from, missing: name });
        }
      }
    }
    assert.deepEqual(brokenImports, [], `Found broken ES module imports: ${JSON.stringify(brokenImports)}`);
  });
});
