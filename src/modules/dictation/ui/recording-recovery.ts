import type { ComposerDestination } from "../../../frontend/composer-delivery.ts";
import type { TranscribeFunction, VoiceTarget } from "../../../frontend/global-voice-session.ts";
import { words } from "../../../frontend/words.ts";
import { hasRecoveryCapacity, type RecoveryPlace, type RecoveryReason } from "../models/recovery.ts";

export type RecoveryAudio = {
  blob: Blob;
  mimeType: string;
  filename: string;
  durationMs: number;
};

type FailedTranscription = RecoveryPlace & {
  id: number;
  target: VoiceTarget | null;
  baseline: Omit<ComposerDestination, "composer"> | null;
  audio: RecoveryAudio;
  reason: RecoveryReason;
  sizeBytes: number;
  createdAt: number;
  sendPending: boolean;
  passiveAutoSend: boolean;
  transcribeFn?: TranscribeFunction;
};

export type FailedTranscriptionView = Readonly<Pick<FailedTranscription,
  "id" | "scopeKey" | "composerKey" | "reason" | "sizeBytes" | "sendPending"> & { durationMs: number }>;

export function recoveryMessage(reason: RecoveryReason): string {
  const voice = words().voice;
  if (reason === "timeout") return voice.timeout;
  if (reason === "unrecognized") return voice.notRecognized;
  return voice.errorTitle;
}

export class RecordingRecovery {
  private clips: FailedTranscription[] = [];
  private nextId = 1;

  views(): FailedTranscriptionView[] {
    return this.clips.map(({ id, scopeKey, composerKey, reason, sizeBytes, audio, sendPending }) =>
      ({ id, scopeKey, composerKey, reason, sizeBytes, durationMs: audio.durationMs, sendPending }));
  }

  save(clip: Omit<FailedTranscription, "id" | "createdAt" | "sizeBytes">): boolean {
    const sizeBytes = clip.audio.blob.size;
    if (!hasRecoveryCapacity(this.clips, sizeBytes)) return false;
    this.clips.push({ ...clip, sizeBytes, id: this.nextId++, createdAt: Date.now() });
    return true;
  }

  get(id: number) {
    return this.clips.find((clip) => clip.id === id);
  }

  dismiss(id: number): boolean {
    const index = this.clips.findIndex((clip) => clip.id === id);
    if (index === -1) return false;
    this.clips.splice(index, 1);
    return true;
  }

  clear() {
    this.clips = [];
  }

  download(id: number): boolean {
    const clip = this.get(id);
    if (!clip || typeof document === "undefined" || typeof URL.createObjectURL !== "function") return false;
    const url = URL.createObjectURL(clip.audio.blob);
    const link = document.createElement("a");
    const extension = clip.audio.filename.split(".").at(-1) ?? "webm";
    const date = new Date(clip.createdAt);
    const pad = (n: number) => String(n).padStart(2, "0");
    const stamp = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}_${pad(date.getHours())}-${pad(date.getMinutes())}-${pad(date.getSeconds())}`;
    link.href = url;
    link.download = `voice-${stamp}.${extension}`;
    link.rel = "noopener";
    link.style.display = "none";
    document.body.appendChild(link);
    try {
      link.click();
    } finally {
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1_000);
    }
    return true;
  }
}
