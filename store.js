const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

// Azure App Service persists writable application data under /home.
const dataDir = process.env.DATA_DIR || (
  process.env.WEBSITE_SITE_NAME ? "/home/data" : "./data"
);
const episodesByUser = new Map();

fs.mkdirSync(dataDir, { recursive: true });

function userFilePath(userId) {
  const userHash = crypto.createHash("sha256").update(String(userId)).digest("hex");
  return path.join(dataDir, `${userHash}.json`);
}

function loadStoredEpisodes(userId) {
  if (episodesByUser.has(userId)) return episodesByUser.get(userId);

  const filePath = userFilePath(userId);
  let episodes = [];
  if (fs.existsSync(filePath)) {
    episodes = JSON.parse(fs.readFileSync(filePath, "utf8"));
    if (!Array.isArray(episodes)) {
      throw new Error("Saved memo data must be an array.");
    }
  }

  episodesByUser.set(userId, episodes);
  return episodes;
}

function writeStoredEpisodes(userId, episodes) {
  const filePath = userFilePath(userId);
  const temporaryPath = `${filePath}.${crypto.randomUUID()}.tmp`;

  try {
    fs.writeFileSync(temporaryPath, JSON.stringify(episodes, null, 2), "utf8");
    fs.renameSync(temporaryPath, filePath);
  } catch (err) {
    fs.rmSync(temporaryPath, { force: true });
    throw err;
  }
}

function storedEpisode(data) {
  return {
    title: data.title,
    created_at: data.created_at || new Date().toISOString(),
    visibility: data.visibility || "private",
    transcript: data.transcript,
    key_phrases: Array.isArray(data.key_phrases) ? data.key_phrases : [],
    entities: Array.isArray(data.entities) ? data.entities : [],
  };
}

function withId(episode, index) {
  // IDs are derived from each user's append-only list, so they need not be persisted.
  return { id: index + 1, ...episode };
}

function addEpisode(userId, data) {
  const episodes = loadStoredEpisodes(userId);
  const updatedEpisodes = [...episodes, storedEpisode(data)];

  writeStoredEpisodes(userId, updatedEpisodes);
  episodesByUser.set(userId, updatedEpisodes);
  return withId(updatedEpisodes.at(-1), updatedEpisodes.length - 1);
}

function listEpisodes(userId) {
  return loadStoredEpisodes(userId).map(withId);
}

function getEpisode(userId, id) {
  return listEpisodes(userId).find((episode) => String(episode.id) === String(id)) || null;
}

function searchEpisodes(userId, q) {
  const query = q.toLowerCase();
  return listEpisodes(userId).filter((episode) =>
    episode.transcript.toLowerCase().includes(query),
  );
}

module.exports = { addEpisode, listEpisodes, getEpisode, searchEpisodes };
