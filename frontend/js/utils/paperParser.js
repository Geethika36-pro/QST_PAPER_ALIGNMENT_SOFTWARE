/**
 * Frontend Question Paper Parser & Auto-Aligner
 * Converts extracted PDF/DOCX text lines into the application's structured
 * examination paper schema with consistent sections, numbering, MCQ options, and marks.
 */

const DEFAULT_AR_OPTIONS = [
  'Both A and R are true, and R is the correct explanation of A.',
  'Both A and R are true, but R is not the correct explanation of A.',
  'A is true, but R is false.',
  'A is false, but R is true.'
];

const SUBJECT_KEYWORDS = [
  'SOCIAL SCIENCE', 'SOCIAL STUDIES', 'SCIENCE', 'MATHEMATICS', 'MATHS',
  'ENGLISH', 'HINDI', 'PHYSICS', 'CHEMISTRY', 'BIOLOGY', 'HISTORY',
  'GEOGRAPHY', 'CIVICS', 'POLITICAL SCIENCE', 'ECONOMICS', 'COMPUTER SCIENCE',
  'INFORMATICS PRACTICES', 'ACCOUNTANCY', 'BUSINESS STUDIES', 'COMMERCE',
  'SANSKRIT', 'ENVIRONMENTAL STUDIES', 'EVS', 'GENERAL KNOWLEDGE', 'GK',
  'MALAYALAM', 'TAMIL', 'KANNADA', 'FRENCH', 'INFORMATION TECHNOLOGY'
];

const NOISE_LINE_REGEX = /^(?:page\s+\d+(?:\s+of\s+\d+)?|p\.?\s*t\.?\s*o\.?|[-–—_=*]{3,}|\*+\s*end(?:\s+of\s+paper)?\s*\*+)$/i;

const SECTION_HEADING_REGEX = /^(?:SECTION|SEC\.?|PART|GROUP)(?:\s*[-–—:.]\s*|\s+)([A-Z]{1,2}|\d{1,2}|[IVXLCDM]{1,4})(?=$|[\s:.\-–—)\]])(?:\s*[-–—:.)\]]\s*(.*)|\s+(.*))?$/i;

const NON_SECTION_WORDS = new Set(['OF', 'IN', 'ON', 'TO', 'IS', 'AS', 'BY', 'OR', 'AT', 'AN', 'IT', 'BE', 'WE', 'HE', 'DO', 'SO', 'NO', 'UP', 'GO', 'IF', 'MY', 'THE', 'AND', 'FOR']);

const QUESTION_START_REGEX = /^(?:Q(?:uestion)?\.?\s*#?\s*(\d{1,3})[.)\]:\-]?\s+|(\d{1,3})[.)\]]\s+)(.+)$/i;

const TRAILING_MARKS_REGEX = /(?:\s*[-–—]?\s*(?:\[(\d{1,2}(?:\.\d+)?)\s*(?:marks?|m)?\]|\((\d{1,2}(?:\.\d+)?)\s*(?:marks?|m)\)|(\d{1,2}(?:\.\d+)?)\s*marks?))$/i;

const TRAILING_BARE_PAREN_MARKS_REGEX = /\s+\((\d{1,2})\)\s*$/;

/**
 * Extracts trailing marks annotation like "[2]", "(2 marks)", "3 marks", or "(2)" at end of a line.
 */
function extractTrailingMarks(text) {
  let cleaned = (text || '').trim();
  let marks = null;

  const m1 = cleaned.match(TRAILING_MARKS_REGEX);
  if (m1) {
    const num = Number(m1[1] || m1[2] || m1[3]);
    if (!isNaN(num) && num > 0 && num <= 50) {
      marks = num;
      cleaned = cleaned.slice(0, m1.index).trim();
      return { text: cleaned, marks };
    }
  }

  const m2 = cleaned.match(TRAILING_BARE_PAREN_MARKS_REGEX);
  if (m2) {
    const num = Number(m2[1]);
    if (!isNaN(num) && num > 0 && num <= 25) {
      marks = num;
      cleaned = cleaned.slice(0, m2.index).trim();
      return { text: cleaned, marks };
    }
  }

  return { text: cleaned, marks };
}

/**
 * Parses inline MCQ/choice options from a single line, e.g.
 * "A) Delhi   B) Mumbai   C) Kolkata   D) Chennai"
 * or "(a) Yes  (b) No"
 */
function splitInlineOptions(line) {
  const trimmed = (line || '').trim();
  if (!trimmed) return null;

  // Match option markers preceded by start-of-line or whitespace (lookbehind keeps trailing space visible for next marker)
  const markerRegex = /(?<=^|\s)(?:\(([A-Ha-h])\)|([A-Ha-h])([.)]))\s+/g;
  const matches = [];
  let match;
  while ((match = markerRegex.exec(trimmed)) !== null) {
    const rawLetter = match[1] || match[2];
    const letter = rawLetter.toUpperCase();
    const isUpper = rawLetter === letter;
    const style = match[1]
      ? (isUpper ? 'upper_wrap' : 'lower_wrap')
      : `${isUpper ? 'upper' : 'lower'}_${match[3]}`;

    // Avoid false positives when first marker isn't at index 0
    if (matches.length === 0 && match.index > 0) {
      return null;
    }
    // Subsequent inline markers on the same line must match style and advance alphabetically (A -> B -> C -> D)
    if (matches.length > 0) {
      const prev = matches[matches.length - 1];
      if (style !== prev.style || letter.charCodeAt(0) !== prev.letter.charCodeAt(0) + 1) {
        continue;
      }
    }
    matches.push({
      letter,
      style,
      markerStart: match.index,
      contentStart: match.index + match[0].length
    });
  }

  if (matches.length === 0) return null;

  // Verify sequential or plausible option letters (starts with A or continues option stream)
  const items = [];
  for (let i = 0; i < matches.length; i++) {
    const end = i + 1 < matches.length ? matches[i + 1].markerStart : trimmed.length;
    const text = trimmed.slice(matches[i].contentStart, end).trim();
    if (text) {
      items.push({ letter: matches[i].letter, text });
    }
  }

  return items.length > 0 ? items : null;
}

/**
 * Extracts header metadata (school, exam, class, subject, time, totalMarks, instructions)
 * from the top lines preceding the first section or question.
 */
function parseHeaderLines(headerLines, warnings) {
  const meta = {
    school: '',
    exam: '',
    class: '',
    subject: '',
    time: '',
    totalMarks: null,
    generalInstructions: []
  };

  const unusedLines = [];
  let inInstructions = false;

  for (const rawLine of headerLines) {
    const line = rawLine.trim();
    if (!line || NOISE_LINE_REGEX.test(line)) continue;

    // General instructions block
    const instrMatch = line.match(/^(?:general\s+instructions?|instructions?|note)\s*[:\-–]?\s*(.*)$/i);
    if (instrMatch) {
      inInstructions = true;
      if (instrMatch[1] && instrMatch[1].trim()) {
        meta.generalInstructions.push(instrMatch[1].trim());
      }
      continue;
    }

    if (inInstructions) {
      meta.generalInstructions.push(line);
      continue;
    }

    // Split pipe-delimited table rows or multi-space columns on metadata lines
    let working = line.replace(/\s*\|\s*/g, '   ');

    // Extract Duration / Time
    const timeMatch = working.match(/(?:TIME(?:\s*ALLOWED)?|DURATION)\s*[-:–—]?\s*([0-9]+(?:\.[0-9]+)?\s*(?:hrs?|hours?|mins?|minutes?)(?:\s*[0-9]+\s*(?:mins?|minutes?))?)/i);
    if (timeMatch) {
      meta.time = timeMatch[1].trim();
      working = (working.slice(0, timeMatch.index) + ' ' + working.slice(timeMatch.index + timeMatch[0].length)).trim();
    } else if (!meta.time) {
      const standaloneTime = working.match(/\b(\d(?:\.\d+)?\s*(?:hrs?|hours?))\b/i);
      if (standaloneTime && /class|marks|subject|time|duration/i.test(line)) {
        meta.time = standaloneTime[1].trim();
        working = (working.slice(0, standaloneTime.index) + ' ' + working.slice(standaloneTime.index + standaloneTime[0].length)).trim();
      }
    }

    // Extract Total Marks
    const marksMatch = working.match(/(?:MAX(?:IMUM)?\.?\s*MARKS|TOTAL\s*MARKS|MARKS|M\.M\.?|MM)\s*[-:–—]?\s*(\d{1,4})\b/i);
    if (marksMatch) {
      meta.totalMarks = Number(marksMatch[1]);
      working = (working.slice(0, marksMatch.index) + ' ' + working.slice(marksMatch.index + marksMatch[0].length)).trim();
    }

    // Extract explicit Subject label
    const subjLabelMatch = working.match(/\bSUBJECT\s*[-:–—]\s*([A-Za-z0-9 &/().-]+?)(?=\s{2,}|\s+(?:CLASS|STD|GRADE|TIME|DURATION|MARKS|MAX)\b|$)/i);
    if (subjLabelMatch) {
      meta.subject = subjLabelMatch[1].trim();
      working = (working.slice(0, subjLabelMatch.index) + ' ' + working.slice(subjLabelMatch.index + subjLabelMatch[0].length)).trim();
    }

    // Extract Class (and possibly inline Subject like "CLASS - VII SOCIAL SCIENCE")
    const classMatch = working.match(/\b(?:CLASS|STD\.?|GRADE)\s*[-:–—]?\s*([IVXLCDM]+|\d{1,2}(?:st|nd|rd|th)?(?:\s*[-–]?\s*[A-Z])?)(?:\s+([A-Za-z][A-Za-z0-9 &/().-]{1,40}))?/i);
    if (classMatch) {
      meta.class = classMatch[1].trim();
      if (!meta.subject && classMatch[2] && classMatch[2].trim()) {
        const candSubj = classMatch[2].trim();
        if (!/^(?:time|marks|duration|max|paper)$/i.test(candSubj)) {
          meta.subject = candSubj;
        }
      }
      working = (working.slice(0, classMatch.index) + ' ' + working.slice(classMatch.index + classMatch[0].length)).trim();
    }

    // Explicit School label
    const schoolLabel = working.match(/^(?:SCHOOL|INSTITUTION|NAME\s+OF\s+(?:THE\s+)?SCHOOL)\s*[:\-–]\s*(.+)$/i);
    if (schoolLabel) {
      meta.school = schoolLabel[1].trim();
      continue;
    }

    // Explicit Exam label
    const examLabel = working.match(/^(?:EXAMINATION|EXAM|ASSESSMENT|TEST)\s*[:\-–]\s*(.+)$/i);
    if (examLabel) {
      meta.exam = examLabel[1].trim();
      continue;
    }

    working = working.replace(/\s+/g, ' ').trim();
    if (!working) continue;

    // Heuristic matching for unlabeled header lines
    if (!meta.subject && SUBJECT_KEYWORDS.some(kw => working.toUpperCase() === kw || working.toUpperCase().startsWith(kw + ' '))) {
      meta.subject = working;
      continue;
    }

    if (/EXAMINATION|EXAM\b|TERMINAL|HALF[\s-]?YEARLY|ANNUAL|UNIT[\s-]?TEST|PRE[\s-]?BOARD|MID[\s-]?TERM|PERIODIC|ASSESSMENT|MODEL\s+PAPER|\b20\d{2}\s*[-–]\s*(?:20)?\d{2}\b/i.test(working)) {
      meta.exam = meta.exam ? `${meta.exam} ${working}` : working;
      continue;
    }

    if (/SCHOOL|ACADEMY|VIDYALAYA|CONVENT|COLLEGE|INSTITUTE|UNIVERSITY|KENDRIYA|PUBLIC\s+SCHOOL|ENGLISH\s+MEDIUM|SENIOR\s+SECONDARY/i.test(working)) {
      meta.school = meta.school ? `${meta.school} ${working}` : working;
      continue;
    }

    unusedLines.push(working);
  }

  // Fallback assignment for remaining unlabeled top lines
  for (const extra of unusedLines) {
    if (!meta.school) {
      meta.school = extra;
    } else if (!meta.exam && extra.length <= 60) {
      // Short city/location line directly under school name? e.g. "NEDUMKUNNAM"
      if (/^[A-Z][A-Z\s,.-]{1,28}$/.test(extra) && extra.split(/\s+/).length <= 3 && !/\d/.test(extra)) {
        meta.school = `${meta.school} ${extra}`;
      } else {
        meta.exam = extra;
      }
    } else if (!meta.subject && extra.length <= 40) {
      meta.subject = extra;
    }
  }

  if (!meta.school) {
    meta.school = 'Imported Examination Paper';
    warnings.push('School/institution name was not detected; added placeholder for review.');
  }
  if (!meta.exam) {
    meta.exam = 'Examination Paper';
    warnings.push('Examination title was not detected; added placeholder for review.');
  }
  if (!meta.class) {
    meta.class = 'General';
    warnings.push('Class was not detected; please verify in review.');
  }
  if (!meta.subject) {
    meta.subject = 'General';
    warnings.push('Subject was not detected; please verify in review.');
  }
  if (!meta.time) {
    meta.time = '3 hrs';
  }

  return meta;
}

/**
 * Parses section header line and extracts label, marks hint, and optional inline instruction.
 */
function parseSectionHeading(line) {
  const m = line.trim().match(SECTION_HEADING_REGEX);
  if (!m) return null;

  const label = (m[1] || '').toUpperCase();
  if (NON_SECTION_WORDS.has(label)) return null;
  let rest = (m[2] || m[3] || '').trim();
  let marksPerQuestion = null;
  let sectionTotalMarks = null;
  let marksFactorA = null;
  let marksFactorB = null;

  // Match "1×17=17" or "5 x 2 = 10"
  const multMatch = rest.match(/(\d+(?:\.\d+)?)\s*[×xX*]\s*(\d+)\s*=\s*(\d+(?:\.\d+)?)/);
  if (multMatch) {
    marksFactorA = Number(multMatch[1]);
    marksFactorB = Number(multMatch[2]);
    sectionTotalMarks = Number(multMatch[3]);
    rest = (rest.slice(0, multMatch.index) + ' ' + rest.slice(multMatch.index + multMatch[0].length)).trim();
  }

  // Match "(2 Marks each)" or "2 marks per question"
  const eachMatch = rest.match(/[([]?\s*(\d+(?:\.\d+)?)\s*marks?\s*(?:each|per\s*question)\s*[)\]]?/i);
  if (eachMatch) {
    marksPerQuestion = Number(eachMatch[1]);
    rest = (rest.slice(0, eachMatch.index) + ' ' + rest.slice(eachMatch.index + eachMatch[0].length)).trim();
  }

  // Match "(10 Marks)" or "[10 Marks]"
  const totalMatch = rest.match(/[([]?\s*(\d+(?:\.\d+)?)\s*marks?\s*[)\]]?/i);
  if (totalMatch && sectionTotalMarks === null) {
    sectionTotalMarks = Number(totalMatch[1]);
    rest = (rest.slice(0, totalMatch.index) + ' ' + rest.slice(totalMatch.index + totalMatch[0].length)).trim();
  }

  rest = rest.replace(/^[-–—:.\s]+|[-–—:\s]+$/g, '').trim();

  return {
    label,
    marksPerQuestion,
    sectionTotalMarks,
    marksFactorA,
    marksFactorB,
    instruction: rest
  };
}

/**
 * Checks whether a line looks like a section instruction rather than a question.
 */
function isInstructionLine(line) {
  const t = (line || '').trim();
  if (!t || QUESTION_START_REGEX.test(t)) return false;
  return /^(?:choose\s+the\s+correct|answer\s+(?:the\s+following|any|in\s+(?:brief|short|detail))|solve\s+(?:the\s+following|any)|attempt\s+(?:any|all)|very\s+short\s+answer|short\s+answer|long\s+answer|multiple\s+choice|fill\s+in\s+the|match\s+the\s+following\s+questions|case[\s-]?study|source[\s-]?based|read\s+the\s+instructions?|each\s+question\s+carries|all\s+questions\s+are\s+compulsory)/i.test(t);
}

/**
 * Classifies a single question's raw lines into one of the 8 existing question structures.
 */
function classifyQuestionBlock(blockLines, sectionContext = {}) {
  const lines = blockLines.map(l => l.trim()).filter(Boolean);
  if (lines.length === 0) return null;

  let firstLine = lines[0];
  let hadExplicitNumber = false;
  let originalNumber = null;

  const qStartMatch = firstLine.match(QUESTION_START_REGEX);
  if (qStartMatch) {
    hadExplicitNumber = true;
    originalNumber = Number(qStartMatch[1] || qStartMatch[2]);
    firstLine = qStartMatch[3].trim();
  }

  // Extract inline marks from first line or last line
  let detectedMarks = null;
  const firstMarks = extractTrailingMarks(firstLine);
  if (firstMarks.marks !== null) {
    detectedMarks = firstMarks.marks;
    firstLine = firstMarks.text;
  }

  const workingLines = [firstLine, ...lines.slice(1)];
  if (detectedMarks === null && workingLines.length > 1) {
    const lastIdx = workingLines.length - 1;
    const lastMarks = extractTrailingMarks(workingLines[lastIdx]);
    if (lastMarks.marks !== null) {
      detectedMarks = lastMarks.marks;
      workingLines[lastIdx] = lastMarks.text;
    }
  }

  const fullText = workingLines.join('\n').trim();

  // 1. Assertion-Reason detection
  const assertionMatch = fullText.match(/Assertion\s*(?:\(A\))?\s*[:\-–]\s*([\s\S]*?)(?=\n?\s*Reason\s*(?:\(R\))?\s*[:\-–])/i);
  const reasonMatch = fullText.match(/Reason\s*(?:\(R\))?\s*[:\-–]\s*([\s\S]*)/i);
  if (assertionMatch && reasonMatch) {
    const assertion = assertionMatch[1].replace(/\s+/g, ' ').trim();
    const afterReasonLines = reasonMatch[1].split('\n').map(s => s.trim()).filter(Boolean);
    const reasonParts = [];
    const parsedOpts = [];

    for (const ln of afterReasonLines) {
      const inlineOpts = splitInlineOptions(ln);
      if (inlineOpts && (parsedOpts.length > 0 || inlineOpts[0].letter === 'A' || inlineOpts.length >= 2)) {
        parsedOpts.push(...inlineOpts.map(o => o.text));
      } else if (parsedOpts.length > 0) {
        parsedOpts[parsedOpts.length - 1] += ' ' + ln;
      } else {
        reasonParts.push(ln);
      }
    }

    return {
      question: {
        type: 'assertion_reason',
        assertion: assertion || firstLine,
        reason: reasonParts.join(' ').trim() || 'Reason statement',
        options: parsedOpts.length >= 2 ? parsedOpts.slice(0, 4) : [...DEFAULT_AR_OPTIONS]
      },
      marks: detectedMarks,
      hadExplicitNumber,
      originalNumber,
      confidence: 'high'
    };
  }

  // 2. Match the Following detection
  const isMatchHeader = /\bmatch\s+the\s+following\b|\bmatch\s+column|\bcolumn\s*[-–]?\s*[a1i]\b/i.test(fullText);
  if (isMatchHeader) {
    const colA = [];
    const colB = [];
    const options = [];
    let instr = 'Match the following';
    let mode = 'header'; // 'header' | 'colA' | 'colB' | 'pairs' | 'options'

    for (let i = 0; i < workingLines.length; i++) {
      const ln = workingLines[i];
      if (i === 0 && /match/i.test(ln) && !/\|/.test(ln)) {
        instr = ln.replace(/[:\-–]+$/, '').trim() || 'Match the following';
        continue;
      }
      if (/^column\s*[-–]?\s*a\b.*\bcolumn\s*[-–]?\s*b\b/i.test(ln) || /^column\s*a\s*\|/i.test(ln)) {
        mode = 'pairs';
        continue;
      }
      if (/^column\s*[-–]?\s*a\b:?$/i.test(ln)) {
        mode = 'colA';
        continue;
      }
      if (/^column\s*[-–]?\s*b\b:?$/i.test(ln)) {
        mode = 'colB';
        continue;
      }

      const inlineOpts = splitInlineOptions(ln);
      const looksLikeMatchChoice = /\(\d+\s*-\s*[a-h]\)|\b\d+\s*-\s*[a-h]\b/i.test(ln) || (/^[A-D][.)]\s+/.test(ln) && colB.length >= 2);
      if (inlineOpts && (mode === 'options' || looksLikeMatchChoice) && (colA.length >= 2 || looksLikeMatchChoice)) {
        mode = 'options';
        options.push(...inlineOpts.map(o => o.text));
        continue;
      }

      // Check pipe or wide-gap paired columns: "1. Barometer   |   (a) Measures wind"
      const pairSplit = ln.split(/\s*\|\s*|\s{3,}|\t+/);
      if (pairSplit.length >= 2 && mode !== 'colA' && mode !== 'colB' && mode !== 'options') {
        const left = pairSplit[0].replace(/^(?:\d+[.)]|\([ivx]+\))\s*/i, '').trim();
        const right = pairSplit.slice(1).join(' ').replace(/^(?:\([a-h]\)|[a-h][.)])\s*/i, '').trim();
        if (left || right) {
          colA.push(left);
          colB.push(right);
          continue;
        }
      }

      if (mode === 'colB' || /^\([a-h]\)/i.test(ln)) {
        colB.push(ln.replace(/^(?:\([a-h]\)|[a-h][.)])\s*/i, '').trim());
      } else if (mode === 'colA' || /^\d+[.)]\s+/.test(ln)) {
        colA.push(ln.replace(/^\d+[.)]\s+/, '').trim());
      }
    }

    if (colA.length >= 2 || colB.length >= 2) {
      return {
        question: {
          type: 'match',
          text: instr,
          columnA: colA,
          columnB: colB,
          options: options.slice(0, 4)
        },
        marks: detectedMarks,
        hadExplicitNumber,
        originalNumber,
        confidence: 'high'
      };
    }
  }

  // 3. Sequence / Chronological order detection
  const romanLines = [];
  const seqPromptLines = [];
  const seqOptLines = [];
  let inSeqOpts = false;

  for (const ln of workingLines) {
    const romanMatch = ln.match(/^(?:\(([ivx]{1,4})\)|([ivx]{1,4})[.)])\s+(.+)$/i);
    if (romanMatch && !inSeqOpts) {
      romanLines.push(romanMatch[3].trim());
      continue;
    }
    const optCheck = splitInlineOptions(ln);
    if (optCheck && romanLines.length >= 2 && (inSeqOpts || optCheck[0].letter === 'A')) {
      inSeqOpts = true;
      seqOptLines.push(...optCheck.map(o => o.text));
      continue;
    }
    if (inSeqOpts) {
      if (seqOptLines.length > 0) seqOptLines[seqOptLines.length - 1] += ' ' + ln;
    } else if (romanLines.length === 0) {
      seqPromptLines.push(ln);
    }
  }

  if (
    romanLines.length >= 2 &&
    (/chronological|arrange|sequence|correct\s+order/i.test(seqPromptLines.join(' ')) || seqOptLines.length >= 2)
  ) {
    const defaultOpts = seqOptLines.length >= 2
      ? seqOptLines.slice(0, 4)
      : [
          '(i) → (ii) → (iii) → (iv)',
          '(ii) → (i) → (iv) → (iii)',
          '(iii) → (ii) → (i) → (iv)',
          '(iv) → (iii) → (ii) → (i)'
        ];
    return {
      question: {
        type: 'sequence',
        text: seqPromptLines.join(' ').trim() || 'Arrange the following in the correct order:',
        items: romanLines.slice(0, 6),
        options: defaultOpts
      },
      marks: detectedMarks,
      hadExplicitNumber,
      originalNumber,
      confidence: 'high'
    };
  }

  // 4. Passage / Case-study / Source-based detection
  const isPassagePrompt = /\b(?:read\s+the\s+(?:following\s+)?(?:passage|paragraph|extract|text|source)|case[\s-]?study|source[\s-]?based)\b/i.test(workingLines[0]);
  if (isPassagePrompt && workingLines.length >= 2) {
    const passageLines = [];
    const subQuestions = [];
    let collectingSubs = false;

    for (let i = 1; i < workingLines.length; i++) {
      const ln = workingLines[i];
      const subMatch = ln.match(/^(?:[a-h][.)]|\([a-h]\)|\d+[.)]|\([ivx]+\)|Q?\d+\.\d+)\s+(.+)$/i);
      if (subMatch) {
        collectingSubs = true;
        const { text: sqText, marks: sqMarks } = extractTrailingMarks(subMatch[1]);
        subQuestions.push({ text: sqText, marks: sqMarks ?? 1 });
      } else if (collectingSubs && subQuestions.length > 0) {
        const { text: extraText, marks: sqMarks } = extractTrailingMarks(ln);
        subQuestions[subQuestions.length - 1].text += ' ' + extraText;
        if (sqMarks !== null) subQuestions[subQuestions.length - 1].marks = sqMarks;
      } else {
        passageLines.push(ln);
      }
    }

    if (passageLines.length > 0 && subQuestions.length > 0) {
      const totalSubMarks = subQuestions.reduce((acc, s) => acc + (Number(s.marks) || 1), 0);
      return {
        question: {
          type: 'passage',
          passage: passageLines.join(' ').trim(),
          subQuestions
        },
        marks: detectedMarks ?? totalSubMarks,
        hadExplicitNumber,
        originalNumber,
        confidence: 'high'
      };
    }
  }

  // 5. Map question detection
  if (/\bmap\b/i.test(workingLines[0]) && /\b(?:locate|mark|outline|political|physical|identify|label)\b/i.test(workingLines[0])) {
    const places = [];
    let promptText = workingLines[0];
    for (let i = 1; i < workingLines.length; i++) {
      const ln = workingLines[i].replace(/^(?:\d+[.)]|\([a-h]\)|[a-h][.)]|\([ivx]+\)|[-•*])\s*/i, '').trim();
      if (ln) places.push(ln);
    }
    if (places.length > 0) {
      return {
        question: {
          type: 'map',
          text: promptText,
          places
        },
        marks: detectedMarks ?? places.length,
        hadExplicitNumber,
        originalNumber,
        confidence: 'high'
      };
    }
  }

  // 6. MCQ detection (multi-line or inline options A-D / a-d)
  const promptLines = [];
  const mcqOptions = [];
  let inOptions = false;

  for (let i = 0; i < workingLines.length; i++) {
    const ln = workingLines[i];
    const inlineOpts = splitInlineOptions(ln);

    if (inlineOpts) {
      const expectedFirst = mcqOptions.length === 0 ? ['A'] : null;
      const startsValid = !expectedFirst || expectedFirst.includes(inlineOpts[0].letter);
      // Either at least 2 options on one line, or starts with A) on its own line, or continuing options
      if ((inOptions || (startsValid && (inlineOpts.length >= 2 || i > 0)))) {
        inOptions = true;
        for (const opt of inlineOpts) {
          mcqOptions.push(opt.text);
        }
        continue;
      }
    }

    if (inOptions) {
      // Continuation of previous option text
      if (mcqOptions.length > 0) {
        mcqOptions[mcqOptions.length - 1] += ' ' + ln;
      }
    } else {
      promptLines.push(ln);
    }
  }

  if (mcqOptions.length >= 2) {
    // Check if these are actually sub-questions (e.g. a) Define X (2)  b) Explain Y (3))
    const hasSubMarks = mcqOptions.some(o => /\(\d+\s*(?:marks?|m)?\)\s*$|\[\d+\s*(?:marks?|m)?\]\s*$/i.test(o));
    const looksLikeLongSubQs = hasSubMarks || (mcqOptions.every(o => o.trim().endsWith('?')) && mcqOptions.every(o => o.length > 25));

    if (!looksLikeLongSubQs) {
      return {
        question: {
          type: 'mcq',
          text: promptLines.join(' ').trim() || 'Choose the correct option:',
          options: mcqOptions.slice(0, 8)
        },
        marks: detectedMarks ?? 1,
        hadExplicitNumber,
        originalNumber,
        confidence: 'high'
      };
    }
  }

  // 7. Short or Long Answer (with optional sub-questions)
  const mainLines = [];
  const subQuestions = [];
  let collectingSubs = false;

  for (let i = 0; i < workingLines.length; i++) {
    const ln = workingLines[i];
    if (i > 0) {
      const subMatch = ln.match(/^(?:[a-h][.)]|\([a-h]\)|\([ivx]{1,4}\))\s+(.+)$/i);
      if (subMatch) {
        collectingSubs = true;
        const { text: sqText, marks: sqMarks } = extractTrailingMarks(subMatch[1]);
        subQuestions.push(sqMarks !== null ? { text: sqText, marks: sqMarks } : { text: sqText });
        continue;
      }
    }
    if (collectingSubs && subQuestions.length > 0) {
      const { text: extraText, marks: sqMarks } = extractTrailingMarks(ln);
      subQuestions[subQuestions.length - 1].text += ' ' + extraText;
      if (sqMarks !== null) subQuestions[subQuestions.length - 1].marks = sqMarks;
    } else {
      mainLines.push(ln);
    }
  }

  const cleanMainText = mainLines.join(' ').replace(/\s+/g, ' ').trim() || fullText;
  const effectiveMarks = detectedMarks ?? sectionContext.marksPerQuestion ?? null;
  const isLongSection = /long|detail|essay/i.test(sectionContext.instruction || '');
  const qType = (effectiveMarks !== null && effectiveMarks >= 4) || isLongSection || cleanMainText.length > 240
    ? 'long'
    : 'short';

  const qObj = {
    type: qType,
    text: cleanMainText
  };
  if (subQuestions.length > 0) {
    qObj.subQuestions = subQuestions;
  }

  return {
    question: qObj,
    marks: detectedMarks,
    hadExplicitNumber,
    originalNumber,
    confidence: hadExplicitNumber ? 'high' : 'fallback'
  };
}

/**
 * Splits unnumbered text blocks into question chunks when explicit numbering is missing.
 */
function segmentUnnumberedLines(lines) {
  const blocks = [];
  let current = [];
  let sawOptionsInCurrent = false;

  const flush = () => {
    if (current.length > 0) {
      blocks.push(current);
      current = [];
      sawOptionsInCurrent = false;
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i].trim();
    if (!ln) {
      // Peek ahead: if current block has no options yet and next non-empty line is an option line, keep attached
      let nextNonEmpty = '';
      for (let j = i + 1; j < lines.length; j++) {
        if (lines[j].trim()) {
          nextNonEmpty = lines[j].trim();
          break;
        }
      }
      const nextOpts = nextNonEmpty ? splitInlineOptions(nextNonEmpty) : null;
      if (current.length > 0 && !sawOptionsInCurrent && nextOpts && nextOpts[0].letter === 'A') {
        continue;
      }
      flush();
      continue;
    }
    if (NOISE_LINE_REGEX.test(ln)) continue;

    const inlineOpts = splitInlineOptions(ln);
    if (inlineOpts) {
      sawOptionsInCurrent = true;
      current.push(ln);
      continue;
    }

    // If previous block already collected options and now a non-option line starts, begin a new question
    if (sawOptionsInCurrent) {
      flush();
      current.push(ln);
      continue;
    }

    // Start new question if previous line ended with '?' or marks, and new line looks like a fresh prompt
    if (current.length > 0) {
      const prev = current[current.length - 1];
      const prevComplete = /[?]$|\[\d+\]$|\(\d+\s*(?:marks?|m)?\)$/i.test(prev);
      const startsLikeQuestion = /^(?:what|why|how|when|where|which|who|define|explain|describe|differentiate|distinguish|state|list|name|write|calculate|find|solve|prove|draw|locate|arrange|match|read|give|mention)\b/i.test(ln);
      if (prevComplete && startsLikeQuestion) {
        flush();
      }
    }

    current.push(ln);
  }
  flush();
  return blocks;
}

/**
 * Segments lines belonging to a single section into question line-blocks.
 */
function segmentSectionQuestions(sectionLines, warnings) {
  const cleanedLines = sectionLines.filter(l => !NOISE_LINE_REGEX.test(l.trim()));

  // Check how many lines start with an explicit question number
  const numberedStarts = cleanedLines.filter(l => QUESTION_START_REGEX.test(l.trim())).length;

  if (numberedStarts === 0) {
    const unnumbered = segmentUnnumberedLines(cleanedLines);
    if (unnumbered.length > 0) {
      warnings.push('Missing question numbers detected; questions were automatically segmented and numbered.');
    }
    return unnumbered;
  }

  const blocks = [];
  let current = [];
  let lastMainNum = 0;
  let insideSpecialType = null; // 'match' | 'passage' | null
  let childSeqNum = 0;
  let sawPostTableOptions = false;

  for (const raw of cleanedLines) {
    const ln = raw.trim();
    if (!ln) {
      continue;
    }

    const qMatch = ln.match(QUESTION_START_REGEX);
    if (qMatch) {
      const num = Number(qMatch[1] || qMatch[2]);
      const bodyPart = qMatch[3] || '';
      const isTableRow = /\s*\|\s*|\t|\s{3,}\([a-h]\)/i.test(ln);

      let isChildNumber = false;
      if (current.length > 0) {
        if (isTableRow) {
          isChildNumber = true;
        } else if (insideSpecialType === 'match' && !sawPostTableOptions) {
          if (num === 1 || (childSeqNum > 0 && num === childSeqNum + 1 && num <= 8)) {
            isChildNumber = true;
          }
        } else if (insideSpecialType === 'passage' || insideSpecialType === 'map') {
          if (num === 1 || (childSeqNum > 0 && num === childSeqNum + 1 && num <= 8 && num !== lastMainNum + 1)) {
            isChildNumber = true;
          }
        } else if (num <= lastMainNum && num === 1 && lastMainNum > 1) {
          isChildNumber = true;
        }
      }

      if (isChildNumber) {
        childSeqNum = num;
        current.push(ln);
        continue;
      }

      if (current.length > 0) {
        blocks.push(current);
      }
      current = [ln];
      lastMainNum = num;
      childSeqNum = 0;
      sawPostTableOptions = false;

      if (/\b(?:match\s+the\s+following|match\s+column|column\s*a)\b/i.test(bodyPart)) {
        insideSpecialType = 'match';
      } else if (/\bread\s+the\s+(?:following\s+)?(?:passage|paragraph|extract|source)\b/i.test(bodyPart)) {
        insideSpecialType = 'passage';
      } else if (/\bmap\b/i.test(bodyPart) && /\b(?:locate|mark|outline|political|physical|identify|label)\b/i.test(bodyPart)) {
        insideSpecialType = 'map';
      } else {
        insideSpecialType = null;
      }
      continue;
    }

    if (insideSpecialType === 'match') {
      if (/\bcolumn\s*a\b/i.test(ln)) {
        // stay in match
      } else if (splitInlineOptions(ln) && (/\(\d+\s*-\s*[a-h]\)/i.test(ln) || /^[A-D][.)]\s+/.test(ln))) {
        sawPostTableOptions = true;
      }
    }

    current.push(ln);
  }

  if (current.length > 0) {
    blocks.push(current);
  }

  return blocks;
}

/**
 * Resolves section marksPerQuestion and optionally auto-splits unsectioned papers
 * when questions carry different inline marks.
 */
function alignSectionsAndMarks(rawSections, hasExplicitSections, warnings) {
  const alignedSections = [];

  for (const sec of rawSections) {
    const parsedItems = sec.parsedItems || [];
    if (parsedItems.length === 0) continue;

    // Case 1: Paper had NO explicit section headings and questions carry varying marks
    const distinctMarks = [...new Set(parsedItems.map(p => p.marks).filter(m => m !== null))];
    if (!hasExplicitSections && distinctMarks.length > 1) {
      // Group consecutive questions with the same mark value into standardized sections A, B, C...
      let currentGroup = [];
      let currentMark = parsedItems[0].marks ?? 1;

      for (const item of parsedItems) {
        const itemMark = item.marks ?? currentMark;
        if (currentGroup.length > 0 && itemMark !== currentMark) {
          alignedSections.push({
            label: String.fromCharCode(65 + alignedSections.length),
            marksPerQuestion: currentMark,
            instruction: inferSectionInstruction(currentGroup, currentMark),
            questions: currentGroup.map(g => g.question),
            questionMarks: currentGroup.map(g => g.marks ?? currentMark)
          });
          currentGroup = [];
        }
        currentMark = itemMark;
        currentGroup.push(item);
      }

      if (currentGroup.length > 0) {
        alignedSections.push({
          label: String.fromCharCode(65 + alignedSections.length),
          marksPerQuestion: currentMark,
          instruction: inferSectionInstruction(currentGroup, currentMark),
          questions: currentGroup.map(g => g.question),
          questionMarks: currentGroup.map(g => g.marks ?? currentMark)
        });
      }
      continue;
    }

    // Case 2: Explicit section heading exists
    let marksPerQ = sec.marksPerQuestion;
    const count = parsedItems.length;

    // Resolve "A × B = Total" when we know the actual question count
    if (marksPerQ === null && sec.marksFactorA !== null && sec.marksFactorB !== null) {
      if (sec.marksFactorB === count) {
        marksPerQ = sec.marksFactorA;
      } else if (sec.marksFactorA === count) {
        marksPerQ = sec.marksFactorB;
      } else {
        marksPerQ = sec.marksFactorA;
      }
    }

    if (marksPerQ === null && sec.sectionTotalMarks !== null && count > 0) {
      const per = sec.sectionTotalMarks / count;
      if (Number.isInteger(per) && per > 0) {
        marksPerQ = per;
      }
    }

    if (marksPerQ === null) {
      if (distinctMarks.length === 1) {
        marksPerQ = distinctMarks[0];
      } else if (distinctMarks.length > 1) {
        // Choose most frequent mark inside this explicit section, and warn user
        const freq = new Map();
        for (const p of parsedItems) {
          if (p.marks !== null) freq.set(p.marks, (freq.get(p.marks) || 0) + 1);
        }
        let bestMark = distinctMarks[0];
        let bestCount = -1;
        for (const [m, c] of freq.entries()) {
          if (c > bestCount) {
            bestCount = c;
            bestMark = m;
          }
        }
        marksPerQ = bestMark;
        warnings.push(`Section ${sec.label} contains questions with differing marks (${distinctMarks.join(', ')}); defaulted to ${marksPerQ} marks/question — you can adjust or add sections in Review.`);
      } else {
        // Infer from question types
        const allMcq = parsedItems.every(p => ['mcq', 'sequence', 'assertion_reason', 'match'].includes(p.question.type));
        marksPerQ = allMcq ? 1 : 2;
        warnings.push(`Marks were not explicitly specified for Section ${sec.label}; defaulted to ${marksPerQ} mark${marksPerQ > 1 ? 's' : ''} per question.`);
      }
    }

    alignedSections.push({
      label: sec.label || String.fromCharCode(65 + alignedSections.length),
      marksPerQuestion: Math.max(1, Number(marksPerQ) || 1),
      instruction: sec.instruction || inferSectionInstruction(parsedItems, marksPerQ),
      questions: parsedItems.map(p => {
        const q = p.question;
        const effectiveMark = p.marks ?? marksPerQ;
        if (q.type === 'short' && effectiveMark >= 4) {
          return { ...q, type: 'long' };
        }
        return q;
      }),
      questionMarks: parsedItems.map(p => p.marks ?? marksPerQ)
    });
  }

  return alignedSections;
}

function inferSectionInstruction(items, marksPerQ) {
  if (!items || items.length === 0) return '';
  const allMcq = items.every(i => i.question.type === 'mcq');
  if (allMcq) return 'Choose the correct answer from the given options';
  if (marksPerQ === 1) return 'Answer the following objective / very short questions';
  if (marksPerQ <= 3) return 'Answer the following questions in brief';
  return 'Answer the following questions in detail';
}

/**
 * Main entry point: parses extracted text lines into an aligned question paper object.
 */
export function parseExtractedLinesToPaper(lines) {
  const warnings = [];
  const cleanLines = (lines || []).map(l => (l || '').replace(/\u00A0/g, ' ').trimEnd());

  // Locate where the body (first section heading or first numbered question) begins
  let bodyStartIdx = cleanLines.findIndex(l => {
    const t = l.trim();
    if (!t) return false;
    return Boolean(parseSectionHeading(t) || QUESTION_START_REGEX.test(t));
  });

  if (bodyStartIdx === -1) {
    // Completely unformatted document with no section headings or numbered questions:
    // Use up to first 6 lines as header if they look like school/exam/class/subject metadata.
    bodyStartIdx = Math.min(cleanLines.length, 6);
    for (let i = 0; i < Math.min(cleanLines.length, 10); i++) {
      const t = cleanLines[i].trim();
      if (!t) continue;
      if (/\?$/.test(t) || /^(?:define|explain|what|why|how|describe|write|calculate|solve)\b/i.test(t)) {
        bodyStartIdx = i;
        break;
      }
    }
  }

  const headerLines = cleanLines.slice(0, bodyStartIdx);
  const bodyLines = cleanLines.slice(bodyStartIdx);

  const meta = parseHeaderLines(headerLines, warnings);

  // Split bodyLines into raw sections
  const rawSections = [];
  let currentSec = null;
  let hasExplicitSections = false;

  const ensureSection = () => {
    if (!currentSec) {
      currentSec = {
        label: 'A',
        marksPerQuestion: null,
        sectionTotalMarks: null,
        marksFactorA: null,
        marksFactorB: null,
        instruction: '',
        lines: []
      };
      rawSections.push(currentSec);
    }
  };

  for (const raw of bodyLines) {
    const t = raw.trim();
    const secHeading = t ? parseSectionHeading(t) : null;

    if (secHeading) {
      hasExplicitSections = true;
      currentSec = {
        label: secHeading.label,
        marksPerQuestion: secHeading.marksPerQuestion,
        sectionTotalMarks: secHeading.sectionTotalMarks,
        marksFactorA: secHeading.marksFactorA,
        marksFactorB: secHeading.marksFactorB,
        instruction: secHeading.instruction,
        lines: []
      };
      rawSections.push(currentSec);
      continue;
    }

    ensureSection();

    // Capture section instruction line if placed right below section heading before first question
    if (
      currentSec.lines.every(l => !l.trim()) &&
      !currentSec.instruction &&
      t &&
      isInstructionLine(t)
    ) {
      currentSec.instruction = t;
      continue;
    }

    currentSec.lines.push(raw);
  }

  // Segment & classify questions inside each raw section
  let totalQuestions = 0;
  let fallbackCount = 0;

  for (const sec of rawSections) {
    const blocks = segmentSectionQuestions(sec.lines, warnings);
    sec.parsedItems = [];
    for (const block of blocks) {
      const classified = classifyQuestionBlock(block, sec);
      if (classified) {
        totalQuestions++;
        if (classified.confidence === 'fallback') fallbackCount++;
        sec.parsedItems.push(classified);
      }
    }
  }

  if (totalQuestions === 0) {
    // Last-resort preservation: put all non-empty body text into a single editable question
    const remainingText = bodyLines.map(l => l.trim()).filter(Boolean).join('\n');
    if (!remainingText) {
      throw new Error('No readable question paper content could be extracted from this document.');
    }
    rawSections.length = 0;
    rawSections.push({
      label: 'A',
      marksPerQuestion: 1,
      instruction: meta.generalInstructions.join(' ') || '',
      parsedItems: [{
        question: { type: 'short', text: remainingText },
        marks: 1,
        hadExplicitNumber: false,
        confidence: 'fallback'
      }]
    });
    totalQuestions = 1;
    fallbackCount = 1;
    warnings.push('Could not automatically detect individual questions; preserved extracted text in Section A for manual editing.');
  }

  if (fallbackCount > 0 && !warnings.some(w => w.includes('Missing question numbers'))) {
    warnings.push(`${fallbackCount} question(s) had ambiguous formatting and were placed in editable fields for review.`);
  }

  const alignedSections = alignSectionsAndMarks(rawSections, hasExplicitSections, warnings);

  // Attach general instructions to Section A if Section A has no instruction
  if (meta.generalInstructions.length > 0 && alignedSections.length > 0 && !alignedSections[0].instruction) {
    alignedSections[0].instruction = meta.generalInstructions.join(' ');
  }

  const calculatedTotalMarks = alignedSections.reduce(
    (sum, s) => sum + (s.marksPerQuestion * s.questions.length),
    0
  );

  // Strip helper property before returning final paper schema
  const finalSections = alignedSections.map(({ label, marksPerQuestion, instruction, questions }) => ({
    label,
    marksPerQuestion,
    instruction,
    questions
  }));

  const paper = {
    school: meta.school,
    exam: meta.exam,
    class: meta.class,
    subject: meta.subject,
    time: meta.time,
    totalMarks: meta.totalMarks || calculatedTotalMarks || 1,
    style: {
      fontFamily: 'Times New Roman',
      fontSize: 11
    },
    sections: finalSections
  };

  return {
    paper,
    warnings: [...new Set(warnings)],
    stats: {
      sectionCount: finalSections.length,
      questionCount: totalQuestions,
      calculatedTotalMarks,
      headerMarks: meta.totalMarks
    }
  };
}
