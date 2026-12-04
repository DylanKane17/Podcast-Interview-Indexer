# Podcast and Interview Indexer

Podcast and Interview Indexer is a CS 345 semester project. It accepts audio
from a browser recording or upload, transcribes it, analyzes the transcript,
and returns a spoken summary with the analysis results.

## Architecture

```mermaid
flowchart LR
  A[Audio] --> B[Azure Speech: transcription]
  B --> C[Azure AI Language: key phrases, entities, sentiment, linked entities]
  C --> D[Azure Speech: text to speech]
  D --> E[React UI]
  B -. server telemetry .-> F[Application Insights]
  C -. server telemetry .-> F
  D -. server telemetry .-> F
```

The Express server also serves the built client, stores signed-in users' memo
metadata, and exposes an in-memory telemetry summary endpoint.

## API endpoints

All examples use the local Express server at `http://localhost:3000`.

| Method | Endpoint | Example |
| --- | --- | --- |
| `GET` | `/health` | `curl http://localhost:3000/health` |
| `GET` | `/me` | `curl http://localhost:3000/me` |
| `GET` | `/episodes` | `curl http://localhost:3000/episodes` |
| `GET` | `/episodes/:id` | `curl http://localhost:3000/episodes/1` |
| `POST` | `/transcribe` | `curl -X POST -F "audio=@./memo.wav" http://localhost:3000/transcribe` |
| `POST` | `/analyze` | `curl -X POST -H "Content-Type: application/json" --data '{"text":"A short interview transcript."}' http://localhost:3000/analyze` |
| `POST` | `/process` | `curl -X POST -F "audio=@./memo.wav" http://localhost:3000/process` |
| `GET` | `/search?q=...` | `curl -G --data-urlencode "q=interview" http://localhost:3000/search` |
| `GET` | `/telemetry-summary` | `curl http://localhost:3000/telemetry-summary` |

`/episodes`, `/episodes/:id`, and `/search` require an authenticated user.
The server accepts multipart uploads under the `audio` field and limits them to
25 MB.

## Local setup

Use Node 22. Install both the server and client dependencies:

```sh
npm install
npm install --prefix client
```

TODO: Confirm that `.env.example` is present before copying it; it is not read
or validated by the application code.

```sh
cp .env.example .env
```

Telemetry loads dotenv from `ENV_PATH` when it is set; otherwise it loads
`.env` from the current working directory. For example, use a different local
configuration file without changing the default path:

```sh
ENV_PATH=./local.env npm start
```

For local sign-in simulation, set both development identity variables before
starting the server. Outside App Service, request headers are intentionally
ignored for authentication.

```sh
DEV_USER_ID=local-user DEV_USER_NAME="Local User" npm start
```

In a second terminal, run the Vite client:

```sh
npm run dev --prefix client
```

The Vite development server proxies `/process`, `/me`, `/episodes`, and
`/search` to the Express server. To serve the built client from Express:

```sh
npm run build --prefix client
npm start
```

## Service configuration variables

| Environment variable |
| --- |
| `AZURE_SPEECH_KEY` |
| `AZURE_SPEECH_REGION` |
| `AZURE_LANGUAGE_ENDPOINT` |
| `AZURE_LANGUAGE_KEY` |
| `APPLICATIONINSIGHTS_CONNECTION_STRING` |

## Provisioning

```sh
az provider register --namespace Microsoft.CognitiveServices   # also Microsoft.OperationalInsights, Microsoft.Insights, Microsoft.Web, Microsoft.AlertsManagement
az group create --name cs345-speech-rg --location westus2
az cognitiveservices account create --name cs345-speech --resource-group cs345-speech-rg --kind SpeechServices --sku F0 --location westus2 --yes
az cognitiveservices account create --name cs345-language --resource-group cs345-speech-rg --kind TextAnalytics --sku F0 --location westus2 --yes
az monitor log-analytics workspace create --resource-group cs345-speech-rg --workspace-name cs345-logs --location westus2
az monitor app-insights component create --app cs345-insights --location westus2 --resource-group cs345-speech-rg --workspace "$WS_ID"
az appservice plan create --name cs345-speech-plan --resource-group cs345-speech-rg --sku F1 --is-linux --location swedencentral
az webapp create --resource-group cs345-speech-rg --plan cs345-speech-plan --name cs345-speech-kanedg24 --runtime "NODE:22-lts"
```

## Deployment

TODO: Verify the Azure CLI deployment parameters for the target environment.
Use zip deployment with the built archive:

```sh
az webapp deploy --resource-group cs345-speech-rg --name cs345-speech-kanedg24 --src-path app.zip --type zip
```

Sign-in is configured in the Azure portal under **Authentication**.

## Part I extensions

- Sign-in uses App Service authentication headers after a user signs in. TODO:
  verify the Entra ID portal configuration; portal settings are not stored in
  this repository.
- A reliability SLO is tracked with KQL and presented in an Azure Monitor
  workbook. TODO: add the KQL query and workbook export or link; neither is
  present in this repository.

## Known limitations

- The root `npm test` script intentionally exits with an error; no automated
  test suite is configured in `package.json`.
- Processed-memo IDs are derived from each user's append-only stored list, and
  telemetry summary data is held only in memory, so a server restart clears
  the telemetry summary.
- Language analysis splits transcripts into at most 20 chunks; larger input is
  rejected.
- Linked-entity analysis is optional: its failure is reported in the response
  without failing the other language analysis features.
- TODO: document the production zip-deploy packaging and Azure portal settings
  alongside version-controlled deployment configuration if those artifacts are
  added.
