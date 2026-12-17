const { createHttpError } = require('./aiClient');

const MAX_FILES = 15;
const MAX_TOTAL_BYTES = 25 * 1024 * 1024; // 25 MB decoded total
const MAX_BATCH_CHARS = 14000;
const MIN_AVG_CHARS_PER_PAGE = 60;
const MIN_TOTAL_CHARS_PER_FILE = 120;

const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;

const HEADER_FOOTER_LINE_PATTERNS = [
  /^\d{2}\s+Handout\s+\d+\b/i,
  /^\*?\s*Property\s+of\s+\w+\s*$/i,
  /\*\s*Property\s+of\s+\w+/i,
  /student\.feedback@/i,
  /^Page\s+\d+\s+of\s+\d+\s*$/i,
  /^IT\d{4}\s*$/i,
  /^[A-Z]{2,5}\s*\d{3,4}\s*$/
];

const COURSE_CODE_LINE_RE = /^\s*([A-Z]{2,5}\s*\d{3,4})\s*$/;
const REFERENCES_HEADING_RE = /^\s*(?:REFERENCES|BIBLIOGRAPHY|WORKS\s+CITED)\s*:?\s*$/i;
const INLINE_REFERENCES_RE = /\n\s*(?:REFERENCES|BIBLIOGRAPHY|WORKS\s+CITED)\s*:?\s*(?:\n|$)/i;

const CODE_KEYWORD_PATTERNS = [
  /\bpublic\s+/g,
  /\bprivate\s+/g,
  /\bprotected\s+/g,
  /\bstatic\s+/g,
  /\bvoid\s+/g,
  /\bbool\s+/g,
  /\bboolean\s+/g,
  /\bint\s+/g,
  /\blong\s+/g,
  /\bstring\s+/g,
  /\bdouble\s+/g,
  /\bfloat\s+/g,
  /\bdecimal\s+/g,
  /\bclass\s+[A-Za-z_]/g,
  /\bnamespace\s+/g,
  /\busing\s+[A-Za-z_]/g,
  /\bdelegate\s+/g,
  /\binterface\s+[A-Za-z_]/g,
  /\bstruct\s+[A-Za-z_]/g,
  /\benum\s+[A-Za-z_]/g,
  /\basync\s+/g,
  /\bawait\s+/g,
  /\breturn\s+/g,
  /\btry\s*\{/g,
  /\bcatch\s*\(/g,
  /=>/g,
  /\{\s*get\s*;/g,
  /\{\s*set\s*;/g,
  /\bConsole\./g,
  /\bSystem\.[A-Za-z_]/g,
  /\b(?:File|Memory|Network|Buffered)?Stream(?:Reader|Writer)?\b/g,
  /\bEventArgs\b/g,
  /\bMessageBox\./g,
  /\bSELECT\s+/g,
  /\bINSERT\s+INTO\s+/g,
  /\bUPDATE\s+[A-Za-z_]/g,
  /\bDELETE\s+FROM\s+/g,
  /\bCREATE\s+TABLE\s+/g,
  /\bfunction\s+[A-Za-z_]/g,
  /\bconst\s+[A-Za-z_][A-Za-z0-9_]*\s*=/g,
  /\blet\s+[A-Za-z_][A-Za-z0-9_]*\s*=/g,
  // Dot-accessed enum/member identifiers like FileMode.Open, SeekOrigin.Begin
  /\b[A-Z][A-Za-z0-9_]*\.[A-Z][A-Za-z0-9_]*\b/g,
  // Method signatures/calls with no leading space before '(' like ReadByte(), Seek(long n, SeekOrigin location)
  /\b[A-Za-z_][A-Za-z0-9_]{1,35}\((?:|\s*[A-Za-z_][A-Za-z0-9_<>,[\]\s.*"'=]*)\)/g
];

const PROSE_PAREN_EXCLUSIONS = /\((?:s|es|n\.d\.|ed\.|p\.\s*\d+|pp\.\s*\d+-\d+)\)$/i;

function sanitizeFileName(rawName, fallbackIndex) {
  const cleaned = typeof rawName === 'string' ? rawName.trim().replace(/[\\/]/g, '_') : '';
  return cleaned || `Handout_${fallbackIndex + 1}.pdf`;
}

function decodePdfBase64(fileObj, index) {
  if (!fileObj || typeof fileObj !== 'object') {
    throw createHttpError(`PDF file #${index + 1} must be a valid object.`, 400);
  }

  const fileName = sanitizeFileName(fileObj.name || fileObj.fileName, index);

  if (fileObj.mimeType !== undefined && fileObj.mimeType !== null && fileObj.mimeType !== '') {
    if (typeof fileObj.mimeType !== 'string') {
      throw createHttpError(`File "${fileName}" has an invalid MIME type.`, 400);
    }
    const mime = fileObj.mimeType.trim().toLowerCase();
    if (mime && mime !== 'application/pdf' && mime !== 'application/x-pdf') {
      throw createHttpError(
        `File "${fileName}" has unsupported MIME type "${fileObj.mimeType}". Only PDF files are allowed.`,
        400
      );
    }
  }

  let rawBase64 = typeof fileObj.base64 === 'string' ? fileObj.base64.trim() : '';
  if (!rawBase64) {
    throw createHttpError(`File "${fileName}" is missing base64 PDF data.`, 400);
  }

  // Strip optional data URL prefix (e.g. data:application/pdf;base64,...)
  const dataUrlMatch = rawBase64.match(/^data:([^;]+);base64,([\s\S]+)$/i);
  if (dataUrlMatch) {
    const embeddedMime = dataUrlMatch[1].trim().toLowerCase();
    if (embeddedMime !== 'application/pdf' && embeddedMime !== 'application/x-pdf' && embeddedMime !== 'application/octet-stream') {
      throw createHttpError(
        `File "${fileName}" is not a PDF (detected "${embeddedMime}"). Only PDF files are allowed.`,
        400
      );
    }
    rawBase64 = dataUrlMatch[2];
  }

  const compactBase64 = rawBase64.replace(/\s+/g, '');
  if (!compactBase64 || compactBase64.length % 4 !== 0 || !BASE64_RE.test(compactBase64)) {
    throw createHttpError(`File "${fileName}" contains invalid base64 data.`, 400);
  }

  const buffer = Buffer.from(compactBase64, 'base64');
  if (!buffer || buffer.length < 5) {
    throw createHttpError(`File "${fileName}" is empty or corrupted.`, 400);
  }

  // Verify PDF magic header (%PDF-) within the first 1024 bytes per PDF specification
  const headerSlice = buffer.subarray(0, Math.min(buffer.length, 1024));
  if (!headerSlice.includes(Buffer.from('%PDF-'))) {
    throw createHttpError(`File "${fileName}" is not a valid PDF document (missing %PDF header).`, 400);
  }

  return { fileName, buffer };
}

function extractPageHeaderHints(rawPageText) {
  let detectedSubject = '';
  let detectedTopic = '';

  const lines = String(rawPageText || '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[\u200B-\u200D\uFEFF\uF000-\uF8FF]/g, '').trim())
    .filter(Boolean);

  for (let i = 0; i < Math.min(lines.length, 8); i++) {
    const line = lines[i];
    if (!detectedSubject) {
      const codeMatch = line.match(COURSE_CODE_LINE_RE);
      if (codeMatch) {
        detectedSubject = codeMatch[1].replace(/\s+/g, '').toUpperCase();
        continue;
      }
    }

    const isHeaderFooter = HEADER_FOOTER_LINE_PATTERNS.some((re) => re.test(line));
    if (!isHeaderFooter && !detectedTopic && line.length >= 3 && line.length <= 100) {
      detectedTopic = line;
    }
  }

  return { detectedSubject, detectedTopic };
}

function cleanHandoutPageText(rawPageText, { pageIndex = 0, totalPages = 1, inReferencesSection = false } = {}) {
  if (inReferencesSection) {
    return { text: '', enteredReferences: true };
  }

  const normalized = String(rawPageText || '')
    .replace(/\r\n?/g, '\n')
    .replace(/\u00A0/g, ' ')
    // Strip Private Use Area icon glyphs (e.g. STI envelope icon U+F02A) & zero-width spaces
    .replace(/[\u200B-\u200D\uFEFF\uF000-\uF8FF]/g, '');

  const rawLines = normalized.split('\n');
  const cleanedLines = [];
  let enteredReferences = false;

  // Consider trailing references starting from the second half of the handout (or any page if single-page)
  const canEnterReferences = totalPages <= 2 || pageIndex >= Math.floor(totalPages / 2);

  for (let i = 0; i < rawLines.length; i++) {
    let line = rawLines[i].replace(/\s+/g, ' ').trim();
    if (!line) continue;

    // Strip inline recurring footer/header fragments before checking whole-line rules
    line = line
      .replace(/^\d{2}\s+Handout\s+\d+(?:\s+\*?\s*Property\s+of\s+[A-Za-z0-9._-]+)?\s*/i, '')
      .replace(/\*\s*Property\s+of\s+[A-Za-z0-9._-]+/gi, '')
      .replace(/\bstudent\.feedback@[^\s]+/gi, '')
      .replace(/\bPage\s+\d+\s+of\s+\d+\b/gi, '')
      .replace(/\s+/g, ' ')
      .trim();

    if (!line) continue;

    if (HEADER_FOOTER_LINE_PATTERNS.some((re) => re.test(line))) {
      continue;
    }

    if (canEnterReferences && REFERENCES_HEADING_RE.test(line)) {
      enteredReferences = true;
      break;
    }

    cleanedLines.push(line);
  }

  let text = cleanedLines.join('\n').trim();

  // Safety check in case REFERENCES: appeared inline after cleaning
  if (!enteredReferences && canEnterReferences && INLINE_REFERENCES_RE.test(text)) {
    const match = text.match(INLINE_REFERENCES_RE);
    if (match && typeof match.index === 'number') {
      text = text.slice(0, match.index).trim();
      enteredReferences = true;
    }
  }

  return { text, enteredReferences };
}

function detectContentProfile(corpusText) {
  const text = String(corpusText || '');
  if (!text.trim()) return 'conceptual';

  let markerCount = 0;
  for (const pattern of CODE_KEYWORD_PATTERNS) {
    pattern.lastIndex = 0;
    const matches = text.match(pattern);
    if (!matches) continue;

    for (const m of matches) {
      if (PROSE_PAREN_EXCLUSIONS.test(m)) continue;
      markerCount += 1;
    }
  }

  // Compute code marker density per 1,000 characters
  const perThousandChars = (markerCount / Math.max(text.length, 500)) * 1000;
  return markerCount >= 5 && perThousandChars >= 2.2 ? 'code-heavy' : 'conceptual';
}

async function parseSinglePdf({ fileName, buffer }, unpdfModule) {
  const { extractText, getDocumentProxy } = unpdfModule;
  const uint8 = new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);

  let pdf = null;
  let totalPages = 0;
  let rawPages = [];

  try {
    pdf = await getDocumentProxy(uint8);
    const extracted = await extractText(pdf, { mergePages: false });
    totalPages = Number.isInteger(extracted?.totalPages)
      ? extracted.totalPages
      : (Array.isArray(extracted?.text) ? extracted.text.length : 0);
    rawPages = Array.isArray(extracted?.text)
      ? extracted.text
      : (typeof extracted?.text === 'string' ? [extracted.text] : []);
  } catch (err) {
    throw createHttpError(
      `Failed to parse PDF "${fileName}". Ensure it is a valid, unencrypted PDF file.`,
      400
    );
  } finally {
    try {
      if (pdf && typeof pdf.destroy === 'function') {
        await pdf.destroy();
      }
    } catch (_) {
      // Ignore cleanup errors
    }
    try {
      if (pdf && pdf.loadingTask && typeof pdf.loadingTask.destroy === 'function') {
        await pdf.loadingTask.destroy();
      }
    } catch (_) {
      // Ignore cleanup errors
    }
  }

  const effectivePageCount = Math.max(totalPages, rawPages.length);
  const firstPageHints = rawPages.length > 0 ? extractPageHeaderHints(rawPages[0]) : { detectedSubject: '', detectedTopic: '' };

  let inReferencesSection = false;
  const pages = [];
  let totalChars = 0;

  for (let idx = 0; idx < rawPages.length; idx++) {
    const cleaned = cleanHandoutPageText(rawPages[idx], {
      pageIndex: idx,
      totalPages: effectivePageCount,
      inReferencesSection
    });
    if (cleaned.enteredReferences) {
      inReferencesSection = true;
    }

    const pageText = cleaned.text;
    const charCount = pageText.length;
    totalChars += charCount;

    if (charCount > 0) {
      pages.push({
        pageNumber: idx + 1,
        text: pageText,
        charCount
      });
    }
  }

  const avgCharsPerPage = effectivePageCount > 0 ? Math.round(totalChars / effectivePageCount) : 0;
  const isScanned =
    effectivePageCount === 0 ||
    totalChars < MIN_TOTAL_CHARS_PER_FILE ||
    avgCharsPerPage < MIN_AVG_CHARS_PER_PAGE;

  const cleanText = pages.map((p) => p.text).join('\n\n').trim();

  return {
    fileName,
    pageCount: effectivePageCount,
    pages,
    cleanText,
    totalChars,
    avgCharsPerPage,
    isScanned,
    detectedSubject: firstPageHints.detectedSubject,
    detectedTopic: firstPageHints.detectedTopic,
    byteSize: buffer.length
  };
}

async function parseUploadedPdfs(files) {
  if (!Array.isArray(files) || files.length === 0) {
    throw createHttpError('Please upload at least one PDF handout.', 400);
  }
  if (files.length > MAX_FILES) {
    throw createHttpError(`A maximum of ${MAX_FILES} PDF files is allowed per generation.`, 400);
  }

  const decodedFiles = [];
  let totalBytes = 0;

  for (let i = 0; i < files.length; i++) {
    const decoded = decodePdfBase64(files[i], i);
    totalBytes += decoded.buffer.length;
    if (totalBytes > MAX_TOTAL_BYTES) {
      throw createHttpError('Total uploaded PDF size exceeds the 25 MB limit.', 400);
    }
    decodedFiles.push(decoded);
  }

  const unpdfModule = await import('unpdf');
  const parsedFiles = [];
  const warnings = [];

  for (const item of decodedFiles) {
    const parsed = await parseSinglePdf(item, unpdfModule);
    parsedFiles.push(parsed);
    if (parsed.isScanned) {
      warnings.push(
        `"${parsed.fileName}" appears to be scanned or has very little selectable text (${parsed.totalChars} chars across ${parsed.pageCount} page${parsed.pageCount === 1 ? '' : 's'}) and was skipped.`
      );
    }
  }

  const usableFiles = parsedFiles.filter((f) => !f.isScanned);
  if (usableFiles.length === 0) {
    throw createHttpError(
      'The uploaded PDF(s) appear to be scanned images or contain too little selectable text. Please switch to Exam Paper Image mode and upload screenshots or photos of the pages instead.',
      400
    );
  }

  const combinedCorpus = usableFiles.map((f) => f.cleanText).join('\n\n');
  const profileDetected = detectContentProfile(combinedCorpus);
  const totalPages = parsedFiles.reduce((sum, f) => sum + f.pageCount, 0);
  const totalChars = usableFiles.reduce((sum, f) => sum + f.totalChars, 0);

  const suggestedSubject =
    usableFiles.map((f) => f.detectedSubject).find(Boolean) || '';
  const suggestedTopic =
    usableFiles.map((f) => f.detectedTopic).find(Boolean) || '';

  return {
    files: parsedFiles,
    usableFiles,
    warnings,
    profileDetected,
    totalPages,
    totalChars,
    totalBytes,
    suggestedSubject,
    suggestedTopic,
    sourceSummary: {
      fileCount: parsedFiles.length,
      usableFileCount: usableFiles.length,
      scannedFileCount: parsedFiles.length - usableFiles.length,
      totalPages,
      totalChars,
      files: parsedFiles.map((f) => ({
        fileName: f.fileName,
        pageCount: f.pageCount,
        charCount: f.totalChars,
        isScanned: f.isScanned
      }))
    }
  };
}

function truncateCleanly(text, maxChars) {
  if (!text || text.length <= maxChars) return text || '';
  if (maxChars <= 60) return text.slice(0, Math.max(0, maxChars)).trim();

  const slice = text.slice(0, maxChars);
  const lastNewline = slice.lastIndexOf('\n');
  if (lastNewline > maxChars * 0.72) {
    return slice.slice(0, lastNewline).trim();
  }
  const lastSentence = Math.max(slice.lastIndexOf('. '), slice.lastIndexOf('? '), slice.lastIndexOf('! '));
  if (lastSentence > maxChars * 0.72) {
    return slice.slice(0, lastSentence + 1).trim();
  }
  const lastSpace = slice.lastIndexOf(' ');
  if (lastSpace > maxChars * 0.8) {
    return slice.slice(0, lastSpace).trim();
  }
  return slice.trim();
}

function formatPageUnitsWithinBudget(units, maxChars = MAX_BATCH_CHARS) {
  if (!Array.isArray(units) || units.length === 0) {
    return { sourceText: '', sourceFiles: [] };
  }

  const sourceFiles = [];
  for (const unit of units) {
    if (!sourceFiles.includes(unit.fileName)) {
      sourceFiles.push(unit.fileName);
    }
  }

  const labeledUnits = units.map((u) => {
    const header = `=== SOURCE: ${u.fileName} · p.${u.pageNumber} ===\n`;
    return { ...u, header, full: `${header}${u.text}` };
  });

  const fullJoined = labeledUnits.map((u) => u.full).join('\n\n');
  if (fullJoined.length <= maxChars) {
    return { sourceText: fullJoined, sourceFiles };
  }

  // Proportionally allocate character budget across all units so every file/page in this batch is represented
  const overhead = labeledUnits.reduce((sum, u) => sum + u.header.length + 2, 0);
  const bodyBudget = Math.max(400, maxChars - overhead);
  const totalUnitChars = labeledUnits.reduce((sum, u) => sum + Math.max(1, u.text.length), 0);

  const parts = labeledUnits.map((u) => {
    const proportionalBudget = Math.max(
      180,
      Math.floor((Math.max(1, u.text.length) / totalUnitChars) * bodyBudget)
    );
    const trimmedBody = truncateCleanly(u.text, proportionalBudget);
    return `${u.header}${trimmedBody}`;
  });

  let joined = parts.join('\n\n');
  if (joined.length > maxChars) {
    joined = truncateCleanly(joined, maxChars);
  }
  return { sourceText: joined, sourceFiles };
}

function allocateCountsProportionally(weights, totalQuestions) {
  const n = weights.length;
  if (n === 0) return [];
  if (n === 1) return [totalQuestions];

  const totalWeight = weights.reduce((sum, w) => sum + Math.max(1, w), 0);
  const exactShares = weights.map((w) => (Math.max(1, w) / totalWeight) * totalQuestions);

  // Guarantee at least 1 question per batch when totalQuestions >= n
  const counts = exactShares.map((s) => (totalQuestions >= n ? Math.max(1, Math.floor(s)) : Math.floor(s)));
  let assigned = counts.reduce((sum, c) => sum + c, 0);

  // Adjust down if min-1 clamping overshot totalQuestions
  while (assigned > totalQuestions) {
    let maxIdx = -1;
    let maxDiff = -Infinity;
    for (let i = 0; i < n; i++) {
      if (counts[i] > 1) {
        const diff = counts[i] - exactShares[i];
        if (diff > maxDiff) {
          maxDiff = diff;
          maxIdx = i;
        }
      }
    }
    if (maxIdx === -1) break;
    counts[maxIdx] -= 1;
    assigned -= 1;
  }

  // Distribute remaining questions via largest-remainder method
  const remainders = exactShares.map((s, i) => ({ index: i, rem: s - counts[i] }));
  remainders.sort((a, b) => b.rem - a.rem || a.index - b.index);

  let rIdx = 0;
  while (assigned < totalQuestions && remainders.length > 0) {
    counts[remainders[rIdx % remainders.length].index] += 1;
    assigned += 1;
    rIdx += 1;
  }

  return counts;
}

function buildProportionalBatches(parsedFilesInput, totalQuestions, batchSize = 10) {
  const rawList = Array.isArray(parsedFilesInput)
    ? parsedFilesInput
    : (Array.isArray(parsedFilesInput?.usableFiles)
      ? parsedFilesInput.usableFiles
      : (Array.isArray(parsedFilesInput?.files) ? parsedFilesInput.files : []));

  const usableFiles = rawList.filter((f) => f && !f.isScanned && Array.isArray(f.pages) && f.pages.length > 0);
  if (usableFiles.length === 0) {
    return [];
  }

  const targetTotal = Math.max(1, Math.floor(Number(totalQuestions) || 10));
  const safeBatchSize = Math.max(1, Math.min(20, Math.floor(Number(batchSize) || 10)));
  const numBatches = Math.max(1, Math.ceil(targetTotal / safeBatchSize));

  // Flatten all usable handouts into ordered page units
  const pageUnits = [];
  for (const file of usableFiles) {
    for (const pg of file.pages) {
      if (pg && typeof pg.text === 'string' && pg.text.trim()) {
        pageUnits.push({
          fileName: file.fileName,
          pageNumber: pg.pageNumber,
          text: pg.text.trim(),
          charCount: pg.text.trim().length
        });
      }
    }
  }

  if (pageUnits.length === 0) {
    return [];
  }

  // Case 1: Single batch covers everything
  if (numBatches === 1) {
    const { sourceText, sourceFiles } = formatPageUnitsWithinBudget(pageUnits, MAX_BATCH_CHARS);
    return [{ count: targetTotal, sourceText, sourceFiles }];
  }

  // Case 2: Fewer page units than batches -> share full corpus across evenly split batches
  if (pageUnits.length < numBatches) {
    const { sourceText, sourceFiles } = formatPageUnitsWithinBudget(pageUnits, MAX_BATCH_CHARS);
    const base = Math.floor(targetTotal / numBatches);
    const extra = targetTotal % numBatches;
    const batches = [];
    for (let i = 0; i < numBatches; i++) {
      const count = base + (i < extra ? 1 : 0);
      if (count > 0) {
        batches.push({ count, sourceText, sourceFiles: [...sourceFiles] });
      }
    }
    return batches;
  }

  // Case 3: Partition ordered page units into numBatches contiguous groups balanced by char weight
  const totalChars = pageUnits.reduce((sum, u) => sum + u.charCount, 0);
  const groups = [];
  let cursor = 0;
  let remainingChars = totalChars;

  for (let b = 0; b < numBatches; b++) {
    const batchesLeft = numBatches - b;
    const targetGroupChars = remainingChars / batchesLeft;
    const group = [];
    let groupChars = 0;

    while (cursor < pageUnits.length) {
      const unitsLeftAfterThis = pageUnits.length - cursor - 1;
      const mustStopForRemainingBatches = unitsLeftAfterThis < batchesLeft - 1;

      if (group.length > 0 && mustStopForRemainingBatches) {
        break;
      }

      const nextUnit = pageUnits[cursor];
      const wouldExceedTarget =
        group.length > 0 &&
        batchesLeft > 1 &&
        groupChars + nextUnit.charCount > targetGroupChars &&
        Math.abs(groupChars - targetGroupChars) <= Math.abs(groupChars + nextUnit.charCount - targetGroupChars);

      if (wouldExceedTarget) {
        break;
      }

      group.push(nextUnit);
      groupChars += nextUnit.charCount;
      remainingChars -= nextUnit.charCount;
      cursor += 1;

      if (batchesLeft > 1 && groupChars >= targetGroupChars && pageUnits.length - cursor >= batchesLeft - 1) {
        break;
      }
    }

    if (group.length > 0) {
      groups.push({ units: group, charWeight: groupChars });
    }
  }

  // Append any leftover page units to the last group
  while (cursor < pageUnits.length && groups.length > 0) {
    const unit = pageUnits[cursor++];
    groups[groups.length - 1].units.push(unit);
    groups[groups.length - 1].charWeight += unit.charCount;
  }

  const weights = groups.map((g) => g.charWeight);
  const counts = allocateCountsProportionally(weights, targetTotal);

  const batches = [];
  for (let i = 0; i < groups.length; i++) {
    const count = counts[i] || 0;
    if (count <= 0) continue;
    const { sourceText, sourceFiles } = formatPageUnitsWithinBudget(groups[i].units, MAX_BATCH_CHARS);
    batches.push({ count, sourceText, sourceFiles });
  }

  return batches;
}

module.exports = {
  MAX_FILES,
  MAX_TOTAL_BYTES,
  MAX_BATCH_CHARS,
  parseUploadedPdfs,
  buildProportionalBatches,
  cleanHandoutPageText,
  detectContentProfile
};
