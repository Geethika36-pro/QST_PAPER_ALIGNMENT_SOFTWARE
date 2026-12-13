/**
 * Upload & Review Modal Component
 * Handles PDF/DOCX file extraction progress, error states, and an interactive
 * review & edit screen before applying imported content to the main editor.
 */

import { store } from '../state.js';
import { ModalService } from './modal.js';
import { extractDocumentContent, ExtractionError } from '../utils/documentExtractor.js';
import { parseExtractedLinesToPaper } from '../utils/paperParser.js';

function escapeHtml(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

function formatFileSize(bytes) {
  if (!bytes || bytes < 1024) return `${bytes || 0} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export class UploadReviewModal {
  constructor({ onPickAnotherFile } = {}) {
    this.onPickAnotherFile = onPickAnotherFile;
    this.backdropEl = null;
    this.abortController = null;
    this.draftPaper = null;
    this.warnings = [];
    this.rawText = '';
    this.fileName = '';
    this.fileSize = 0;
    this.activeSectionIdx = 0;
    this.showRawText = false;
  }

  async startWithFile(file) {
    this.close();
    this.abortController = new AbortController();
    this.fileName = file ? file.name : 'Selected file';
    this.fileSize = file ? file.size : 0;
    this.draftPaper = null;
    this.warnings = [];
    this.rawText = '';
    this.activeSectionIdx = 0;
    this.showRawText = false;

    this.mountProgressModal();

    try {
      const extracted = await extractDocumentContent(file, {
        signal: this.abortController.signal,
        onProgress: ({ percent, message }) => this.updateProgress(percent, message)
      });

      if (this.abortController.signal.aborted) return;

      this.updateProgress(92, 'Organizing sections, questions, and marks...');
      // Yield a frame so UI progress paints smoothly before parsing
      await new Promise(r => setTimeout(r, 30));

      if (this.abortController.signal.aborted) return;

      const parsed = parseExtractedLinesToPaper(extracted.lines);
      this.draftPaper = parsed.paper;
      this.warnings = [...(extracted.warnings || []), ...(parsed.warnings || [])];
      this.rawText = extracted.rawText || '';

      this.updateProgress(100, 'Alignment complete!');
      await new Promise(r => setTimeout(r, 120));

      if (this.abortController.signal.aborted) return;
      this.renderReviewModal();
    } catch (err) {
      if (this.abortController?.signal?.aborted || err?.code === 'CANCELLED') {
        this.close();
        ModalService.toast('Question paper upload cancelled. Existing paper retained.', 'info');
        return;
      }

      const title = err instanceof ExtractionError && err.code === 'SCANNED_PDF_OCR_REQUIRED'
        ? 'OCR Required — Scanned PDF Detected'
        : 'Unable to Import Question Paper';

      const mainMsg = err?.message || 'An unexpected error occurred while reading the document.';
      const detailMsg = err instanceof ExtractionError ? err.details : '';
      this.renderErrorModal(title, mainMsg, detailMsg);
    }
  }

  createShell(titleText, isWide = false) {
    this.close();

    const backdrop = document.createElement('div');
    backdrop.className = 'modal-backdrop';
    backdrop.id = 'upload-review-modal-backdrop';

    const win = document.createElement('div');
    win.className = `modal-window ${isWide ? 'modal-window-xl' : ''}`;

    const header = document.createElement('div');
    header.className = 'modal-header';
    header.innerHTML = `
      <h3 class="modal-title">${escapeHtml(titleText)}</h3>
      <button type="button" class="modal-close-btn" aria-label="Close modal">&times;</button>
    `;

    const body = document.createElement('div');
    body.className = 'modal-body';

    const footer = document.createElement('div');
    footer.className = 'modal-footer';

    win.appendChild(header);
    win.appendChild(body);
    win.appendChild(footer);
    backdrop.appendChild(win);
    document.body.appendChild(backdrop);

    header.querySelector('.modal-close-btn').addEventListener('click', () => this.handleCancel());
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop && !this.draftPaper) {
        this.handleCancel();
      }
    });

    requestAnimationFrame(() => backdrop.classList.add('open'));
    this.backdropEl = backdrop;
    return { win, body, footer };
  }

  mountProgressModal() {
    const { body, footer } = this.createShell('Upload Question Paper', false);

    body.innerHTML = `
      <div class="upload-status-card">
        <div class="upload-file-row">
          <span class="upload-file-icon">📄</span>
          <div class="upload-file-meta">
            <div class="upload-file-name">${escapeHtml(this.fileName)}</div>
            <div class="upload-file-size">${formatFileSize(this.fileSize)}</div>
          </div>
        </div>

        <div class="upload-progress-track">
          <div id="upload-progress-fill" class="upload-progress-fill" style="width: 5%;"></div>
        </div>

        <div class="upload-progress-meta">
          <span id="upload-progress-message">Preparing document...</span>
          <span id="upload-progress-pct">5%</span>
        </div>
      </div>
    `;

    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'btn btn-secondary';
    cancelBtn.textContent = 'Cancel';
    cancelBtn.addEventListener('click', () => this.handleCancel());
    footer.appendChild(cancelBtn);
  }

  updateProgress(percent, message) {
    if (!this.backdropEl) return;
    const fill = this.backdropEl.querySelector('#upload-progress-fill');
    const msg = this.backdropEl.querySelector('#upload-progress-message');
    const pct = this.backdropEl.querySelector('#upload-progress-pct');
    const safePct = Math.min(100, Math.max(0, Number(percent) || 0));

    if (fill) fill.style.width = `${safePct}%`;
    if (msg && message) msg.textContent = message;
    if (pct) pct.textContent = `${safePct}%`;
  }

  renderErrorModal(title, message, details = '') {
    const { body, footer } = this.createShell(title, false);

    body.innerHTML = `
      <div class="upload-status-card">
        <div class="upload-file-row">
          <span class="upload-file-icon">📄</span>
          <div class="upload-file-meta">
            <div class="upload-file-name">${escapeHtml(this.fileName)}</div>
            <div class="upload-file-size">${formatFileSize(this.fileSize)}</div>
          </div>
        </div>

        <div class="upload-error-box">
          <div class="upload-error-title">⚠️ ${escapeHtml(message)}</div>
          ${details ? `<p class="upload-error-detail">${escapeHtml(details)}</p>` : ''}
        </div>
      </div>
    `;

    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'btn btn-secondary';
    cancelBtn.textContent = 'Cancel';
    cancelBtn.addEventListener('click', () => this.handleCancel());
    footer.appendChild(cancelBtn);

    if (this.onPickAnotherFile) {
      const retryBtn = document.createElement('button');
      retryBtn.type = 'button';
      retryBtn.className = 'btn btn-primary';
      retryBtn.textContent = 'Choose Another File';
      retryBtn.addEventListener('click', () => {
        this.close();
        this.onPickAnotherFile();
      });
      footer.appendChild(retryBtn);
    }
  }

  calculateDraftSummary() {
    const sections = this.draftPaper?.sections || [];
    let totalQuestions = 0;
    let calculatedTotal = 0;

    sections.forEach(s => {
      const count = (s.questions || []).length;
      const per = Number(s.marksPerQuestion) || 0;
      totalQuestions += count;
      calculatedTotal += count * per;
    });

    const configured = Number(this.draftPaper?.totalMarks) || 0;
    return {
      sectionCount: sections.length,
      totalQuestions,
      calculatedTotal,
      configured,
      difference: calculatedTotal - configured,
      isMatch: calculatedTotal === configured
    };
  }

  getGlobalQuestionNumber(secIdx, qIdx) {
    let num = 0;
    const sections = this.draftPaper?.sections || [];
    for (let i = 0; i < secIdx; i++) {
      num += (sections[i]?.questions?.length || 0);
    }
    return num + qIdx + 1;
  }

  renderReviewModal() {
    const { body, footer } = this.createShell('Review & Align Imported Question Paper', true);
    this.reviewBodyEl = body;
    this.reviewFooterEl = footer;

    this.renderReviewBody();

    const leftInfo = document.createElement('div');
    leftInfo.style.marginRight = 'auto';
    leftInfo.style.fontSize = '12px';
    leftInfo.style.color = 'var(--color-text-muted)';
    leftInfo.textContent = `Source: ${this.fileName} — Existing editor paper will not change until you apply.`;

    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'btn btn-secondary';
    cancelBtn.textContent = 'Cancel';
    cancelBtn.addEventListener('click', () => this.handleCancel());

    const applyBtn = document.createElement('button');
    applyBtn.type = 'button';
    applyBtn.id = 'btn-apply-imported-paper';
    applyBtn.className = 'btn btn-primary';
    applyBtn.textContent = '✓ Apply to Editor';
    applyBtn.addEventListener('click', () => this.handleApply());

    footer.appendChild(leftInfo);
    footer.appendChild(cancelBtn);
    footer.appendChild(applyBtn);
  }

  renderReviewBody() {
    if (!this.reviewBodyEl || !this.draftPaper) return;
    const body = this.reviewBodyEl;
    const paper = this.draftPaper;
    const sections = paper.sections || [];
    if (this.activeSectionIdx >= sections.length) {
      this.activeSectionIdx = Math.max(0, sections.length - 1);
    }
    const summary = this.calculateDraftSummary();
    const activeSec = sections[this.activeSectionIdx] || null;

    const warningsHtml = this.warnings.length > 0
      ? `
        <div class="review-warnings-box">
          <div class="review-warnings-title">ℹ️ Alignment Notes (${this.warnings.length})</div>
          <ul class="review-warnings-list">
            ${this.warnings.map(w => `<li>${escapeHtml(w)}</li>`).join('')}
          </ul>
        </div>
      `
      : '';

    const sectionTabsHtml = sections.map((sec, idx) => {
      const isActive = idx === this.activeSectionIdx;
      const count = (sec.questions || []).length;
      return `
        <button type="button" class="section-tab-item review-sec-tab ${isActive ? 'active' : ''}" data-sec-idx="${idx}">
          <span>Section ${escapeHtml(sec.label || idx + 1)}</span>
          <span class="section-tab-badge">${count} q · ${sec.marksPerQuestion || 1}m</span>
        </button>
      `;
    }).join('');

    let activeSectionHtml = '';
    if (activeSec) {
      const qList = activeSec.questions || [];
      const questionsHtml = qList.length === 0
        ? `<div class="empty-state" style="padding: 20px;">No questions in Section ${escapeHtml(activeSec.label)}. Click "+ Add Question" or remove this section.</div>`
        : qList.map((q, qIdx) => this.renderReviewQuestionCard(q, this.activeSectionIdx, qIdx)).join('');

      activeSectionHtml = `
        <div class="section-meta-strip review-section-meta">
          <div class="form-group">
            <label class="form-label">Section Label</label>
            <input type="text" id="review-sec-label" class="form-control form-control-sm" value="${escapeHtml(activeSec.label || '')}" />
          </div>
          <div class="form-group">
            <label class="form-label">Marks / Qstn</label>
            <input type="number" id="review-sec-marks" class="form-control form-control-sm" min="1" max="50" value="${activeSec.marksPerQuestion ?? 1}" />
          </div>
          <div class="form-group field-instruction">
            <label class="form-label">Section Instruction</label>
            <input type="text" id="review-sec-instruction" class="form-control form-control-sm" value="${escapeHtml(activeSec.instruction || '')}" placeholder="Section instruction..." />
          </div>
          <div>
            <button type="button" id="btn-review-remove-section" class="btn btn-danger btn-sm" ${sections.length <= 1 ? 'disabled title="At least one section is required"' : ''}>
              🗑️ Remove Section
            </button>
          </div>
        </div>

        <div class="review-questions-list">
          ${questionsHtml}
        </div>

        <div style="display: flex; justify-content: flex-end; margin-top: 8px;">
          <button type="button" id="btn-review-add-question" class="btn btn-secondary btn-sm">➕ Add Question to Section ${escapeHtml(activeSec.label)}</button>
        </div>
      `;
    }

    body.innerHTML = `
      ${warningsHtml}

      <div class="paper-summary-bar" style="flex-wrap: wrap; gap: 8px;">
        <div>
          <span>Sections: <strong>${summary.sectionCount}</strong></span>
          <span style="margin: 0 6px; color: var(--color-border-medium);">|</span>
          <span>Questions: <strong>${summary.totalQuestions}</strong></span>
          <span style="margin: 0 6px; color: var(--color-border-medium);">|</span>
          <span>Calculated Marks: <strong id="review-calc-marks">${summary.calculatedTotal}</strong> / <strong id="review-cfg-marks">${summary.configured}</strong></span>
        </div>
        <div id="review-marks-badge-wrap">
          ${
            summary.isMatch
              ? `<span class="marks-stat-badge marks-match">✓ Total marks match (${summary.calculatedTotal})</span>`
              : `<span class="marks-stat-badge marks-mismatch">⚠ Difference: ${summary.difference > 0 ? '+' : ''}${summary.difference} marks</span>`
          }
        </div>
      </div>

      <!-- Examination Details -->
      <div class="sub-box">
        <div class="sub-box-title">
          <span>Examination Details</span>
          <button type="button" id="btn-toggle-raw-text" class="btn btn-secondary btn-sm" style="font-size: 11px;">
            ${this.showRawText ? 'Hide Raw Extracted Text' : 'View Raw Extracted Text'}
          </button>
        </div>

        ${this.showRawText ? `<textarea class="form-control" rows="6" readonly style="font-family: var(--font-family-mono); font-size: 11px; background: #fff;">${escapeHtml(this.rawText)}</textarea>` : ''}

        <div class="paper-details-grid">
          <div class="form-group field-full">
            <label class="form-label form-label-required">School / Institution Name</label>
            <input type="text" id="review-school" class="form-control form-control-sm" value="${escapeHtml(paper.school || '')}" />
          </div>
          <div class="form-group field-full">
            <label class="form-label form-label-required">Examination Title</label>
            <input type="text" id="review-exam" class="form-control form-control-sm" value="${escapeHtml(paper.exam || '')}" />
          </div>
          <div class="form-group">
            <label class="form-label form-label-required">Class</label>
            <input type="text" id="review-class" class="form-control form-control-sm" value="${escapeHtml(paper.class || '')}" />
          </div>
          <div class="form-group">
            <label class="form-label form-label-required">Subject</label>
            <input type="text" id="review-subject" class="form-control form-control-sm" value="${escapeHtml(paper.subject || '')}" />
          </div>
          <div class="form-group">
            <label class="form-label">Duration</label>
            <input type="text" id="review-time" class="form-control form-control-sm" value="${escapeHtml(paper.time || '')}" />
          </div>
          <div class="form-group">
            <label class="form-label form-label-required">Total Marks</label>
            <div style="display: flex; gap: 6px;">
              <input type="number" id="review-total-marks" class="form-control form-control-sm" min="1" max="500" value="${paper.totalMarks ?? summary.calculatedTotal}" />
              <button type="button" id="btn-sync-total-marks" class="btn btn-secondary btn-sm" title="Set Total Marks to sum of sections">Sync</button>
            </div>
          </div>
        </div>
      </div>

      <!-- Sections & Questions -->
      <div class="sub-box">
        <div class="sub-box-title">
          <span>Sections &amp; Extracted Questions</span>
          <button type="button" id="btn-review-add-section" class="btn btn-secondary btn-sm">➕ Add Section</button>
        </div>

        <div class="sections-nav" style="margin-bottom: 4px;">
          ${sectionTabsHtml}
        </div>

        ${activeSectionHtml}
      </div>
    `;

    this.bindReviewEvents();
  }

  renderReviewQuestionCard(q, secIdx, qIdx) {
    const globalNo = this.getGlobalQuestionNumber(secIdx, qIdx);
    const type = q.type || 'short';

    let fieldsHtml = '';
    if (type === 'mcq') {
      const opts = q.options || ['', '', '', ''];
      fieldsHtml = `
        <div class="form-group">
          <label class="form-label">Question Text</label>
          <textarea class="form-control form-control-sm rq-text" data-qidx="${qIdx}" rows="2">${escapeHtml(q.text || '')}</textarea>
        </div>
        <div class="options-grid-inputs">
          ${[0, 1, 2, 3].map(i => `
            <div class="option-input-item">
              <span class="option-prefix">${'ABCD'[i]})</span>
              <input type="text" class="form-control form-control-sm rq-opt" data-qidx="${qIdx}" data-oidx="${i}" value="${escapeHtml(opts[i] || '')}" placeholder="Option ${'ABCD'[i]}" />
            </div>
          `).join('')}
        </div>
      `;
    } else if (type === 'assertion_reason') {
      fieldsHtml = `
        <div class="form-group">
          <label class="form-label">Assertion (A)</label>
          <textarea class="form-control form-control-sm rq-assertion" data-qidx="${qIdx}" rows="2">${escapeHtml(q.assertion || '')}</textarea>
        </div>
        <div class="form-group">
          <label class="form-label">Reason (R)</label>
          <textarea class="form-control form-control-sm rq-reason" data-qidx="${qIdx}" rows="2">${escapeHtml(q.reason || '')}</textarea>
        </div>
      `;
    } else if (type === 'passage') {
      const subs = q.subQuestions || [];
      fieldsHtml = `
        <div class="form-group">
          <label class="form-label">Passage Text</label>
          <textarea class="form-control form-control-sm rq-passage" data-qidx="${qIdx}" rows="3">${escapeHtml(q.passage || '')}</textarea>
        </div>
        <div class="review-sublist">
          ${subs.map((sq, sIdx) => `
            <div class="dynamic-row">
              <span class="dynamic-row-num">${sIdx + 1}.</span>
              <input type="text" class="form-control form-control-sm rq-sub-text" data-qidx="${qIdx}" data-sidx="${sIdx}" value="${escapeHtml(sq.text || '')}" />
              <input type="number" class="form-control form-control-sm rq-sub-marks" data-qidx="${qIdx}" data-sidx="${sIdx}" value="${sq.marks ?? 1}" min="1" max="20" style="width: 64px;" title="Sub-question marks" />
            </div>
          `).join('')}
        </div>
      `;
    } else if (type === 'match') {
      const colA = q.columnA || [];
      const colB = q.columnB || [];
      const rowCount = Math.max(colA.length, colB.length, 2);
      fieldsHtml = `
        <div class="form-group">
          <label class="form-label">Instruction</label>
          <input type="text" class="form-control form-control-sm rq-text" data-qidx="${qIdx}" value="${escapeHtml(q.text || 'Match the following')}" />
        </div>
        <div class="match-columns-grid">
          <div style="display:flex; flex-direction:column; gap:4px;">
            <span class="form-label">Column A</span>
            ${Array.from({ length: rowCount }, (_, i) => `
              <input type="text" class="form-control form-control-sm rq-cola" data-qidx="${qIdx}" data-ridx="${i}" value="${escapeHtml(colA[i] || '')}" placeholder="A${i + 1}" />
            `).join('')}
          </div>
          <div style="display:flex; flex-direction:column; gap:4px;">
            <span class="form-label">Column B</span>
            ${Array.from({ length: rowCount }, (_, i) => `
              <input type="text" class="form-control form-control-sm rq-colb" data-qidx="${qIdx}" data-ridx="${i}" value="${escapeHtml(colB[i] || '')}" placeholder="B${i + 1}" />
            `).join('')}
          </div>
        </div>
      `;
    } else if (type === 'sequence') {
      const items = q.items || ['', '', '', ''];
      fieldsHtml = `
        <div class="form-group">
          <label class="form-label">Question Prompt</label>
          <input type="text" class="form-control form-control-sm rq-text" data-qidx="${qIdx}" value="${escapeHtml(q.text || '')}" />
        </div>
        <div class="options-grid-inputs">
          ${items.map((it, i) => `
            <div class="option-input-item">
              <span class="option-prefix">(${['i', 'ii', 'iii', 'iv', 'v', 'vi'][i] || i + 1})</span>
              <input type="text" class="form-control form-control-sm rq-seq-item" data-qidx="${qIdx}" data-iidx="${i}" value="${escapeHtml(it || '')}" />
            </div>
          `).join('')}
        </div>
      `;
    } else if (type === 'map') {
      const places = q.places || [''];
      fieldsHtml = `
        <div class="form-group">
          <label class="form-label">Map Question Text</label>
          <input type="text" class="form-control form-control-sm rq-text" data-qidx="${qIdx}" value="${escapeHtml(q.text || '')}" />
        </div>
        <div class="form-group">
          <label class="form-label">Places (comma-separated)</label>
          <input type="text" class="form-control form-control-sm rq-places" data-qidx="${qIdx}" value="${escapeHtml(places.join(', '))}" />
        </div>
      `;
    } else {
      // short / long
      const subs = q.subQuestions || [];
      fieldsHtml = `
        <div class="form-group">
          <label class="form-label">Question Text</label>
          <textarea class="form-control form-control-sm rq-text" data-qidx="${qIdx}" rows="${type === 'long' ? 3 : 2}">${escapeHtml(q.text || '')}</textarea>
        </div>
        ${subs.length > 0 ? `
          <div class="review-sublist">
            ${subs.map((sq, sIdx) => `
              <div class="dynamic-row">
                <span class="dynamic-row-num">(${String.fromCharCode(97 + sIdx)})</span>
                <input type="text" class="form-control form-control-sm rq-sub-text" data-qidx="${qIdx}" data-sidx="${sIdx}" value="${escapeHtml(sq.text || '')}" />
                <input type="number" class="form-control form-control-sm rq-sub-marks" data-qidx="${qIdx}" data-sidx="${sIdx}" value="${sq.marks ?? ''}" min="1" max="50" placeholder="Marks" style="width: 64px;" />
              </div>
            `).join('')}
          </div>
        ` : ''}
      `;
    }

    return `
      <div class="review-question-card" data-qidx="${qIdx}">
        <div class="question-card-top">
          <div class="question-header-info">
            <span class="question-number-badge">#${globalNo}</span>
            <select class="form-control form-control-sm rq-type-select" data-qidx="${qIdx}" style="width: auto;">
              <option value="mcq" ${type === 'mcq' ? 'selected' : ''}>MCQ</option>
              <option value="short" ${type === 'short' ? 'selected' : ''}>Short Answer</option>
              <option value="long" ${type === 'long' ? 'selected' : ''}>Long Answer</option>
              <option value="assertion_reason" ${type === 'assertion_reason' ? 'selected' : ''}>Assertion–Reason</option>
              <option value="sequence" ${type === 'sequence' ? 'selected' : ''}>Sequence</option>
              <option value="match" ${type === 'match' ? 'selected' : ''}>Match Following</option>
              <option value="passage" ${type === 'passage' ? 'selected' : ''}>Passage Based</option>
              <option value="map" ${type === 'map' ? 'selected' : ''}>Map Based</option>
            </select>
          </div>
          <div class="question-actions">
            <button type="button" class="btn btn-danger btn-sm rq-delete" data-qidx="${qIdx}" title="Remove question">🗑️</button>
          </div>
        </div>
        <div class="review-question-fields">
          ${fieldsHtml}
        </div>
      </div>
    `;
  }

  refreshMarksBanner() {
    if (!this.reviewBodyEl) return;
    const summary = this.calculateDraftSummary();
    const calcEl = this.reviewBodyEl.querySelector('#review-calc-marks');
    const cfgEl = this.reviewBodyEl.querySelector('#review-cfg-marks');
    const wrapEl = this.reviewBodyEl.querySelector('#review-marks-badge-wrap');
    if (calcEl) calcEl.textContent = summary.calculatedTotal;
    if (cfgEl) cfgEl.textContent = summary.configured;
    if (wrapEl) {
      wrapEl.innerHTML = summary.isMatch
        ? `<span class="marks-stat-badge marks-match">✓ Total marks match (${summary.calculatedTotal})</span>`
        : `<span class="marks-stat-badge marks-mismatch">⚠ Difference: ${summary.difference > 0 ? '+' : ''}${summary.difference} marks</span>`;
    }
    const activeTab = this.reviewBodyEl.querySelector(`.review-sec-tab[data-sec-idx="${this.activeSectionIdx}"] .section-tab-badge`);
    const activeSec = this.draftPaper.sections[this.activeSectionIdx];
    if (activeTab && activeSec) {
      activeTab.textContent = `${activeSec.questions.length} q · ${activeSec.marksPerQuestion || 1}m`;
    }
  }

  bindReviewEvents() {
    const body = this.reviewBodyEl;
    if (!body) return;

    const bindHeaderInput = (sel, field, isNum = false) => {
      const el = body.querySelector(sel);
      if (el) {
        el.addEventListener('input', (e) => {
          this.draftPaper[field] = isNum ? (Number(e.target.value) || 0) : e.target.value;
          if (isNum) this.refreshMarksBanner();
        });
      }
    };

    bindHeaderInput('#review-school', 'school');
    bindHeaderInput('#review-exam', 'exam');
    bindHeaderInput('#review-class', 'class');
    bindHeaderInput('#review-subject', 'subject');
    bindHeaderInput('#review-time', 'time');
    bindHeaderInput('#review-total-marks', 'totalMarks', true);

    const btnSync = body.querySelector('#btn-sync-total-marks');
    if (btnSync) {
      btnSync.addEventListener('click', () => {
        const sum = this.calculateDraftSummary().calculatedTotal;
        this.draftPaper.totalMarks = sum || 1;
        const inp = body.querySelector('#review-total-marks');
        if (inp) inp.value = this.draftPaper.totalMarks;
        this.refreshMarksBanner();
      });
    }

    const btnRaw = body.querySelector('#btn-toggle-raw-text');
    if (btnRaw) {
      btnRaw.addEventListener('click', () => {
        this.showRawText = !this.showRawText;
        this.renderReviewBody();
      });
    }

    // Section switching
    body.querySelectorAll('.review-sec-tab').forEach(btn => {
      btn.addEventListener('click', () => {
        this.activeSectionIdx = Number(btn.dataset.secIdx);
        this.renderReviewBody();
      });
    });

    // Add / Remove section
    const btnAddSec = body.querySelector('#btn-review-add-section');
    if (btnAddSec) {
      btnAddSec.addEventListener('click', () => {
        const used = this.draftPaper.sections.map(s => s.label);
        const next = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('').find(l => !used.includes(l)) || `S${used.length + 1}`;
        this.draftPaper.sections.push({
          label: next,
          marksPerQuestion: 1,
          instruction: '',
          questions: []
        });
        this.activeSectionIdx = this.draftPaper.sections.length - 1;
        this.renderReviewBody();
      });
    }

    const btnRemSec = body.querySelector('#btn-review-remove-section');
    if (btnRemSec) {
      btnRemSec.addEventListener('click', () => {
        if (this.draftPaper.sections.length <= 1) return;
        this.draftPaper.sections.splice(this.activeSectionIdx, 1);
        this.activeSectionIdx = Math.max(0, this.activeSectionIdx - 1);
        this.renderReviewBody();
      });
    }

    const activeSec = this.draftPaper.sections[this.activeSectionIdx];
    if (!activeSec) return;

    const secLabelInp = body.querySelector('#review-sec-label');
    if (secLabelInp) {
      secLabelInp.addEventListener('input', (e) => {
        activeSec.label = e.target.value;
        const tabSpan = body.querySelector(`.review-sec-tab[data-sec-idx="${this.activeSectionIdx}"] span:first-child`);
        if (tabSpan) tabSpan.textContent = `Section ${activeSec.label || this.activeSectionIdx + 1}`;
      });
    }

    const secMarksInp = body.querySelector('#review-sec-marks');
    if (secMarksInp) {
      secMarksInp.addEventListener('input', (e) => {
        activeSec.marksPerQuestion = Math.max(1, Number(e.target.value) || 1);
        this.refreshMarksBanner();
      });
    }

    const secInstrInp = body.querySelector('#review-sec-instruction');
    if (secInstrInp) {
      secInstrInp.addEventListener('input', (e) => {
        activeSec.instruction = e.target.value;
      });
    }

    const btnAddQ = body.querySelector('#btn-review-add-question');
    if (btnAddQ) {
      btnAddQ.addEventListener('click', () => {
        activeSec.questions.push({ type: 'short', text: '' });
        this.renderReviewBody();
      });
    }

    // Question edits
    body.querySelectorAll('.rq-type-select').forEach(sel => {
      sel.addEventListener('change', (e) => {
        const qIdx = Number(sel.dataset.qidx);
        const oldQ = activeSec.questions[qIdx];
        const newType = e.target.value;
        activeSec.questions[qIdx] = this.convertQuestionType(oldQ, newType);
        this.renderReviewBody();
      });
    });

    body.querySelectorAll('.rq-delete').forEach(btn => {
      btn.addEventListener('click', () => {
        const qIdx = Number(btn.dataset.qidx);
        activeSec.questions.splice(qIdx, 1);
        this.renderReviewBody();
      });
    });

    body.querySelectorAll('.rq-text').forEach(el => {
      el.addEventListener('input', () => {
        activeSec.questions[Number(el.dataset.qidx)].text = el.value;
      });
    });

    body.querySelectorAll('.rq-opt').forEach(el => {
      el.addEventListener('input', () => {
        const q = activeSec.questions[Number(el.dataset.qidx)];
        if (!Array.isArray(q.options)) q.options = ['', '', '', ''];
        q.options[Number(el.dataset.oidx)] = el.value;
      });
    });

    body.querySelectorAll('.rq-assertion').forEach(el => {
      el.addEventListener('input', () => {
        activeSec.questions[Number(el.dataset.qidx)].assertion = el.value;
      });
    });

    body.querySelectorAll('.rq-reason').forEach(el => {
      el.addEventListener('input', () => {
        activeSec.questions[Number(el.dataset.qidx)].reason = el.value;
      });
    });

    body.querySelectorAll('.rq-passage').forEach(el => {
      el.addEventListener('input', () => {
        activeSec.questions[Number(el.dataset.qidx)].passage = el.value;
      });
    });

    body.querySelectorAll('.rq-sub-text').forEach(el => {
      el.addEventListener('input', () => {
        const q = activeSec.questions[Number(el.dataset.qidx)];
        q.subQuestions[Number(el.dataset.sidx)].text = el.value;
      });
    });

    body.querySelectorAll('.rq-sub-marks').forEach(el => {
      el.addEventListener('input', () => {
        const q = activeSec.questions[Number(el.dataset.qidx)];
        const val = el.value.trim();
        q.subQuestions[Number(el.dataset.sidx)].marks = val === '' ? undefined : Number(val);
      });
    });

    body.querySelectorAll('.rq-cola').forEach(el => {
      el.addEventListener('input', () => {
        const q = activeSec.questions[Number(el.dataset.qidx)];
        if (!Array.isArray(q.columnA)) q.columnA = [];
        q.columnA[Number(el.dataset.ridx)] = el.value;
      });
    });

    body.querySelectorAll('.rq-colb').forEach(el => {
      el.addEventListener('input', () => {
        const q = activeSec.questions[Number(el.dataset.qidx)];
        if (!Array.isArray(q.columnB)) q.columnB = [];
        q.columnB[Number(el.dataset.ridx)] = el.value;
      });
    });

    body.querySelectorAll('.rq-seq-item').forEach(el => {
      el.addEventListener('input', () => {
        const q = activeSec.questions[Number(el.dataset.qidx)];
        if (!Array.isArray(q.items)) q.items = ['', '', '', ''];
        q.items[Number(el.dataset.iidx)] = el.value;
      });
    });

    body.querySelectorAll('.rq-places').forEach(el => {
      el.addEventListener('input', () => {
        const q = activeSec.questions[Number(el.dataset.qidx)];
        q.places = el.value.split(',').map(s => s.trim()).filter(Boolean);
      });
    });
  }

  convertQuestionType(oldQ, newType) {
    const baseText = oldQ.text || oldQ.passage || oldQ.assertion || '';
    if (newType === 'mcq') {
      return { type: 'mcq', text: baseText, options: oldQ.options?.length ? [...oldQ.options] : ['', '', '', ''] };
    }
    if (newType === 'assertion_reason') {
      return {
        type: 'assertion_reason',
        assertion: oldQ.assertion || baseText,
        reason: oldQ.reason || '',
        options: oldQ.options?.length ? [...oldQ.options] : [
          'Both A and R are true, and R is the correct explanation of A.',
          'Both A and R are true, but R is not the correct explanation of A.',
          'A is true, but R is false.',
          'A is false, but R is true.'
        ]
      };
    }
    if (newType === 'passage') {
      return {
        type: 'passage',
        passage: oldQ.passage || baseText,
        subQuestions: oldQ.subQuestions?.length ? oldQ.subQuestions : [{ text: '', marks: 1 }]
      };
    }
    if (newType === 'match') {
      return {
        type: 'match',
        text: baseText || 'Match the following',
        columnA: oldQ.columnA?.length ? oldQ.columnA : ['', '', '', ''],
        columnB: oldQ.columnB?.length ? oldQ.columnB : ['', '', '', ''],
        options: oldQ.options || []
      };
    }
    if (newType === 'sequence') {
      return {
        type: 'sequence',
        text: baseText || 'Arrange the following in chronological order:',
        items: oldQ.items?.length ? oldQ.items : ['', '', '', ''],
        options: oldQ.options?.length ? oldQ.options : [
          '(i) → (ii) → (iii) → (iv)',
          '(ii) → (i) → (iv) → (iii)',
          '(iii) → (ii) → (i) → (iv)',
          '(iv) → (iii) → (ii) → (i)'
        ]
      };
    }
    if (newType === 'map') {
      return {
        type: 'map',
        text: baseText || 'Locate the following places on an outline map:',
        places: oldQ.places?.length ? oldQ.places : ['']
      };
    }
    return { type: newType === 'long' ? 'long' : 'short', text: baseText };
  }

  handleCancel() {
    if (this.abortController && !this.abortController.signal.aborted) {
      this.abortController.abort();
    }
    this.draftPaper = null;
    this.close();
  }

  handleApply() {
    if (!this.draftPaper) return;

    const p = this.draftPaper;
    if (!p.school?.trim() || !p.exam?.trim() || !p.class?.trim() || !p.subject?.trim()) {
      ModalService.toast('Please fill in School, Exam, Class, and Subject before applying.', 'warning');
      return;
    }

    const nonEmptySections = (p.sections || []).filter(s => (s.questions || []).length > 0);
    if (nonEmptySections.length === 0) {
      ModalService.toast('At least one section with at least one question is required.', 'warning');
      return;
    }

    // Normalize final payload for backend/frontend consistency
    const finalPaper = {
      school: p.school.trim(),
      exam: p.exam.trim(),
      class: p.class.trim(),
      subject: p.subject.trim(),
      time: (p.time || '3 hrs').trim(),
      totalMarks: Number(p.totalMarks) || this.calculateDraftSummary().calculatedTotal || 1,
      style: p.style || { fontFamily: 'Times New Roman', fontSize: 11 },
      sections: nonEmptySections.map((s, idx) => ({
        label: (s.label || String.fromCharCode(65 + idx)).trim(),
        marksPerQuestion: Math.max(1, Number(s.marksPerQuestion) || 1),
        instruction: (s.instruction || '').trim(),
        questions: s.questions.map(q => this.sanitizeQuestionForSave(q))
      }))
    };

    this.close();
    store.loadPaper(finalPaper);
    ModalService.toast('Question paper imported and aligned! Live preview updated.', 'success');
  }

  sanitizeQuestionForSave(q) {
    if (q.type === 'mcq') {
      const opts = (q.options || []).map(o => (o || '').trim()).filter(Boolean);
      if (opts.length < 2) {
        return { type: 'short', text: q.text || '' };
      }
      return { type: 'mcq', text: (q.text || '').trim(), options: opts };
    }
    if (q.type === 'passage') {
      const subs = (q.subQuestions || []).filter(sq => sq.text && sq.text.trim()).map(sq => ({
        text: sq.text.trim(),
        marks: Number(sq.marks) || 1
      }));
      return {
        type: 'passage',
        passage: (q.passage || '').trim(),
        subQuestions: subs.length > 0 ? subs : [{ text: 'Answer based on the passage.', marks: 1 }]
      };
    }
    if (q.type === 'match') {
      return {
        type: 'match',
        text: (q.text || 'Match the following').trim(),
        columnA: (q.columnA || []).filter(Boolean),
        columnB: (q.columnB || []).filter(Boolean),
        options: (q.options || []).filter(Boolean)
      };
    }
    return q;
  }

  close() {
    if (this.backdropEl) {
      this.backdropEl.classList.remove('open');
      const el = this.backdropEl;
      setTimeout(() => el.remove(), 180);
      this.backdropEl = null;
    }
  }
}
