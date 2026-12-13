/**
 * Frontend-Only Document Text Extractor (PDF & DOCX)
 * Uses PDF.js for PDF files and Mammoth.js for DOCX files entirely in the browser.
 */

export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024; // 25 MB hard ceiling
export const LARGE_DOC_WARNING_BYTES = 8 * 1024 * 1024; // 8 MB large-doc warning
export const MAX_PDF_PAGES = 60;

export class ExtractionError extends Error {
  constructor(code, message, details = '') {
    super(message);
    this.name = 'ExtractionError';
    this.code = code;
    this.details = details;
  }
}

let mammothLoadPromise = null;
let pdfjsLoadPromise = null;

function ensureNotCancelled(signal) {
  if (signal && signal.aborted) {
    throw new ExtractionError('CANCELLED', 'Upload and processing was cancelled by the user.');
  }
}

function loadMammoth() {
  if (typeof window !== 'undefined' && window.mammoth) {
    return Promise.resolve(window.mammoth);
  }
  if (mammothLoadPromise) return mammothLoadPromise;

  mammothLoadPromise = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    const url = new URL('../../vendor/mammoth.browser.min.js', import.meta.url).href;
    script.src = url;
    script.async = true;
    script.onload = () => {
      if (window.mammoth) {
        resolve(window.mammoth);
      } else {
        reject(new ExtractionError('LIBRARY_LOAD_FAILED', 'DOCX reader library loaded but did not initialize.'));
      }
    };
    script.onerror = () => {
      mammothLoadPromise = null;
      reject(new ExtractionError('LIBRARY_LOAD_FAILED', 'Failed to load browser DOCX reader library.'));
    };
    document.head.appendChild(script);
  });

  return mammothLoadPromise;
}

async function loadPdfJs() {
  if (pdfjsLoadPromise) return pdfjsLoadPromise;

  pdfjsLoadPromise = (async () => {
    const pdfModuleUrl = new URL('../../vendor/pdf.min.js', import.meta.url).href;
    const workerUrl = new URL('../../vendor/pdf.worker.min.js', import.meta.url).href;
    const pdfjsLib = await import(pdfModuleUrl);
    if (pdfjsLib.GlobalWorkerOptions) {
      pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl;
    }
    return pdfjsLib;
  })().catch((err) => {
    pdfjsLoadPromise = null;
    throw new ExtractionError('LIBRARY_LOAD_FAILED', 'Failed to load browser PDF reader library.', err.message);
  });

  return pdfjsLoadPromise;
}

/**
 * Validates file type, extension, and size before extraction.
 */
export function validateUploadFile(file) {
  if (!file) {
    throw new ExtractionError('NO_FILE', 'No file was selected.');
  }

  const name = (file.name || '').trim();
  const lower = name.toLowerCase();
  const ext = lower.includes('.') ? lower.slice(lower.lastIndexOf('.')) : '';

  if (ext === '.doc') {
    throw new ExtractionError(
      'UNSUPPORTED_FORMAT',
      'Legacy .doc binary format is not supported in the browser.',
      'Please save or convert the document to .docx (Word) or .pdf and try again.'
    );
  }

  if (ext !== '.pdf' && ext !== '.docx') {
    throw new ExtractionError(
      'UNSUPPORTED_FORMAT',
      `Unsupported file format${ext ? ` (${ext})` : ''}. Only .pdf and .docx files are supported.`,
      'Please upload a text-based PDF (.pdf) or Word document (.docx).'
    );
  }

  if (file.size === 0) {
    throw new ExtractionError('EMPTY_FILE', 'The selected file is empty (0 bytes).');
  }

  if (file.size > MAX_UPLOAD_BYTES) {
    const sizeMb = (file.size / (1024 * 1024)).toFixed(1);
    throw new ExtractionError(
      'FILE_TOO_LARGE',
      `File size (${sizeMb} MB) exceeds the 25 MB browser processing limit.`,
      'Please upload a smaller question paper document or remove high-resolution images.'
    );
  }

  return {
    fileType: ext === '.pdf' ? 'pdf' : 'docx',
    isLarge: file.size > LARGE_DOC_WARNING_BYTES,
    sizeBytes: file.size,
    name
  };
}

/**
 * Reconstructs ordered text lines from PDF.js page text items using Y/X coordinates.
 */
export function reconstructPdfPageLines(items) {
  if (!Array.isArray(items) || items.length === 0) return [];

  const tokens = [];
  for (const item of items) {
    if (!item || typeof item.str !== 'string') continue;
    const text = item.str;
    if (!text && !item.hasEOL) continue;
    const transform = item.transform || [1, 0, 0, 1, 0, 0];
    const x = Number(transform[4]) || 0;
    const y = Number(transform[5]) || 0;
    const height = Math.abs(Number(item.height) || Number(transform[3]) || 10);
    const width = Number(item.width) || 0;
    if (text.trim() === '' && !item.hasEOL) continue;
    tokens.push({ str: text, x, y, width, height, hasEOL: Boolean(item.hasEOL) });
  }

  if (tokens.length === 0) return [];

  // Sort top-to-bottom (higher Y is higher on page in PDF coordinate space), then left-to-right
  tokens.sort((a, b) => {
    const yDiff = b.y - a.y;
    if (Math.abs(yDiff) > Math.max(3, Math.min(a.height, b.height) * 0.45)) {
      return yDiff;
    }
    return a.x - b.x;
  });

  // Group into baseline rows
  const rows = [];
  for (const tok of tokens) {
    const lastRow = rows[rows.length - 1];
    const tol = lastRow ? Math.max(3.5, lastRow.avgHeight * 0.45) : 4;
    if (lastRow && Math.abs(tok.y - lastRow.y) <= tol) {
      lastRow.items.push(tok);
      lastRow.avgHeight = (lastRow.avgHeight + tok.height) / 2;
    } else {
      rows.push({ y: tok.y, avgHeight: tok.height || 10, items: [tok] });
    }
  }

  const lines = [];
  let prevY = null;

  for (const row of rows) {
    row.items.sort((a, b) => a.x - b.x);

    // Preserve noticeable vertical gaps as blank lines for paragraph segmentation
    if (prevY !== null) {
      const verticalGap = prevY - row.y;
      if (verticalGap > Math.max(18, row.avgHeight * 1.85)) {
        lines.push('');
      }
    }
    prevY = row.y;

    let lineText = '';
    let prevEndX = null;

    for (const tok of row.items) {
      const piece = tok.str;
      if (!piece.trim()) continue;
      if (prevEndX !== null) {
        const gap = tok.x - prevEndX;
        const spaceThreshold = Math.max(1.8, (tok.height || 10) * 0.18);
        const tabThreshold = Math.max(24, (tok.height || 10) * 2.4);
        if (gap > tabThreshold && !lineText.endsWith('  ')) {
          lineText += '   ';
        } else if (gap > spaceThreshold && !lineText.endsWith(' ') && !piece.startsWith(' ')) {
          lineText += ' ';
        }
      }
      lineText += piece.trimStart();
      prevEndX = tok.x + tok.width;
    }

    const cleaned = lineText.replace(/\u00A0/g, ' ').trim();
    if (cleaned) {
      lines.push(cleaned);
    }
  }

  return lines;
}

/**
 * Extracts structured lines from a PDF file using PDF.js.
 */
async function extractFromPdf(file, { onProgress, signal }) {
  onProgress({ percent: 12, stage: 'loading', message: 'Loading PDF extraction engine...' });
  const pdfjsLib = await loadPdfJs();
  ensureNotCancelled(signal);

  onProgress({ percent: 20, stage: 'reading', message: 'Reading PDF file...' });
  const arrayBuffer = await file.arrayBuffer();
  ensureNotCancelled(signal);

  // Verify PDF magic header (%PDF-)
  const headerBytes = new Uint8Array(arrayBuffer.slice(0, 1024));
  const headerStr = String.fromCharCode(...headerBytes);
  if (!headerStr.includes('%PDF-')) {
    throw new ExtractionError(
      'CORRUPTED_PDF',
      'The selected file does not appear to be a valid PDF document.',
      'The PDF file header is missing or corrupted.'
    );
  }

  let pdfDoc = null;
  const openPdf = async (disableWorker = false) => {
    const loadingTask = pdfjsLib.getDocument({
      data: new Uint8Array(arrayBuffer),
      verbosity: 0,
      disableWorker
    });
    return loadingTask.promise;
  };

  try {
    try {
      pdfDoc = await openPdf(false);
    } catch (workerErr) {
      // Fallback to in-thread mode if Web Worker cannot initialize
      if (workerErr && workerErr.name !== 'PasswordException' && workerErr.name !== 'InvalidPDFException') {
        pdfDoc = await openPdf(true);
      } else {
        throw workerErr;
      }
    }
  } catch (err) {
    if (err && err.name === 'PasswordException') {
      throw new ExtractionError(
        'ENCRYPTED_PDF',
        'This PDF is password-protected and cannot be read.',
        'Please remove password protection and upload the unlocked PDF.'
      );
    }
    throw new ExtractionError(
      'CORRUPTED_PDF',
      'Unable to open PDF file. The document may be corrupted or malformed.',
      err?.message || ''
    );
  }

  ensureNotCancelled(signal);
  const totalPages = pdfDoc.numPages || 0;
  if (totalPages === 0) {
    throw new ExtractionError('EMPTY_DOCUMENT', 'The PDF document contains zero pages.');
  }

  const warnings = [];
  let pagesToRead = totalPages;
  if (totalPages > MAX_PDF_PAGES) {
    pagesToRead = MAX_PDF_PAGES;
    warnings.push(`Document has ${totalPages} pages; processed the first ${MAX_PDF_PAGES} pages to keep browser responsive.`);
  }

  const allLines = [];
  let totalNonSpaceChars = 0;

  for (let pageNum = 1; pageNum <= pagesToRead; pageNum++) {
    ensureNotCancelled(signal);
    const pct = 25 + Math.round((pageNum / pagesToRead) * 55);
    onProgress({
      percent: pct,
      stage: 'extracting',
      message: `Extracting text from PDF page ${pageNum} of ${pagesToRead}...`
    });

    const page = await pdfDoc.getPage(pageNum);
    const textContent = await page.getTextContent();
    const pageLines = reconstructPdfPageLines(textContent.items || []);

    for (const ln of pageLines) {
      totalNonSpaceChars += ln.replace(/\s+/g, '').length;
      allLines.push(ln);
    }
    if (pageNum < pagesToRead) {
      allLines.push('');
    }
  }

  try {
    await pdfDoc.destroy();
  } catch {
    // ignore cleanup errors
  }

  if (totalNonSpaceChars < 15) {
    throw new ExtractionError(
      'SCANNED_PDF_OCR_REQUIRED',
      'No selectable text found in this PDF. It appears to be a scanned or image-based PDF.',
      'OCR (Optical Character Recognition) is required before importing scanned PDFs. Please convert it to a searchable PDF or Word (.docx) document and try again.'
    );
  }

  return {
    lines: allLines,
    rawText: allLines.join('\n'),
    pageCount: totalPages,
    warnings
  };
}

/**
 * Converts HTML produced by Mammoth.js into ordered text lines,
 * preserving Word <ol> numbering, headings, paragraphs, and table rows.
 */
export function htmlToStructuredLines(html) {
  if (!html || typeof html !== 'string') return [];

  const parser = new DOMParser();
  const doc = parser.parseFromString(html, 'text/html');
  const lines = [];

  const getCleanText = (node) => (node.textContent || '').replace(/\u00A0/g, ' ').replace(/\s+/g, ' ').trim();

  const walkList = (listEl, depth = 0) => {
    const isOrdered = listEl.tagName === 'OL';
    let counter = Number(listEl.getAttribute('start') || 1);
    const listType = (listEl.getAttribute('type') || '').toLowerCase();

    for (const child of Array.from(listEl.children)) {
      if (child.tagName !== 'LI') continue;

      // Extract direct text of LI before any nested OL/UL
      const nestedLists = [];
      const textParts = [];
      for (const n of Array.from(child.childNodes)) {
        if (n.nodeType === Node.ELEMENT_NODE && (n.tagName === 'OL' || n.tagName === 'UL')) {
          nestedLists.push(n);
        } else {
          const t = (n.textContent || '').replace(/\u00A0/g, ' ').replace(/\s+/g, ' ').trim();
          if (t) textParts.push(t);
        }
      }

      const itemText = textParts.join(' ').trim();
      if (itemText) {
        if (isOrdered) {
          // If the text doesn't already start with a number/letter marker, prepend Word's numbering
          const alreadyNumbered = /^(?:Q\.?\s*\d+|\d+[.)]|[A-Ha-h][.)]|\([a-hA-HivxIVX\d]+\))/.test(itemText);
          if (!alreadyNumbered) {
            if (depth === 0 && (!listType || listType === '1')) {
              lines.push(`${counter}. ${itemText}`);
            } else if (listType === 'a' || (depth > 0 && !listType)) {
              const letter = String.fromCharCode(97 + ((counter - 1) % 26));
              lines.push(`${letter}) ${itemText}`);
            } else if (listType === 'A') {
              const letter = String.fromCharCode(65 + ((counter - 1) % 26));
              lines.push(`${letter}) ${itemText}`);
            } else if (listType === 'i') {
              const romans = ['i', 'ii', 'iii', 'iv', 'v', 'vi', 'vii', 'viii'];
              lines.push(`(${romans[counter - 1] || counter}) ${itemText}`);
            } else {
              lines.push(`${counter}. ${itemText}`);
            }
          } else {
            lines.push(itemText);
          }
        } else {
          lines.push(itemText);
        }
      }
      counter++;

      for (const nl of nestedLists) {
        walkList(nl, depth + 1);
      }
    }
    lines.push('');
  };

  const walkNode = (node) => {
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const tag = node.tagName;

    if (tag === 'OL' || tag === 'UL') {
      walkList(node, 0);
      return;
    }

    if (tag === 'TABLE') {
      const trs = Array.from(node.querySelectorAll('tr'));
      for (const tr of trs) {
        const cells = Array.from(tr.querySelectorAll('th, td'))
          .map(td => getCleanText(td))
          .filter(Boolean);
        if (cells.length > 0) {
          lines.push(cells.join('   |   '));
        }
      }
      lines.push('');
      return;
    }

    if (/^H[1-6]$/.test(tag) || tag === 'P') {
      // Preserve explicit <br> breaks inside paragraphs
      const cloned = node.cloneNode(true);
      cloned.querySelectorAll('br').forEach(br => br.replaceWith('\n'));
      const raw = (cloned.textContent || '').replace(/\u00A0/g, ' ');
      const subLines = raw.split(/\r?\n/).map(s => s.replace(/\s+/g, ' ').trim()).filter(Boolean);
      if (subLines.length > 0) {
        lines.push(...subLines);
        if (/^H[1-6]$/.test(tag)) {
          lines.push('');
        }
      }
      return;
    }

    for (const child of Array.from(node.children)) {
      walkNode(child);
    }
  };

  for (const child of Array.from(doc.body.children)) {
    walkNode(child);
  }

  return lines;
}

/**
 * Extracts structured lines from a DOCX file using Mammoth.js.
 */
async function extractFromDocx(file, { onProgress, signal }) {
  onProgress({ percent: 15, stage: 'loading', message: 'Loading Word (.docx) extraction engine...' });
  const mammoth = await loadMammoth();
  ensureNotCancelled(signal);

  onProgress({ percent: 30, stage: 'reading', message: 'Reading Word document...' });
  const arrayBuffer = await file.arrayBuffer();
  ensureNotCancelled(signal);

  // Check ZIP magic signature (PK\x03\x04)
  const sig = new Uint8Array(arrayBuffer.slice(0, 4));
  if (sig.length < 4 || sig[0] !== 0x50 || sig[1] !== 0x4B) {
    throw new ExtractionError(
      'CORRUPTED_DOCX',
      'The selected file is not a valid .docx Word archive.',
      'The document may be corrupted or saved in an unsupported format.'
    );
  }

  onProgress({ percent: 55, stage: 'extracting', message: 'Extracting paragraphs, lists, and tables...' });

  let htmlResult;
  let rawResult;
  try {
    htmlResult = await mammoth.convertToHtml({ arrayBuffer });
    ensureNotCancelled(signal);
    rawResult = await mammoth.extractRawText({ arrayBuffer });
  } catch (err) {
    throw new ExtractionError(
      'CORRUPTED_DOCX',
      'Failed to read Word (.docx) document. The file may be corrupted or encrypted.',
      err?.message || ''
    );
  }

  ensureNotCancelled(signal);
  onProgress({ percent: 75, stage: 'extracting', message: 'Structuring extracted document content...' });

  let lines = htmlToStructuredLines(htmlResult?.value || '');
  const rawLines = (rawResult?.value || '')
    .split(/\r?\n/)
    .map(l => l.replace(/\u00A0/g, ' ').trim())
    .filter((l, i, arr) => l || (i > 0 && arr[i - 1]));

  const htmlCharCount = lines.join('').replace(/\s+/g, '').length;
  const rawCharCount = rawLines.join('').replace(/\s+/g, '').length;

  // Fallback to raw text lines if HTML extraction missed content (e.g., text boxes)
  if (htmlCharCount < 15 && rawCharCount >= 15) {
    lines = rawLines;
  }

  if (Math.max(htmlCharCount, rawCharCount) < 10) {
    throw new ExtractionError(
      'EMPTY_DOCUMENT',
      'The Word document appears to be empty or contains no readable text.',
      'Ensure the question paper text is not stored solely as flattened images.'
    );
  }

  return {
    lines,
    rawText: lines.join('\n'),
    pageCount: 1,
    warnings: []
  };
}

/**
 * Main entry point: validates and extracts text lines from a PDF or DOCX File object.
 */
export async function extractDocumentContent(file, { onProgress = () => {}, signal = null } = {}) {
  ensureNotCancelled(signal);
  onProgress({ percent: 5, stage: 'validating', message: 'Validating selected file...' });

  const meta = validateUploadFile(file);
  const warnings = [];
  if (meta.isLarge) {
    warnings.push(`Large document detected (${(meta.sizeBytes / (1024 * 1024)).toFixed(1)} MB). Processing may take a few seconds.`);
  }

  const result = meta.fileType === 'pdf'
    ? await extractFromPdf(file, { onProgress, signal })
    : await extractFromDocx(file, { onProgress, signal });

  ensureNotCancelled(signal);
  onProgress({ percent: 85, stage: 'extracted', message: 'Text extracted. Aligning sections and questions...' });

  return {
    fileName: meta.name,
    fileType: meta.fileType,
    sizeBytes: meta.sizeBytes,
    lines: result.lines,
    rawText: result.rawText,
    pageCount: result.pageCount,
    warnings: [...warnings, ...(result.warnings || [])]
  };
}
