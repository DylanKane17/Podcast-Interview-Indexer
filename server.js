const { initTelemetry } = require("./telemetry");
initTelemetry(); // must run before express and the Azure SDKs

const crypto = require("crypto");
const express = require("express");
const multer = require("multer");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { trace, metrics } = require("@opentelemetry/api");
const { convertToWav, transcribeWav } = require("./transcribe");
const { analyzeText, errorReason } = require("./analyze");
const { buildSummary, synthesize } = require("./tts");
const { getUser } = require("./auth");
const {
  addEpisode,
  listEpisodes,
  getEpisode,
  searchEpisodes,
} = require("./store");

const tracer = trace.getTracer("memo-analyzer");
const meter = metrics.getMeter("memo-analyzer");

// Custom metrics (G3)
const sttConfidenceGauge = meter.createGauge("stt_confidence");
const sttDurationGauge = meter.createGauge("stt_duration_seconds");
const sttWordCountGauge = meter.createGauge("stt_word_count");
const entityCountGauge = meter.createGauge("language_entity_count");
const keyphraseCountGauge = meter.createGauge("language_keyphrase_count");
const sentimentGauge = meter.createGauge("language_sentiment");
const ttsCharCountGauge = meter.createGauge("tts_char_count");
const stageSttHist = meter.createHistogram("stage_stt_ms");
const stageLanguageHist = meter.createHistogram("stage_language_ms");
const stageTtsHist = meter.createHistogram("stage_tts_ms");
const searchLatencyHist = meter.createHistogram("search_latency_ms"); // domain metric

const sessionLog = []; // in-memory log for /telemetry-summary (G8)

// Runs fn inside a named child span and returns [result, elapsedMs].
async function inStage(name, fn) {
  return tracer.startActiveSpan(name, async (span) => {
    const t0 = performance.now();
    try {
      const result = await fn(span);
      return [result, performance.now() - t0];
    } catch (err) {
      span.recordException(err);
      span.setStatus({ code: 2, message: err.message });
      throw err;
    } finally {
      span.setAttribute("duration_ms", performance.now() - t0);
      span.end();
    }
  });
}

function setUserSpanAttributes(span, user) {
  span?.setAttribute("user.authenticated", Boolean(user));
  if (user) {
    // The stable hash supports correlation without exporting an identity to telemetry.
    const idHash = crypto.createHash("sha256").update(user.id).digest("hex").slice(0, 12);
    span?.setAttribute("user.id_hash", idHash);
  }
}

function episodeSummary(episode) {
  return {
    id: episode.id,
    title: episode.title,
    created_at: episode.created_at,
    key_phrases: episode.key_phrases.slice(0, 5),
    entity_count: episode.entities.length,
  };
}

const app = express();
app.use(express.json());
app.use((req, res, next) => {
  req.user = getUser(req);
  next();
});
app.use(express.static(path.join(__dirname, "client", "dist")));

const upload = multer({
  dest: path.join(os.tmpdir(), "uploads"),
  limits: { fileSize: 25 * 1024 * 1024 },
});

app.get("/health", (req, res) => res.json({ status: "ok" }));

app.get("/me", (req, res) => {
  res.json({
    authenticated: Boolean(req.user),
    name: req.user ? req.user.name : null,
  });
});

app.get("/episodes", (req, res) => {
  if (!req.user) return res.status(401).json({ error: "Sign in to view your memos." });
  res.json({ episodes: listEpisodes(req.user.id).map(episodeSummary) });
});

app.get("/episodes/:id", (req, res) => {
  if (!req.user) return res.status(404).json({ error: "Episode not found." });
  // Looking up within the current user's collection prevents leaking another user's episode.
  const episode = getEpisode(req.user.id, req.params.id);
  if (!episode) return res.status(404).json({ error: "Episode not found." });
  res.json({ episode });
});

app.post("/transcribe", upload.single("audio"), async (req, res) => {
  if (!req.file) {
    return res.status(400).json({
      error: "No file uploaded. Send a multipart field named 'audio'.",
    });
  }
  const inputPath = req.file.path;
  const wavPath = inputPath + ".wav";
  try {
    await convertToWav(inputPath, wavPath);
    res.json(await transcribeWav(wavPath));
  } catch (err) {
    if (err.code === "BAD_AUDIO")
      return res.status(415).json({ error: err.message });
    console.error(err);
    res
      .status(500)
      .json({ error: "Transcription failed.", detail: err.message });
  } finally {
    await fs.promises.rm(inputPath, { force: true });
    await fs.promises.rm(wavPath, { force: true });
  }
});

app.post("/analyze", async (req, res) => {
  try {
    res.json(await analyzeText(req.body?.text));
  } catch (err) {
    if (err.code === "BAD_INPUT")
      return res.status(400).json({ error: err.message });
    console.error(err);
    res
      .status(502)
      .json({ error: "Language analysis failed.", detail: errorReason(err) });
  }
});

app.post("/process", upload.single("audio"), async (req, res) => {
  const rootSpan = trace.getActiveSpan();
  setUserSpanAttributes(rootSpan, req.user);
  if (!req.file) {
    return res.status(400).json({
      error: "No file uploaded. Send a multipart field named 'audio'.",
    });
  }
  const inputPath = req.file.path;
  const wavPath = inputPath + ".wav";
  const audioFormat = (
    req.file.originalname.split(".").pop() || "unknown"
  ).toLowerCase();
  let stage = "upload";
  rootSpan?.setAttribute("audio.format", audioFormat);

  try {
    stage = "speech_to_text";
    const [transcription, sttMs] = await inStage(
      "stage.speech_to_text",
      async (span) => {
        await convertToWav(inputPath, wavPath);
        const t = await transcribeWav(wavPath);
        span.setAttribute("stt.confidence", t.confidence);
        span.setAttribute(
          "stt.word_count",
          t.transcript.split(/\s+/).filter(Boolean).length,
        );
        return t;
      },
    );
    if (!transcription.transcript.trim()) {
      return res
        .status(422)
        .json({ error: "No speech was recognized in the audio.", stage });
    }

    stage = "language_analysis";
    const [analysis, langMs] = await inStage(
      "stage.language_analysis",
      async (span) => {
        const a = await analyzeText(transcription.transcript);
        span.setAttribute("entity_count", a.entities.length);
        span.setAttribute("sentiment", a.sentiment.label);
        return a;
      },
    );

    stage = "text_to_speech";
    const summaryText = buildSummary(analysis);
    const [tts, ttsMs] = await inStage("stage.text_to_speech", async (span) => {
      span.setAttribute("char_count", summaryText.length);
      return synthesize(summaryText);
    });

    // G3: custom metrics
    const attrs = {
      audio_format: audioFormat,
      language: transcription.language,
    };
    const sentimentMap = { positive: 1, neutral: 0, negative: -1 };
    sttConfidenceGauge.record(transcription.confidence, attrs);
    sttDurationGauge.record(transcription.duration_seconds, attrs);
    sttWordCountGauge.record(
      transcription.transcript.split(/\s+/).filter(Boolean).length,
      attrs,
    );
    entityCountGauge.record(analysis.entities.length, attrs);
    keyphraseCountGauge.record(analysis.key_phrases.length, attrs);
    sentimentGauge.record(sentimentMap[analysis.sentiment.label] ?? 0, attrs);
    ttsCharCountGauge.record(tts.char_count, attrs);
    stageSttHist.record(sttMs, attrs);
    stageLanguageHist.record(langMs, attrs);
    stageTtsHist.record(ttsMs, attrs);

    // G4: pipeline_completed event, recorded as attributes on the request span
    rootSpan?.setAttribute("event.name", "pipeline_completed");
    rootSpan?.setAttribute("stt.confidence", transcription.confidence);
    rootSpan?.setAttribute("stt.language", transcription.language);
    rootSpan?.setAttribute("entities.count", analysis.entities.length);
    rootSpan?.setAttribute("sentiment", analysis.sentiment.label);

    // G8: in-memory log
    sessionLog.push({
      confidence: transcription.confidence,
      language: transcription.language,
      entity_count: analysis.entities.length,
      sentiment: analysis.sentiment.label,
      stt_ms: sttMs,
      language_ms: langMs,
      tts_ms: ttsMs,
    });

    // Anonymous processing remains supported; only signed-in users receive saved memos.
    if (req.user) {
      addEpisode(req.user.id, {
        title: req.file.originalname,
        transcript: transcription.transcript,
        key_phrases: analysis.key_phrases,
        entities: analysis.entities,
      });
    }

    res.json({
      transcription,
      analysis,
      summary: { text: summaryText, ...tts },
    });
  } catch (err) {
    rootSpan?.setAttribute("event.name", "pipeline_error");
    rootSpan?.setAttribute("error.stage", stage);
    rootSpan?.setAttribute("error.message", err.message);
    if (err.code === "BAD_AUDIO")
      return res.status(415).json({ error: err.message, stage });
    if (err.code === "BAD_INPUT")
      return res.status(422).json({ error: err.message, stage });
    console.error(`/process failed at ${stage}:`, err);
    res.status(stage === "language_analysis" ? 502 : 500).json({
      error: `Pipeline failed at stage: ${stage}.`,
      stage,
      detail: errorReason(err),
    });
  } finally {
    await fs.promises.rm(inputPath, { force: true });
    await fs.promises.rm(wavPath, { force: true });
  }
});

// Minimal search so the domain metric (search latency) has something to measure.
app.get("/search", (req, res) => {
  const rootSpan = trace.getActiveSpan();
  setUserSpanAttributes(rootSpan, req.user);
  if (!req.user) return res.status(401).json({ error: "Sign in to search your memos." });

  const t0 = performance.now();
  const q = String(req.query.q || "")
    .trim()
    .toLowerCase();
  if (!q)
    return res
      .status(400)
      .json({ error: "Provide a query like /search?q=carbon" });
  const results = searchEpisodes(req.user.id, q).map((episode) => {
    const i = episode.transcript.toLowerCase().indexOf(q);
    return {
      episode_id: episode.id,
      title: episode.title,
      snippet: episode.transcript.slice(Math.max(0, i - 40), i + 80),
    };
  });
  const latency_ms = Math.round((performance.now() - t0) * 100) / 100;
  searchLatencyHist.record(latency_ms, { result_count: results.length });
  res.json({ query: q, latency_ms, result_count: results.length, results });
});

app.get("/telemetry-summary", (req, res) => {
  if (sessionLog.length === 0) return res.json({ message: "No calls yet" });
  const confs = sessionLog.map((e) => e.confidence);
  const sttSorted = sessionLog.map((e) => e.stt_ms).sort((a, b) => a - b);
  const p95 =
    sttSorted[
      Math.min(sttSorted.length - 1, Math.floor(sttSorted.length * 0.95))
    ];
  res.json({
    total_calls: sessionLog.length,
    avg_confidence:
      Math.round((confs.reduce((a, b) => a + b, 0) / confs.length) * 1000) /
      1000,
    min_confidence: Math.min(...confs),
    p95_stt_ms: Math.round(p95 * 10) / 10,
    sentiment_breakdown: ["positive", "neutral", "negative"].reduce(
      (acc, s) => ({
        ...acc,
        [s]: sessionLog.filter((e) => e.sentiment === s).length,
      }),
      {},
    ),
    calls: sessionLog.slice(-10),
  });
});

app.use((err, req, res, next) => {
  if (err.code === "LIMIT_FILE_SIZE") {
    return res.status(413).json({ error: "File exceeds the 25 MB limit." });
  }
  if (err.type === "entity.parse.failed") {
    return res.status(400).json({ error: "Request body is not valid JSON." });
  }
  next(err);
});

const port = process.env.PORT || 3000;
app.listen(port, () => console.log(`Listening on port ${port}`));
