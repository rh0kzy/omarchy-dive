export interface SilenceDetectorOptions {
  silenceMs: number;
  speechRmsThreshold: number;
  silenceRmsThreshold: number;
  autoStopOnSilence?: boolean;
  sampleRate?: number;
  frameMs?: number;
  onSpeechStart?: () => void;
}

const STOP_PHRASES = new Set([
  "stop", "stop it", "stop that", "stop now",
  "cancel", "cancel that", "cancel it",
  "never mind", "nevermind", "forget it", "abort",
  "arrête", "arrete", "arrête-toi", "annule", "annule ça",
  "para", "cancela", "olvídalo", "olvidalo",
]);

export function isStopPhrase(transcript: string): boolean {
  const normalized = String(transcript ?? "")
    .trim()
    .toLowerCase()
    .replace(/[.!?,;:…]+$/u, "")
    .replace(/\s+/g, " ")
    .trim();
  return normalized.length > 0 && STOP_PHRASES.has(normalized);
}

function frameRms(frame: Buffer): number {
  const samples = Math.floor(frame.length / 2);
  if (samples <= 0) return 0;
  let sum = 0;
  for (let i = 0; i < samples * 2; i += 2) {
    const value = frame.readInt16LE(i);
    sum += value * value;
  }
  return Math.sqrt(sum / samples);
}

/**
 * Adaptive end-of-speech detector fed with signed 16-bit mono PCM.
 * It ignores leading silence (so Omarchy Dive waits for the user to start talking),
 * starts speech after two loud frames, and trips once the user has been silent
 * for silenceMs after speech was detected.
 */
export class SilenceDetector {
  private readonly silenceMs: number;
  private readonly speechThreshold: number;
  private readonly silenceThreshold: number;
  private readonly autoStop: boolean;
  private readonly frameMs: number;
  private readonly frameBytes: number;
  private readonly onSpeechStart?: () => void;
  private pending: Buffer = Buffer.alloc(0);
  private noiseFloor = 300;
  private aboveSpeechFrames = 0;
  private speaking = false;
  private silenceFrames = 0;
  private triggered = false;

  constructor(options: SilenceDetectorOptions) {
    const sampleRate = options.sampleRate ?? 16000;
    this.frameMs = options.frameMs ?? 50;
    this.frameBytes = Math.max(2, Math.round((sampleRate * this.frameMs) / 1000) * 2);
    this.silenceMs = options.silenceMs;
    this.speechThreshold = options.speechRmsThreshold;
    this.silenceThreshold = options.silenceRmsThreshold;
    this.autoStop = options.autoStopOnSilence !== false;
    this.onSpeechStart = options.onSpeechStart;
  }

  get isSpeaking(): boolean {
    return this.speaking;
  }

  get currentNoiseFloor(): number {
    return this.noiseFloor;
  }

  feed(chunk: Buffer): boolean {
    if (!this.autoStop || this.triggered) return false;
    if (!chunk || chunk.length === 0) return false;
    this.pending = this.pending.length === 0 ? chunk : Buffer.concat([this.pending, chunk]);
    while (this.pending.length >= this.frameBytes) {
      const frame = this.pending.subarray(0, this.frameBytes);
      this.pending = this.pending.subarray(this.frameBytes);
      if (this.processFrame(frame)) return true;
    }
    return false;
  }

  private processFrame(frame: Buffer): boolean {
    const rms = frameRms(frame);
    if (!this.speaking) {
      const startThreshold = Math.max(this.speechThreshold, this.noiseFloor * 2.4);
      if (rms >= startThreshold) {
        this.aboveSpeechFrames += 1;
        if (this.aboveSpeechFrames >= 2) {
          this.speaking = true;
          this.aboveSpeechFrames = 0;
          this.silenceFrames = 0;
          this.onSpeechStart?.();
        }
      } else {
        this.aboveSpeechFrames = 0;
        this.noiseFloor = this.noiseFloor * 0.92 + rms * 0.08;
      }
      return false;
    }
    const stopThreshold = Math.max(this.silenceThreshold, this.noiseFloor * 1.5);
    if (rms < stopThreshold) {
      this.silenceFrames += 1;
      if (this.silenceFrames * this.frameMs >= this.silenceMs) {
        this.triggered = true;
        return true;
      }
    } else {
      this.silenceFrames = 0;
    }
    return false;
  }
}
