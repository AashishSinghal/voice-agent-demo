# Voice Agent

An interruptible, general-purpose voice agent. Speech in, speech out, over a
WebSocket.

The premise: **a voice conversation lives or dies on the infrastructure around
the model, not the model itself.** A weak model that lets you interrupt it,
knows what you actually heard, and can pick up a dropped thread feels better to
talk to than a strong one that talks over you. Everything here is built to hold
up with a small, cheap model behind it.

<!-- Drop a screen recording of a call here — an interruption mid-sentence is
     the thing worth showing. ![demo](docs/demo.gif) -->

**New here?** [OVERVIEW.md](./OVERVIEW.md) walks through one call end to end,
why each piece exists, what a turn costs, and what is planned next. This README
is the reference.

---

## What it does

**Streams by sentence.** Audio for sentence one is synthesised and playing while
the model is still writing sentence three. First audio lands in well under a
second instead of after the full response.

**Tells a backchannel from an interruption.** Saying "mhm" while the agent talks
doesn't stop it — playback pauses, the utterance is transcribed and classified,
and if it was only an acknowledgement playback resumes from exactly where it
stopped. A real question stops the agent immediately.

**Keeps history honest about what was heard.** When you do interrupt, the agent
has usually generated more than it managed to say. Only the sentences that
actually finished playing go into history, flagged as interrupted. The model
never refers back to something you never heard — and the unsaid remainder is
kept, so "go back to what you were explaining" produces a continuation rather
than a blank look.

**Recovers from its own mistakes.** Per-stage timeouts, a watchdog for a call
that stops making progress — with the client heartbeating while it plays, so a
long answer is never mistaken for a stall — an adaptive noise gate calibrated to
your microphone, and a filter for the caption boilerplate Whisper emits when
handed silence.

---

## How a turn works

```mermaid
flowchart LR
    MIC[microphone<br/>always recording] --> VAD[adaptive<br/>noise gate]
    VAD -->|speech onset| TRIM[trim to onset<br/>ffmpeg]
    TRIM --> STT[Whisper<br/>Groq]
    STT --> LLM[LLM<br/>streaming]
    LLM -->|token stream| CHUNK[sentence<br/>chunker]
    CHUNK -->|sentence 1| TTS1[TTS] --> SPK[speaker]
    CHUNK -->|sentence 2| TTS2[TTS] --> SPK
    CHUNK -->|sentence n| TTS3[TTS] --> SPK
```

The microphone records for the entire call rather than starting when speech is
detected — detection needs ~250ms of sustained sound to be confident, and by
then the first word is already spoken. Recording continuously means the onset is
always captured; the server trims back to it.

## How an interruption works

```mermaid
sequenceDiagram
    participant C as Caller
    participant B as Browser
    participant S as Server

    Note over B: agent is speaking
    C->>B: starts talking
    B->>B: pause playback (~250ms)
    B->>S: barge:detected (chunks played)
    C->>B: stops talking
    B->>S: audio:input (trimmed to onset)
    S->>S: transcribe, then classify

    alt backchannel ("mhm")
        S->>B: playback:resume
        Note over B: continues from the pause point
    else real interruption
        S->>S: commit only the sentences that played
        S->>B: turn:interrupted
        Note over B: drops queued audio, new turn begins
    end
```

The agent goes quiet in about 250ms, because pausing doesn't wait for the
transcript. The *decision* costs longer, because classifying needs words and
words need you to stop talking — see the latency budget below.

---

## Running locally

### 1. Get a Groq API key (free, ~2 minutes)

1. Go to **https://console.groq.com**, sign in with Google or GitHub.
2. **API Keys** → **Create API Key**, copy the value — you only see it once.

No credit card. One key covers both speech-to-text and the LLM. The free tier
gives 8 hours/day of Whisper and 1,000 LLM requests/day.

### 2. Backend

```bash
cd backend
npm install
cp .env.example .env          # paste your key into GROQ_API_KEY
npm run dev
```

```bash
curl -s localhost:3000/health
```

`"groqKey": "configured"` means the key was picked up.

### 3. Frontend

```bash
cd frontend
npm install
npm run dev
```

Open http://localhost:5173, click **Start talking**, allow microphone access.
The browser only grants a mic on `localhost` or over HTTPS.

### 4. Try to break it

- Ask it something, then **talk over it** — it stops mid-sentence.
- Say **"mhm"** while it talks — it keeps going.
- Interrupt, change the subject, then ask it to **go back** — it continues the
  thread it was cut off from.

Open **debug** (top right) for live call state, microphone level against the
calibrated thresholds, per-stage latency, a reaction benchmark, and an
exportable diagnostic log.

---

## Cost

Every turn is priced at on-demand rates and reported in the debug panel, even
though the project runs on a free tier. Knowing the shape of the bill before it
exists is the point, because the shape is not the obvious one.

A real turn — a 2.4 second clip in, a 403-character answer out:

| Stage | Cost | Share |
|---|---|---|
| Speech synthesis | 0.887c | **96.0%** |
| Transcription | 0.031c | 3.3% |
| Language model | 0.007c | 0.7% |

Roughly $9.24 per thousand turns, and synthesis is essentially all of it.

Two things follow, both counter-intuitive:

**Transcription bills a ten-second minimum per request.** A 2.4 second clip is
billed as ten — 4.2x the audio actually sent. Trimming a clip tighter helps
accuracy and latency, and saves nothing at all on spend.

**The obvious optimisations target 3% of the bill.** Moving transcription to
the cheaper turbo model cuts that line by 64% and the total by 2.1%. Cutting
the agent from 403 characters to 150 cuts the total by **60%**, because
synthesis bills per character. Verbosity is the cost driver, and it is also a
latency driver — the same change wins twice.

## Latency budget

Interruption handling is a pipeline and the caller feels the sum of it. The
debug panel measures each stage live; these are the fixed costs.

| Stage | Cost | Notes |
|---|---|---|
| Detect the caller's voice | 250 ms | Sustained sound before we believe it's speech. Lower it and a cough stops the agent. |
| Pause playback | ~0 ms | Local. The agent goes quiet almost immediately. |
| Wait for the caller to finish | 450 ms over-speech / 900 ms normal turn | The largest controllable cost. |
| Prepare audio | 0–20 ms | Whisper takes webm directly, so nothing is transcoded; a trim is a stream-copy remux. |
| Transcribe | 300–500 ms | Groq Whisper. Network-bound. |
| Classify | <5 ms | A set lookup, deliberately not a model call. |

Over-speech deliberately uses a tighter endpointing window than a normal turn:
while the agent is paused every millisecond is dead air, and backchannels are
short by nature.

| Measure | Good | Acceptable | Broken |
|---|---|---|---|
| Agent goes quiet on interrupt | <300 ms | <500 ms | >800 ms |
| Resume after a backchannel | <800 ms | <1200 ms | >1500 ms |
| First audio of a reply | <900 ms | <1500 ms | >2500 ms |

If the decision time is consistently over ~1.2s, cut the endpointing window
first — not the model.

---

## Benchmarking

Measure before and after any change to the request path or the infrastructure.
The script replays real recordings against a running backend, over the same
socket protocol as the browser.

```bash
cd backend
npm run bench -- --url https://<backend> --label baseline
# make the change, deploy, then
npm run bench -- --url https://<backend> --label after
npm run bench:compare -- bench/baseline.json bench/after.json
```

| Hop | What it times |
|---|---|
| `healthRoundTrip`, `connect` | Reaching the server at all |
| `prepare`, `stt` | Writing and trimming the upload; the transcription request |
| `llmFirstToken`, `firstSentence` | LLM request to first token, then to a speakable sentence |
| `ttsFirst`, `ttsPerSentence` | Speech synthesis |
| `serverFirstAudio` | Clip arriving at the server to first audio leaving it |
| `network` | `firstAudio` minus `serverFirstAudio`: upload plus download |
| `firstAudio` | Clip sent to first audio received |
| `decision` | Speaking over the agent to resume or stop |
| `replyDone` | The whole reply generated and synthesised |

The browser's hops (endpoint wait, recording, decode and playback start) are not
visible to a script. They are logged per turn as `timeline complete` in the debug
panel's diagnostics bundle.

Reading a result:

- A verdict compares medians and calls anything within 50 ms or 10% `same`. Run
  the same build twice first: if that reports a difference, use more turns.
- Compare runs made from the same machine and network.
- Each turn costs about five Groq requests. The defaults (5 turns, 3 scenarios)
  spend a good part of a free tier's per-minute limits, and `MAX_TURNS_PER_DAY`
  counts them. A rate-limit retry shows up as a slow hop, so check the server log
  if one number jumps.
- Commit the result files you want to keep as baselines.

## Configuration

Every provider is pluggable, so the same code runs locally and deployed.

| Variable | Options | Default | Notes |
|---|---|---|---|
| `LLM_PROVIDER` | `groq`, `ollama` | `groq` | `ollama` is fully offline but needs Ollama running. |
| `GROQ_MODEL` | any free chat model | `openai/gpt-oss-20b` | Groq dropped Llama from the free tier in 2026. [Current list](https://console.groq.com/docs/models). |
| `TTS_PROVIDER` | `say`, `groq`, `piper` | `groq` | `.env.example` sets `say` for local dev — see below. |
| `GROQ_TTS_VOICE` | Orpheus voices | `troy` | Only when `TTS_PROVIDER=groq`. |
| `AGENT_PERSONA` | any prompt | general assistant | Repurpose the agent without touching code. |
| `AGENT_GREETING` | any text | "Hey, I'm listening…" | First thing it says. |

### Getting a Piper voice

Only needed for `TTS_PROVIDER=piper`, which is now opt-in: deployment uses
hosted synthesis because the free instance has 0.1 vCPU, where Piper took ~29s
for a single sentence. The ~63MB model is not committed — git keeps binaries in
history forever and it belongs to its publisher — so fetch it when you want it:

```bash
cd backend && npm run fetch-voice
```

### Why `say` locally and hosted TTS in deployment

The `piper-tts` macOS arm64 wheel (1.8.0) ships an espeak-ng data path pointing
at its own CI build machine, so it cannot synthesise anything on a Mac — the
native bridge ignores the data directory it is given. The Linux wheel works,
but Piper is too slow for the free instance (see above). Local development
therefore uses macOS's built-in `say` (no setup, no 60 MB model download) and
deployment uses Groq's hosted voice (`TTS_PROVIDER=groq`). It is one
environment variable; the call site is identical.

---

## What broke, and why

The interface carries its own build log — every problem, its cause, and what
fixed it, with the numbers behind each one. It is in the header rather than
hidden behind the debug panel, because the engineering is the interesting part
of this project and without somewhere to read it the demo just looks like a
voice chatbot.

It lives in `frontend/src/data/changelog.ts` as structured data rather than
prose, so the same source renders in the panel and exports to markdown:

```bash
cd frontend && npm run export:changelog > case-study.md
```

One source, so a fix recorded once cannot drift between the app and the
write-up.

## Building evaluation data

The debug panel can record a call as **two separate tracks** — the caller on
one, the agent on the other. A mixed recording is useless for evaluation: you
cannot tell which voice you are scoring, and the interesting moments are
exactly the ones where both are talking.

Both tracks start together, so they align with each other and with the
diagnostic log, which already carries the transcript, the interruption
classification and the per-stage timings for every turn. Audio plus that log is
a labelled row: input audio, what was heard, what the agent decided, how long
it took.

It is on by default, stays in the browser, and is never uploaded: the audio is
held in memory and saved only if the visitor clicks download. Because it is a
voice on a public URL, each call opens with a notice that says so, with a button
to turn it off and delete what was captured. The choice is remembered.

An importer turns a downloaded bundle into a corpus entry:

```bash
cd backend && npm run import:call -- ~/Downloads/voice-agent-<id>.zip
```

It joins the log to the audio — a clip's byte count appears on both the send
and its transcript, which makes the join reliable — and cuts one clip per
utterance, labelled with what was heard, how it was classified and how long
each stage took. The only manual step left is correcting transcripts that were
wrong, which is editing rather than transcribing. See [eval/](./eval).

## Tests

```bash
cd backend && npm test
```

Covers the logic where a bug is invisible in a demo but wrong in conversation:
history truncation after an interruption, salvaging an abandoned turn,
backchannel classification, and the Whisper silence-artefact filter.

## Deployment

$0/month on Render + Vercel + Groq. The repo carries the config —
[`render.yaml`](./render.yaml), [`backend/Dockerfile`](./backend/Dockerfile) and
[`frontend/vercel.json`](./frontend/vercel.json) — so deploying is mostly
clicking.

See [DEPLOYMENT.md](./DEPLOYMENT.md) for the steps, the free-tier cold-start
trap, and how to stop one visitor exhausting the daily quota.

---

## Layout

```
backend/src/
  server.ts                    socket protocol, call state, interruption triage
  services/conversation.ts     history; truncation to what was actually heard
  services/backchannel.ts      "mhm" vs a real interruption; silence artefacts
  services/sentenceChunker.ts  token stream → speakable sentences
  services/llmService.ts       streaming LLM, provider-agnostic, cancellable
  services/ttsService.ts       TTS, provider-agnostic, cancellable
  services/whisperService.ts   Groq Whisper STT
  services/audioProcessor.ts   trims to the speech onset; never transcodes
  services/timeline.ts         per-stage turn timings
  smoke.ts                     tests

frontend/src/
  components/VoiceAgent/Orb.tsx         state-coloured, level-reactive orb
  components/VoiceAgent/DebugPanel.tsx  state, mic meter, latency, event log
  hooks/useMicStream.ts                 one mic stream per call
  hooks/useVoiceActivityDetection.ts    adaptive noise gate, speech edges
  hooks/useAudioPlayback.ts             queue with pause/resume/stop
  hooks/useAudioRecorder.ts             continuous capture
  hooks/useSocketConnection.ts          streaming protocol
  lib/diagnostics.ts                    exportable session log
```

## Design notes

**Classification is a set lookup, not a model call.** It sits on the critical
path between the caller speaking and the agent reacting, so it has to be
instant and predictable. A model call here would add hundreds of milliseconds
to the one measurement that matters most.

**Thresholds are measured, not hardcoded.** Microphone gain varies by an order
of magnitude across machines; a level that is obviously speech on one laptop is
below the noise floor on another. The noise floor is estimated as a low
percentile of recent frames — percentiles survive someone talking through the
calibration in a way a mean does not.

**The state machine has a watchdog.** Rapid interruptions can abandon a turn
with no successor. Rather than enumerate every such race, any busy state that
stops making progress is recovered.

**Whisper does not return nothing for silence.** It returns caption boilerplate
— "Thank you.", "Thanks for watching!" — because it was trained on subtitled
video. Recognising the artefact is far cheaper than trying to stop the model
producing it.

## Known limitations

- Single instance, no horizontal scaling. Fine for a demo, not for production.
- Conversation state lives in memory per socket and dies with it.
- Interruption decisions need the full utterance, so the floor on reaction time
  is the endpointing window plus transcription. Speculative resume — playing
  again on silence and retracting if the transcript turns out to be a question
  — would cut it further.
- Requirements: Node 20+, `ffmpeg` on PATH, macOS for `TTS_PROVIDER=say`.

## Licence

MIT — see [LICENSE](./LICENSE).
