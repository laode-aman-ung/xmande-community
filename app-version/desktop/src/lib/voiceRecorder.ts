/**
 * Microphone input for the Assistant's voice features: dictation (MicButton) and the
 * hands-free voice mode (VoiceMode). One open microphone stream gives:
 * - a live loudness level (for the waveform),
 * - recordings that stop by themselves once the user has stopped talking (silence after
 *   speech), the way ChatGPT/Gemini end a voice turn,
 * - speech detection while the Assistant is talking, so the user can interrupt it.
 *
 * Speech is told apart from background noise by loudness relative to a running estimate of
 * the room's noise floor; echo cancellation keeps the Assistant's own voice out of it.
 */

export interface RecordOptions {
  /** Stop after this much quiet once the user has spoken (0 = only stop on request). */
  silenceMs?: number;
  /** Give up if nobody speaks within this time (0 = wait indefinitely). */
  noSpeechMs?: number;
  /** Hard limit on one recording. */
  maxMs?: number;
  /** Called about 30 times a second with a 0..1 loudness for the waveform. */
  onLevel?: (level: number) => void;
}

export interface Recording {
  blob: Blob;
  /** False when the user never spoke (only silence/noise was recorded). */
  hadSpeech: boolean;
  durationMs: number;
}

const MIN_SPEECH_RMS = 0.012;
const SPEECH_OVER_FLOOR = 3;

export class MicStream {
  private readonly context: AudioContext;
  private readonly analyser: AnalyserNode;
  private readonly samples: Float32Array<ArrayBuffer>;
  private noiseFloor = 0.005;
  private closed = false;

  private constructor(readonly stream: MediaStream) {
    this.context = new AudioContext();
    const source = this.context.createMediaStreamSource(stream);
    this.analyser = this.context.createAnalyser();
    this.analyser.fftSize = 1024;
    source.connect(this.analyser);
    this.samples = new Float32Array(new ArrayBuffer(this.analyser.fftSize * 4));
  }

  static async open(): Promise<MicStream> {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
    return new MicStream(stream);
  }

  /** Current loudness (RMS) of the microphone. */
  rms(): number {
    this.analyser.getFloatTimeDomainData(this.samples);
    let sum = 0;
    for (const s of this.samples) sum += s * s;
    return Math.sqrt(sum / this.samples.length);
  }

  /** Whether `rms` sounds like speech rather than room noise; also learns the noise floor. */
  private isSpeech(rms: number): boolean {
    const speech = rms > Math.max(MIN_SPEECH_RMS, this.noiseFloor * SPEECH_OVER_FLOOR);
    if (!speech) this.noiseFloor = this.noiseFloor * 0.95 + rms * 0.05;
    return speech;
  }

  /** 0..1 level for drawing a waveform. */
  private displayLevel(rms: number): number {
    return Math.min(1, Math.sqrt(rms) * 3.2);
  }

  /** Records until silence after speech, no speech at all, the time limit, or `stop()`. */
  record(opts: RecordOptions = {}): { done: Promise<Recording>; stop: () => void; cancel: () => void } {
    const recorder = new MediaRecorder(this.stream);
    const chunks: Blob[] = [];
    const started = performance.now();
    let hadSpeech = false;
    let lastSpeech = started;
    let cancelled = false;
    let timer: number | undefined;

    const stop = () => {
      if (timer !== undefined) window.clearInterval(timer);
      timer = undefined;
      if (recorder.state !== "inactive") recorder.stop();
    };

    const done = new Promise<Recording>((resolve, reject) => {
      recorder.ondataavailable = (e) => e.data.size > 0 && chunks.push(e.data);
      recorder.onstop = () => {
        if (cancelled) return reject(new DOMException("Recording cancelled", "AbortError"));
        resolve({
          blob: new Blob(chunks, { type: recorder.mimeType || "audio/webm" }),
          hadSpeech,
          durationMs: performance.now() - started,
        });
      };
    });

    recorder.start(250);
    timer = window.setInterval(() => {
      const now = performance.now();
      const rms = this.rms();
      opts.onLevel?.(this.displayLevel(rms));
      if (this.isSpeech(rms)) {
        hadSpeech = true;
        lastSpeech = now;
      }
      if (opts.silenceMs && hadSpeech && now - lastSpeech > opts.silenceMs) stop();
      else if (opts.noSpeechMs && !hadSpeech && now - started > opts.noSpeechMs) stop();
      else if (opts.maxMs && now - started > opts.maxMs) stop();
    }, 33);

    return {
      done,
      stop,
      cancel: () => {
        cancelled = true;
        stop();
      },
    };
  }

  /** Calls `onSpeech` once the user has been talking for `forMs` (to interrupt playback).
   * Returns a function that stops listening. */
  watchForSpeech(forMs: number, onSpeech: () => void, onLevel?: (level: number) => void): () => void {
    let speakingSince: number | null = null;
    const timer = window.setInterval(() => {
      const rms = this.rms();
      onLevel?.(this.displayLevel(rms));
      // A higher bar than for recording: the Assistant's own voice may leak through.
      const loudSpeech = this.isSpeech(rms) && rms > MIN_SPEECH_RMS * 2;
      const now = performance.now();
      if (!loudSpeech) speakingSince = null;
      else if (speakingSince === null) speakingSince = now;
      else if (now - speakingSince >= forMs) {
        window.clearInterval(timer);
        onSpeech();
      }
    }, 33);
    return () => window.clearInterval(timer);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.stream.getTracks().forEach((t) => t.stop());
    void this.context.close().catch(() => {});
  }
}

/** Assistant text made speakable: markdown, code, links and emoji removed. */
export function toSpeakableText(markdown: string): string {
  return markdown
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/^\s{0,3}#{1,6}\s+/gm, "")
    .replace(/^\s*[-*+]\s+/gm, "")
    .replace(/^\s*\d+[.)]\s+/gm, "")
    .replace(/[*_~>|]+/g, "")
    .replace(/\p{Extended_Pictographic}/gu, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** Splits streamed text into complete sentences ready to speak, keeping the unfinished rest. */
export function takeSentences(buffer: string): { sentences: string[]; rest: string } {
  const sentences: string[] = [];
  let rest = buffer;
  for (;;) {
    // Sentence end: . ! ? … followed by space/newline (not "3.5" or "dll."-style abbreviations
    // mid-word), or a blank line / list break.
    const match = rest.match(/^([\s\S]*?[.!?…](?=\s)|[\s\S]*?\n\s*\n)/);
    if (!match || match[0].trim().length < 2) break;
    sentences.push(match[0]);
    rest = rest.slice(match[0].length);
  }
  return { sentences, rest };
}
