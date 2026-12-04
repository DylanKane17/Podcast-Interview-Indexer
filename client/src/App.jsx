import { useCallback, useEffect, useState } from "react";
import Recorder from "./components/Recorder.jsx";
import UploadInput from "./components/UploadInput.jsx";
import Results from "./components/Results.jsx";
import "./App.css";

const MAX_FILE_SIZE = 25 * 1024 * 1024;

function formatDate(value) {
  const date = new Date(value);
  return Number.isNaN(date.valueOf()) ? "Saved recently" : date.toLocaleString();
}

function App() {
  const [audioFile, setAudioFile] = useState(null);
  const [isRecording, setIsRecording] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [inputError, setInputError] = useState("");
  const [requestError, setRequestError] = useState(null);
  const [results, setResults] = useState(null);
  const [auth, setAuth] = useState({ loading: true, authenticated: false, name: null });
  const [episodes, setEpisodes] = useState([]);
  const [selectedEpisode, setSelectedEpisode] = useState(null);
  const [memoError, setMemoError] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState(null);

  const loadEpisodes = useCallback(async () => {
    const response = await fetch("/episodes");
    const payload = await response.json().catch(() => null);
    if (!response.ok) throw new Error(payload?.error || "Could not load your memos.");
    setEpisodes(Array.isArray(payload?.episodes) ? payload.episodes : []);
  }, []);

  useEffect(() => {
    async function loadSession() {
      try {
        const response = await fetch("/me");
        const payload = await response.json();
        const signedIn = Boolean(payload?.authenticated);
        setAuth({ loading: false, authenticated: signedIn, name: payload?.name || null });
        if (signedIn) await loadEpisodes();
      } catch {
        setAuth({ loading: false, authenticated: false, name: null });
      }
    }

    loadSession();
  }, [loadEpisodes]);

  const handleUpload = (file) => {
    setInputError("");
    setRequestError(null);
    setResults(null);

    if (!file) return;
    if (!/\.(wav|mp3)$/i.test(file.name)) {
      setAudioFile(null);
      setInputError("Choose a .wav or .mp3 audio file.");
      return;
    }
    if (file.size > MAX_FILE_SIZE) {
      setAudioFile(null);
      setInputError("This file is larger than the 25 MB limit.");
      return;
    }

    setAudioFile(file);
  };

  const handleRecording = (file) => {
    setAudioFile(file);
    setInputError("");
    setRequestError(null);
    setResults(null);
  };

  const handleSubmit = async (event) => {
    event.preventDefault();
    if (!audioFile || isSubmitting || isRecording) return;

    setIsSubmitting(true);
    setRequestError(null);
    setResults(null);

    const formData = new FormData();
    // Let the browser set the multipart boundary; overriding Content-Type breaks the upload.
    formData.append("audio", audioFile, audioFile.name);

    try {
      const response = await fetch("/process", {
        method: "POST",
        body: formData,
      });
      const responseText = await response.text();
      let payload = null;

      // The Vite proxy can return an empty, non-JSON 500 when Express is offline.
      if (responseText) {
        try {
          payload = JSON.parse(responseText);
        } catch {
          payload = null;
        }
      }

      if (!response.ok) {
        setRequestError({
          error:
            payload?.error ||
            `The server returned HTTP ${response.status} without a JSON error. Make sure Express is running at http://localhost:3000.`,
          stage: payload?.stage || (response.status >= 500 ? "connection" : "Not provided"),
          detail: typeof payload?.detail === "string" ? payload.detail : "",
        });
        return;
      }

      if (!payload || typeof payload !== "object") {
        setRequestError({
          // Surface the status even when a proxy returns HTML or an empty body.
          error: `The server returned HTTP ${response.status} with an empty or non-JSON response.`,
          stage: "response",
        });
        return;
      }

      setResults(payload);
      if (auth.authenticated) {
        try {
          await loadEpisodes();
        } catch (err) {
          setMemoError(err.message);
        }
      }
    } catch {
      setRequestError({
        error:
          "Could not connect to the processing server. Start Express with `npm start` and make sure it is listening at http://localhost:3000.",
        stage: "connection",
      });
    } finally {
      setIsSubmitting(false);
    }
  };

  const openEpisode = async (id) => {
    setMemoError("");
    try {
      const response = await fetch(`/episodes/${encodeURIComponent(id)}`);
      const payload = await response.json().catch(() => null);
      if (!response.ok) throw new Error(payload?.error || "Could not open that memo.");
      setSelectedEpisode(payload.episode);
    } catch (err) {
      setMemoError(err.message);
    }
  };

  const handleSearch = async (event) => {
    event.preventDefault();
    const query = searchQuery.trim();
    if (!query) {
      setSearchResults(null);
      return;
    }

    setMemoError("");
    try {
      const response = await fetch(`/search?q=${encodeURIComponent(query)}`);
      const payload = await response.json().catch(() => null);
      if (!response.ok) throw new Error(payload?.error || "Could not search your memos.");
      setSearchResults(payload);
    } catch (err) {
      setMemoError(err.message);
    }
  };

  return (
    <main className="app-shell">
      <header className="topbar">
        <a className="brand" href="/" aria-label="Memo Studio home">
          <span className="brand-mark" aria-hidden="true">
            <span />
            <span />
            <span />
          </span>
          <span>FIELDNOTES</span>
        </a>
        <div className="account-area">
          {auth.authenticated ? (
            <>
              <span>Signed in as {auth.name}</span>
              <a href="/.auth/logout?post_logout_redirect_uri=/">Sign out</a>
            </>
          ) : auth.loading ? (
            <span>Checking sign-in…</span>
          ) : (
            <a href="/.auth/login/aad?post_login_redirect_uri=/">Sign in</a>
          )}
        </div>
      </header>

      <section className="hero">
        <p className="eyebrow"><span /> YOUR AUDIO, MADE USEFUL</p>
        <h1>Every conversation<br />has a <em>story.</em></h1>
        <p className="hero-copy">
          Record a thought or bring a recording. We’ll find the ideas, people,
          and tone inside it.
        </p>
      </section>

      <section className="workspace" aria-label="Audio memo processing">
        <div className="input-card">
          <div className="section-heading">
            <div>
              <span className="section-index">01 / INPUT</span>
              <h2>Start with a memo</h2>
            </div>
            <span className="privacy-note">WAV · MP3 · UP TO 25 MB</span>
          </div>

          <div className="input-options">
            <Recorder
              disabled={isSubmitting}
              onRecording={handleRecording}
              onRecordingChange={setIsRecording}
              onStart={() => {
                setAudioFile(null);
                setResults(null);
                setRequestError(null);
              }}
            />
            <div className="option-divider"><span>OR</span></div>
            <UploadInput
              disabled={isRecording || isSubmitting}
              onSelect={handleUpload}
            />
          </div>

          <div className="submit-row">
            <div className="selection-status" aria-live="polite">
              {audioFile ? (
                <>
                  <span className="status-dot" />
                  <span className="selected-name">{audioFile.name}</span>
                  <button
                    className="clear-button"
                    type="button"
                    onClick={() => {
                      setAudioFile(null);
                      setResults(null);
                    }}
                    disabled={isSubmitting || isRecording}
                    aria-label="Clear selected audio"
                  >
                    Remove
                  </button>
                </>
              ) : (
                <span>{isRecording ? "Recording in progress…" : "No audio selected yet"}</span>
              )}
            </div>
            <button
              className="submit-button"
              type="button"
              onClick={handleSubmit}
              disabled={!audioFile || isSubmitting || isRecording}
            >
              {isSubmitting ? (
                <>
                  <span className="spinner" aria-hidden="true" />
                  Processing
                </>
              ) : (
                <>
                  Analyze memo <span aria-hidden="true">↗</span>
                </>
              )}
            </button>
          </div>

          {inputError && <p className="inline-error" role="alert">{inputError}</p>}
          {requestError && (
            <div className="request-error" role="alert">
              <strong>{requestError.error}</strong>
              <span>Stage: {requestError.stage}</span>
              {requestError.detail && <span>Details: {requestError.detail}</span>}
            </div>
          )}
        </div>

        <Results results={results} />
      </section>

      <section className="memos-panel" aria-label="My memos">
        <div className="section-heading">
          <div>
            <span className="section-index">03 / LIBRARY</span>
            <h2>My memos</h2>
          </div>
        </div>
        {!auth.authenticated ? (
          <p className="memos-empty">Sign in to save and search your memos.</p>
        ) : (
          <div className="memos-layout">
            <div>
              <form className="memo-search" onSubmit={handleSearch}>
                <label htmlFor="memo-search">Search your memos</label>
                <div>
                  <input
                    id="memo-search"
                    value={searchQuery}
                    onChange={(event) => setSearchQuery(event.target.value)}
                    placeholder="Find a word or phrase"
                  />
                  <button type="submit">Search</button>
                </div>
              </form>

              {memoError && <p className="inline-error" role="alert">{memoError}</p>}
              {searchResults ? (
                <div className="memo-list" aria-live="polite">
                  <p className="memo-list-label">{searchResults.result_count} search result{searchResults.result_count === 1 ? "" : "s"}</p>
                  {searchResults.results.map((result) => (
                    <button className="memo-row" type="button" key={result.episode_id} onClick={() => openEpisode(result.episode_id)}>
                      <strong>{result.title}</strong>
                      <span>{result.snippet}</span>
                    </button>
                  ))}
                </div>
              ) : episodes.length > 0 ? (
                <div className="memo-list">
                  {episodes.map((episode) => (
                    <button className="memo-row" type="button" key={episode.id} onClick={() => openEpisode(episode.id)}>
                      <strong>{episode.title}</strong>
                      <span>{formatDate(episode.created_at)} · {episode.entity_count} entities</span>
                      {episode.key_phrases.length > 0 && <small>{episode.key_phrases.join(" · ")}</small>}
                    </button>
                  ))}
                </div>
              ) : (
                <p className="memos-empty">Your processed memos will appear here.</p>
              )}
            </div>

            <article className="memo-detail">
              {selectedEpisode ? (
                <>
                  <span className="section-index">MEMO DETAIL</span>
                  <h3>{selectedEpisode.title}</h3>
                  <p className="memo-date">{formatDate(selectedEpisode.created_at)}</p>
                  <h4>TRANSCRIPT</h4>
                  <p>{selectedEpisode.transcript}</p>
                  <h4>KEY PHRASES</h4>
                  <div className="phrase-list">
                    {selectedEpisode.key_phrases.slice(0, 5).map((phrase, index) => (
                      <span className="phrase-tag" key={`${phrase}-${index}`}>{phrase}</span>
                    ))}
                  </div>
                </>
              ) : (
                <p className="memos-empty">Choose a memo to read its saved transcript.</p>
              )}
            </article>
          </div>
        )}
      </section>

      <footer className="footer">
        <span>FIELDNOTES <span className="footer-dot">•</span> SPEECH TO SIGNAL</span>
        <span>MADE FOR THE DETAILS THAT MATTER</span>
      </footer>
    </main>
  );
}

export default App;
