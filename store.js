const episodesByUser = new Map();
let nextEpisodeId = 1;

function addEpisode(userId, data) {
  const episode = {
    id: nextEpisodeId++,
    created_at: new Date().toISOString(),
    ...data,
  };
  const episodes = episodesByUser.get(userId) || [];
  episodes.push(episode);
  episodesByUser.set(userId, episodes);
  return episode;
}

function listEpisodes(userId) {
  return episodesByUser.get(userId) || [];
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
