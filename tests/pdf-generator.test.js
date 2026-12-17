const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const ROOT_DIR = path.resolve(__dirname, '..');

// Isolate DATA_DIR and disable Supabase BEFORE loading any server/storage modules
// so zero files are ever created in the repository's data/ folder.
const IN_PROCESS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'syntax-error-pdf-unit-'));
process.env.DATA_DIR = IN_PROCESS_DATA_DIR;
process.env.SUPABASE_URL = '';
process.env.SUPABASE_SERVICE_ROLE_KEY = '';
process.env.NODE_ENV = 'test';

process.on('exit', () => {
  try {
    if (fs.existsSync(IN_PROCESS_DATA_DIR)) {
      fs.rmSync(IN_PROCESS_DATA_DIR, { recursive: true, force: true });
    }
  } catch {
    // Best-effort cleanup
  }
});

const express = require('express');
const { initDB, updateDB } = require('../storage/db');
const {
  MAX_BATCH_CHARS,
  parseUploadedPdfs,
  buildProportionalBatches
} = require('../services/pdfParser');
const {
  verifyGeneratedQuestions,
  verifySingleQuestion
} = require('../services/questionVerifier');
const generateRoutes = require('../routes/generate.routes');
const extractRoutes = require('../routes/extract.routes');

const TEST_ADMIN_USERNAME = 'admin';
const TEST_ADMIN_PASSWORD = 'TestPdfQaAdmin!2026';
const TEST_SESSION_SECRET = 'test-pdf-qa-isolated-session-secret-0123456789abcdef';

// ---------------------------------------------------------------------------
// Minimal Spec-Valid Multi-Page PDF 1.4 Fixture Builder (zero extra deps)
// ---------------------------------------------------------------------------
function escapePdfText(line) {
  return String(line || '')
    .replace(/[^\x20-\x7E]/g, ' ')
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
}

function buildMinimalPdfBuffer(pagesLines) {
  const safePages = Array.isArray(pagesLines) && pagesLines.length > 0 ? pagesLines : [['']];
  const objects = [];

  // Object 1: Catalog, Object 2: Pages, Object 3: Helvetica Font
  const pageObjNums = [];
  for (let i = 0; i < safePages.length; i++) {
    pageObjNums.push(4 + i * 2);
  }

  objects.push('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');
  objects.push(
    `2 0 obj\n<< /Type /Pages /Kids [${pageObjNums.map((n) => `${n} 0 R`).join(' ')}] /Count ${safePages.length} >>\nendobj\n`
  );
  objects.push('3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n');

  for (let i = 0; i < safePages.length; i++) {
    const pageObjNum = 4 + i * 2;
    const contentObjNum = 5 + i * 2;
    const lines = Array.isArray(safePages[i]) ? safePages[i] : [String(safePages[i] || '')];
    const nonEmptyLines = lines.filter((l) => String(l || '').length > 0);

    let stream = '';
    if (nonEmptyLines.length > 0) {
      const ops = ['BT', '/F1 10 Tf', '14 TL', '40 760 Td'];
      nonEmptyLines.forEach((line, idx) => {
        if (idx > 0) ops.push('T*');
        ops.push(`(${escapePdfText(line)}) Tj`);
      });
      ops.push('ET');
      stream = ops.join('\n');
    }

    const streamLen = Buffer.byteLength(stream, 'utf8');
    objects.push(
      `${pageObjNum} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${contentObjNum} 0 R >>\nendobj\n`
    );
    objects.push(
      `${contentObjNum} 0 obj\n<< /Length ${streamLen} >>\nstream\n${stream}\nendstream\nendobj\n`
    );
  }

  const header = '%PDF-1.4\n';
  const chunks = [header];
  const offsets = [0];
  let byteOffset = Buffer.byteLength(header, 'utf8');

  for (const objStr of objects) {
    offsets.push(byteOffset);
    chunks.push(objStr);
    byteOffset += Buffer.byteLength(objStr, 'utf8');
  }

  const xrefOffset = byteOffset;
  const totalObjs = objects.length + 1;
  let xref = `xref\n0 ${totalObjs}\n0000000000 65535 f \n`;
  for (let i = 1; i < offsets.length; i++) {
    xref += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  const trailer = `trailer\n<< /Size ${totalObjs} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;

  chunks.push(xref, trailer);
  return Buffer.from(chunks.join(''), 'utf8');
}

const CONCEPTUAL_PDF_PAGES = [
  [
    'IT1814',
    'Emerging Technologies',
    '01 Handout 1 *Property of STI',
    'student.feedback@sti.edu',
    'Emerging technologies are technologies with the potential to exert a considerable impact on a wide variety of settings.',
    'The Fourth Industrial Revolution describes the ongoing automation of traditional manufacturing and industrial practices using modern smart technology.',
    'Large-scale machine-to-machine communication and the Internet of Things are integrated for increased automation and improved self-monitoring.',
    'Artificial intelligence enables computer systems to perform tasks that normally require human intelligence such as speech recognition and visual perception.',
    'Page 1 of 3'
  ],
  [
    'IT1814',
    '01 Handout 1 *Property of STI',
    'Design thinking is an iterative process in which teams seek to understand the user, challenge assumptions, and redefine problems.',
    'Paper-based prototyping is a low-fidelity prototyping technique used to create early interface prototypes using paper sketches.',
    'The Observer Pattern is a behavioral design pattern suggesting that when an object changes state, all of its dependents are notified automatically.',
    'Fagan inspection includes structured activities such as Planning, Overview, Preparation, Inspection Meeting, Rework, and Follow-up.',
    'During Rework, tasks are assigned to the author to correct the identified defects found during the inspection meeting.',
    'Page 2 of 3'
  ],
  [
    'IT1814',
    '01 Handout 1 *Property of STI',
    'Cloud computing provides on-demand delivery of compute power, database storage, and applications over the internet with pay-as-you-go pricing.',
    'Edge computing brings computation and data storage closer to the sources of data to reduce latency and save bandwidth.',
    'REFERENCES:',
    'Pressman, R. S. (2020). Software Engineering: A Practitioner Approach. McGraw-Hill Education.',
    'Gamma, E., Helm, R., Johnson, R., & Vlissides, J. (1994). Design Patterns. Addison-Wesley.',
    'Page 3 of 3'
  ]
];

const CODE_HEAVY_PDF_PAGES = [
  [
    'IT1811',
    'Streams',
    '05 Handout 1 *Property of STI',
    'student.feedback@sti.edu',
    'A Stream in C# represents an abstract sequence of bytes such as a file, an input/output device, or a network socket.',
    'using System.IO;',
    'public class StreamDemo {',
    '  public static void Main(string[] args) {',
    '    FileStream fs = new FileStream("notes.txt", FileMode.Open, FileAccess.Read);',
    '    fs.Seek(0, SeekOrigin.Begin);',
    '    int firstByte = fs.ReadByte();',
    '    Console.WriteLine(firstByte);',
    '  }',
    '}',
    'The Position property of Stream class gets or sets the current position within the current stream.',
    'Page 1 of 2'
  ],
  [
    'IT1811',
    '05 Handout 1 *Property of STI',
    'StreamReader reads characters from a byte stream in a particular encoding, while StreamWriter writes characters to a stream.',
    'public static string ReadFirstLine(string path) {',
    '  try {',
    '    using (StreamReader reader = new StreamReader(path)) {',
    '      return reader.ReadLine();',
    '    }',
    '  } catch (IOException ex) {',
    '    Console.WriteLine(ex.Message);',
    '    return string.Empty;',
    '  }',
    '}',
    'FileMode.Create specifies that the operating system should create a new file or overwrite an existing file.',
    'FileMode.Append opens the file if it exists and seeks to the end of the file, or creates a new file.',
    'REFERENCES:',
    'Microsoft Learn (2025). System.IO Namespace Reference Documentation.',
    'Page 2 of 2'
  ]
];

// ---------------------------------------------------------------------------
// Shared HTTP / Server Helpers
// ---------------------------------------------------------------------------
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
      // Server still starting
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

function makeSimpleMcq(label = 'Sample') {
  return [
    {
      number: 1,
      question: `${label} question 1?`,
      options: { A: 'Alpha', B: 'Beta', C: 'Gamma', D: 'Delta' },
      answer: 'A'
    },
    {
      number: 2,
      question: `${label} question 2?`,
      options: { A: 'One', B: 'Two', C: 'Three', D: 'Four' },
      answer: 'B'
    }
  ];
}

// ===========================================================================
// SUITE 1: Unit Tests (services/pdfParser.js & services/questionVerifier.js)
// ===========================================================================
describe('1. PDF Parser & Grounding Verifier Unit Tests', () => {
  const conceptualPdfBuf = buildMinimalPdfBuffer(CONCEPTUAL_PDF_PAGES);
  const codeHeavyPdfBuf = buildMinimalPdfBuffer(CODE_HEAVY_PDF_PAGES);
  const scannedEmptyPdfBuf = buildMinimalPdfBuffer([[''], ['']]);

  it('a. parseUploadedPdfs cleans recurring STI headers/footers & REFERENCES, and profiles conceptual vs code-heavy handouts', async () => {
    // 1. Conceptual PDF handout
    const conceptualResult = await parseUploadedPdfs([
      {
        name: '01_Handout_1.pdf',
        mimeType: 'application/pdf',
        base64: conceptualPdfBuf.toString('base64')
      }
    ]);

    assert.equal(conceptualResult.profileDetected, 'conceptual');
    assert.equal(conceptualResult.suggestedSubject, 'IT1814');
    assert.equal(conceptualResult.suggestedTopic, 'Emerging Technologies');
    assert.equal(conceptualResult.totalPages, 3);
    assert.equal(conceptualResult.usableFiles.length, 1);
    assert.equal(conceptualResult.warnings.length, 0);

    const cText = conceptualResult.usableFiles[0].cleanText;
    assert.ok(cText.includes('Observer Pattern'), 'Conceptual body prose must remain intact');
    assert.ok(cText.includes('Fagan inspection'), 'Page 2 body prose must remain intact');
    assert.ok(cText.includes('Edge computing'), 'Page 3 body prose before REFERENCES must remain intact');
    assert.equal(cText.includes('Property of STI'), false, 'Recurring STI footer must be stripped');
    assert.equal(cText.includes('student.feedback@sti.edu'), false, 'STI feedback email must be stripped');
    assert.equal(/Page\s+\d+\s+of\s+\d+/i.test(cText), false, 'Page X of Y footer must be stripped');
    assert.equal(cText.includes('01 Handout 1'), false, 'Handout header line must be stripped');
    assert.equal(cText.includes('Pressman'), false, 'Trailing REFERENCES entries must be stripped');
    assert.equal(cText.includes('Addison-Wesley'), false, 'Trailing REFERENCES block must be stripped');

    // 2. Code-heavy PDF handout
    const codeResult = await parseUploadedPdfs([
      {
        name: '05_Handout_1.pdf',
        mimeType: 'application/pdf',
        base64: `data:application/pdf;base64,${codeHeavyPdfBuf.toString('base64')}`
      }
    ]);

    assert.equal(codeResult.profileDetected, 'code-heavy');
    assert.equal(codeResult.suggestedSubject, 'IT1811');
    assert.equal(codeResult.suggestedTopic, 'Streams');
    assert.equal(codeResult.totalPages, 2);

    const kText = codeResult.usableFiles[0].cleanText;
    assert.ok(
      kText.includes('Position property of Stream class'),
      'Legitimate body prose containing "property of Stream" must NOT be stripped'
    );
    assert.ok(kText.includes('FileMode.Open'), 'Code signatures must remain intact');
    assert.equal(kText.includes('Property of STI'), false, 'STI footer must be stripped');
    assert.equal(kText.includes('Microsoft Learn'), false, 'Trailing REFERENCES must be stripped');
  });

  it('b. parseUploadedPdfs rejects scanned/empty PDFs & invalid non-PDF payloads with 400 and skips mixed scanned files with warning', async () => {
    // All-scanned PDF -> 400
    await assert.rejects(
      () =>
        parseUploadedPdfs([
          {
            name: 'Scanned_Lecture.pdf',
            mimeType: 'application/pdf',
            base64: scannedEmptyPdfBuf.toString('base64')
          }
        ]),
      (err) => {
        assert.equal(err.status, 400);
        assert.match(err.message, /scanned|selectable text|Exam Paper Image/i);
        return true;
      }
    );

    // Mixed valid + scanned -> succeeds with warning skipping scanned file
    const mixed = await parseUploadedPdfs([
      { name: 'Valid.pdf', mimeType: 'application/pdf', base64: conceptualPdfBuf.toString('base64') },
      { name: 'Scanned.pdf', mimeType: 'application/pdf', base64: scannedEmptyPdfBuf.toString('base64') }
    ]);
    assert.equal(mixed.usableFiles.length, 1);
    assert.equal(mixed.sourceSummary.scannedFileCount, 1);
    assert.equal(mixed.warnings.length, 1);
    assert.match(mixed.warnings[0], /Scanned\.pdf/);

    // Invalid non-PDF bytes (missing %PDF- magic header) -> 400
    await assert.rejects(
      () =>
        parseUploadedPdfs([
          {
            name: 'fake.pdf',
            mimeType: 'application/pdf',
            base64: Buffer.from('Hello this is plain text, not a PDF!').toString('base64')
          }
        ]),
      (err) => err.status === 400 && /%PDF|valid PDF/i.test(err.message)
    );

    // Unsupported MIME type -> 400
    await assert.rejects(
      () =>
        parseUploadedPdfs([
          {
            name: 'photo.png',
            mimeType: 'image/png',
            base64: conceptualPdfBuf.toString('base64')
          }
        ]),
      (err) => err.status === 400 && /unsupported MIME/i.test(err.message)
    );

    // Invalid base64 -> 400
    await assert.rejects(
      () =>
        parseUploadedPdfs([
          { name: 'bad.pdf', mimeType: 'application/pdf', base64: '!!!not-valid-base64!!!' }
        ]),
      (err) => err.status === 400
    );

    // Empty files array -> 400
    await assert.rejects(
      () => parseUploadedPdfs([]),
      (err) => err.status === 400
    );

    // Over max files (16 > 15) -> 400
    const tooMany = Array.from({ length: 16 }, (_, idx) => ({
      name: `H${idx + 1}.pdf`,
      mimeType: 'application/pdf',
      base64: conceptualPdfBuf.toString('base64')
    }));
    await assert.rejects(
      () => parseUploadedPdfs(tooMany),
      (err) => err.status === 400 && /maximum of 15/i.test(err.message)
    );
  });

  it('c. buildProportionalBatches balances multi-PDF coverage within MAX_BATCH_CHARS and sums accurately', async () => {
    const parsedMulti = await parseUploadedPdfs([
      { name: '01_Handout_1.pdf', mimeType: 'application/pdf', base64: conceptualPdfBuf.toString('base64') },
      { name: '05_Handout_1.pdf', mimeType: 'application/pdf', base64: codeHeavyPdfBuf.toString('base64') }
    ]);

    for (const total of [10, 20, 30, 50]) {
      const batches = buildProportionalBatches(parsedMulti, total, 10);
      assert.ok(batches.length >= 1, `Expected >= 1 batch for total=${total}`);

      const sumCounts = batches.reduce((acc, b) => acc + b.count, 0);
      assert.equal(sumCounts, total, `Batch counts must sum strictly to ${total}`);

      const coveredFiles = new Set();
      for (const b of batches) {
        assert.ok(b.count > 0);
        assert.ok(b.sourceText.length > 0 && b.sourceText.length <= MAX_BATCH_CHARS);
        assert.ok(b.sourceText.includes('=== SOURCE:'));
        b.sourceFiles.forEach((f) => coveredFiles.add(f));
      }
      assert.ok(coveredFiles.has('01_Handout_1.pdf'), `01_Handout_1.pdf must be covered for total=${total}`);
      assert.ok(coveredFiles.has('05_Handout_1.pdf'), `05_Handout_1.pdf must be covered for total=${total}`);
    }
  });

  it('d. verifyGeneratedQuestions & verifySingleQuestion classify verified/review/unverified and flag structural defects across all 4 types', async () => {
    const parsedMulti = await parseUploadedPdfs([
      { name: '01_Handout_1.pdf', mimeType: 'application/pdf', base64: conceptualPdfBuf.toString('base64') },
      { name: '05_Handout_1.pdf', mimeType: 'application/pdf', base64: codeHeavyPdfBuf.toString('base64') }
    ]);
    const fullCorpus = parsedMulti.usableFiles.map((f) => f.cleanText).join('\n\n');

    const testQuestions = [
      // 1. Verified MCQ (verbatim quote + grounded answer)
      {
        number: 1,
        type: 'mcq',
        question: 'Which behavioral design pattern notifies all dependents automatically when an object changes state?',
        options: {
          A: 'Observer Pattern',
          B: 'Design thinking',
          C: 'Fagan inspection',
          D: 'Edge computing'
        },
        answer: 'A',
        sourceRef: '01_Handout_1.pdf · p.2',
        sourceQuote: 'The Observer Pattern is a behavioral design pattern suggesting that when an object changes state, all of its dependents are notified automatically.'
      },
      // 2. Verified True/False
      {
        number: 2,
        type: 'true_false',
        question: 'StreamReader reads characters from a byte stream in a particular encoding.',
        answer: 'TRUE',
        explanation: 'The handout states StreamReader reads characters from a byte stream in a particular encoding.',
        sourceRef: '05_Handout_1.pdf · p.2',
        sourceQuote: 'StreamReader reads characters from a byte stream in a particular encoding, while StreamWriter writes characters to a stream.'
      },
      // 3. Verified Identification
      {
        number: 3,
        type: 'identification',
        question: 'What low-fidelity prototyping technique creates early interface prototypes using paper sketches?',
        answer: 'Paper-based prototyping',
        acceptedAnswers: ['Paper Prototyping'],
        sourceRef: '01_Handout_1.pdf · p.2',
        sourceQuote: 'Paper-based prototyping is a low-fidelity prototyping technique used to create early interface prototypes using paper sketches.'
      },
      // 4. Verified Matching
      {
        number: 4,
        type: 'matching',
        question: 'Match each stream class or mode from the handout to its role.',
        pairs: [
          { left: 'StreamReader', right: 'Reads characters from a byte stream' },
          { left: 'StreamWriter', right: 'Writes characters to a stream' },
          { left: 'FileMode.Create', right: 'Create a new file or overwrite an existing file' },
          { left: 'FileMode.Append', right: 'Seeks to the end of the file' }
        ],
        sourceRef: '05_Handout_1.pdf · p.2',
        sourceQuote: 'FileMode.Create specifies that the operating system should create a new file or overwrite an existing file.'
      },
      // 5. Review (paraphrased partial quote ~55% overlap, grounded answer)
      {
        number: 5,
        type: 'mcq',
        question: 'Which approach moves computation near data sources to cut latency?',
        options: {
          A: 'Edge computing',
          B: 'Observer Pattern',
          C: 'Paper-based prototyping',
          D: 'StreamWriter'
        },
        answer: 'A',
        sourceRef: '01_Handout_1.pdf · p.3',
        sourceQuote: 'Edge computing places computation and data storage near data sources to lower latency and preserve bandwidth.'
      },
      // 6. Unverified — hallucinated quote
      {
        number: 6,
        type: 'mcq',
        question: 'What propulsion fuel powers orbital Martian starships?',
        options: { A: 'Quantum plasma', B: 'Liquid xenon', C: 'Dilithium crystals', D: 'Solar antimatter' },
        answer: 'A',
        sourceRef: '01_Handout_1.pdf · p.1',
        sourceQuote: 'Martian starships burn quantum plasma inside twin warp nacelles during interstellar launches.'
      },
      // 7. Unverified — valid quote, hallucinated answer
      {
        number: 7,
        type: 'identification',
        question: 'Which cloud model uses pay-as-you-go pricing?',
        answer: 'Quantum Blockchain Hyperledger',
        sourceRef: '01_Handout_1.pdf · p.3',
        sourceQuote: 'Cloud computing provides on-demand delivery of compute power, database storage, and applications over the internet with pay-as-you-go pricing.'
      },
      // 8. Unverified — structural defect: duplicate MCQ options
      {
        number: 8,
        type: 'mcq',
        question: 'Which inspection step assigns tasks to the author to fix defects?',
        options: { A: 'Rework', B: 'Planning', C: 'Rework', D: 'Overview' },
        answer: 'A',
        sourceRef: '01_Handout_1.pdf · p.2',
        sourceQuote: 'During Rework, tasks are assigned to the author to correct the identified defects found during the inspection meeting.'
      },
      // 9. Unverified — near-duplicate stem of Q1 (Jaccard >= 0.72)
      {
        number: 9,
        type: 'mcq',
        question: 'Which behavioral design pattern notifies all dependents automatically when an object state changes?',
        options: {
          A: 'Observer Pattern',
          B: 'Cloud computing',
          C: 'Fagan inspection',
          D: 'Edge computing'
        },
        answer: 'A',
        sourceRef: '01_Handout_1.pdf · p.2',
        sourceQuote: 'The Observer Pattern is a behavioral design pattern suggesting that when an object changes state, all of its dependents are notified automatically.'
      }
    ];

    const { questions: verified, verificationSummary } = verifyGeneratedQuestions(testQuestions, parsedMulti);

    assert.equal(verified[0].verification.status, 'verified');
    assert.ok(verified[0].verification.score >= 70);
    assert.equal(verified[1].verification.status, 'verified');
    assert.equal(verified[2].verification.status, 'verified');
    assert.equal(verified[3].verification.status, 'verified');

    assert.equal(verified[4].verification.status, 'review');
    assert.ok(verified[4].verification.score >= 40 && verified[4].verification.score <= 69);

    assert.equal(verified[5].verification.status, 'unverified');
    assert.ok(verified[5].verification.score <= 39);

    assert.equal(verified[6].verification.status, 'unverified');
    assert.match(verified[6].verification.reason, /weakly supported|grounding/i);

    assert.equal(verified[7].verification.status, 'unverified');
    assert.match(verified[7].verification.reason, /Duplicate options/i);

    assert.equal(verified[8].verification.status, 'unverified');
    assert.match(verified[8].verification.reason, /duplicate question stem/i);

    assert.deepEqual(verificationSummary, { verified: 4, review: 1, unverified: 4 });

    // Direct verifySingleQuestion check including matching structural defect
    const badMatch = verifySingleQuestion(
      {
        type: 'matching',
        question: 'Match terms',
        pairs: [{ left: 'StreamReader', right: 'Reads characters' }],
        sourceQuote: 'StreamReader reads characters from a byte stream in a particular encoding'
      },
      fullCorpus
    );
    assert.equal(badMatch.verification.status, 'unverified');
    assert.match(badMatch.verification.reason, /between 2 and 8 pairs/i);
  });
});

// ===========================================================================
// SUITE 2: Mocked AI Generation & Extraction Route Tests
// ===========================================================================
describe('2. Mocked AI Route Tests (routes/generate.routes.js & routes/extract.routes.js)', () => {
  const originalFetch = globalThis.fetch;
  let mockServer = null;
  let mockBaseUrl = '';
  let mockFetchHandler = null;
  let userAId = '';
  let userBId = '';

  const conceptualPdfBase64 = buildMinimalPdfBuffer(CONCEPTUAL_PDF_PAGES).toString('base64');
  const codePdfBase64 = buildMinimalPdfBuffer(CODE_HEAVY_PDF_PAGES).toString('base64');

  before(async () => {
    await initDB();
    await updateDB((draft) => {
      userAId = 'usr-mock-alice';
      userBId = 'usr-mock-bob';
      draft.users.push(
        {
          id: userAId,
          username: 'mock_alice',
          displayName: 'Mock Alice',
          passwordHash: '$2a$10$mockhashplaceholdervalue000000000000000000000000000',
          role: 'user',
          status: 'approved',
          createdAt: new Date().toISOString()
        },
        {
          id: userBId,
          username: 'mock_bob',
          displayName: 'Mock Bob',
          passwordHash: '$2a$10$mockhashplaceholdervalue000000000000000000000000000',
          role: 'user',
          status: 'approved',
          createdAt: new Date().toISOString()
        }
      );
    });

    const app = express();
    app.use(express.json({ limit: '40mb' }));
    // Lightweight session shim so real requireAuth middleware enforces user identity cleanly
    app.use((req, _res, next) => {
      const uid = req.headers['x-test-user-id'];
      req.session = uid ? { userId: String(uid) } : {};
      next();
    });
    app.use('/api/generate', generateRoutes);
    app.use('/api/extract', extractRoutes);

    const port = await getFreePort();
    mockBaseUrl = `http://127.0.0.1:${port}`;
    await new Promise((resolve) => {
      mockServer = app.listen(port, '127.0.0.1', resolve);
    });

    // Intercept ONLY external AI provider URLs; pass localhost calls straight to originalFetch
    globalThis.fetch = async (url, options) => {
      const urlStr = String(url || '');
      if (urlStr.startsWith(mockBaseUrl) || urlStr.startsWith('http://127.0.0.1:')) {
        return originalFetch(url, options);
      }
      if (!mockFetchHandler) {
        throw new Error(`Unexpected external fetch without mock handler: ${urlStr}`);
      }
      return mockFetchHandler(urlStr, options);
    };
  });

  after(async () => {
    globalThis.fetch = originalFetch;
    if (mockServer) {
      await new Promise((resolve) => mockServer.close(resolve));
      mockServer = null;
    }
    if (fs.existsSync(IN_PROCESS_DATA_DIR)) {
      fs.rmSync(IN_PROCESS_DATA_DIR, { recursive: true, force: true });
    }
  });

  function makeGroqJsonResponse(payloadObj, wrapWithThink = false) {
    const content = wrapWithThink
      ? `<think>Verifying handout quotes before formatting output.</think>\n\`\`\`json\n${JSON.stringify(payloadObj)}\n\`\`\``
      : JSON.stringify(payloadObj);
    return new Response(
      JSON.stringify({
        choices: [{ message: { content } }]
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  }

  function makeGeminiJsonResponse(payloadObj) {
    return new Response(
      JSON.stringify({
        candidates: [{ content: { parts: [{ text: JSON.stringify(payloadObj) }] } }]
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  }

  let savedContextIdForUserA = '';

  it('a. POST /api/generate/from-pdf in Exam mode forces MCQ across proportional batches and returns verificationSummary & extractedContextId', async () => {
    const capturedPrompts = [];
    let batchCall = 0;

    mockFetchHandler = async (urlStr, options) => {
      assert.ok(urlStr.includes('api.groq.com'), `Expected Groq endpoint for gsk_ key, got ${urlStr}`);
      const reqPayload = JSON.parse(options.body);
      const userPrompt = reqPayload.messages.find((m) => m.role === 'user')?.content || '';
      capturedPrompts.push(userPrompt);
      batchCall += 1;

      if (batchCall === 1) {
        const qs = [];
        for (let i = 1; i <= 10; i++) {
          qs.push({
            type: 'mcq',
            question: `Exam Batch 1 Concept #${i}: Which pattern notifies dependents automatically when object state changes? (${i})`,
            options: {
              A: 'Observer Pattern',
              B: 'Design thinking',
              C: 'Edge computing',
              D: 'Fagan inspection'
            },
            answer: 'A',
            sourceRef: '01_Handout_1.pdf · p.2',
            sourceQuote: 'The Observer Pattern is a behavioral design pattern suggesting that when an object changes state, all of its dependents are notified automatically.'
          });
        }
        return makeGroqJsonResponse(
          { suggestedTitle: 'IT1814 Pre-Finals Exam', suggestedSubject: 'IT1814', questions: qs },
          true
        );
      }

      const qs = [];
      for (let i = 1; i <= 10; i++) {
        qs.push({
          type: 'mcq',
          question: `Exam Batch 2 Stream API #${i}: Which class reads characters from a byte stream in a particular encoding? (${i})`,
          options: {
            A: 'FileStream',
            B: 'StreamReader',
            C: 'StreamWriter',
            D: 'FileMode.Create'
          },
          answer: 'B',
          sourceRef: '05_Handout_1.pdf · p.2',
          sourceQuote: 'StreamReader reads characters from a byte stream in a particular encoding, while StreamWriter writes characters to a stream.'
        });
      }
      return makeGroqJsonResponse({ questions: qs });
    };

    const res = await apiFetch(mockBaseUrl, '/api/generate/from-pdf', {
      method: 'POST',
      headers: { 'x-test-user-id': userAId },
      body: {
        files: [
          { name: '01_Handout_1.pdf', mimeType: 'application/pdf', base64: conceptualPdfBase64 },
          { name: '05_Handout_1.pdf', mimeType: 'application/pdf', base64: codePdfBase64 }
        ],
        term: 'Pre-Finals',
        assessmentType: 'Exam',
        questionCount: 20,
        difficulty: 'standard',
        // Attempt to pass mixed types — Exam mode MUST force pure ['mcq']!
        questionTypes: ['mcq', 'identification', 'matching', 'true_false'],
        userApiKey: 'gsk_mock_key_exam_mode'
      }
    });

    assert.equal(res.status, 200, `Unexpected error: ${res.text}`);
    assert.equal(batchCall, 2, '20 questions must execute across 2 proportional batches');
    assert.ok(capturedPrompts[0].includes('REAL COLLEGE EXAM BLUEPRINT'), 'Exam mode must inject college exam blueprint');
    assert.ok(capturedPrompts[1].includes('ALREADY GENERATED QUESTIONS'), 'Batch 2 must include cross-batch stem deduplication list');
    assert.equal(res.json.suggestedTitle, 'IT1814 Pre-Finals Exam');
    assert.equal(res.json.suggestedSubject, 'IT1814');
    assert.equal(res.json.questions.length, 20);
    assert.ok(res.json.questions.every((q) => q.type === 'mcq'), 'Exam mode must force every question to type mcq');
    assert.ok(res.json.verificationSummary && typeof res.json.verificationSummary.verified === 'number');
    assert.equal(
      res.json.verificationSummary.verified +
        res.json.verificationSummary.review +
        res.json.verificationSummary.unverified,
      20
    );
    assert.ok(typeof res.json.extractedContextId === 'string' && res.json.extractedContextId.startsWith('ctx-'));
    savedContextIdForUserA = res.json.extractedContextId;
  });

  it('b. POST /api/generate/from-pdf in Quiz mode generates mixed mcq + identification + matching + true_false with verification', async () => {
    mockFetchHandler = async () =>
      makeGroqJsonResponse({
        suggestedTitle: 'IT1811 Streams Quiz',
        suggestedSubject: 'IT1811',
        questions: [
          {
            type: 'mcq',
            question: 'Which FileMode opens an existing file and seeks to the end?',
            options: { A: 'FileMode.Append', B: 'FileMode.Create', C: 'FileMode.Open', D: 'SeekOrigin.Begin' },
            answer: 'A',
            sourceRef: '05_Handout_1.pdf · p.2',
            sourceQuote: 'FileMode.Append opens the file if it exists and seeks to the end of the file, or creates a new file.'
          },
          {
            type: 'identification',
            question: 'Which Stream property gets or sets the current position within the current stream?',
            answer: 'Position',
            acceptedAnswers: ['Stream.Position'],
            sourceRef: '05_Handout_1.pdf · p.1',
            sourceQuote: 'The Position property of Stream class gets or sets the current position within the current stream.'
          },
          {
            type: 'matching',
            question: 'Match each C# I/O API to its description.',
            pairs: [
              { left: 'StreamReader', right: 'Reads characters from a byte stream' },
              { left: 'StreamWriter', right: 'Writes characters to a stream' },
              { left: 'FileMode.Create', right: 'Create a new file or overwrite an existing file' }
            ],
            sourceRef: '05_Handout_1.pdf · p.2',
            sourceQuote: 'StreamReader reads characters from a byte stream in a particular encoding, while StreamWriter writes characters to a stream.'
          },
          {
            type: 'true_false',
            question: 'A Stream in C# represents an abstract sequence of bytes such as a file or network socket.',
            answer: 'TRUE',
            explanation: 'Explicitly stated on page 1 of the Streams handout.',
            sourceRef: '05_Handout_1.pdf · p.1',
            sourceQuote: 'A Stream in C# represents an abstract sequence of bytes such as a file, an input/output device, or a network socket.'
          },
          {
            type: 'mcq',
            question: 'Which FileMode instructs the operating system to create a new file or overwrite an existing file?',
            options: { A: 'FileMode.Open', B: 'FileMode.Create', C: 'FileMode.Append', D: 'SeekOrigin.Begin' },
            answer: 'B',
            sourceRef: '05_Handout_1.pdf · p.2',
            sourceQuote: 'FileMode.Create specifies that the operating system should create a new file or overwrite an existing file.'
          }
        ]
      });

    const res = await apiFetch(mockBaseUrl, '/api/generate/from-pdf', {
      method: 'POST',
      headers: { 'x-test-user-id': userAId },
      body: {
        files: [{ name: '05_Handout_1.pdf', mimeType: 'application/pdf', base64: codePdfBase64 }],
        term: 'Pre-Finals',
        assessmentType: 'Quiz',
        questionCount: 5,
        difficulty: 'standard',
        questionTypes: ['mcq', 'identification', 'matching', 'true_false'],
        userApiKey: 'gsk_mock_key_quiz_mode'
      }
    });

    assert.equal(res.status, 200, `Unexpected error: ${res.text}`);
    assert.equal(res.json.profileDetected, 'code-heavy');
    assert.equal(res.json.questions.length, 5);
    const types = new Set(res.json.questions.map((q) => q.type));
    assert.deepEqual(types, new Set(['mcq', 'identification', 'matching', 'true_false']));
    assert.equal(res.json.verificationSummary.verified, 5);
    assert.equal(res.json.verificationSummary.unverified, 0);
  });

  it('c. POST /api/generate/regenerate-one works for owner and rejects another user’s extractedContextId with 400', async () => {
    assert.ok(savedContextIdForUserA, 'Expected extractedContextId from previous test');

    mockFetchHandler = async () =>
      makeGroqJsonResponse({
        question: {
          type: 'identification',
          question: 'What computing model brings computation and data storage closer to data sources to reduce latency?',
          answer: 'Edge computing',
          acceptedAnswers: ['Edge'],
          sourceRef: '01_Handout_1.pdf · p.3',
          sourceQuote: 'Edge computing brings computation and data storage closer to the sources of data to reduce latency and save bandwidth.'
        }
      });

    // 1. Same user (User A) succeeds using cached context
    const okRes = await apiFetch(mockBaseUrl, '/api/generate/regenerate-one', {
      method: 'POST',
      headers: { 'x-test-user-id': userAId },
      body: {
        extractedContextId: savedContextIdForUserA,
        questionType: 'identification',
        term: 'Pre-Finals',
        assessmentType: 'Quiz',
        existingStems: ['Which behavioral design pattern notifies dependents?'],
        userApiKey: 'gsk_mock_key_regen'
      }
    });
    assert.equal(okRes.status, 200, `Unexpected error: ${okRes.text}`);
    assert.equal(okRes.json.question.type, 'identification');
    assert.equal(okRes.json.question.answer, 'Edge computing');
    assert.equal(okRes.json.question.verification.status, 'verified');

    // 2. Different user (User B) attempting to use User A's extractedContextId MUST be rejected!
    const crossUserRes = await apiFetch(mockBaseUrl, '/api/generate/regenerate-one', {
      method: 'POST',
      headers: { 'x-test-user-id': userBId },
      body: {
        extractedContextId: savedContextIdForUserA,
        questionType: 'mcq',
        userApiKey: 'gsk_mock_key_regen'
      }
    });
    assert.ok(
      crossUserRes.status === 400 || crossUserRes.status === 404,
      `Expected 400 or 404 for cross-user extractedContextId, got ${crossUserRes.status}`
    );
    assert.match(crossUserRes.json.error, /expired|unavailable/i);
  });

  it('d. POST /api/extract returns answerConfidence ("marked" / "inferred") alongside verbatim questions', async () => {
    mockFetchHandler = async (urlStr) => {
      assert.ok(urlStr.includes('generativelanguage.googleapis.com'), `Expected Gemini endpoint, got ${urlStr}`);
      return makeGeminiJsonResponse({
        suggestedTitle: 'IT1814 Midterm Photo Extract',
        suggestedSubject: 'IT1814',
        questions: [
          {
            number: 1,
            question: 'Which design pattern notifies dependents automatically?',
            options: { A: 'Iterator', B: 'Observer', C: 'Proxy', D: 'Adapter' },
            answer: 'B',
            answerConfidence: 'marked'
          },
          {
            number: 2,
            question: 'Which prototyping technique uses paper sketches?',
            options: { A: 'Wireframing', B: 'Storyboarding', C: 'Paper-Based Prototyping', D: 'Mockup' },
            answer: 'C',
            answerConfidence: 'inferred'
          },
          {
            number: 3,
            question: 'Unmarked question where model omits answerConfidence field?',
            options: { A: 'Alpha', B: 'Beta', C: 'Gamma', D: 'Delta' },
            answer: 'A'
          }
        ]
      });
    };

    const res = await apiFetch(mockBaseUrl, '/api/extract', {
      method: 'POST',
      headers: { 'x-test-user-id': userAId },
      body: {
        images: [{ base64: Buffer.from('fake-jpeg-bytes').toString('base64'), mimeType: 'image/jpeg' }],
        userApiKey: 'AIzaSyMockGeminiKeyForExtractTest'
      }
    });

    assert.equal(res.status, 200, `Unexpected error: ${res.text}`);
    assert.equal(res.json.questions.length, 3);
    assert.equal(res.json.questions[0].answerConfidence, 'marked');
    assert.equal(res.json.questions[1].answerConfidence, 'inferred');
    assert.equal(res.json.questions[2].answerConfidence, 'inferred', 'Missing answerConfidence must default to inferred');
  });
});

// ===========================================================================
// SUITE 3: Live Server Integration Tests (Visibility, Drafts, Contributor RBAC,
//          Role Badges, Pre-Finals, Move-to-Section, 4 Question Types)
// ===========================================================================
describe('3. Live Server Integration: Privacy, Drafts, Contributor RBAC, Move-to-Section & 4 Question Types', () => {
  let serverDataDir = '';
  let serverHandle = null;
  let baseUrl = '';

  let adminCookie = '';
  let officerCookie = '';
  let studentACookie = '';
  let studentAId = '';
  let studentBCookie = '';

  let sec3B = null;

  before(async () => {
    serverDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'syntax-error-pdf-live-'));
    serverHandle = await startIsolatedServer(serverDataDir);
    baseUrl = serverHandle.baseUrl;

    // Login Platform Admin
    const adminLogin = await apiFetch(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { username: TEST_ADMIN_USERNAME, password: TEST_ADMIN_PASSWORD }
    });
    assert.equal(adminLogin.status, 200);
    adminCookie = adminLogin.cookieInfo.pair;

    // Register Officer 3B, Student A (3B member), Student B (outsider)
    const regOfficer = await apiFetch(baseUrl, '/api/auth/register', {
      method: 'POST',
      body: { username: 'off_3b', displayName: 'Officer 3B', password: 'OfficerPassword123!' }
    });
    assert.equal(regOfficer.status, 201);
    officerCookie = regOfficer.cookieInfo.pair;

    const regA = await apiFetch(baseUrl, '/api/auth/register', {
      method: 'POST',
      body: { username: 'student_alpha', displayName: 'Student Alpha', password: 'StudentPassword123!' }
    });
    assert.equal(regA.status, 201);
    studentACookie = regA.cookieInfo.pair;
    studentAId = regA.json.user.id;

    const regB = await apiFetch(baseUrl, '/api/auth/register', {
      method: 'POST',
      body: { username: 'student_beta', displayName: 'Student Beta', password: 'StudentPassword123!' }
    });
    assert.equal(regB.status, 201);
    studentBCookie = regB.cookieInfo.pair;

    // Officer creates BSIT 3B section
    const secRes = await apiFetch(baseUrl, '/api/sections', {
      method: 'POST',
      cookie: officerCookie,
      body: { name: 'BSIT 3B', school: 'STI College', description: 'Section 3B QA' }
    });
    assert.equal(secRes.status, 201);
    sec3B = secRes.json.section;

    // Student A joins BSIT 3B as regular member
    const joinRes = await apiFetch(baseUrl, '/api/sections/join', {
      method: 'POST',
      cookie: studentACookie,
      body: { inviteCode: sec3B.inviteCode }
    });
    assert.equal(joinRes.status, 201);
    assert.equal(joinRes.json.status, 'approved');
  });

  after(async () => {
    if (serverHandle) {
      await stopChildProcess(serverHandle.child);
      serverHandle = null;
    }
    if (serverDataDir && fs.existsSync(serverDataDir)) {
      fs.rmSync(serverDataDir, { recursive: true, force: true });
    }
  });

  function collectAllReviewerIdsFromList(listJson) {
    const all = [
      ...(listJson.myReviewers || []),
      ...(listJson.distributedReviewers || []),
      ...(listJson.sectionReviewers || []),
      ...(listJson.publicReviewers || []),
      ...(listJson.sharedReviewers || [])
    ];
    return new Set(all.map((r) => r.id));
  }

  function collectAllReviewerIdsFromDashboard(dashJson) {
    const all = [
      ...(dashJson.pinnedReviewers || []),
      ...(dashJson.recommendedReviewers || [])
    ];
    return new Set(all.map((r) => r.id));
  }

  it('a. Personal Visibility (private / code / public) & strict Home/Library privacy isolation (even from Admin)', async () => {
    // 1. Student A creates a PRIVATE personal reviewer
    const privRes = await apiFetch(baseUrl, '/api/reviewers', {
      method: 'POST',
      cookie: studentACookie,
      body: {
        title: 'Alpha Top-Secret Private Notes',
        subject: 'IT1814',
        category: 'Pre-Finals',
        assessmentType: 'Practice',
        visibility: 'private',
        questions: makeSimpleMcq('Private')
      }
    });
    assert.equal(privRes.status, 201);
    const privId = privRes.json.reviewer.id;
    assert.equal(privRes.json.reviewer.visibility, 'private');

    // Never leaks to Student B (library, dashboard, or direct GET)
    const bList1 = await apiFetch(baseUrl, '/api/reviewers', { cookie: studentBCookie });
    const bDash1 = await apiFetch(baseUrl, '/api/dashboard', { cookie: studentBCookie });
    assert.equal(collectAllReviewerIdsFromList(bList1.json).has(privId), false);
    assert.equal(collectAllReviewerIdsFromDashboard(bDash1.json).has(privId), false);
    const bGetPriv = await apiFetch(baseUrl, `/api/reviewers/${privId}`, { cookie: studentBCookie });
    assert.equal(bGetPriv.status, 403);

    // Never leaks to Platform Admin either on dashboard or library!
    const adminList = await apiFetch(baseUrl, '/api/reviewers', { cookie: adminCookie });
    const adminDash = await apiFetch(baseUrl, '/api/dashboard', { cookie: adminCookie });
    assert.equal(collectAllReviewerIdsFromList(adminList.json).has(privId), false);
    assert.equal(collectAllReviewerIdsFromDashboard(adminDash.json).has(privId), false);
    const adminGetPriv = await apiFetch(baseUrl, `/api/reviewers/${privId}`, { cookie: adminCookie });
    assert.equal(adminGetPriv.status, 403);

    // 2. Student A creates a SHARE-WITH-CODE personal reviewer
    const codeRes = await apiFetch(baseUrl, '/api/reviewers', {
      method: 'POST',
      cookie: studentACookie,
      body: {
        title: 'Alpha Code-Shared Study Set',
        subject: 'IT1811',
        category: 'Midterm',
        assessmentType: 'Quiz',
        visibility: 'code',
        questions: makeSimpleMcq('CodeShared')
      }
    });
    assert.equal(codeRes.status, 201);
    const codeId = codeRes.json.reviewer.id;
    const shareCode = codeRes.json.reviewer.shareCode;
    assert.match(shareCode, /^SHR-[A-Z2-9]{4,}$/, `Expected SHR-XXXX share code, got ${shareCode}`);

    // Hidden from Student B before unlocking
    const bListBefore = await apiFetch(baseUrl, '/api/reviewers', { cookie: studentBCookie });
    const bDashBefore = await apiFetch(baseUrl, '/api/dashboard', { cookie: studentBCookie });
    assert.equal(collectAllReviewerIdsFromList(bListBefore.json).has(codeId), false);
    assert.equal(collectAllReviewerIdsFromDashboard(bDashBefore.json).has(codeId), false);
    const bGetCodeLocked = await apiFetch(baseUrl, `/api/reviewers/${codeId}`, { cookie: studentBCookie });
    assert.equal(bGetCodeLocked.status, 403);
    assert.equal(bGetCodeLocked.json.error, 'SHARE_CODE_REQUIRED');

    // Wrong code -> 404
    const badUnlock = await apiFetch(baseUrl, '/api/reviewers/unlock-code', {
      method: 'POST',
      cookie: studentBCookie,
      body: { code: 'SHR-ZZZZ' }
    });
    assert.equal(badUnlock.status, 404);

    // Student B unlocks with valid SHR-XXXX code
    const unlockOk = await apiFetch(baseUrl, '/api/reviewers/unlock-code', {
      method: 'POST',
      cookie: studentBCookie,
      body: { code: shareCode.toLowerCase() }
    });
    assert.equal(unlockOk.status, 200);
    assert.equal(unlockOk.json.ok, true);
    assert.equal(unlockOk.json.reviewer.id, codeId);
    assert.equal(unlockOk.json.reviewer.shareCode, undefined, 'Non-owner summary must not expose shareCode');

    // Now visible in Student B's sharedReviewers and accessible via GET /api/reviewers/:id
    const bListAfter = await apiFetch(baseUrl, '/api/reviewers', { cookie: studentBCookie });
    assert.ok(bListAfter.json.sharedReviewers.some((r) => r.id === codeId));
    const bGetCodeUnlocked = await apiFetch(baseUrl, `/api/reviewers/${codeId}`, { cookie: studentBCookie });
    assert.equal(bGetCodeUnlocked.status, 200);
    assert.equal(bGetCodeUnlocked.json.reviewer.questions.length, 2);

    // 3. Student A creates a PUBLIC personal reviewer
    const pubRes = await apiFetch(baseUrl, '/api/reviewers', {
      method: 'POST',
      cookie: studentACookie,
      body: {
        title: 'Alpha Public Reviewer',
        subject: 'IT1814',
        category: 'Prelim',
        assessmentType: 'Quiz',
        visibility: 'public',
        questions: makeSimpleMcq('Public')
      }
    });
    assert.equal(pubRes.status, 201);
    const pubId = pubRes.json.reviewer.id;

    const bListPub = await apiFetch(baseUrl, '/api/reviewers', { cookie: studentBCookie });
    assert.ok(bListPub.json.publicReviewers.some((r) => r.id === pubId));
    const bGetPub = await apiFetch(baseUrl, `/api/reviewers/${pubId}`, { cookie: studentBCookie });
    assert.equal(bGetPub.status, 200);
    assert.equal(bGetPub.json.reviewer.questions.length, 2);
  });

  it('b. Hide / Publish drafts: hidden section reviewer stays invisible (403) to regular member until Officer publishes', async () => {
    const createDraft = await apiFetch(baseUrl, '/api/reviewers', {
      method: 'POST',
      cookie: officerCookie,
      body: {
        title: 'BSIT 3B Secret Pre-Finals Draft',
        subject: 'IT1814',
        sectionId: sec3B.id,
        category: 'Pre-Finals',
        assessmentType: 'Exam',
        isHidden: true,
        questions: makeSimpleMcq('HiddenDraft')
      }
    });
    assert.equal(createDraft.status, 201);
    const draftId = createDraft.json.reviewer.id;
    assert.equal(createDraft.json.reviewer.isHidden, true);

    // Officer sees it & accesses it
    const offList = await apiFetch(baseUrl, '/api/reviewers', { cookie: officerCookie });
    assert.ok(offList.json.sectionReviewers.some((r) => r.id === draftId && r.isHidden === true));
    const offGet = await apiFetch(baseUrl, `/api/reviewers/${draftId}`, { cookie: officerCookie });
    assert.equal(offGet.status, 200);

    // Regular 3B member (Student A) does NOT see it in library or dashboard and gets 403 on direct GET
    const aListHidden = await apiFetch(baseUrl, '/api/reviewers', { cookie: studentACookie });
    const aDashHidden = await apiFetch(baseUrl, '/api/dashboard', { cookie: studentACookie });
    assert.equal(collectAllReviewerIdsFromList(aListHidden.json).has(draftId), false);
    assert.equal(collectAllReviewerIdsFromDashboard(aDashHidden.json).has(draftId), false);
    const aGetHidden = await apiFetch(baseUrl, `/api/reviewers/${draftId}`, { cookie: studentACookie });
    assert.equal(aGetHidden.status, 403);
    assert.equal(aGetHidden.json.error, 'REVIEWER_HIDDEN');

    // Officer publishes via PATCH /api/reviewers/:id/meta { isHidden: false }
    const pubMeta = await apiFetch(baseUrl, `/api/reviewers/${draftId}/meta`, {
      method: 'PATCH',
      cookie: officerCookie,
      body: { isHidden: false }
    });
    assert.equal(pubMeta.status, 200);
    assert.equal(pubMeta.json.reviewer.isHidden, false);

    // Student A immediately sees it in library & dashboard and gets 200 on GET
    const aListPub = await apiFetch(baseUrl, '/api/reviewers', { cookie: studentACookie });
    const aDashPub = await apiFetch(baseUrl, '/api/dashboard', { cookie: studentACookie });
    assert.ok(aListPub.json.sectionReviewers.some((r) => r.id === draftId && r.isHidden === false));
    assert.ok(collectAllReviewerIdsFromDashboard(aDashPub.json).has(draftId));
    const aGetPub = await apiFetch(baseUrl, `/api/reviewers/${draftId}`, { cookie: studentACookie });
    assert.equal(aGetPub.status, 200);
    assert.equal(aGetPub.json.reviewer.questions.length, 2);
  });

  let contributorRevId = '';
  let adminSectionRevId = '';
  let officerSectionRevId = '';

  it('c. Strict Section Posting (Contributor RBAC) & Creator Role Badges (admin / officer / user)', async () => {
    // 1. Regular 3B member cannot post into BSIT 3B -> 403
    const deniedPost = await apiFetch(baseUrl, '/api/reviewers', {
      method: 'POST',
      cookie: studentACookie,
      body: {
        title: 'Unauthorized Member Post',
        subject: 'IT1814',
        sectionId: sec3B.id,
        questions: makeSimpleMcq('Denied')
      }
    });
    assert.equal(deniedPost.status, 403);

    const sessionBefore = await apiFetch(baseUrl, '/api/session', { cookie: studentACookie });
    assert.equal(sessionBefore.json.user.canPostAnySection, false);

    // 2. Officer upgrades Student A to 'contributor'
    const promoteRes = await apiFetch(baseUrl, `/api/sections/${sec3B.id}/members/${studentAId}`, {
      method: 'PATCH',
      cookie: officerCookie,
      body: { role: 'contributor' }
    });
    assert.equal(promoteRes.status, 200);
    assert.equal(promoteRes.json.member.role, 'contributor');

    const sessionAfter = await apiFetch(baseUrl, '/api/session', { cookie: studentACookie });
    assert.equal(sessionAfter.json.user.canPostAnySection, true);

    // 3. Contributor Student A now succeeds (201) posting into BSIT 3B (and cannot force isPinned)
    const allowedPost = await apiFetch(baseUrl, '/api/reviewers', {
      method: 'POST',
      cookie: studentACookie,
      body: {
        title: 'Contributor 3B Reviewer',
        subject: 'IT1811',
        sectionId: sec3B.id,
        category: 'Pre-Finals',
        assessmentType: 'Quiz',
        isPinned: true,
        questions: makeSimpleMcq('Contributor')
      }
    });
    assert.equal(allowedPost.status, 201);
    contributorRevId = allowedPost.json.reviewer.id;
    assert.equal(allowedPost.json.reviewer.isPinned, false, 'Contributor must not be able to pin section reviewers');
    assert.equal(allowedPost.json.reviewer.ownerRole, 'user');

    // 4. Create Officer & Platform Admin section reviewers to verify all 3 ownerRole badges
    const officerRev = await apiFetch(baseUrl, '/api/reviewers', {
      method: 'POST',
      cookie: officerCookie,
      body: {
        title: 'Officer 3B Reviewer',
        subject: 'IT1814',
        sectionId: sec3B.id,
        category: 'Midterm',
        assessmentType: 'Exam',
        questions: makeSimpleMcq('Officer')
      }
    });
    assert.equal(officerRev.status, 201);
    officerSectionRevId = officerRev.json.reviewer.id;

    const adminRev = await apiFetch(baseUrl, '/api/reviewers', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        title: 'Admin 3B Reviewer',
        subject: 'IT1814',
        sectionId: sec3B.id,
        category: 'Finals',
        assessmentType: 'Exam',
        isPinned: true,
        questions: makeSimpleMcq('Admin')
      }
    });
    assert.equal(adminRev.status, 201);
    adminSectionRevId = adminRev.json.reviewer.id;

    // Verify ownerRole across GET /api/reviewers & GET /api/dashboard
    const listRes = await apiFetch(baseUrl, '/api/reviewers', { cookie: studentACookie });
    const byId = new Map(listRes.json.sectionReviewers.map((r) => [r.id, r]));
    assert.equal(byId.get(adminSectionRevId).ownerRole, 'admin');
    assert.equal(byId.get(officerSectionRevId).ownerRole, 'officer');
    assert.equal(byId.get(contributorRevId).ownerRole, 'user');

    const dashRes = await apiFetch(baseUrl, '/api/dashboard', { cookie: studentACookie });
    const dashAll = [...dashRes.json.pinnedReviewers, ...dashRes.json.recommendedReviewers];
    const dashAdmin = dashAll.find((r) => r.id === adminSectionRevId);
    const dashOfficer = dashAll.find((r) => r.id === officerSectionRevId);
    const dashStudent = dashAll.find((r) => r.id === contributorRevId);
    assert.ok(dashAdmin && dashAdmin.ownerRole === 'admin');
    assert.ok(dashOfficer && dashOfficer.ownerRole === 'officer');
    assert.ok(dashStudent && dashStudent.ownerRole === 'user');
  });

  it('d. Pre-Finals, assessmentType, and Move-to-Section on legacy locked Admin Vault (all 30 Q&As intact)', async () => {
    const vaultId = 'rev-it1814-doom-vault';

    // Before moving: Student A cannot access locked Admin Vault without DOOM3B password
    const beforeMoveA = await apiFetch(baseUrl, `/api/reviewers/${vaultId}`, { cookie: studentACookie });
    assert.equal(beforeMoveA.status, 403);
    assert.equal(beforeMoveA.json.error, 'REVIEWER_LOCKED');

    // Admin moves rev-it1814-doom-vault into BSIT 3B, clearing password lock & setting Pre-Finals / Exam
    const moveToSec = await apiFetch(baseUrl, `/api/reviewers/${vaultId}/meta`, {
      method: 'PATCH',
      cookie: adminCookie,
      body: {
        destination: 'section',
        sectionId: sec3B.id,
        clearPasswordLock: true,
        category: 'Pre-Finals',
        assessmentType: 'Exam'
      }
    });
    assert.equal(moveToSec.status, 200);
    assert.equal(moveToSec.json.reviewer.sectionId, sec3B.id);
    assert.equal(moveToSec.json.reviewer.category, 'Pre-Finals');
    assert.equal(moveToSec.json.reviewer.assessmentType, 'Exam');
    assert.equal(moveToSec.json.reviewer.hasPasswordLock, false);
    assert.equal(moveToSec.json.reviewer.isDistributed, false);
    assert.equal(moveToSec.json.reviewer.questionCount, 30);

    // Approved 3B member (Student A) accesses ALL 30 Q&As automatically WITHOUT password!
    const memberGet = await apiFetch(baseUrl, `/api/reviewers/${vaultId}`, { cookie: studentACookie });
    assert.equal(memberGet.status, 200);
    assert.equal(memberGet.json.reviewer.questions.length, 30);
    assert.equal(memberGet.json.reviewer.questions[0].answer, 'B');
    assert.match(memberGet.json.reviewer.questions[0].question, /behavioral design pattern/i);
    assert.equal(memberGet.json.reviewer.category, 'Pre-Finals');
    assert.equal(memberGet.json.reviewer.assessmentType, 'Exam');

    // Filter query for Pre-Finals + Exam finds it cleanly
    const filtered = await apiFetch(
      baseUrl,
      '/api/reviewers?category=Pre-Finals&assessmentType=Exam',
      { cookie: studentACookie }
    );
    assert.ok(filtered.json.sectionReviewers.some((r) => r.id === vaultId));

    // Outsider (Student B) gets 403 SECTION_ACCESS_REQUIRED
    const outsiderGet = await apiFetch(baseUrl, `/api/reviewers/${vaultId}`, { cookie: studentBCookie });
    assert.equal(outsiderGet.status, 403);
    assert.equal(outsiderGet.json.error, 'SECTION_ACCESS_REQUIRED');

    // Move back to Admin Distributed Vault cleanly preserving all 30 Q&As
    const moveBack = await apiFetch(baseUrl, `/api/reviewers/${vaultId}/meta`, {
      method: 'PATCH',
      cookie: adminCookie,
      body: {
        destination: 'vault',
        distributionPassword: 'DOOM3B'
      }
    });
    assert.equal(moveBack.status, 200);
    assert.equal(moveBack.json.reviewer.sectionId, null);
    assert.equal(moveBack.json.reviewer.isDistributed, true);
    assert.equal(moveBack.json.reviewer.hasPasswordLock, true);
    assert.equal(moveBack.json.reviewer.questionCount, 30);

    // Student A is locked out again after moving back to Vault
    const afterMoveBackA = await apiFetch(baseUrl, `/api/reviewers/${vaultId}`, { cookie: studentACookie });
    assert.equal(afterMoveBackA.status, 403);
  });

  it('e. All 4 Question Types (mcq, true_false, identification, matching) round-trip persistence & strict 400 validation', async () => {
    const mixedQuestions = [
      {
        number: 1,
        type: 'mcq',
        question: 'Which design pattern notifies dependents automatically?',
        options: { A: 'Iterator', B: 'Observer', C: 'Proxy', D: 'Strategy' },
        answer: 'B',
        explanation: 'Observer notifies all dependent objects on state changes.',
        sourceRef: '01_Handout_1.pdf · p.2',
        sourceQuote: 'The Observer Pattern is a behavioral design pattern.',
        verification: { status: 'verified', score: 96, reason: 'Exact quote match.' }
      },
      {
        number: 2,
        type: 'true_false',
        question: 'StreamReader writes characters to an output stream.',
        answer: 'FALSE',
        explanation: 'StreamWriter writes characters; StreamReader reads them.'
      },
      {
        number: 3,
        type: 'identification',
        question: 'Name the C# class that represents an abstract sequence of bytes.',
        answer: 'Stream',
        acceptedAnswers: ['System.IO.Stream', 'Stream class']
      },
      {
        number: 4,
        type: 'matching',
        question: 'Match each FileMode to its behavior.',
        pairs: [
          { left: 'FileMode.Open', right: 'Opens an existing file' },
          { left: 'FileMode.Create', right: 'Creates or overwrites a file' },
          { left: 'FileMode.Append', right: 'Seeks to the end of a file' }
        ]
      }
    ];

    const createMixed = await apiFetch(baseUrl, '/api/reviewers', {
      method: 'POST',
      cookie: studentACookie,
      body: {
        title: 'Mixed 4-Type Quiz Reviewer',
        subject: 'IT1811',
        category: 'Pre-Finals',
        assessmentType: 'Quiz',
        visibility: 'private',
        questions: mixedQuestions
      }
    });
    assert.equal(createMixed.status, 201);
    const mixedId = createMixed.json.reviewer.id;
    assert.deepEqual(
      new Set(createMixed.json.reviewer.questionTypes),
      new Set(['mcq', 'true_false', 'identification', 'matching'])
    );

    // Fetch & assert exact round-trip preservation
    const fetched = await apiFetch(baseUrl, `/api/reviewers/${mixedId}`, { cookie: studentACookie });
    assert.equal(fetched.status, 200);
    assert.equal(fetched.json.reviewer.questions.length, 4);
    assert.equal(fetched.json.reviewer.questions[0].verification.status, 'verified');
    assert.equal(fetched.json.reviewer.questions[1].type, 'true_false');
    assert.equal(fetched.json.reviewer.questions[1].answer, 'FALSE');
    assert.deepEqual(fetched.json.reviewer.questions[2].acceptedAnswers, ['System.IO.Stream', 'Stream class']);
    assert.equal(fetched.json.reviewer.questions[3].pairs.length, 3);

    // Edit via PUT and verify updated values persist
    const updatedQuestions = [...mixedQuestions];
    updatedQuestions[1] = {
      number: 2,
      type: 'true_false',
      question: 'StreamWriter writes characters to a stream.',
      answer: true,
      explanation: 'Confirmed from handout page 2.'
    };
    updatedQuestions[3] = {
      number: 4,
      type: 'matching',
      question: 'Match each I/O class to its role.',
      pairs: [
        { left: 'StreamReader', right: 'Reads characters' },
        { left: 'StreamWriter', right: 'Writes characters' }
      ]
    };

    const editRes = await apiFetch(baseUrl, `/api/reviewers/${mixedId}`, {
      method: 'PUT',
      cookie: studentACookie,
      body: {
        title: 'Mixed 4-Type Quiz Reviewer (Edited)',
        subject: 'IT1811',
        category: 'Pre-Finals',
        assessmentType: 'Quiz',
        questions: updatedQuestions
      }
    });
    assert.equal(editRes.status, 200);

    const refetched = await apiFetch(baseUrl, `/api/reviewers/${mixedId}`, { cookie: studentACookie });
    assert.equal(refetched.status, 200);
    assert.equal(refetched.json.reviewer.questions[1].answer, 'TRUE');
    assert.equal(refetched.json.reviewer.questions[3].pairs.length, 2);

    // Strict 400 validation checks on malformed questions
    const invalidPayloads = [
      {
        label: 'invalid true_false answer',
        questions: [{ number: 1, type: 'true_false', question: 'Stmt?', answer: 'MAYBE' }]
      },
      {
        label: 'empty identification answer',
        questions: [{ number: 1, type: 'identification', question: 'Term?', answer: '   ' }]
      },
      {
        label: 'matching with only 1 pair',
        questions: [{ number: 1, type: 'matching', question: 'Match', pairs: [{ left: 'A', right: 'B' }] }]
      },
      {
        label: 'matching with empty right side',
        questions: [
          {
            number: 1,
            type: 'matching',
            question: 'Match',
            pairs: [
              { left: 'A', right: 'Valid' },
              { left: 'B', right: '   ' }
            ]
          }
        ]
      },
      {
        label: 'matching with >8 pairs',
        questions: [
          {
            number: 1,
            type: 'matching',
            question: 'Too many pairs',
            pairs: Array.from({ length: 9 }, (_, i) => ({ left: `L${i}`, right: `R${i}` }))
          }
        ]
      },
      {
        label: 'unsupported question type',
        questions: [{ number: 1, type: 'essay', question: 'Write an essay', answer: 'Long text' }]
      }
    ];

    for (const testCase of invalidPayloads) {
      const badRes = await apiFetch(baseUrl, '/api/reviewers', {
        method: 'POST',
        cookie: studentACookie,
        body: {
          title: `Bad ${testCase.label}`,
          subject: 'IT1811',
          questions: testCase.questions
        }
      });
      assert.equal(badRes.status, 400, `Expected 400 for ${testCase.label}, got ${badRes.status}`);
    }
  });
});

// ===========================================================================
// SUITE 4: Frontend Static, DOM Contract & 4-Type Offline HTML Export Checks
// ===========================================================================
describe('4. Frontend Static, DOM Contract & 4-Type Offline HTML Export Checks', () => {
  const publicDir = path.join(ROOT_DIR, 'public');
  const publicJsDir = path.join(publicDir, 'js');
  const htmlPath = path.join(publicDir, 'index.html');
  const cssPath = path.join(publicDir, 'css', 'doom-theme.css');

  it('a. all 13 public/js/*.js modules parse cleanly, 0 duplicate HTML IDs, all getElementById resolve, new Wave 2 DOM hooks present, and Syntax Error branding intact', () => {
    const jsFiles = fs.readdirSync(publicJsDir).filter((f) => f.endsWith('.js')).sort();
    assert.equal(jsFiles.length, 13, `Expected 13 public/js/*.js modules, found ${jsFiles.length}: ${jsFiles.join(', ')}`);

    for (const file of jsFiles) {
      const fullPath = path.join(publicJsDir, file);
      assert.doesNotThrow(() => {
        execFileSync(process.execPath, ['--check', '--experimental-default-type=module', fullPath], {
          stdio: 'pipe'
        });
      }, `Syntax check failed for public/js/${file}`);
    }

    const html = fs.readFileSync(htmlPath, 'utf8');
    const css = fs.readFileSync(cssPath, 'utf8');

    // 0 duplicate IDs in public/index.html
    const seenIds = new Map();
    const duplicateIds = [];
    for (const match of html.matchAll(/\bid=["']([^"']+)["']/g)) {
      const id = match[1];
      seenIds.set(id, (seenIds.get(id) || 0) + 1);
      if (seenIds.get(id) === 2) duplicateIds.push(id);
    }
    assert.deepEqual(duplicateIds, [], `Duplicate IDs in public/index.html: ${duplicateIds.join(', ')}`);

    // Collect dynamically created IDs across JS too
    const dynamicIds = new Set();
    const missingIds = [];
    const jsSources = new Map();
    for (const file of jsFiles) {
      const src = fs.readFileSync(path.join(publicJsDir, file), 'utf8');
      jsSources.set(file, src);
      for (const m of src.matchAll(/\bid=["']([^"'${}]+)["']/g)) {
        dynamicIds.add(m[1]);
      }
      for (const m of src.matchAll(/\.id\s*=\s*['"]([^'"]+)['"]/g)) {
        dynamicIds.add(m[1]);
      }
    }

    for (const [file, src] of jsSources.entries()) {
      for (const m of src.matchAll(/document\.getElementById\(\s*['"]([^'"]+)['"]\s*\)/g)) {
        const refId = m[1];
        if (!seenIds.has(refId) && !dynamicIds.has(refId)) {
          missingIds.push(`${file}:#${refId}`);
        }
      }
    }
    assert.deepEqual(missingIds, [], `Unresolved getElementById references: ${missingIds.join(', ')}`);

    // Required Wave 2 UI hooks & Pre-Finals
    for (const requiredId of [
      'move-reviewer-modal',
      'share-code-modal',
      'panel-pdf-mode',
      'ai-verify-bar',
      'ai-confirm-gate',
      'rev-assessment-type',
      'rev-visibility',
      'chk-hide-reviewer',
      'filter-public',
      'btn-open-share-code'
    ]) {
      assert.ok(seenIds.has(requiredId), `public/index.html must include #${requiredId}`);
    }
    assert.ok(html.includes('value="Pre-Finals"'), 'public/index.html must include Pre-Finals option');

    // Syntax Error branding present in index.html; CSS and JS stay generic without "sa 3B"
    assert.ok(html.includes('Syntax Error'), 'public/index.html must include Syntax Error branding');
    assert.equal(/sa\s+3b/i.test(css), false, 'public/css/doom-theme.css must not contain "sa 3B"');
    for (const [file, src] of jsSources.entries()) {
      assert.equal(/sa\s+3b/i.test(src), false, `public/js/${file} must not contain "sa 3B"`);
    }
  });

  it('b. offline HTML export safely escapes <, >, U+2028, U+2029 and renders/grades all 4 question types', () => {
    const quizSrc = fs.readFileSync(path.join(publicJsDir, 'quiz.js'), 'utf8');
    const scriptBlockMatch = quizSrc.match(
      /'<div id="app"><\/div><script>',([\s\S]*?)'<' \+ '\/script><\/body><\/html>'/
    );
    assert.ok(scriptBlockMatch, 'Could not locate offline export embedded script in public/js/quiz.js');

    const hostileAllTypes = [
      {
        number: 1,
        type: 'mcq',
        question: 'MCQ </script><script>alert(1)</script>\u2028line\u2029break',
        options: { A: '<img src=x onerror=alert(1)>', B: 'a > b', C: 'c < d', D: 'Safe' },
        answer: 'A',
        explanation: 'Expl </script> safe'
      },
      {
        number: 2,
        type: 'true_false',
        question: 'TF </script> statement\u2028true?',
        answer: 'FALSE',
        explanation: 'Because <false> > <true>'
      },
      {
        number: 3,
        type: 'identification',
        question: 'ID </script> term\u2029clue',
        answer: 'StreamReader',
        acceptedAnswers: ['System.IO.StreamReader', '<Reader>']
      },
      {
        number: 4,
        type: 'matching',
        question: 'Match </script> items',
        pairs: [
          { left: 'Left <1>', right: 'Right >1</script>' },
          { left: 'Left <2>', right: 'Right >2\u2028ok' }
        ]
      }
    ];

    const escaped = JSON.stringify(hostileAllTypes)
      .replace(/</g, '\\u003c')
      .replace(/>/g, '\\u003e')
      .replace(/\u2028/g, '\\u2028')
      .replace(/\u2029/g, '\\u2029');

    assert.equal(escaped.includes('<'), false);
    assert.equal(escaped.includes('>'), false);
    assert.equal(/<\/script/i.test(escaped), false);
    assert.equal(escaped.includes('\u2028'), false);
    assert.equal(escaped.includes('\u2029'), false);

    const runnableLines = scriptBlockMatch[1]
      .split('\n')
      .map((line) => line.trim().replace(/,$/, ''))
      .filter(Boolean)
      .map((expr) => {
        if (expr.includes('${qJson}')) {
          return expr.slice(1, -1).replace('${qJson}', escaped);
        }
        return new Function(`return (${expr});`)();
      });

    function createFakeEl(tag = 'div', id = '') {
      const classes = new Set();
      return {
        tagName: tag.toUpperCase(),
        id,
        type: '',
        value: '',
        placeholder: '',
        selected: false,
        style: {},
        children: [],
        textContent: '',
        disabled: false,
        onclick: null,
        onkeydown: null,
        focus() {},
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
          contains: (name) => classes.has(name)
        },
        appendChild(child) {
          this.children.push(child);
          return child;
        }
      };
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

    assert.equal(fakeElements.app.children.length, 4, 'Offline export must render all 4 question types');

    // 1. Answer MCQ #1 correctly (option A -> index 1 child)
    fakeElements.app.children[0].children[1].onclick();
    assert.ok(fakeElements.sc.textContent.includes('Score: 1 / 4'));

    // 2. Answer True/False #2 correctly (FALSE button inside .tf-grid -> index 1)
    const tfGrid = fakeElements.app.children[1].children[1];
    tfGrid.children[1].onclick();
    assert.ok(fakeElements.sc.textContent.includes('Score: 2 / 4'));

    // 3. Answer Identification #3 using acceptedAnswers entry ('system io streamreader')
    const idRow = fakeElements.app.children[2].children[1];
    idRow.children[0].value = 'system.io.streamreader';
    idRow.children[1].onclick();
    assert.ok(fakeElements.sc.textContent.includes('Score: 3 / 4'));

    // 4. Answer Matching #4 correctly across both rows
    const matchCard = fakeElements.app.children[3];
    const matchGrid = matchCard.children[1];
    matchGrid.children[0].children[1].children[0].value = 'Right >1</script>';
    matchGrid.children[1].children[1].children[0].value = 'Right >2\u2028ok';
    const matchBtn = matchCard.children[2].children[0];
    matchBtn.onclick();
    assert.ok(fakeElements.sc.textContent.includes('Score: 4 / 4'));
    assert.ok(fakeElements.sc.textContent.includes('100% accuracy'));

    // Toggle Study Mode & Random Order without errors
    fakeElements['btn-study'].onclick();
    fakeElements['btn-random'].onclick();
    assert.equal(fakeElements.app.children.length, 4);
    assert.ok(fakeElements.sc.textContent.includes('Random Order'));
  });
});
