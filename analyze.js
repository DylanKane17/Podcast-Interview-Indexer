const axios = require("axios");

const CHUNK_MAX_CHARS = 4500;
const MAX_CHUNKS = 20;
const HANDSHAKE_RETRY_DELAY_MS = 300;

class InputError extends Error {
  constructor(message) {
    super(message);
    this.code = "BAD_INPUT";
  }
}

// Call one Azure AI Language feature. `kind` picks the feature.
async function callLanguage(kind, text, language) {
  const base = process.env.AZURE_LANGUAGE_ENDPOINT.replace(/\/+$/, "");
  const url = `${base}/language/:analyze-text`;
  const body = {
    kind,
    parameters: { modelVersion: "latest" },
    analysisInput: { documents: [{ id: "1", language, text }] },
  };
  const options = {
    params: { "api-version": "2023-04-01" },
    headers: {
      "Ocp-Apim-Subscription-Key": process.env.AZURE_LANGUAGE_KEY,
      "Content-Type": "application/json",
    },
    timeout: 30000,
  };

  let response;
  try {
    response = await axios.post(url, body, options);
  } catch (err) {
    const code = err.code || err.cause?.code;
    const message = err.message || err.cause?.message || "";
    const resetDuringHandshake =
      code === "ECONNRESET" &&
      message.includes("before secure TLS connection was established");
    if (!resetDuringHandshake) throw err;

    // The request has not reached Azure yet, so one retry cannot duplicate analysis work.
    await new Promise((resolve) => setTimeout(resolve, HANDSHAKE_RETRY_DELAY_MS));
    response = await axios.post(url, body, options);
  }

  const results = response.data.results;
  const doc = results.documents[0];
  if (!doc) {
    const docError = results.errors?.[0]?.error;
    throw new Error(
      docError
        ? `${docError.code}: ${docError.message}`
        : "No result returned.",
    );
  }
  return doc;
}

function errorReason(err) {
  return err.response?.data?.error?.message || err.message;
}

async function analyzeChunk(text, language) {
  // The three required features run in parallel. Linked entities is optional,
  // so its failure is caught separately and does not fail the whole request.
  const [keyPhrases, entities, sentiment, linked] = await Promise.all([
    callLanguage("KeyPhraseExtraction", text, language),
    callLanguage("EntityRecognition", text, language),
    callLanguage("SentimentAnalysis", text, language),
    callLanguage("EntityLinking", text, language).then(
      (doc) => ({
        available: true,
        items: doc.entities.map((e) => ({
          name: e.name,
          url: e.url,
          data_source: e.dataSource,
          matches: e.matches.map((m) => ({
            text: m.text,
            confidence: m.confidenceScore,
          })),
        })),
      }),
      (err) => ({ available: false, reason: errorReason(err) }),
    ),
  ]);

  return {
    keyPhrases: keyPhrases.keyPhrases,
    entities: entities.entities.map((e) => ({
      text: e.text,
      category: e.category,
      subcategory: e.subcategory || null,
      confidence: e.confidenceScore,
    })),
    sentiment: sentiment.confidenceScores,
    linked,
  };
}

function splitIntoChunks(text) {
  const chunks = [];
  let start = 0;

  // Azure has a per-document character limit, so longer transcripts need smaller requests.
  while (start < text.length) {
    const limit = Math.min(start + CHUNK_MAX_CHARS, text.length);
    if (limit === text.length) {
      chunks.push(text.slice(start));
      break;
    }

    let end = limit;
    let foundSentenceBoundary = false;
    for (let index = limit - 1; index >= start; index -= 1) {
      if (/[.!?]/.test(text[index]) && /\s/.test(text[index + 1] || "")) {
        end = index + 1;
        foundSentenceBoundary = true;
        break;
      }
    }

    if (!foundSentenceBoundary) {
      for (let index = limit - 1; index > start; index -= 1) {
        if (/\s/.test(text[index])) {
          end = index + 1;
          break;
        }
      }
    }

    chunks.push(text.slice(start, end));
    start = end;
  }

  return chunks;
}

function mergeKeyPhrases(chunkResults) {
  const seen = new Set();

  return chunkResults.flatMap((result) => result.keyPhrases).filter((phrase) => {
    const key = phrase.toLocaleLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function mergeEntities(chunkResults) {
  const seen = new Set();

  return chunkResults.flatMap((result) => result.entities).filter((entity) => {
    const key = `${entity.text}\u0000${entity.category}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function mergeSentiment(chunkResults, chunks) {
  const labels = ["positive", "neutral", "negative"];
  const totalLength = chunks.reduce((total, chunk) => total + chunk.length, 0);
  const scores = Object.fromEntries(labels.map((label) => [label, 0]));

  chunkResults.forEach((result, index) => {
    labels.forEach((label) => {
      scores[label] += (result.sentiment[label] ?? 0) * chunks[index].length;
    });
  });
  labels.forEach((label) => {
    scores[label] /= totalLength;
  });

  const label = labels.reduce((highest, candidate) =>
    scores[candidate] > scores[highest] ? candidate : highest,
  );
  return { label, confidence: scores[label], scores };
}

function mergeLinkedEntities(chunkResults) {
  const unavailable = chunkResults.find((result) => !result.linked.available);
  if (unavailable) return unavailable.linked;

  return {
    available: true,
    items: chunkResults.flatMap((result) => result.linked.items),
  };
}

async function analyzeText(text, language = "en") {
  if (typeof text !== "string" || !text.trim()) {
    throw new InputError("Body must be JSON with a non-empty 'text' string.");
  }

  const chunks = splitIntoChunks(text);
  if (chunks.length > MAX_CHUNKS) {
    throw new InputError(
      `Text requires ${chunks.length} chunks; the limit is ${MAX_CHUNKS}.`,
    );
  }

  const chunkResults = [];
  for (const chunk of chunks) {
    // Process chunks serially to avoid exhausting the free-tier request rate.
    chunkResults.push(await analyzeChunk(chunk, language));
  }

  return {
    language,
    key_phrases: mergeKeyPhrases(chunkResults),
    entities: mergeEntities(chunkResults),
    sentiment: mergeSentiment(chunkResults, chunks),
    linked_entities: mergeLinkedEntities(chunkResults),
    chunk_count: chunks.length,
  };
}

module.exports = { analyzeText, InputError, errorReason };
