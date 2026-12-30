export interface TranscriptionResult {
  text: string;
  /** 0..1 from Whisper's segment statistics, or null if none were reported. */
  confidence: number | null;
  language: string;
}

/** One side of the conversation, as the model will see it. */
export interface Turn {
  role: 'user' | 'assistant';
  /** What was actually said. For an interrupted assistant turn this is only
   *  the portion the caller heard, never the full generated text. */
  content: string;
  timestamp: Date;
  /** Assistant turns only: the caller cut in before this finished. */
  interrupted?: boolean;
  /** Assistant turns only: generated but never spoken. Used to resume. */
  unspoken?: string;
}

export type CallState =
  | 'idle'
  | 'listening'
  | 'thinking'
  | 'speaking'
  | 'paused'      // caller spoke over us; deciding whether it was a real interrupt
  | 'ended';

export interface TurnMetrics {
  sttMs: number | null;
  firstTokenMs: number | null;
  firstAudioMs: number | null;
  totalMs: number;
  chunks: number;
  hops: TurnHops;
}

/**
 * How long each hop of one turn took on the server, in ms. Null where the hop
 * did not happen. Each is its own duration, except the two marked "since".
 */
export interface TurnHops {
  /** Writing the upload and trimming it. */
  prepare: number | null;
  /** The transcription request. */
  stt: number | null;
  /** LLM request to first token. */
  llmFirstToken: number | null;
  /** First token to the first speakable sentence. */
  firstSentence: number | null;
  /** Synthesis of that first sentence. */
  ttsFirst: number | null;
  /** Since the clip arrived, up to the first audio leaving. */
  serverFirstAudio: number | null;
  /** Every synthesis request of the turn, in order. */
  tts: { ms: number; chars: number }[];
}

/** USD for one turn and for the call so far, with the inputs behind them. */
export interface CostReport {
  turn: {
    sttUsd: number;
    llmUsd: number;
    ttsUsd: number;
    totalUsd: number;
  };
  session: {
    sttUsd: number;
    llmUsd: number;
    ttsUsd: number;
    totalUsd: number;
    turns: number;
  };
  detail: {
    billedAudioSeconds: number;
    actualAudioSeconds: number;
    promptTokens: number;
    completionTokens: number;
    spokenCharacters: number;
  };
}
