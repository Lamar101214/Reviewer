const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const ROOT_DIR = path.resolve(__dirname, '..');

const TEST_ADMIN_USERNAME = 'admin';
const TEST_ADMIN_PASSWORD = 'TestPlatformAdmin!2026';
const TEST_SESSION_SECRET = 'test-platform-isolated-session-secret-9876543210fedcba';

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

async function startIsolatedServer(dataDir) {
  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  let stdout = '';
  let stderr = '';

  const childEnv = {
    ...process.env,
    PORT: String(port),
    NODE_ENV: 'test',
    DATA_DIR: dataDir,
    ADMIN_USERNAME: TEST_ADMIN_USERNAME,
    ADMIN_PASSWORD: TEST_ADMIN_PASSWORD,
    SESSION_SECRET: TEST_SESSION_SECRET,
    SUPABASE_URL: '',
    SUPABASE_SERVICE_ROLE_KEY: ''
  };

  const child = spawn(process.execPath, [path.join(ROOT_DIR, 'server.js')], {
    cwd: ROOT_DIR,
    env: childEnv,
    stdio: ['ignore', 'pipe', 'pipe']
  });

  child.stdout.on('data', (chunk) => {
    stdout += chunk.toString('utf8');
  });
  child.stderr.on('data', (chunk) => {
    stderr += chunk.toString('utf8');
  });

  await waitForServerReady(baseUrl, child);
  return {
    child,
    baseUrl,
    getStdout: () => stdout,
    getStderr: () => stderr
  };
}

function makeSampleQuestions(prefix = 'Q', count = 6) {
  const list = [];
  for (let i = 1; i <= count; i++) {
    list.push({
      number: i,
      question: `${prefix} question #${i}`,
      options: {
        A: `${prefix} choice A${i}`,
        B: `${prefix} choice B${i}`,
        C: `${prefix} choice C${i}`,
        D: `${prefix} choice D${i}`
      },
      answer: ['A', 'B', 'C', 'D'][(i - 1) % 4]
    });
  }
  return list;
}

function assertNoForbiddenKeysDeep(value, forbiddenKeys, currentPath = '$') {
  if (Array.isArray(value)) {
    value.forEach((item, idx) =>
      assertNoForbiddenKeysDeep(item, forbiddenKeys, `${currentPath}[${idx}]`)
    );
    return;
  }
  if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      assert.ok(
        !forbiddenKeys.includes(k),
        `Forbidden field "${k}" leaked at ${currentPath}.${k}`
      );
      assertNoForbiddenKeysDeep(v, forbiddenKeys, `${currentPath}.${k}`);
    }
  }
}

describe('Multi-Section Platform Integration & Security Suite', () => {
  let testDataDir = '';
  let testDbFile = '';
  let serverHandle = null;
  let baseUrl = '';

  let adminCookie = '';
  let adminUserId = '';
  let officer3BCookie = '';
  let officer3BId = '';
  let studentACookie = '';
  let studentAId = '';
  let creator2ACookie = '';
  let studentBCookie = '';
  let studentBId = '';
  let studentCCookie = '';

  let sec3B = null;
  let rev3B = null;

  before(async () => {
    testDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'syntax-error-platform-test-'));
    testDbFile = path.join(testDataDir, 'db.json');
    serverHandle = await startIsolatedServer(testDataDir);
    baseUrl = serverHandle.baseUrl;
  });

  after(async () => {
    if (serverHandle) {
      await stopChildProcess(serverHandle.child);
      serverHandle = null;
    }
    if (testDataDir && fs.existsSync(testDataDir)) {
      fs.rmSync(testDataDir, { recursive: true, force: true });
    }
  });

  it('a. Multi-Section & Multi-School Isolation, Safe Section Deletion, and Platform Settings', async () => {
    // 1. Platform Admin logs in
    const adminLogin = await apiFetch(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { username: TEST_ADMIN_USERNAME, password: TEST_ADMIN_PASSWORD }
    });
    assert.equal(adminLogin.status, 200);
    assert.equal(adminLogin.json.user.role, 'admin');
    adminCookie = adminLogin.cookieInfo.pair;
    adminUserId = adminLogin.json.user.id;

    // 2. Register users: 3B Officer, Student A, 2A Creator, Student B (outsider), Student C (3B classmate)
    const regOfficer = await apiFetch(baseUrl, '/api/auth/register', {
      method: 'POST',
      body: { username: 'officer_3b', displayName: 'Officer ThreeBee', password: 'OfficerPass123!' }
    });
    assert.equal(regOfficer.status, 201);
    officer3BCookie = regOfficer.cookieInfo.pair;
    officer3BId = regOfficer.json.user.id;

    const regStudentA = await apiFetch(baseUrl, '/api/auth/register', {
      method: 'POST',
      body: { username: 'student_a', displayName: 'Student Alpha', password: 'StudentAPass123!' }
    });
    assert.equal(regStudentA.status, 201);
    studentACookie = regStudentA.cookieInfo.pair;
    studentAId = regStudentA.json.user.id;

    const regCreator2A = await apiFetch(baseUrl, '/api/auth/register', {
      method: 'POST',
      body: { username: 'creator_2a', displayName: 'Creator TwoA', password: 'CreatorPass123!' }
    });
    assert.equal(regCreator2A.status, 201);
    creator2ACookie = regCreator2A.cookieInfo.pair;

    const regStudentB = await apiFetch(baseUrl, '/api/auth/register', {
      method: 'POST',
      body: { username: 'student_b', displayName: 'Student Bravo', password: 'StudentBPass123!' }
    });
    assert.equal(regStudentB.status, 201);
    studentBCookie = regStudentB.cookieInfo.pair;
    studentBId = regStudentB.json.user.id;

    const regStudentC = await apiFetch(baseUrl, '/api/auth/register', {
      method: 'POST',
      body: { username: 'student_c', displayName: 'Student Charlie', password: 'StudentCPass123!' }
    });
    assert.equal(regStudentC.status, 201);
    studentCCookie = regStudentC.cookieInfo.pair;

    // 3. Platform Admin creates BSIT 3B (instant join) & sets announcement
    const create3B = await apiFetch(baseUrl, '/api/sections', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        name: 'BSIT 3B',
        school: 'College of Computer Studies',
        description: 'Official BSIT 3B exam review space',
        requireApproval: false
      }
    });
    assert.equal(create3B.status, 201);
    sec3B = create3B.json.section;
    assert.equal(sec3B.name, 'BSIT 3B');
    assert.equal(sec3B.requireApproval, false);
    assert.ok(typeof sec3B.inviteCode === 'string' && sec3B.inviteCode.length >= 6);

    const ann3B = await apiFetch(baseUrl, `/api/sections/${encodeURIComponent(sec3B.id)}`, {
      method: 'PATCH',
      cookie: adminCookie,
      body: { announcement: 'Finals week starts Monday at 8:00 AM!' }
    });
    assert.equal(ann3B.status, 200);
    assert.equal(ann3B.json.section.announcement, 'Finals week starts Monday at 8:00 AM!');

    // 4. Regular user creates BSCS 2A (Other School, requireApproval: true)
    const create2A = await apiFetch(baseUrl, '/api/sections', {
      method: 'POST',
      cookie: creator2ACookie,
      body: {
        name: 'BSCS 2A',
        school: 'Other School',
        description: 'BSCS 2A private class space',
        requireApproval: true
      }
    });
    assert.equal(create2A.status, 201);
    const sec2A = create2A.json.section;
    assert.equal(sec2A.name, 'BSCS 2A');
    assert.equal(sec2A.school, 'Other School');
    assert.equal(sec2A.requireApproval, true);
    assert.equal(sec2A.myRole, 'officer');
    assert.ok(typeof sec2A.inviteCode === 'string' && sec2A.inviteCode.length >= 6);

    // 5. Officer, Student A, and Student C join BSIT 3B (instant approval); Admin promotes Officer
    const joinOfficer = await apiFetch(baseUrl, '/api/sections/join', {
      method: 'POST',
      cookie: officer3BCookie,
      body: { inviteCode: sec3B.inviteCode }
    });
    assert.equal(joinOfficer.status, 201);
    assert.equal(joinOfficer.json.status, 'approved');

    const promoteOfficer = await apiFetch(
      baseUrl,
      `/api/sections/${encodeURIComponent(sec3B.id)}/members/${encodeURIComponent(officer3BId)}`,
      {
        method: 'PATCH',
        cookie: adminCookie,
        body: { role: 'officer' }
      }
    );
    assert.equal(promoteOfficer.status, 200);
    assert.equal(promoteOfficer.json.member.role, 'officer');

    const joinStudentA = await apiFetch(baseUrl, '/api/sections/join', {
      method: 'POST',
      cookie: studentACookie,
      body: { inviteCode: sec3B.inviteCode }
    });
    assert.equal(joinStudentA.status, 201);
    assert.equal(joinStudentA.json.status, 'approved');

    const joinStudentC = await apiFetch(baseUrl, '/api/sections/join', {
      method: 'POST',
      cookie: studentCCookie,
      body: { inviteCode: sec3B.inviteCode }
    });
    assert.equal(joinStudentC.status, 201);
    assert.equal(joinStudentC.json.status, 'approved');

    // Regular member must NOT see inviteCode in GET /api/sections
    const studentASections = await apiFetch(baseUrl, '/api/sections', { cookie: studentACookie });
    assert.equal(studentASections.status, 200);
    const sa3B = studentASections.json.sections.find((s) => s.id === sec3B.id);
    assert.ok(sa3B, 'Student A must see BSIT 3B in sections');
    assert.equal(sa3B.myRole, 'member');
    assert.equal(sa3B.inviteCode, undefined, 'Regular member must not receive section inviteCode');

    // 6. Student B joins BSCS 2A -> pending -> blocked until creator approves -> approved
    const joinStudentB = await apiFetch(baseUrl, '/api/sections/join', {
      method: 'POST',
      cookie: studentBCookie,
      body: { inviteCode: sec2A.inviteCode }
    });
    assert.equal(joinStudentB.status, 201);
    assert.equal(joinStudentB.json.status, 'pending');

    const pendingSectionsRes = await apiFetch(baseUrl, '/api/sections', { cookie: studentBCookie });
    assert.equal(pendingSectionsRes.status, 200);
    assert.equal(pendingSectionsRes.json.sections.length, 0);
    assert.equal(pendingSectionsRes.json.pendingSections.length, 1);
    assert.equal(pendingSectionsRes.json.pendingSections[0].id, sec2A.id);

    const pendingLbBlocked = await apiFetch(
      baseUrl,
      `/api/sections/${encodeURIComponent(sec2A.id)}/leaderboard`,
      { cookie: studentBCookie }
    );
    assert.equal(pendingLbBlocked.status, 403);

    const approveStudentB = await apiFetch(
      baseUrl,
      `/api/sections/${encodeURIComponent(sec2A.id)}/members/${encodeURIComponent(studentBId)}`,
      {
        method: 'PATCH',
        cookie: creator2ACookie,
        body: { status: 'approved' }
      }
    );
    assert.equal(approveStudentB.status, 200);
    assert.equal(approveStudentB.json.member.status, 'approved');

    const approvedSectionsRes = await apiFetch(baseUrl, '/api/sections', { cookie: studentBCookie });
    assert.equal(approvedSectionsRes.status, 200);
    assert.equal(approvedSectionsRes.json.sections.length, 1);
    assert.equal(approvedSectionsRes.json.sections[0].id, sec2A.id);
    assert.equal(approvedSectionsRes.json.pendingSections.length, 0);

    // 7. Section Officer creates a pinned Finals reviewer inside BSIT 3B
    const rev3BQuestions = makeSampleQuestions('IT301', 6);
    const createRev3B = await apiFetch(baseUrl, '/api/reviewers', {
      method: 'POST',
      cookie: officer3BCookie,
      body: {
        title: 'IT301 Finals Master Reviewer',
        subject: 'Information Assurance',
        sectionId: sec3B.id,
        category: 'Finals',
        isPinned: true,
        questions: rev3BQuestions
      }
    });
    assert.equal(createRev3B.status, 201);
    rev3B = createRev3B.json.reviewer;
    assert.equal(rev3B.sectionId, sec3B.id);
    assert.equal(rev3B.category, 'Finals');
    assert.equal(rev3B.isPinned, true);
    assert.equal(rev3B.questionCount, 6);

    // Regular member Student A cannot author a section reviewer directly inside BSIT 3B
    const memberCreateBlocked = await apiFetch(baseUrl, '/api/reviewers', {
      method: 'POST',
      cookie: studentACookie,
      body: {
        title: 'Unauthorized Section Post',
        subject: 'IT',
        sectionId: sec3B.id,
        questions: makeSampleQuestions('Unauth', 2)
      }
    });
    assert.equal(memberCreateBlocked.status, 403);

    // 8. Student A automatically accesses 3B's reviewer (200) with full questions
    const saFetchRev = await apiFetch(baseUrl, `/api/reviewers/${encodeURIComponent(rev3B.id)}`, {
      cookie: studentACookie
    });
    assert.equal(saFetchRev.status, 200);
    assert.equal(saFetchRev.json.reviewer.id, rev3B.id);
    assert.equal(saFetchRev.json.reviewer.isUnlocked, true);
    assert.deepEqual(saFetchRev.json.reviewer.questions, rev3BQuestions);

    // 9. Outsider Student B (BSCS 2A) gets 403 on 3B's reviewer, leaderboard, members & never sees it in GET /api/reviewers
    const sbRev403 = await apiFetch(baseUrl, `/api/reviewers/${encodeURIComponent(rev3B.id)}`, {
      cookie: studentBCookie
    });
    assert.equal(sbRev403.status, 403);

    const sbLb403 = await apiFetch(
      baseUrl,
      `/api/sections/${encodeURIComponent(sec3B.id)}/leaderboard`,
      { cookie: studentBCookie }
    );
    assert.equal(sbLb403.status, 403);

    const sbMembers403 = await apiFetch(
      baseUrl,
      `/api/sections/${encodeURIComponent(sec3B.id)}/members`,
      { cookie: studentBCookie }
    );
    assert.equal(sbMembers403.status, 403);

    const sbListReviewers = await apiFetch(baseUrl, '/api/reviewers', { cookie: studentBCookie });
    assert.equal(sbListReviewers.status, 200);
    const allSbVisibleIds = [
      ...sbListReviewers.json.myReviewers,
      ...sbListReviewers.json.distributedReviewers,
      ...sbListReviewers.json.sectionReviewers
    ].map((r) => r.id);
    assert.equal(allSbVisibleIds.includes(rev3B.id), false, 'Outsider must never see BSIT 3B reviewer');
    assert.equal(
      sbListReviewers.text.includes('IT301 Finals Master Reviewer'),
      false,
      'Outsider reviewer listing must never leak BSIT 3B reviewer title'
    );

    // 10. Deleting a section preserves ALL reviewers and Q&As intact (sectionId reset to null)
    const rev2AQuestions = makeSampleQuestions('CS2A', 4);
    const createRev2A = await apiFetch(baseUrl, '/api/reviewers', {
      method: 'POST',
      cookie: creator2ACookie,
      body: {
        title: 'CS2A Algorithms Midterm',
        subject: 'Algorithms',
        sectionId: sec2A.id,
        category: 'Midterm',
        isPinned: false,
        questions: rev2AQuestions
      }
    });
    assert.equal(createRev2A.status, 201);
    const rev2AId = createRev2A.json.reviewer.id;

    const del2A = await apiFetch(baseUrl, `/api/sections/${encodeURIComponent(sec2A.id)}`, {
      method: 'DELETE',
      cookie: creator2ACookie
    });
    assert.equal(del2A.status, 200);
    assert.equal(del2A.json.ok, true);

    const preservedRev2A = await apiFetch(baseUrl, `/api/reviewers/${encodeURIComponent(rev2AId)}`, {
      cookie: creator2ACookie
    });
    assert.equal(preservedRev2A.status, 200);
    assert.equal(preservedRev2A.json.reviewer.sectionId, null, 'Deleted section reviewer must reset sectionId to null');
    assert.equal(preservedRev2A.json.reviewer.questions.length, 4);
    assert.deepEqual(preservedRev2A.json.reviewer.questions, rev2AQuestions);

    // 11. Platform Admin settings toggle allowUserSectionCreation false -> blocks regular user (403) -> true re-enables (201)
    const nonAdminSettingsBlocked = await apiFetch(baseUrl, '/api/admin/settings', {
      method: 'PATCH',
      cookie: creator2ACookie,
      body: { allowUserSectionCreation: false }
    });
    assert.equal(nonAdminSettingsBlocked.status, 403);

    const disableCreation = await apiFetch(baseUrl, '/api/admin/settings', {
      method: 'PATCH',
      cookie: adminCookie,
      body: { allowUserSectionCreation: false }
    });
    assert.equal(disableCreation.status, 200);
    assert.equal(disableCreation.json.settings.allowUserSectionCreation, false);

    const blockedCreateSec = await apiFetch(baseUrl, '/api/sections', {
      method: 'POST',
      cookie: creator2ACookie,
      body: { name: 'Blocked Section', school: 'Other School' }
    });
    assert.equal(blockedCreateSec.status, 403);

    const enableCreation = await apiFetch(baseUrl, '/api/admin/settings', {
      method: 'PATCH',
      cookie: adminCookie,
      body: { allowUserSectionCreation: true }
    });
    assert.equal(enableCreation.status, 200);
    assert.equal(enableCreation.json.settings.allowUserSectionCreation, true);

    const reenabledCreateSec = await apiFetch(baseUrl, '/api/sections', {
      method: 'POST',
      cookie: creator2ACookie,
      body: { name: 'BSCS 2B', school: 'Other School', requireApproval: false }
    });
    assert.equal(reenabledCreateSec.status, 201);
    assert.equal(reenabledCreateSec.json.section.name, 'BSCS 2B');
  });

  it('b. Study Attempts, Anti-Spam XP, Daily Cap, Streaks, Weakest Drill & Section Leaderboard Privacy', async () => {
    // 1. Student A realistic study attempt -> positive XP, streak = 1, bestScore updated, weakest returns [0]
    const att1 = await apiFetch(
      baseUrl,
      `/api/reviewers/${encodeURIComponent(rev3B.id)}/attempts`,
      {
        method: 'POST',
        cookie: studentACookie,
        body: {
          mode: 'study',
          answeredCount: 6,
          correctCount: 5,
          totalQuestions: 6,
          durationSeconds: 45,
          missedOrigIndices: [0]
        }
      }
    );
    assert.equal(att1.status, 201);
    assert.ok(att1.json.xpEarned > 0, `Expected positive XP, got ${att1.json.xpEarned}`);
    assert.equal(att1.json.xpEarned, 36); // 6 + 5 + 10 (full-run) + 15 (daily streak bonus)
    assert.equal(att1.json.attempt.throttled, false);
    assert.equal(att1.json.attempt.dailyCapReached, false);
    assert.equal(att1.json.stats.currentStreakDays, 1);
    assert.equal(att1.json.bestScore.score, 5);
    assert.equal(att1.json.bestScore.total, 6);
    assert.equal(att1.json.bestScore.pct, 83);

    const weakestRes = await apiFetch(
      baseUrl,
      `/api/reviewers/${encodeURIComponent(rev3B.id)}/weakest`,
      { cookie: studentACookie }
    );
    assert.equal(weakestRes.status, 200);
    assert.deepEqual(weakestRes.json.weakOrigIndices, [0]);

    // 2. Anti-spam pacing throttle (durationSeconds: 1 for >= 5 questions -> xpEarned === 0)
    const spamAtt = await apiFetch(
      baseUrl,
      `/api/reviewers/${encodeURIComponent(rev3B.id)}/attempts`,
      {
        method: 'POST',
        cookie: studentCCookie,
        body: {
          mode: 'study',
          answeredCount: 6,
          correctCount: 6,
          totalQuestions: 6,
          durationSeconds: 1,
          missedOrigIndices: []
        }
      }
    );
    assert.equal(spamAtt.status, 201);
    assert.equal(spamAtt.json.xpEarned, 0, 'Spam-paced attempt must earn 0 XP');
    assert.equal(spamAtt.json.attempt.throttled, true);
    assert.equal(spamAtt.json.attempt.dailyCapReached, false);

    // Student C follows up with a legitimate exam attempt so 3B has multiple active ranked classmates
    const legitC = await apiFetch(
      baseUrl,
      `/api/reviewers/${encodeURIComponent(rev3B.id)}/attempts`,
      {
        method: 'POST',
        cookie: studentCCookie,
        body: {
          mode: 'exam',
          answeredCount: 6,
          correctCount: 6,
          totalQuestions: 6,
          durationSeconds: 55,
          missedOrigIndices: []
        }
      }
    );
    assert.equal(legitC.status, 201);
    assert.ok(legitC.json.xpEarned > 0);

    // 3. Per-reviewer daily XP cap: 2nd and 3rd attempts today earn XP, 4th earns 0 XP
    const att2 = await apiFetch(
      baseUrl,
      `/api/reviewers/${encodeURIComponent(rev3B.id)}/attempts`,
      {
        method: 'POST',
        cookie: studentACookie,
        body: {
          mode: 'study',
          answeredCount: 6,
          correctCount: 4,
          totalQuestions: 6,
          durationSeconds: 40,
          missedOrigIndices: [0, 2]
        }
      }
    );
    assert.equal(att2.status, 201);
    assert.ok(att2.json.xpEarned > 0);
    assert.equal(att2.json.attempt.dailyCapReached, false);

    const att3 = await apiFetch(
      baseUrl,
      `/api/reviewers/${encodeURIComponent(rev3B.id)}/attempts`,
      {
        method: 'POST',
        cookie: studentACookie,
        body: {
          mode: 'study',
          answeredCount: 6,
          correctCount: 5,
          totalQuestions: 6,
          durationSeconds: 42,
          missedOrigIndices: [0]
        }
      }
    );
    assert.equal(att3.status, 201);
    assert.ok(att3.json.xpEarned > 0);
    assert.equal(att3.json.attempt.dailyCapReached, false);

    const att4 = await apiFetch(
      baseUrl,
      `/api/reviewers/${encodeURIComponent(rev3B.id)}/attempts`,
      {
        method: 'POST',
        cookie: studentACookie,
        body: {
          mode: 'study',
          answeredCount: 6,
          correctCount: 6,
          totalQuestions: 6,
          durationSeconds: 50,
          missedOrigIndices: []
        }
      }
    );
    assert.equal(att4.status, 201);
    assert.equal(att4.json.xpEarned, 0, '4th attempt on same reviewer same day must earn 0 XP');
    assert.equal(att4.json.attempt.dailyCapReached, true);
    assert.equal(att4.json.attempt.throttled, false);
    assert.equal(att4.json.bestScore.pct, 100);

    // 4. Verify GET /api/sections/:3B/leaderboard across all period & sort modes
    const periods = ['week', 'month', 'all'];
    const sorts = ['xp', 'questions', 'mastery', 'streak'];
    const sortFieldMap = {
      xp: 'xp',
      questions: 'questionsReviewed',
      mastery: 'avgMasteryPct',
      streak: 'currentStreakDays'
    };

    for (const period of periods) {
      for (const sort of sorts) {
        const lbRes = await apiFetch(
          baseUrl,
          `/api/sections/${encodeURIComponent(sec3B.id)}/leaderboard?period=${period}&sort=${sort}`,
          { cookie: studentACookie }
        );
        assert.equal(lbRes.status, 200, `Leaderboard failed for period=${period}, sort=${sort}`);
        assert.equal(lbRes.json.period, period);
        assert.equal(lbRes.json.sort, sort);
        assert.ok(Array.isArray(lbRes.json.entries) && lbRes.json.entries.length >= 3);
        assert.ok(lbRes.json.myRank, 'myRank must be populated for section member');
        assert.equal(lbRes.json.myRank.isMe, true);
        assert.equal(lbRes.json.sectionSummary.id, sec3B.id);
        assert.equal(lbRes.json.sectionSummary.name, 'BSIT 3B');
        assert.ok(lbRes.json.sectionSummary.memberCount >= 3);
        assert.ok(lbRes.json.sectionSummary.activeThisPeriod >= 2);
        assert.ok(lbRes.json.sectionSummary.totalQuestionsReviewed >= 36);

        const metric = sortFieldMap[sort];
        for (let i = 1; i < lbRes.json.entries.length; i++) {
          assert.ok(
            lbRes.json.entries[i - 1][metric] >= lbRes.json.entries[i][metric],
            `Leaderboard not sorted descending by ${metric} for period=${period}`
          );
        }
      }
    }

    // Confirm Student A leads BSIT 3B in weekly XP
    const xpLbBeforePrivacy = await apiFetch(
      baseUrl,
      `/api/sections/${encodeURIComponent(sec3B.id)}/leaderboard?period=week&sort=xp`,
      { cookie: studentACookie }
    );
    assert.equal(xpLbBeforePrivacy.json.myRank.rank, 1);
    assert.equal(xpLbBeforePrivacy.json.myRank.xp, 77); // 36 + 20 + 21 + 0

    // 5. Leaderboard privacy opt-out masks Student A as 'Anonymous Reviewer' to other 3B members
    const privacyOptOut = await apiFetch(
      baseUrl,
      `/api/sections/${encodeURIComponent(sec3B.id)}/leaderboard-privacy`,
      {
        method: 'PATCH',
        cookie: studentACookie,
        body: { showOnLeaderboard: false }
      }
    );
    assert.equal(privacyOptOut.status, 200);
    assert.equal(privacyOptOut.json.ok, true);
    assert.equal(privacyOptOut.json.showOnLeaderboard, false);

    // Viewed by classmate Student C: rank #1 (Student A) is masked as Anonymous Reviewer
    const lbViewedByC = await apiFetch(
      baseUrl,
      `/api/sections/${encodeURIComponent(sec3B.id)}/leaderboard?period=week&sort=xp`,
      { cookie: studentCCookie }
    );
    assert.equal(lbViewedByC.status, 200);
    const rank1Entry = lbViewedByC.json.entries[0];
    assert.equal(rank1Entry.rank, 1);
    assert.equal(rank1Entry.xp, 77);
    assert.equal(rank1Entry.displayName, 'Anonymous Reviewer');
    assert.equal(rank1Entry.isAnonymous, true);
    assert.equal(rank1Entry.userId, null);
    assert.equal(rank1Entry.username, null);
    assert.equal(lbViewedByC.text.includes('Student Alpha'), false, 'Masked student real name must not leak');
    assert.equal(lbViewedByC.text.includes('student_a'), false, 'Masked student username must not leak');

    // Viewed by Student A themselves: still sees own name and privacy status
    const lbViewedBySelf = await apiFetch(
      baseUrl,
      `/api/sections/${encodeURIComponent(sec3B.id)}/leaderboard?period=week&sort=xp`,
      { cookie: studentACookie }
    );
    assert.equal(lbViewedBySelf.json.myRank.displayName, 'Student Alpha');
    assert.equal(lbViewedBySelf.json.myRank.showOnLeaderboard, false);
  });

  it('c. Home Dashboard (GET /api/dashboard) returns announcements, stats, safe summaries, leaderboard preview & reports count', async () => {
    const dashA = await apiFetch(
      baseUrl,
      `/api/dashboard?sectionId=${encodeURIComponent(sec3B.id)}`,
      { cookie: studentACookie }
    );
    assert.equal(dashA.status, 200);

    const payload = dashA.json;
    assert.equal(payload.activeSectionId, sec3B.id);
    assert.ok(Array.isArray(payload.announcements) && payload.announcements.length >= 1);
    assert.ok(
      payload.announcements.some(
        (a) => a.sectionId === sec3B.id && a.announcement === 'Finals week starts Monday at 8:00 AM!'
      ),
      'Dashboard must include BSIT 3B announcement'
    );

    // Personal stats
    assert.equal(payload.stats.currentStreakDays, 1);
    assert.equal(payload.stats.totalXp, 77);
    assert.ok(payload.stats.weekQuestionsReviewed >= 24);
    assert.ok(payload.stats.avgMasteryPct >= 80);

    // Pinned & recommended reviewers
    assert.ok(Array.isArray(payload.pinnedReviewers));
    assert.ok(
      payload.pinnedReviewers.some((r) => r.id === rev3B.id && r.isPinned === true),
      'Dashboard must surface pinned BSIT 3B reviewer'
    );
    assert.ok(Array.isArray(payload.recommendedReviewers) && payload.recommendedReviewers.length <= 6);

    // Must NEVER leak full questions or secret hashes in dashboard payload
    assertNoForbiddenKeysDeep(payload, ['questions', 'distributionPasswordHash', 'passwordHash']);

    // Top-5 leaderboard preview
    assert.ok(payload.leaderboardPreview, 'Dashboard must include leaderboardPreview');
    assert.ok(Array.isArray(payload.leaderboardPreview.entries));
    assert.ok(payload.leaderboardPreview.entries.length <= 5);
    assert.equal(payload.leaderboardPreview.sectionSummary.id, sec3B.id);
    assert.equal(payload.leaderboardPreview.myRank.rank, 1);

    // Open reports count starts at 0 for regular member
    assert.equal(payload.openReportsCount, 0);

    // Dashboard leaderboard preview for Student C also enforces Student A's privacy mask
    const dashC = await apiFetch(
      baseUrl,
      `/api/dashboard?sectionId=${encodeURIComponent(sec3B.id)}`,
      { cookie: studentCCookie }
    );
    assert.equal(dashC.status, 200);
    assert.equal(dashC.json.leaderboardPreview.entries[0].displayName, 'Anonymous Reviewer');
  });

  it('d. Question Typo Reporting (routes/reports.routes.js) enforces access & moderator RBAC', async () => {
    // 1. Student A submits a typo report on 3B's reviewer (201)
    const createReport = await apiFetch(baseUrl, '/api/reports', {
      method: 'POST',
      cookie: studentACookie,
      body: {
        reviewerId: rev3B.id,
        questionIndex: 1,
        reason: 'Option B has a typo in the definition of asymmetric encryption.'
      }
    });
    assert.equal(createReport.status, 201);
    const report = createReport.json.report;
    assert.equal(report.reviewerId, rev3B.id);
    assert.equal(report.sectionId, sec3B.id);
    assert.equal(report.questionIndex, 1);
    assert.equal(report.status, 'open');

    // Validation bounds check
    const badReason = await apiFetch(baseUrl, '/api/reports', {
      method: 'POST',
      cookie: studentACookie,
      body: { reviewerId: rev3B.id, questionIndex: 0, reason: 'no' }
    });
    assert.equal(badReason.status, 400);

    // 2. Outsider Student B gets 403 trying to report on 3B's reviewer
    const outsiderReport = await apiFetch(baseUrl, '/api/reports', {
      method: 'POST',
      cookie: studentBCookie,
      body: {
        reviewerId: rev3B.id,
        questionIndex: 0,
        reason: 'Outsider attempting to report a private section question.'
      }
    });
    assert.equal(outsiderReport.status, 403);

    // 3. Regular Student A cannot see moderation reports or resolve their own report (403)
    const studentAGetReports = await apiFetch(baseUrl, '/api/reports', { cookie: studentACookie });
    assert.equal(studentAGetReports.status, 200);
    assert.equal(
      studentAGetReports.json.reports.some((r) => r.id === report.id),
      false,
      'Regular student must not see moderation reports list'
    );

    const studentAResolve403 = await apiFetch(
      baseUrl,
      `/api/reports/${encodeURIComponent(report.id)}`,
      {
        method: 'PATCH',
        cookie: studentACookie,
        body: { status: 'resolved', resolvedNote: 'Unauthorized self-resolve' }
      }
    );
    assert.equal(studentAResolve403.status, 403);

    // 4. Section Officer sees openReportsCount >= 1 on dashboard and sees report in GET /api/reports
    const officerDashBefore = await apiFetch(
      baseUrl,
      `/api/dashboard?sectionId=${encodeURIComponent(sec3B.id)}`,
      { cookie: officer3BCookie }
    );
    assert.equal(officerDashBefore.status, 200);
    assert.ok(officerDashBefore.json.openReportsCount >= 1);

    const officerReports = await apiFetch(
      baseUrl,
      `/api/reports?sectionId=${encodeURIComponent(sec3B.id)}&status=open`,
      { cookie: officer3BCookie }
    );
    assert.equal(officerReports.status, 200);
    const foundReport = officerReports.json.reports.find((r) => r.id === report.id);
    assert.ok(foundReport, 'Section Officer must see open section typo report');
    assert.equal(foundReport.reviewerTitle, rev3B.title);
    assert.equal(foundReport.sectionName, 'BSIT 3B');

    // 5. Section Officer resolves the report (200)
    const resolveRes = await apiFetch(
      baseUrl,
      `/api/reports/${encodeURIComponent(report.id)}`,
      {
        method: 'PATCH',
        cookie: officer3BCookie,
        body: { status: 'resolved', resolvedNote: 'Corrected Option B wording.' }
      }
    );
    assert.equal(resolveRes.status, 200);
    assert.equal(resolveRes.json.report.status, 'resolved');
    assert.equal(resolveRes.json.report.resolvedBy, officer3BId);
    assert.equal(resolveRes.json.report.resolvedNote, 'Corrected Option B wording.');

    const officerDashAfter = await apiFetch(
      baseUrl,
      `/api/dashboard?sectionId=${encodeURIComponent(sec3B.id)}`,
      { cookie: officer3BCookie }
    );
    assert.equal(officerDashAfter.status, 200);
    assert.equal(officerDashAfter.json.openReportsCount, 0);
  });

  it('e. Persistent Session Store survives restart in db.json and GET /api/admin/backup stays sanitized', async () => {
    // 1. Verify sessions persist directly inside db.json under `sessions`
    assert.ok(fs.existsSync(testDbFile), 'Local JSON database file must exist');
    const diskState = JSON.parse(fs.readFileSync(testDbFile, 'utf8'));
    assert.ok(
      diskState.sessions && typeof diskState.sessions === 'object' && !Array.isArray(diskState.sessions),
      'db.json must store persisted sessions map under `sessions`'
    );
    const persistedEntries = Object.values(diskState.sessions);
    assert.ok(persistedEntries.length >= 2, 'Expected active sessions persisted in db.json');
    const persistedUserIds = new Set(persistedEntries.map((e) => e?.sess?.userId).filter(Boolean));
    assert.ok(persistedUserIds.has(studentAId), 'Student A session must be persisted in db.json');

    // 2. Restart server.js against the same DATA_DIR and verify session cookies remain valid
    await stopChildProcess(serverHandle.child);
    serverHandle = await startIsolatedServer(testDataDir);
    baseUrl = serverHandle.baseUrl;

    const adminSessionAfterRestart = await apiFetch(baseUrl, '/api/session', { cookie: adminCookie });
    assert.equal(adminSessionAfterRestart.status, 200);
    assert.equal(adminSessionAfterRestart.json.user?.username, TEST_ADMIN_USERNAME);

    const studentSessionAfterRestart = await apiFetch(baseUrl, '/api/session', { cookie: studentACookie });
    assert.equal(studentSessionAfterRestart.status, 200);
    assert.equal(studentSessionAfterRestart.json.user?.username, 'student_a');
    assert.equal(studentSessionAfterRestart.json.settings?.allowUserSectionCreation, true);

    // 3. Verify GET /api/admin/backup includes sections & settings and NEVER exposes sessions or password hashes
    const backupRes = await apiFetch(baseUrl, '/api/admin/backup', { cookie: adminCookie });
    assert.equal(backupRes.status, 200);
    const backup = backupRes.json;

    assert.ok(Array.isArray(backup.sections) && backup.sections.length >= 1);
    assert.ok(backup.sections.some((s) => s.id === sec3B.id && s.name === 'BSIT 3B'));
    assert.deepEqual(backup.settings, {
      allowUserSectionCreation: true,
      maxSectionsPerUser: 5,
      requireAccountApproval: false,
      globalAnnouncement: ''
    });
    assert.ok(backup.stats.sectionCount >= 1);
    assert.ok(backup.stats.sectionMemberCount >= 1);

    assert.equal(backup.sessions, undefined, 'Admin backup must never include sessions');
    assertNoForbiddenKeysDeep(backup, ['sessions', 'passwordHash', 'distributionPasswordHash']);
    assert.equal(backupRes.text.includes('"sessions"'), false);
    assert.equal(backupRes.text.includes('passwordHash'), false);
    assert.equal(backupRes.text.includes('distributionPasswordHash'), false);
  });

  it('e2. POST /api/reviewers/:id/duplicate clones mixed 4-type reviewers into private Personal Library and blocks outsiders (403)', async () => {
    const mixedQuestions = [
      {
        number: 1,
        type: 'mcq',
        question: 'Which protocol operates at the transport layer?',
        options: { A: 'TCP', B: 'IP', C: 'ARP', D: 'ICMP' },
        answer: 'A',
        explanation: 'TCP is a Layer 4 transport protocol.'
      },
      {
        number: 2,
        type: 'true_false',
        question: 'HTTPS encrypts HTTP traffic using TLS.',
        answer: 'TRUE',
        explanation: 'TLS provides transport encryption for HTTPS.'
      },
      {
        number: 3,
        type: 'identification',
        question: 'Name the protocol that resolves domain names to IP addresses.',
        answer: 'DNS',
        acceptedAnswers: ['Domain Name System'],
        explanation: 'DNS maps hostnames to IP addresses.'
      },
      {
        number: 4,
        type: 'matching',
        question: 'Match each port to its default service.',
        pairs: [
          { left: 'Port 22', right: 'SSH' },
          { left: 'Port 80', right: 'HTTP' },
          { left: 'Port 443', right: 'HTTPS' }
        ]
      }
    ];

    // Section Officer creates a mixed 4-type reviewer in BSIT 3B
    const createMixed = await apiFetch(baseUrl, '/api/reviewers', {
      method: 'POST',
      cookie: officer3BCookie,
      body: {
        title: 'IT302 Mixed Protocol Quiz',
        subject: 'Networking',
        sectionId: sec3B.id,
        category: 'Quiz',
        assessmentType: 'Quiz',
        isPinned: true,
        questions: mixedQuestions
      }
    });
    assert.equal(createMixed.status, 201);
    const origRev = createMixed.json.reviewer;
    assert.equal(origRev.sectionId, sec3B.id);
    assert.deepEqual(
      [...origRev.questionTypes].sort(),
      ['identification', 'matching', 'mcq', 'true_false']
    );

    // Authorized member Student A duplicates into Personal Library -> 201 private copy
    const dupRes = await apiFetch(
      baseUrl,
      `/api/reviewers/${encodeURIComponent(origRev.id)}/duplicate`,
      {
        method: 'POST',
        cookie: studentACookie
      }
    );
    assert.equal(dupRes.status, 201);
    const copySummary = dupRes.json.reviewer;
    assert.ok(copySummary && copySummary.id && copySummary.id !== origRev.id);
    assert.equal(copySummary.title, 'IT302 Mixed Protocol Quiz (Copy)');
    assert.equal(copySummary.subject, 'Networking');
    assert.equal(copySummary.category, 'Quiz');
    assert.equal(copySummary.assessmentType, 'Quiz');
    assert.equal(copySummary.ownerId, studentAId);
    assert.equal(copySummary.sectionId, null, 'Duplicated copy must land in Personal Library (sectionId: null)');
    assert.equal(copySummary.visibility, 'private', 'Duplicated copy must default to private visibility');
    assert.equal(copySummary.isPinned, false);
    assert.equal(copySummary.isHidden, false);
    assert.equal(copySummary.isDistributed, false);
    assert.equal(copySummary.questionCount, 4);
    assert.deepEqual(
      [...copySummary.questionTypes].sort(),
      ['identification', 'matching', 'mcq', 'true_false']
    );

    // Fetch full duplicated copy and verify all 4 mixed question types were preserved intact
    const copyFull = await apiFetch(
      baseUrl,
      `/api/reviewers/${encodeURIComponent(copySummary.id)}`,
      { cookie: studentACookie }
    );
    assert.equal(copyFull.status, 200);
    assert.deepEqual(copyFull.json.reviewer.questions, mixedQuestions);

    // Private copy is strictly isolated from classmates (Student C gets 403)
    const classmateCopy403 = await apiFetch(
      baseUrl,
      `/api/reviewers/${encodeURIComponent(copySummary.id)}`,
      { cookie: studentCCookie }
    );
    assert.equal(classmateCopy403.status, 403);

    // Verify original section reviewer remains completely untouched
    const origAfter = await apiFetch(
      baseUrl,
      `/api/reviewers/${encodeURIComponent(origRev.id)}`,
      { cookie: officer3BCookie }
    );
    assert.equal(origAfter.status, 200);
    assert.equal(origAfter.json.reviewer.title, 'IT302 Mixed Protocol Quiz');
    assert.equal(origAfter.json.reviewer.sectionId, sec3B.id);
    assert.equal(origAfter.json.reviewer.ownerId, officer3BId);
    assert.equal(origAfter.json.reviewer.isPinned, true);
    assert.deepEqual(origAfter.json.reviewer.questions, mixedQuestions);

    // Unauthorized outsider Student B gets 403 attempting to duplicate BSIT 3B's reviewer
    const outsiderDup403 = await apiFetch(
      baseUrl,
      `/api/reviewers/${encodeURIComponent(origRev.id)}/duplicate`,
      {
        method: 'POST',
        cookie: studentBCookie
      }
    );
    assert.equal(outsiderDup403.status, 403);

    // Missing reviewer returns 404
    const missingDup404 = await apiFetch(
      baseUrl,
      '/api/reviewers/rev-does-not-exist/duplicate',
      {
        method: 'POST',
        cookie: studentACookie
      }
    );
    assert.equal(missingDup404.status, 404);
  });

  it('e3. GET /api/dashboard recentAttempts computes exam pct against totalQuestions and drill pct against answeredCount', async () => {
    // Student B creates a personal 10-question reviewer so recentAttempts order & math are isolated and deterministic
    const tenQuestions = makeSampleQuestions('EXAM10', 10);
    const createTen = await apiFetch(baseUrl, '/api/reviewers', {
      method: 'POST',
      cookie: studentBCookie,
      body: {
        title: 'Timed Exam 10-Item Benchmark',
        subject: 'Software Engineering',
        category: 'Midterm',
        questions: tenQuestions
      }
    });
    assert.equal(createTen.status, 201);
    const tenRev = createTen.json.reviewer;

    // 1. Submit a drill (sprint) attempt: 1 correct out of 2 answered (from 5-item drill) -> pct = 50% (against answeredCount, NOT 20% against totalQuestions)
    const drillAtt = await apiFetch(
      baseUrl,
      `/api/reviewers/${encodeURIComponent(tenRev.id)}/attempts`,
      {
        method: 'POST',
        cookie: studentBCookie,
        body: {
          mode: 'sprint',
          answeredCount: 2,
          correctCount: 1,
          totalQuestions: 5,
          durationSeconds: 30,
          missedOrigIndices: [1]
        }
      }
    );
    assert.equal(drillAtt.status, 201);

    // 2. Submit a timed exam attempt (e.g., auto-submitted early): 1 correct out of 1 answered out of 10 total -> pct = 10% (against totalQuestions, NOT 100%)
    const examAtt = await apiFetch(
      baseUrl,
      `/api/reviewers/${encodeURIComponent(tenRev.id)}/attempts`,
      {
        method: 'POST',
        cookie: studentBCookie,
        body: {
          mode: 'exam',
          answeredCount: 1,
          correctCount: 1,
          totalQuestions: 10,
          durationSeconds: 60,
          missedOrigIndices: []
        }
      }
    );
    assert.equal(examAtt.status, 201);

    // Fetch dashboard for Student B and inspect recentAttempts
    const dashB = await apiFetch(baseUrl, '/api/dashboard', { cookie: studentBCookie });
    assert.equal(dashB.status, 200);
    assert.ok(Array.isArray(dashB.json.recentAttempts), 'Dashboard must return recentAttempts array');
    assert.ok(dashB.json.recentAttempts.length >= 2, 'Expected both exam and drill attempts in recentAttempts');
    assert.ok(dashB.json.recentAttempts.length <= 5, 'recentAttempts must be capped at 5 entries');

    const latestExam = dashB.json.recentAttempts[0];
    assert.equal(latestExam.reviewerId, tenRev.id);
    assert.equal(latestExam.reviewerTitle, 'Timed Exam 10-Item Benchmark');
    assert.equal(latestExam.mode, 'exam');
    assert.equal(latestExam.correctCount, 1);
    assert.equal(latestExam.answeredCount, 1);
    assert.equal(latestExam.totalQuestions, 10);
    assert.equal(latestExam.pct, 10, 'Exam mode pct must divide correctCount by totalQuestions (1/10 = 10%, not 100%)');
    assert.equal(latestExam.canOpen, true);
    assert.ok(typeof latestExam.completedAt === 'string' && latestExam.completedAt.length > 0);

    const prevDrill = dashB.json.recentAttempts[1];
    assert.equal(prevDrill.reviewerId, tenRev.id);
    assert.equal(prevDrill.mode, 'sprint');
    assert.equal(prevDrill.correctCount, 1);
    assert.equal(prevDrill.answeredCount, 2);
    assert.equal(prevDrill.totalQuestions, 5);
    assert.equal(prevDrill.pct, 50, 'Drill mode pct must divide correctCount by answeredCount (1/2 = 50%, not 20%)');
    assert.equal(prevDrill.canOpen, true);
    assert.ok(typeof prevDrill.completedAt === 'string' && prevDrill.completedAt.length > 0);
  });

  it('e4. Sovereign Admin Broadcast, Account Approval Gate, Approve-All, Direct User Creation, Password Reset & XP Reset', async () => {
    const broadcastMsg = 'Finals week starts Monday! Check pinned reviewers and try Timed Exam Sim.';

    // 1. Non-admin cannot update settings (403); Admin enables requireAccountApproval + globalAnnouncement
    const nonAdminPatch = await apiFetch(baseUrl, '/api/admin/settings', {
      method: 'PATCH',
      cookie: studentACookie,
      body: { globalAnnouncement: 'Unauthorized broadcast', requireAccountApproval: true }
    });
    assert.equal(nonAdminPatch.status, 403);

    const enableGateAndBroadcast = await apiFetch(baseUrl, '/api/admin/settings', {
      method: 'PATCH',
      cookie: adminCookie,
      body: {
        globalAnnouncement: broadcastMsg,
        requireAccountApproval: true
      }
    });
    assert.equal(enableGateAndBroadcast.status, 200);
    assert.equal(enableGateAndBroadcast.json.settings.globalAnnouncement, broadcastMsg);
    assert.equal(enableGateAndBroadcast.json.settings.requireAccountApproval, true);

    // Verify reflected in GET /api/dashboard and GET /api/session
    const dashWithBroadcast = await apiFetch(baseUrl, '/api/dashboard', { cookie: studentACookie });
    assert.equal(dashWithBroadcast.status, 200);
    assert.equal(dashWithBroadcast.json.globalAnnouncement, broadcastMsg);

    const sessionWithSettings = await apiFetch(baseUrl, '/api/session', { cookie: studentACookie });
    assert.equal(sessionWithSettings.status, 200);
    assert.equal(sessionWithSettings.json.settings.globalAnnouncement, broadcastMsg);
    assert.equal(sessionWithSettings.json.settings.requireAccountApproval, true);

    // 2. Register while requireAccountApproval === true -> 201 { pendingApproval: true, user: { status: 'pending' } } without auto-login
    const regPending1 = await apiFetch(baseUrl, '/api/auth/register', {
      method: 'POST',
      body: {
        username: 'pending_student_1',
        displayName: 'Pending Student One',
        password: 'PendingPass123!'
      }
    });
    assert.equal(regPending1.status, 201);
    assert.equal(regPending1.json.pendingApproval, true);
    assert.equal(regPending1.json.user.status, 'pending');
    assert.equal(regPending1.cookieInfo, null, 'Pending registration must NOT auto-login or set session cookie');

    const regPending2 = await apiFetch(baseUrl, '/api/auth/register', {
      method: 'POST',
      body: {
        username: 'pending_student_2',
        displayName: 'Pending Student Two',
        password: 'PendingPass456!'
      }
    });
    assert.equal(regPending2.status, 201);
    assert.equal(regPending2.json.pendingApproval, true);
    assert.equal(regPending2.json.user.status, 'pending');

    // Pending user cannot log in until approved (403)
    const pendingLoginBlocked = await apiFetch(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { username: 'pending_student_1', password: 'PendingPass123!' }
    });
    assert.equal(pendingLoginBlocked.status, 403);
    assert.match(pendingLoginBlocked.json.error, /pending/i);

    // 3. POST /api/admin/users/approve-all approves every pending account; user can now log in
    const approveAllRes = await apiFetch(baseUrl, '/api/admin/users/approve-all', {
      method: 'POST',
      cookie: adminCookie
    });
    assert.equal(approveAllRes.status, 200);
    assert.equal(approveAllRes.json.ok, true);
    assert.ok(approveAllRes.json.approvedCount >= 2);

    const approvedLogin = await apiFetch(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { username: 'pending_student_1', password: 'PendingPass123!' }
    });
    assert.equal(approvedLogin.status, 200);
    assert.equal(approvedLogin.json.user.status, 'approved');
    assert.ok(approvedLogin.cookieInfo?.pair);

    // Reset requireAccountApproval back to false cleanly
    const disableGate = await apiFetch(baseUrl, '/api/admin/settings', {
      method: 'PATCH',
      cookie: adminCookie,
      body: { requireAccountApproval: false }
    });
    assert.equal(disableGate.status, 200);
    assert.equal(disableGate.json.settings.requireAccountApproval, false);

    // 4. POST /api/admin/users — Admin creates account directly -> 201
    const directCreate = await apiFetch(baseUrl, '/api/admin/users', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        username: 'admin_created_student',
        displayName: 'Admin Created Student',
        password: 'InitialAdminPass1!',
        role: 'user',
        status: 'approved'
      }
    });
    assert.equal(directCreate.status, 201);
    const createdStudent = directCreate.json.user;
    assert.equal(createdStudent.username, 'admin_created_student');
    assert.equal(createdStudent.role, 'user');
    assert.equal(createdStudent.status, 'approved');
    assertNoForbiddenKeysDeep(directCreate.json, ['passwordHash']);

    // 5. POST /api/admin/users/:id/reset-password — self-reset returns 400; student logs in with new password
    const selfResetBlocked = await apiFetch(
      baseUrl,
      `/api/admin/users/${encodeURIComponent(adminUserId)}/reset-password`,
      {
        method: 'POST',
        cookie: adminCookie,
        body: { newPassword: 'SelfResetAttempt1!' }
      }
    );
    assert.equal(selfResetBlocked.status, 400);

    const resetPassRes = await apiFetch(
      baseUrl,
      `/api/admin/users/${encodeURIComponent(createdStudent.id)}/reset-password`,
      {
        method: 'POST',
        cookie: adminCookie,
        body: { newPassword: 'FreshResetPass99!' }
      }
    );
    assert.equal(resetPassRes.status, 200);
    assert.equal(resetPassRes.json.ok, true);
    assert.equal(resetPassRes.json.username, 'admin_created_student');

    const oldPassFails = await apiFetch(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { username: 'admin_created_student', password: 'InitialAdminPass1!' }
    });
    assert.equal(oldPassFails.status, 401);

    const newPassLogin = await apiFetch(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { username: 'admin_created_student', password: 'FreshResetPass99!' }
    });
    assert.equal(newPassLogin.status, 200);
    const createdStudentCookie = newPassLogin.cookieInfo.pair;

    // 6. POST /api/admin/users/:id/reset-xp — clears stats, attempts & scores while preserving owned reviewers
    const ownedRevQuestions = makeSampleQuestions('KEEP', 3);
    const createdStudentRev = await apiFetch(baseUrl, '/api/reviewers', {
      method: 'POST',
      cookie: createdStudentCookie,
      body: {
        title: 'Student Personal Reviewer Preserved On XP Reset',
        subject: 'Computer Science',
        questions: ownedRevQuestions
      }
    });
    assert.equal(createdStudentRev.status, 201);
    const keptRevId = createdStudentRev.json.reviewer.id;

    const studentAtt = await apiFetch(
      baseUrl,
      `/api/reviewers/${encodeURIComponent(keptRevId)}/attempts`,
      {
        method: 'POST',
        cookie: createdStudentCookie,
        body: {
          mode: 'study',
          answeredCount: 3,
          correctCount: 3,
          totalQuestions: 3,
          durationSeconds: 30,
          missedOrigIndices: []
        }
      }
    );
    assert.equal(studentAtt.status, 201);
    assert.ok(studentAtt.json.xpEarned > 0);

    const dashBeforeReset = await apiFetch(baseUrl, '/api/dashboard', { cookie: createdStudentCookie });
    assert.ok(dashBeforeReset.json.stats.totalXp > 0);
    assert.ok(dashBeforeReset.json.recentAttempts.length >= 1);

    const resetXpRes = await apiFetch(
      baseUrl,
      `/api/admin/users/${encodeURIComponent(createdStudent.id)}/reset-xp`,
      {
        method: 'POST',
        cookie: adminCookie
      }
    );
    assert.equal(resetXpRes.status, 200);
    assert.equal(resetXpRes.json.ok, true);
    assert.equal(resetXpRes.json.username, 'admin_created_student');

    const dashAfterReset = await apiFetch(baseUrl, '/api/dashboard', { cookie: createdStudentCookie });
    assert.equal(dashAfterReset.status, 200);
    assert.equal(dashAfterReset.json.stats.totalXp, 0);
    assert.equal(dashAfterReset.json.stats.totalQuestionsReviewed, 0);
    assert.equal(dashAfterReset.json.recentAttempts.length, 0);

    // Owned reviewer & all its Q&As are 100% preserved
    const keptRevAfterReset = await apiFetch(
      baseUrl,
      `/api/reviewers/${encodeURIComponent(keptRevId)}`,
      { cookie: createdStudentCookie }
    );
    assert.equal(keptRevAfterReset.status, 200);
    assert.deepEqual(keptRevAfterReset.json.reviewer.questions, ownedRevQuestions);
  });

  it('e5. Sovereign Admin Reviewers Hub, Reports Inbox, Section Oversight & Safe Delete, Additive Backup Import & Audit Log', async () => {
    // 1. GET /api/admin/reviewers — returns sanitized summaries with ZERO questions body or password hashes
    const adminRevsRes = await apiFetch(baseUrl, '/api/admin/reviewers', { cookie: adminCookie });
    assert.equal(adminRevsRes.status, 200);
    assert.ok(Array.isArray(adminRevsRes.json.reviewers) && adminRevsRes.json.reviewers.length >= 2);
    assertNoForbiddenKeysDeep(adminRevsRes.json, ['questions', 'distributionPasswordHash', 'passwordHash']);
    assert.equal(adminRevsRes.text.includes('"questions"'), false);
    assert.equal(adminRevsRes.text.includes('distributionPasswordHash'), false);

    // Non-admin gets 403
    const userRevs403 = await apiFetch(baseUrl, '/api/admin/reviewers', { cookie: studentACookie });
    assert.equal(userRevs403.status, 403);

    // 2. GET /api/admin/reports & PATCH /api/admin/reports/:id (resolve & dismiss)
    const rep1Create = await apiFetch(baseUrl, '/api/reports', {
      method: 'POST',
      cookie: studentACookie,
      body: {
        reviewerId: rev3B.id,
        questionIndex: 0,
        reason: 'Admin inbox report #1 for resolve check.'
      }
    });
    assert.equal(rep1Create.status, 201);
    const rep1Id = rep1Create.json.report.id;

    const rep2Create = await apiFetch(baseUrl, '/api/reports', {
      method: 'POST',
      cookie: studentACookie,
      body: {
        reviewerId: rev3B.id,
        questionIndex: 2,
        reason: 'Admin inbox report #2 for dismiss check.'
      }
    });
    assert.equal(rep2Create.status, 201);
    const rep2Id = rep2Create.json.report.id;

    const adminReportsRes = await apiFetch(baseUrl, '/api/admin/reports', { cookie: adminCookie });
    assert.equal(adminReportsRes.status, 200);
    assert.ok(adminReportsRes.json.reports.some((r) => r.id === rep1Id && r.status === 'open'));
    assert.ok(adminReportsRes.json.reports.some((r) => r.id === rep2Id && r.status === 'open'));

    const resolveAdminRep = await apiFetch(
      baseUrl,
      `/api/admin/reports/${encodeURIComponent(rep1Id)}`,
      {
        method: 'PATCH',
        cookie: adminCookie,
        body: { status: 'resolved', resolvedNote: 'Fixed by Sovereign Admin.' }
      }
    );
    assert.equal(resolveAdminRep.status, 200);
    assert.equal(resolveAdminRep.json.report.status, 'resolved');
    assert.equal(resolveAdminRep.json.report.resolvedBy, adminUserId);
    assert.equal(resolveAdminRep.json.report.resolvedNote, 'Fixed by Sovereign Admin.');

    const dismissAdminRep = await apiFetch(
      baseUrl,
      `/api/admin/reports/${encodeURIComponent(rep2Id)}`,
      {
        method: 'PATCH',
        cookie: adminCookie,
        body: { status: 'dismissed', resolvedNote: 'Answer key verified accurate.' }
      }
    );
    assert.equal(dismissAdminRep.status, 200);
    assert.equal(dismissAdminRep.json.report.status, 'dismissed');
    assert.equal(dismissAdminRep.json.report.resolvedBy, adminUserId);

    // 3. PATCH /api/admin/sections/:id (rotate invite code & update announcement) & DELETE /api/admin/sections/:id (preserves reviewers)
    const tempSecRes = await apiFetch(baseUrl, '/api/sections', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        name: 'BSIT 4A Oversight Test',
        school: 'College of Computing',
        requireApproval: false
      }
    });
    assert.equal(tempSecRes.status, 201);
    const tempSec = tempSecRes.json.section;
    const origInviteCode = tempSec.inviteCode;

    const secRevQuestions = makeSampleQuestions('SEC4A', 3);
    const tempSecRevRes = await apiFetch(baseUrl, '/api/reviewers', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        title: 'BSIT 4A Preserved Capstone Reviewer',
        subject: 'Capstone',
        sectionId: tempSec.id,
        questions: secRevQuestions
      }
    });
    assert.equal(tempSecRevRes.status, 201);
    const tempSecRevId = tempSecRevRes.json.reviewer.id;

    const patchSecRes = await apiFetch(
      baseUrl,
      `/api/admin/sections/${encodeURIComponent(tempSec.id)}`,
      {
        method: 'PATCH',
        cookie: adminCookie,
        body: {
          announcement: 'Updated by Sovereign Admin Command Center.',
          requireApproval: true,
          rotateCode: true
        }
      }
    );
    assert.equal(patchSecRes.status, 200);
    assert.equal(patchSecRes.json.section.announcement, 'Updated by Sovereign Admin Command Center.');
    assert.equal(patchSecRes.json.section.requireApproval, true);
    assert.notEqual(patchSecRes.json.section.inviteCode, origInviteCode, 'Invite code must rotate to a new code');

    const deleteSecRes = await apiFetch(
      baseUrl,
      `/api/admin/sections/${encodeURIComponent(tempSec.id)}`,
      {
        method: 'DELETE',
        cookie: adminCookie
      }
    );
    assert.equal(deleteSecRes.status, 200);
    assert.equal(deleteSecRes.json.ok, true);
    assert.equal(deleteSecRes.json.preservedReviewers, 1);

    // Verify reviewer & all Q&As preserved with sectionId: null
    const preservedSecRev = await apiFetch(
      baseUrl,
      `/api/reviewers/${encodeURIComponent(tempSecRevId)}`,
      { cookie: adminCookie }
    );
    assert.equal(preservedSecRev.status, 200);
    assert.equal(preservedSecRev.json.reviewer.sectionId, null);
    assert.deepEqual(preservedSecRev.json.reviewer.questions, secRevQuestions);

    // 4. POST /api/admin/import-backup — strictly additive (imports new mixed-type reviewer, skips existing IDs without overwriting)
    const importedMixedQuestions = [
      {
        number: 1,
        type: 'mcq',
        question: 'Which layer handles IP routing?',
        options: { A: 'Network', B: 'Physical', C: 'Session', D: 'Application' },
        answer: 'A'
      },
      {
        number: 2,
        type: 'true_false',
        question: 'UDP is a connectionless transport protocol.',
        answer: 'TRUE'
      },
      {
        number: 3,
        type: 'identification',
        question: 'Name the protocol used to automatically assign IP addresses.',
        answer: 'DHCP',
        acceptedAnswers: ['Dynamic Host Configuration Protocol']
      },
      {
        number: 4,
        type: 'matching',
        question: 'Match each HTTP status code to its meaning.',
        pairs: [
          { left: '200', right: 'OK' },
          { left: '404', right: 'Not Found' }
        ]
      }
    ];

    const importRes = await apiFetch(baseUrl, '/api/admin/import-backup', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        reviewers: [
          // Existing ID with altered title — MUST be skipped without overwriting
          {
            id: rev3B.id,
            title: 'OVERWRITE ATTEMPT SHOULD BE SKIPPED',
            subject: 'Hacked',
            questions: makeSampleQuestions('HACK', 1)
          },
          // Brand new mixed-type reviewer — MUST be imported cleanly
          {
            id: 'rev-imported-additive-mixed',
            title: 'Additive Backup Mixed Reviewer',
            subject: 'Computer Networks',
            category: 'Pre-Finals',
            assessmentType: 'Quiz',
            visibility: 'private',
            questions: importedMixedQuestions
          }
        ]
      }
    });
    assert.equal(importRes.status, 201);
    assert.equal(importRes.json.ok, true);
    assert.equal(importRes.json.importedCount, 1);
    assert.equal(importRes.json.skippedCount, 1);
    assert.equal(importRes.json.invalidCount, 0);

    // Verify existing reviewer was NOT overwritten
    const rev3BAfterImport = await apiFetch(
      baseUrl,
      `/api/reviewers/${encodeURIComponent(rev3B.id)}`,
      { cookie: adminCookie }
    );
    assert.equal(rev3BAfterImport.status, 200);
    assert.equal(rev3BAfterImport.json.reviewer.title, 'IT301 Finals Master Reviewer');
    assert.equal(rev3BAfterImport.json.reviewer.questions.length, 6);

    // Verify newly imported mixed-type reviewer exists with all 4 question types intact
    const importedFetch = await apiFetch(
      baseUrl,
      '/api/reviewers/rev-imported-additive-mixed',
      { cookie: adminCookie }
    );
    assert.equal(importedFetch.status, 200);
    assert.equal(importedFetch.json.reviewer.title, 'Additive Backup Mixed Reviewer');
    assert.equal(importedFetch.json.reviewer.questions.length, 4);
    assert.equal(importedFetch.json.reviewer.questions[0].type, 'mcq');
    assert.equal(importedFetch.json.reviewer.questions[1].type, 'true_false');
    assert.equal(importedFetch.json.reviewer.questions[2].type, 'identification');
    assert.equal(importedFetch.json.reviewer.questions[3].type, 'matching');

    // 5. GET /api/admin/audit-log — verifies admin actions recorded in reverse chronological order
    const auditRes = await apiFetch(baseUrl, '/api/admin/audit-log', { cookie: adminCookie });
    assert.equal(auditRes.status, 200);
    assert.ok(Array.isArray(auditRes.json.entries) && auditRes.json.entries.length >= 8);

    const recordedActions = new Set(auditRes.json.entries.map((e) => e.action));
    for (const expectedAction of [
      'update_settings',
      'approve_all_users',
      'create_user',
      'reset_password',
      'reset_xp',
      'update_report',
      'update_section',
      'delete_section',
      'import_backup'
    ]) {
      assert.ok(
        recordedActions.has(expectedAction),
        `Expected audit log to record "${expectedAction}", got: ${JSON.stringify([...recordedActions])}`
      );
    }
  });
});

describe('f. Supabase Schema, Migration Script & 13-Module Frontend Integrity', () => {
  it('storage/supabase-schema.sql defines all 11 normalized tables, app_state compatibility, ON DELETE SET NULL, and required indexes', () => {
    const schemaPath = path.join(ROOT_DIR, 'storage', 'supabase-schema.sql');
    assert.ok(fs.existsSync(schemaPath), 'storage/supabase-schema.sql must exist');
    const sql = fs.readFileSync(schemaPath, 'utf8');

    const expectedTables = [
      'app_state',
      'users',
      'sections',
      'section_members',
      'reviewers',
      'reviewer_unlocks',
      'user_scores',
      'study_attempts',
      'user_stats',
      'question_reports',
      'platform_settings',
      'user_sessions'
    ];
    for (const table of expectedTables) {
      assert.match(
        sql,
        new RegExp(`CREATE\\s+TABLE\\s+IF\\s+NOT\\s+EXISTS\\s+(?:public\\.)?${table}\\b`, 'i'),
        `storage/supabase-schema.sql must define table "${table}"`
      );
    }

    const expectedIndexes = [
      'idx_section_members_section',
      'idx_reviewers_section',
      'idx_study_attempts_section_time',
      'idx_reports_section_status',
      'idx_sessions_expires'
    ];
    for (const idxName of expectedIndexes) {
      assert.match(
        sql,
        new RegExp(`CREATE\\s+INDEX\\s+IF\\s+NOT\\s+EXISTS\\s+${idxName}\\b`, 'i'),
        `storage/supabase-schema.sql must define index "${idxName}"`
      );
    }

    assert.match(
      sql,
      /section_id\s+TEXT\s+REFERENCES\s+sections\(id\)\s+ON\s+DELETE\s+SET\s+NULL/i,
      'reviewers.section_id must use ON DELETE SET NULL to protect Q&As'
    );
  });

  it('scripts/migrate-supabase.js passes node --check and maps all 11 normalized tables safely', () => {
    const scriptPath = path.join(ROOT_DIR, 'scripts', 'migrate-supabase.js');
    assert.ok(fs.existsSync(scriptPath), 'scripts/migrate-supabase.js must exist');
    assert.doesNotThrow(() => {
      execFileSync(process.execPath, ['--check', scriptPath], { stdio: 'pipe' });
    }, 'Syntax check failed for scripts/migrate-supabase.js');

    const { buildNormalizedPayloads } = require('../scripts/migrate-supabase');
    assert.equal(typeof buildNormalizedPayloads, 'function');

    const nowMs = Date.now();
    const { tables, skipped } = buildNormalizedPayloads(
      {
        users: [
          { id: 'u1', username: 'alice', displayName: 'Alice', passwordHash: 'hash', role: 'admin', status: 'approved' }
        ],
        sections: [
          { id: 's1', name: 'BSIT 3B', school: 'CCS', inviteCode: '3B-9K2M', createdBy: 'u1' }
        ],
        sectionMembers: [
          { sectionId: 's1', userId: 'u1', role: 'officer', status: 'approved', showOnLeaderboard: true }
        ],
        reviewers: [
          { id: 'r1', title: 'Finals', subject: 'IT', sectionId: 's1', ownerId: 'u1', questions: [] }
        ],
        unlockedAccess: { u1: { r1: new Date(nowMs).toISOString() } },
        scores: { u1: { r1: { score: 9, total: 10, pct: 90 } } },
        studyAttempts: [
          { id: 'a1', userId: 'u1', reviewerId: 'r1', sectionId: 's1', mode: 'exam', answeredCount: 10, correctCount: 9, totalQuestions: 10, durationSeconds: 60, xpEarned: 29 }
        ],
        userStats: {
          u1: { totalXp: 29, totalQuestionsReviewed: 10, totalSessions: 1, currentStreakDays: 1, bestStreakDays: 1, lastStudyDate: '2026-12-17', weakQuestions: {} }
        },
        questionReports: [
          { id: 'rep1', reviewerId: 'r1', sectionId: 's1', questionIndex: 0, questionNumber: 1, reason: 'Typo', status: 'open', reportedBy: 'u1' }
        ],
        settings: { allowUserSectionCreation: true, maxSectionsPerUser: 5 },
        sessions: {
          activeSid: { sess: { userId: 'u1' }, expiresAt: nowMs + 60_000 },
          expiredSid: { sess: { userId: 'u1' }, expiresAt: nowMs - 60_000 }
        }
      },
      nowMs
    );

    assert.equal(tables.length, 11, 'Migration must produce payloads for all 11 normalized tables');
    const byName = new Map(tables.map((t) => [t.name, t.rows]));
    assert.equal(byName.get('users').length, 1);
    assert.equal(byName.get('sections').length, 1);
    assert.equal(byName.get('section_members').length, 1);
    assert.equal(byName.get('reviewers').length, 1);
    assert.equal(byName.get('reviewer_unlocks').length, 1);
    assert.equal(byName.get('user_scores').length, 1);
    assert.equal(byName.get('study_attempts').length, 1);
    assert.equal(byName.get('user_stats').length, 1);
    assert.equal(byName.get('question_reports').length, 1);
    assert.equal(byName.get('platform_settings').length, 1);
    assert.equal(byName.get('user_sessions').length, 1);
    assert.equal(skipped.user_sessions_expired, 1);
  });

  it('all 13 public/js/*.js ES modules parse cleanly with zero broken imports and zero missing DOM IDs in public/index.html', () => {
    const publicJsDir = path.join(ROOT_DIR, 'public', 'js');
    const jsFiles = fs.readdirSync(publicJsDir).filter((f) => f.endsWith('.js')).sort();

    const expectedModules = [
      'admin.js',
      'api.js',
      'auth.js',
      'creator.js',
      'dashboard.js',
      'guide.js',
      'leaderboard.js',
      'library.js',
      'main.js',
      'player.js',
      'quiz.js',
      'sections.js',
      'state.js'
    ];
    assert.deepEqual(jsFiles, expectedModules, `Expected exactly all 13 ES modules, got: ${JSON.stringify(jsFiles)}`);

    for (const file of jsFiles) {
      const fullPath = path.join(publicJsDir, file);
      assert.doesNotThrow(() => {
        execFileSync(process.execPath, ['--check', '--experimental-default-type=module', fullPath], {
          stdio: 'pipe'
        });
      }, `Syntax check failed for public/js/${file}`);
    }

    const html = fs.readFileSync(path.join(ROOT_DIR, 'public', 'index.html'), 'utf8');
    const allHtmlIds = [...html.matchAll(/(?<![A-Za-z0-9_-])id=["']([^"']+)["']/g)].map((m) => m[1]);
    const htmlIds = new Set();
    const duplicateIds = [];
    for (const id of allHtmlIds) {
      if (htmlIds.has(id)) duplicateIds.push(id);
      htmlIds.add(id);
    }
    assert.deepEqual(duplicateIds, [], `Duplicate DOM IDs found in public/index.html: ${JSON.stringify(duplicateIds)}`);

    const dynamicJsIds = new Set();
    const domRefs = [];
    const exportsByFile = new Map();
    const imports = [];

    for (const file of jsFiles) {
      const src = fs.readFileSync(path.join(publicJsDir, file), 'utf8');
      assert.equal(/\balert\s*\(/.test(src), false, `Found blocking alert() in public/js/${file}`);

      for (const m of src.matchAll(/(?<![A-Za-z0-9_-])id\s*=\s*["']([^"']+)["']|\.id\s*=\s*["']([^"']+)["']/g)) {
        dynamicJsIds.add(m[1] || m[2]);
      }
      for (const m of src.matchAll(/getElementById\(\s*(['"])([^'"]+)\1\s*\)/g)) {
        domRefs.push({ file, id: m[2] });
      }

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

    const missingIds = domRefs.filter((r) => !htmlIds.has(r.id) && !dynamicJsIds.has(r.id));
    assert.deepEqual(missingIds, [], `Missing DOM IDs referenced in JS: ${JSON.stringify(missingIds)}`);

    const brokenImports = [];
    for (const imp of imports) {
      const targetExports = exportsByFile.get(imp.from);
      for (const name of imp.names) {
        if (!targetExports || !targetExports.has(name)) {
          brokenImports.push({ file: imp.file, from: imp.from, missing: name });
        }
      }
    }
    assert.deepEqual(brokenImports, [], `Broken ES module imports: ${JSON.stringify(brokenImports)}`);
  });

  it('frontend includes Beginner ? Guide, Sovereign Admin Command Center, Flashcards, Exam Timer, Recent Sessions, Joined Sections label, Duplicate action, branding, and intact music player', () => {
    const html = fs.readFileSync(path.join(ROOT_DIR, 'public', 'index.html'), 'utf8');
    const mainJs = fs.readFileSync(path.join(ROOT_DIR, 'public', 'js', 'main.js'), 'utf8');
    const libraryJs = fs.readFileSync(path.join(ROOT_DIR, 'public', 'js', 'library.js'), 'utf8');
    const guideJsPath = path.join(ROOT_DIR, 'public', 'js', 'guide.js');
    const playerJsPath = path.join(ROOT_DIR, 'public', 'js', 'player.js');
    const audioDir = path.join(ROOT_DIR, 'public', 'audio');

    for (const requiredId of [
      'btn-open-guide',
      'btn-landing-guide',
      'guide-modal',
      'dashboard-onboarding',
      'dashboard-global-announcement',
      'admin-subtabs',
      'btn-view-flashcards',
      'exam-timer-select',
      'dashboard-recent-card',
      'dashboard-recent-attempts',
      'music-player'
    ]) {
      assert.match(
        html,
        new RegExp(`(?<![A-Za-z0-9_-])id=["']${requiredId}["']`),
        `public/index.html must contain #${requiredId}`
      );
    }

    assert.ok(fs.existsSync(guideJsPath), 'public/js/guide.js must exist');
    assert.match(
      mainJs,
      /import\s*\{[^}]*initGuide[^}]*\}\s*from\s*['"]\.\/guide\.js['"]/,
      'public/js/main.js must import initGuide from ./guide.js'
    );
    assert.ok(
      html.includes('Syntax Error sa 3B'),
      'public/index.html must preserve "Syntax Error sa 3B" hero branding'
    );

    assert.ok(
      html.includes('All Joined Sections — Only Yours'),
      'public/index.html must contain "All Joined Sections — Only Yours"'
    );
    assert.ok(
      mainJs.includes('All Joined Sections — Only Yours'),
      'public/js/main.js must contain "All Joined Sections — Only Yours"'
    );
    assert.ok(
      libraryJs.includes('Duplicate to My Library'),
      'public/js/library.js must contain "Duplicate to My Library"'
    );

    assert.ok(fs.existsSync(playerJsPath), 'public/js/player.js must exist');
    assert.match(
      mainJs,
      /import\s*\{[^}]*initMusicPlayer[^}]*\}\s*from\s*['"]\.\/player\.js['"]/,
      'public/js/main.js must import initMusicPlayer from ./player.js'
    );
    assert.ok(
      fs.existsSync(audioDir) && fs.readdirSync(audioDir).some((f) => f.endsWith('.mp3')),
      'public/audio/ must remain intact with audio tracks'
    );
  });
});
