// embeddings.js — local sentence-transformer embeddings + cosine retrieval.
//
// Runs all-MiniLM-L6-v2 (the standard sentence-transformers model) in-process
// via Hugging Face transformers.js — no API key, no Python, no vector DB.
// The model downloads once (~25MB) on first use, then works offline.
//
// Retrieval is exact brute-force cosine over the user's chunks. At this scale
// (hundreds of chunks) that's sub-millisecond, and it's the ground truth that
// ANN indexes approximate. Everything vector-related lives behind this module,
// so swapping in Qdrant later touches nothing else.

const MODEL_NAME = 'Xenova/all-MiniLM-L6-v2';

let extractorPromise = null;

// Lazily loaded so server startup isn't blocked by the model download
async function getExtractor() {
  if (!extractorPromise) {
    extractorPromise = (async () => {
      const { pipeline } = await import('@huggingface/transformers');
      console.log('⏳  Loading embedding model (first run downloads ~25MB)…');
      const extractor = await pipeline('feature-extraction', MODEL_NAME);
      console.log('✅  Embedding model ready');
      return extractor;
    })();
  }
  return extractorPromise;
}

// Returns a 384-dim unit vector for a single piece of text
async function embed(text) {
  const extractor = await getExtractor();
  // mean pooling + L2 normalize is what sentence-transformers does for this model
  const output = await extractor(text, { pooling: 'mean', normalize: true });
  return Array.from(output.data);
}

async function embedMany(texts) {
  const vectors = [];
  for (const text of texts) {
    vectors.push(await embed(text));
  }
  return vectors;
}

// Both vectors are already normalized, so this is just the dot product
function cosineSimilarity(a, b) {
  if (!a || !b || a.length !== b.length) return 0;
  let dot = 0;
  for (let i = 0; i < a.length; i++) dot += a[i] * b[i];
  return dot;
}

// Splits text into overlapping chunks on paragraph/sentence boundaries where
// possible, so a topic isn't cut in half between two chunks.
function chunkText(text, { chunkSize = 600, overlap = 100 } = {}) {
  const clean = (text || '').trim();
  if (!clean) return [];
  if (clean.length <= chunkSize) return [clean];

  const chunks = [];
  let start = 0;

  while (start < clean.length) {
    let end = Math.min(start + chunkSize, clean.length);

    // Prefer to break at a paragraph, then a sentence, then a space
    if (end < clean.length) {
      const window = clean.slice(start, end);
      const breakPoint =
        window.lastIndexOf('\n\n') > chunkSize * 0.5 ? window.lastIndexOf('\n\n') :
        window.lastIndexOf('. ')   > chunkSize * 0.5 ? window.lastIndexOf('. ') + 1 :
        window.lastIndexOf('\n')   > chunkSize * 0.5 ? window.lastIndexOf('\n') :
        window.lastIndexOf(' ')    > chunkSize * 0.5 ? window.lastIndexOf(' ') : -1;
      if (breakPoint > 0) end = start + breakPoint;
    }

    const chunk = clean.slice(start, end).trim();
    if (chunk) chunks.push(chunk);

    if (end >= clean.length) break;
    start = Math.max(end - overlap, start + 1);
  }

  return chunks;
}

// rows: [{ id, chunk_text, embedding, ... }] — embedding may be a JSON string
// Returns the top N rows by cosine similarity, each with a `similarity` score.
function rankBySimilarity(queryVector, rows, topN = 5) {
  return rows
    .map(row => {
      const vector = typeof row.embedding === 'string' ? JSON.parse(row.embedding) : row.embedding;
      return { ...row, similarity: cosineSimilarity(queryVector, vector) };
    })
    .sort((a, b) => b.similarity - a.similarity)
    .slice(0, topN);
}

module.exports = { embed, embedMany, cosineSimilarity, chunkText, rankBySimilarity, MODEL_NAME };
