// documentExtractor.js — pulls plain text out of an uploaded document.
//
// Text-based formats only: computer vision / OCR is deliberately out of scope
// for now, so images and scanned (image-only) PDFs are rejected rather than
// silently indexed as empty.

const path     = require('path');
const mammoth  = require('mammoth');
const XLSX     = require('xlsx');
const { PDFParse } = require('pdf-parse');

// extension -> the MIME types we'll accept for it
const ALLOWED = {
  '.pdf':  ['application/pdf'],
  '.docx': ['application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
  '.txt':  ['text/plain'],
  '.md':   ['text/plain', 'text/markdown', 'application/octet-stream'],
  '.csv':  ['text/csv', 'application/vnd.ms-excel', 'text/plain'],
  '.xlsx': ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
};

const ALLOWED_EXTENSIONS = Object.keys(ALLOWED);

// A PDF with a text layer yields plenty of characters; a scan yields almost none.
const MIN_TEXT_LENGTH = 20;

class UnsupportedFileError extends Error {
  constructor(message) {
    super(message);
    this.code = 'UNSUPPORTED_FILE';
  }
}

// Checked before any parsing happens, so a bad file never reaches the parsers
function assertAllowed(originalName, mimeType) {
  const ext = path.extname(originalName || '').toLowerCase();

  if (!ALLOWED_EXTENSIONS.includes(ext)) {
    throw new UnsupportedFileError(
      `"${ext || 'this file type'}" isn't supported. Upload a PDF, Word (.docx), text (.txt/.md), CSV or Excel (.xlsx) file. ` +
      `Images and handwritten notes aren't supported yet.`
    );
  }

  // Browsers are inconsistent about MIME types, so this is a sanity check rather
  // than the primary gate — an obviously wrong type (e.g. image/png) still fails.
  if (mimeType && mimeType.startsWith('image/')) {
    throw new UnsupportedFileError(
      'Images and scanned notes are not supported yet — please upload a text-based document.'
    );
  }

  return ext;
}

async function extractPdf(buffer) {
  const parser = new PDFParse({ data: buffer });
  try {
    const result = await parser.getText();
    // pdf-parse injects "-- 3 of 12 --" page separators; strip them so they
    // don't end up in the embeddings or confuse the interpreter.
    return (result.text || '').replace(/^\s*--\s*\d+\s+of\s+\d+\s*--\s*$/gm, '');
  } finally {
    await parser.destroy();
  }
}

async function extractDocx(buffer) {
  const result = await mammoth.extractRawText({ buffer });
  return result.value || '';
}

function extractSpreadsheet(buffer) {
  const workbook = XLSX.read(buffer, { type: 'buffer' });
  return workbook.SheetNames
    .map(name => `## ${name}\n${XLSX.utils.sheet_to_csv(workbook.Sheets[name])}`)
    .join('\n\n');
}

// Returns the document's plain text, or throws UnsupportedFileError
async function extractText(buffer, originalName, mimeType) {
  const ext = assertAllowed(originalName, mimeType);

  let text;
  switch (ext) {
    case '.pdf':           text = await extractPdf(buffer); break;
    case '.docx':          text = await extractDocx(buffer); break;
    case '.xlsx':
    case '.csv':           text = extractSpreadsheet(buffer); break;
    case '.txt':
    case '.md':            text = buffer.toString('utf8'); break;
    default:               throw new UnsupportedFileError('Unsupported file type.');
  }

  text = (text || '').replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();

  if (text.length < MIN_TEXT_LENGTH) {
    throw new UnsupportedFileError(
      ext === '.pdf'
        ? 'No readable text found — this looks like a scanned or image-only PDF, which is not supported yet.'
        : 'No readable text found in this file.'
    );
  }

  return text;
}

module.exports = { extractText, assertAllowed, UnsupportedFileError, ALLOWED_EXTENSIONS };
