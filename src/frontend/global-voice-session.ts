// Глобальная сессия голосовой записи в браузере.
// Живёт на уровне окна приложения (App-level singleton) и не зависит
// от смены вкладок, роутинга или размонтирования компонентов PromptBox.

import { toast } from "sonner";
import type { PluginComposerApi } from "@get-bb/plugin-sdk/app";
import {
  findComposerEditor,
  getComposerPlainText,
  getRememberedComposerCaret,
  insertIntoDraftText,
  insertTranscriptAtCaret,
  resolveComposerInsertOffset,
} from "./composer-insert.ts";
import { frontendLanguage, words } from "./words.ts";
import { manualImprovement } from "./manual-improvement.ts";
import {
  captureComposerDestination,
  captureDestinationFromComposer,
  currentComposerRoute,
  deliverToComposer,
  type ComposerDestination,
} from "./composer-delivery.ts";
import { createSilenceState, readDictationBehavior, silenceStep, type DictationBehavior, type SilenceState } from "./dictation-behavior.ts";
import { getDictationSettings, isAiPassContextDraftEnabled, isAiPassThreadContextEnabled, manualEditingEnabled } from "./dictation-settings.ts";

export type VoiceRecordingState = "idle" | "recording" | "transcribing" | "error";

export interface VoiceTarget {
  kind: "thread" | "new-thread";
  threadId?: string;
  projectId?: string;
  originPath?: string;
  threadTitle?: string;
  promptContext?: string;
}

export interface FailedTranscriptionView {
  readonly id: number;
  readonly scopeKey: string;
  readonly composerKey: string | null;
  readonly target: VoiceTarget | null;
  readonly error: string;
  readonly durationMs: number;
  readonly sizeBytes: number;
  readonly filename: string;
  readonly mimeType: string;
  readonly createdAt: number;
  readonly sendPending: boolean;
}

export interface VoiceSessionSnapshot {
  state: VoiceRecordingState;
  durationMs: number;
  levels: number[];
  target: VoiceTarget | null;
  error: string | null;
  sendingPending?: boolean;
  failedJobs: readonly FailedTranscriptionView[];
}

export function voiceScopeKey(target: { kind: string; threadId?: string | null; projectId?: string | null } | null | undefined): string {
  if (!target) return "";
  return target.kind === "thread" ? `thread:${target.threadId ?? ""}` : `new-thread:${target.projectId ?? ""}`;
}

export function failedItemMatches(
  item: { composerKey: string | null; scopeKey: string },
  place: { composerKey?: string | null; scopeKey: string },
): boolean {
  if (item.composerKey && place.composerKey) return item.composerKey === place.composerKey;
  return item.scopeKey === place.scopeKey;
}

interface FailedTranscription {
  id: number;
  scopeKey: string;
  composerKey: string | null;
  target: VoiceTarget | null;
  destination: ComposerDestination | null;
  audioBlob: Blob;
  mimeType: string;
  filename: string;
  durationMs: number;
  error: string;
  createdAt: number;
  sendPending: boolean;
  passiveAutoSend: boolean;
  customTranscribeFn?: TranscribeFunction;
}

function buildDownloadFilename(createdAt: number, originalFilename: string): string {
  const dot = originalFilename.lastIndexOf(".");
  const ext = dot !== -1 ? originalFilename.slice(dot + 1) : "webm";
  const d = new Date(createdAt);
  const pad = (n: number) => String(n).padStart(2, "0");
  const stamp = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}`;
  return `voice-${stamp}.${ext}`;
}

export type TranscribeFunction = (args: {
  audioBase64: string;
  mimeType: string;
  filename: string;
  prompt?: string | null;
  threadId?: string;
  projectId?: string;
  threadTitle?: string;
  uiLanguage?: string;
}) => Promise<{ ok: boolean; text: string; rawText?: string; error: string | null }>;

export type StopAndTranscribeOptions =
  | TranscribeFunction
  | {
      transcribeFn?: TranscribeFunction;
      forceSend?: boolean;
    };

// Лимиты схемы transcribeAudio на сервере: id до 200, заголовок до 500 (берём 400, как контекст треда).
function threadContextFields(target: VoiceTarget | null) {
  return {
    ...(target?.threadId ? { threadId: target.threadId.slice(0, 200) } : {}),
    ...(target?.projectId ? { projectId: target.projectId.slice(0, 200) } : {}),
    ...(target?.threadTitle ? { threadTitle: target.threadTitle.slice(0, 400) } : {}),
  };
}

function resolveAudioMimeType(): string {
  if (typeof MediaRecorder === "undefined") {
    return "audio/webm";
  }
  const candidates = [
    "audio/webm;codecs=opus",
    "audio/webm",
    "audio/mp4",
    "audio/ogg;codecs=opus",
    "audio/wav",
  ];
  for (const candidate of candidates) {
    if (MediaRecorder.isTypeSupported(candidate)) {
      return candidate;
    }
  }
  return "audio/webm";
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const dataUrl = reader.result as string;
      const commaIndex = dataUrl.indexOf(",");
      if (commaIndex !== -1) {
        resolve(dataUrl.slice(commaIndex + 1));
      } else {
        resolve(dataUrl);
      }
    };
    reader.onerror = () => reject(reader.error ?? new Error("Failed to read audio blob"));
    reader.readAsDataURL(blob);
  });
}

function getDraftStorageKeys(target: VoiceTarget): string[] {
  const keys: string[] = [];
  if (target.kind === "new-thread") {
    keys.push("bb.promptbox.contents-draft-3");
  } else if (target.threadId) {
    if (target.projectId) {
      keys.push(
        `bb.promptbox.contents-${encodeURIComponent(target.projectId)}-${encodeURIComponent(target.threadId)}-3`,
      );
    }
    if (typeof window !== "undefined") {
      for (let i = 0; i < window.localStorage.length; i++) {
        const k = window.localStorage.key(i);
        if (
          k &&
          k.startsWith("bb.promptbox.contents-") &&
          k.includes(target.threadId) &&
          !keys.includes(k)
        ) {
          keys.push(k);
        }
      }
    }
    keys.push(`bb.promptbox.contents--${encodeURIComponent(target.threadId)}-3`);
  }
  return keys;
}

export class GlobalVoiceSession {
  // Кэшированный неизменяемый снапшот — критически важен для стабильности useSyncExternalStore в React!
  private snapshot: VoiceSessionSnapshot = {
    state: "idle",
    durationMs: 0,
    levels: [0, 0, 0, 0, 0],
    target: null,
    error: null,
    failedJobs: [],
  };

  private startedAtMs: number | null = null;
  private mediaStream: MediaStream | null = null;
  private mediaRecorder: MediaRecorder | null = null;
  private recordedChunks: Blob[] = [];
  private mimeType: string = "audio/webm";
  private recordingGeneration = 0;
  private behavior: DictationBehavior = readDictationBehavior();
  private silence: SilenceState | null = null;
  private autoStopSuppressed: () => boolean = () => false;
  private finalAbort: AbortController | null = null;
  private composerDestination: ComposerDestination | null = null;
  private forceSendPending = false;
  private failedJobs: FailedTranscription[] = [];
  private nextFailedId = 1;

  private audioContext: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private timeData: Uint8Array<ArrayBuffer> | null = null;
  private frequencyData: Uint8Array<ArrayBuffer> | null = null;

  private timerInterval: number | null = null;
  private animationFrame: number | null = null;
  private wakeLockSentinel: { release: () => Promise<void> } | null = null;

  private transcribeFn: TranscribeFunction | null = null;
  private navigateFn: ((threadId?: string) => void) | null = null;

  private listeners = new Set<() => void>();

  public subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  public getSnapshot = (): VoiceSessionSnapshot => {
    return this.snapshot;
  };

  private updateSnapshot(patch: Partial<VoiceSessionSnapshot>) {
    this.snapshot = { ...this.snapshot, ...patch };
    for (const listener of this.listeners) {
      listener();
    }
  }

  public getMediaStream = (): MediaStream | null => {
    return this.mediaStream;
  };

  public getAnalyser = (): AnalyserNode | null => {
    return this.analyser;
  };

  private isResumingAudio = false;

  public resumeAudioContext = (): void => {
    if (this.audioContext && this.audioContext.state === "suspended" && !this.isResumingAudio) {
      this.isResumingAudio = true;
      void this.audioContext.resume().finally(() => {
        this.isResumingAudio = false;
      });
    }
  };

  public getDurationMs = (): number => {
    if (this.startedAtMs !== null) {
      return Date.now() - this.startedAtMs;
    }
    return this.snapshot.durationMs;
  };

  public getAudioAmplitude = (): number => {
    if (this.audioContext && this.audioContext.state === "suspended") {
      this.resumeAudioContext();
    }
    if (!this.analyser || !this.timeData) return 0.08;
    this.analyser.getByteTimeDomainData(this.timeData);
    let sumSquares = 0;
    const len = this.timeData.length;
    for (let i = 0; i < len; i++) {
      const centered = ((this.timeData[i] ?? 128) - 128) / 128;
      sumSquares += centered * centered;
    }
    const rms = Math.sqrt(sumSquares / len);
    const boosted = Math.max(0, rms - 0.005) * 8;
    return Math.min(1, Math.max(0.08, boosted ** 0.65));
  };

  /** Пока возвращает true (например, клавиша диктовки зажата), тишина запись не останавливает. */
  public setAutoStopSuppressor(fn: () => boolean) {
    this.autoStopSuppressed = fn;
  }

  private readRms(): number {
    if (!this.analyser || !this.timeData) return 0;
    this.analyser.getByteTimeDomainData(this.timeData);
    let sumSquares = 0;
    for (let i = 0; i < this.timeData.length; i++) {
      const centered = ((this.timeData[i] ?? 128) - 128) / 128;
      sumSquares += centered * centered;
    }
    return Math.sqrt(sumSquares / this.timeData.length);
  }

  private checkSilence(now: number) {
    if (!this.silence) return;
    const step = silenceStep(this.silence, this.readRms(), now, this.behavior.silenceStopSeconds);
    this.silence = step.state;
    if (step.stop && !this.autoStopSuppressed()) {
      this.silence = null;
      void this.stopAndTranscribe();
    }
  }

  public setTranscribeFn(fn: TranscribeFunction | null) {
    this.transcribeFn = fn;
  }

  public setNavigateFn(fn: ((threadId?: string) => void) | null) {
    this.navigateFn = fn;
  }

  public updateTargetTitle(title: string) {
    if (this.snapshot.target && !this.snapshot.target.threadTitle) {
      this.updateSnapshot({
        target: { ...this.snapshot.target, threadTitle: title },
      });
    }
  }

  public async startRecording(target: VoiceTarget, composer?: PluginComposerApi): Promise<boolean> {
    if (this.snapshot.state === "recording" || this.snapshot.state === "transcribing") {
      return false;
    }

    const generation = ++this.recordingGeneration;
    this.behavior = readDictationBehavior();
    this.forceSendPending = false;
    this.composerDestination = composer
      ? captureDestinationFromComposer(composer)
      : captureComposerDestination(target);
    if (this.composerDestination) manualImprovement.clear(this.composerDestination.key);
    this.recordedChunks = [];
    this.updateSnapshot({
      state: "recording",
      target,
      durationMs: 0,
      levels: [0, 0, 0, 0, 0],
      error: null,
      sendingPending: false,
    });

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });

      if (generation !== this.recordingGeneration) {
        for (const track of stream.getTracks()) track.stop();
        return false;
      }

      this.mediaStream = stream;
      this.mimeType = resolveAudioMimeType();

      try {
        const AudioContextClass =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        if (AudioContextClass) {
          const audioCtx = new AudioContextClass();
          this.audioContext = audioCtx;
          if (audioCtx.state === "suspended") {
            void audioCtx.resume();
          }
          const source = audioCtx.createMediaStreamSource(stream);
          const analyser = audioCtx.createAnalyser();
          analyser.fftSize = 256;
          analyser.smoothingTimeConstant = 0.5;
          source.connect(analyser);
          this.analyser = analyser;
          this.timeData = new Uint8Array(new ArrayBuffer(analyser.fftSize));
          this.frequencyData = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount));
        }
      } catch {}

      const recorder = new MediaRecorder(stream, { mimeType: this.mimeType });
      this.mediaRecorder = recorder;

      recorder.ondataavailable = (event: BlobEvent) => {
        if (generation !== this.recordingGeneration || this.mediaRecorder !== recorder) return;
        if (event.data && event.data.size > 0) {
          this.recordedChunks.push(event.data);
        }
      };

      recorder.onerror = () => {
        if (generation !== this.recordingGeneration || this.mediaRecorder !== recorder) return;
        const msg = words().voice.micError;
        this.notifyError(msg);
        this.cleanupAudio();
        this.updateSnapshot({ state: "idle", error: msg });
      };

      recorder.start(250);

      this.startedAtMs = Date.now();
      this.silence = createSilenceState(this.startedAtMs);

      this.timerInterval = window.setInterval(() => {
        if (this.startedAtMs !== null) {
          let nextLevels = this.snapshot.levels;
          if (this.analyser && this.frequencyData) {
            this.analyser.getByteFrequencyData(this.frequencyData);
            const binCount = this.analyser.frequencyBinCount;
            const step = Math.floor(binCount / 5);
            const levels: number[] = [];
            for (let i = 0; i < 5; i++) {
              let sum = 0;
              let count = 0;
              for (let j = i * step; j < (i + 1) * step && j < binCount; j++) {
                sum += this.frequencyData[j] ?? 0;
                count++;
              }
              const avg = count > 0 ? sum / count : 0;
              levels.push(Math.min(1, Math.max(0, avg / 220)));
            }
            nextLevels = levels;
          }
          this.updateSnapshot({
            durationMs: Date.now() - this.startedAtMs,
            levels: nextLevels,
          });
          this.checkSilence(Date.now());
        }
      }, 200);

      if ("wakeLock" in navigator && document.visibilityState === "visible") {
        try {
          (navigator as unknown as { wakeLock: { request: (type: string) => Promise<unknown> } }).wakeLock
            .request("screen")
            .then((sentinel) => {
              const lock = sentinel as { release: () => Promise<void> };
              if (generation !== this.recordingGeneration) {
                void lock.release().catch(() => {});
              } else {
                this.wakeLockSentinel = lock;
              }
            })
            .catch(() => {});
        } catch {}
      }

      return true;
    } catch (err) {
      if (generation !== this.recordingGeneration) return false;
      this.cleanupAudio();
      let errorMsg = words().voice.micFailed;
      if (err instanceof DOMException) {
        if (err.name === "NotAllowedError" || err.name === "SecurityError") {
          errorMsg = words().voice.micDenied;
        } else if (err.name === "NotFoundError") {
          errorMsg = words().voice.micNotFound;
        } else {
          errorMsg = err.message || errorMsg;
        }
      } else {
        errorMsg = err instanceof Error ? err.message : String(err);
      }
      this.updateSnapshot({ state: "idle", error: errorMsg });
      this.notifyError(errorMsg);
      return false;
    }
  }

  /** Ключ SDK-композера, в который попадёт текст текущей сессии. */
  public getComposerKey(): string | null {
    return this.composerDestination?.key ?? null;
  }

  // Общий механизм «отправить после распознавания»: Enter во время распознавания
  // взводит этот флаг, а Enter при удержании Пробела передаёт forceSend в stopAndTranscribe.
  public requestSendAfterTranscription(): boolean {
    // Без захваченного композера отправить нечего: не обещаем отправку в плашке.
    if (this.snapshot.state !== "transcribing" || !this.composerDestination) {
      return false;
    }
    this.forceSendPending = true;
    this.updateSnapshot({ sendingPending: true });
    return true;
  }

  public getFailedJobs = (): readonly FailedTranscriptionView[] => this.snapshot.failedJobs;

  private publishFailedJobs() {
    this.updateSnapshot({
      failedJobs: this.failedJobs.map(({ id, scopeKey, composerKey, target, error, durationMs, audioBlob, filename, mimeType, createdAt, sendPending }) => ({
        id,
        scopeKey,
        composerKey,
        target,
        error,
        durationMs,
        sizeBytes: audioBlob.size,
        filename,
        mimeType,
        createdAt,
        sendPending,
      })),
    });
  }

  private recordFailedTranscription(
    target: VoiceTarget | null,
    destination: ComposerDestination | null,
    blob: Blob,
    mimeType: string,
    filename: string,
    durationMs: number,
    error: string,
    sendPending: boolean,
    passiveAutoSend: boolean,
    customTranscribeFn?: TranscribeFunction,
  ) {
    const item: FailedTranscription = {
      id: this.nextFailedId++,
      scopeKey: destination ? voiceScopeKey(destination.composer.scope) : voiceScopeKey(target),
      composerKey: destination?.key ?? null,
      target,
      destination,
      audioBlob: blob,
      mimeType,
      filename,
      durationMs,
      error,
      createdAt: Date.now(),
      sendPending,
      passiveAutoSend,
      customTranscribeFn,
    };
    this.failedJobs.push(item);
    this.publishFailedJobs();

    const composers = manualImprovement.getComposers();
    const bannerVisible = Boolean(
      destination &&
      composers.includes(destination.composer) &&
      currentComposerRoute() === destination.route,
    );
    if (!bannerVisible) {
      const chatName = target?.threadTitle || (target?.kind === "new-thread" ? words().voice.newChat : words().voice.chat);
      this.notifyError(target ? words().voice.failedInChat(chatName, error) : error);
    }
  }

  public async retryFailedTranscription(id: number, composer?: PluginComposerApi): Promise<boolean> {
    if (this.snapshot.state === "recording" || this.snapshot.state === "transcribing") {
      return false;
    }
    const item = this.failedJobs.find((entry) => entry.id === id);
    if (!item) return false;

    const destination = composer
      ? captureDestinationFromComposer(composer)
      : (item.destination && manualImprovement.getComposers().includes(item.destination.composer)
          ? item.destination
          : (item.target ? captureComposerDestination(item.target) : null) ?? item.destination);

    this.failedJobs = this.failedJobs.filter((entry) => entry.id !== id);
    this.publishFailedJobs();

    const generation = ++this.recordingGeneration;
    this.composerDestination = destination;
    this.forceSendPending = item.sendPending;
    this.updateSnapshot({
      state: "transcribing",
      target: item.target,
      error: null,
      sendingPending: item.sendPending,
    });

    await this.runTranscription(
      generation,
      item.target,
      destination,
      item.audioBlob,
      item.mimeType,
      item.filename,
      item.durationMs,
      item.sendPending,
      item.passiveAutoSend,
      item.customTranscribeFn,
    );
    return true;
  }

  public downloadFailedTranscription(id: number): boolean {
    const item = this.failedJobs.find((entry) => entry.id === id);
    if (!item || typeof document === "undefined" || typeof URL === "undefined" || typeof URL.createObjectURL !== "function") {
      return false;
    }
    const url = URL.createObjectURL(item.audioBlob);
    const link = document.createElement("a");
    link.href = url;
    link.download = buildDownloadFilename(item.createdAt, item.filename);
    link.rel = "noopener";
    link.style.display = "none";
    document.body.appendChild(link);
    try {
      link.click();
    } finally {
      link.remove();
      setTimeout(() => {
        try {
          URL.revokeObjectURL(url);
        } catch {}
      }, 1000);
    }
    return true;
  }

  public dismissFailedTranscription(id: number): void {
    const before = this.failedJobs.length;
    this.failedJobs = this.failedJobs.filter((entry) => entry.id !== id);
    if (this.failedJobs.length !== before) this.publishFailedJobs();
  }

  private async runTranscription(
    transcriptionGeneration: number,
    currentTarget: VoiceTarget | null,
    destination: ComposerDestination | null,
    blob: Blob,
    mimeType: string,
    filename: string,
    durationMs: number,
    explicitForceSend: boolean,
    passiveAutoSend: boolean,
    customTranscribeFn?: TranscribeFunction,
  ): Promise<void> {
    try {
      const audioBase64 = await blobToBase64(blob);
      if (transcriptionGeneration !== this.recordingGeneration) return;

      const controller = new AbortController();
      this.finalAbort = controller;
      const fn =
        customTranscribeFn ||
        this.transcribeFn ||
        (async (data) => {
          const timer = setTimeout(() => controller.abort(), 60_000);
          try {
            const res = await fetch("/api/v1/plugins/voice-input/rpc/transcribeAudio", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(data),
              signal: controller.signal,
            });
            const rawJson: unknown = await res.json();
            if (rawJson && typeof rawJson === "object" && "result" in rawJson) {
              return (rawJson as { result: { ok: boolean; text: string; error: string | null } }).result;
            }
            return rawJson as { ok: boolean; text: string; error: string | null };
          } finally {
            clearTimeout(timer);
          }
        });

      const rawResult: unknown = await fn({
        audioBase64,
        mimeType,
        filename,
        // Черновик нужен только контексту ИИ-редактуры: подсказку распознаванию машина
        // строит из словаря, а не из этого поля.
        prompt: isAiPassContextDraftEnabled() ? currentTarget?.promptContext ?? null : null,
        // Поля треда нужны только контексту ИИ-редактуры; без него их не отправляем.
        ...(isAiPassThreadContextEnabled() ? threadContextFields(currentTarget) : {}),
        uiLanguage: frontendLanguage(),
      });

      if (transcriptionGeneration !== this.recordingGeneration) return;

      const payload: Record<string, unknown> =
        rawResult && typeof rawResult === "object" && "result" in rawResult && (rawResult as any).result && typeof (rawResult as any).result === "object"
          ? ((rawResult as any).result as Record<string, unknown>)
          : rawResult && typeof rawResult === "object"
            ? (rawResult as Record<string, unknown>)
            : {};

      const isOk = payload.ok === true;
      const text = String(payload.text ?? "").trim();
      const errorMessage =
        typeof payload.error === "string"
          ? payload.error
          : payload.error && typeof payload.error === "object" && "message" in payload.error
            ? String((payload.error as { message: unknown }).message)
            : null;

      const finalForceSend = Boolean(explicitForceSend || this.forceSendPending);
      this.forceSendPending = false;
      this.finalAbort = null;
      this.updateSnapshot({ state: "idle", target: null, sendingPending: false });

      if (!isOk || !text) {
        this.recordFailedTranscription(
          currentTarget,
          destination,
          blob,
          mimeType,
          filename,
          durationMs,
          errorMessage || words().voice.notRecognized,
          finalForceSend,
          passiveAutoSend,
          customTranscribeFn,
        );
        return;
      }

      await this.deliverTranscript(
        text,
        currentTarget,
        typeof payload.rawText === "string" ? payload.rawText : text,
        destination,
        finalForceSend || passiveAutoSend,
        () => transcriptionGeneration === this.recordingGeneration,
        finalForceSend,
      );
    } catch (err) {
      if (transcriptionGeneration !== this.recordingGeneration) return;
      const finalForceSend = Boolean(explicitForceSend || this.forceSendPending);
      this.finalAbort = null;
      this.forceSendPending = false;
      this.updateSnapshot({ state: "idle", target: null, sendingPending: false });
      const msg =
        err instanceof DOMException && err.name === "AbortError"
          ? words().voice.timeout
          : err instanceof Error
            ? err.message
            : String(err);
      this.recordFailedTranscription(
        currentTarget,
        destination,
        blob,
        mimeType,
        filename,
        durationMs,
        msg,
        finalForceSend,
        passiveAutoSend,
        customTranscribeFn,
      );
    }
  }

  public async stopAndTranscribe(options?: StopAndTranscribeOptions): Promise<void> {
    if (this.snapshot.state !== "recording") {
      return;
    }

    const customTranscribeFn = typeof options === "function" ? options : options?.transcribeFn;
    const explicitForceSend = typeof options === "object" && options !== null && options.forceSend === true;

    const currentTarget = this.snapshot.target;
    const recorder = this.mediaRecorder;
    const duration = this.getDurationMs();
    const generation = this.recordingGeneration;
    const destination = this.composerDestination;
    const settings = getDictationSettings();
    const passiveAutoSend =
      settings.ready &&
      this.behavior.autoSend &&
      !(settings.aiPassEnabled && (settings.aiPassTrigger === "manual" || settings.aiPassMode === "intent"));

    this.forceSendPending = explicitForceSend;
    this.updateSnapshot({ state: "transcribing", sendingPending: explicitForceSend });

    await new Promise<void>((resolve) => {
      if (!recorder || recorder.state === "inactive") {
        resolve();
        return;
      }
      let finished = false;
      const finish = () => {
        if (!finished) {
          finished = true;
          clearTimeout(safetyTimer);
          resolve();
        }
      };
      const safetyTimer = setTimeout(finish, 1500);
      recorder.onstop = finish;
      try {
        recorder.stop();
      } catch {
        finish();
      }
    });

    if (generation !== this.recordingGeneration) return;
    this.cleanupAudio();
    const transcriptionGeneration = this.recordingGeneration;

    if (duration < 500 || this.recordedChunks.length === 0) {
      this.forceSendPending = false;
      this.updateSnapshot({ state: "idle", target: null, sendingPending: false });
      this.notifyError(words().voice.tooShort);
      return;
    }

    const blob = new Blob(this.recordedChunks, { type: this.mimeType });
    this.recordedChunks = [];
    const ext = this.mimeType.includes("mp4")
      ? "m4a"
      : this.mimeType.includes("ogg")
        ? "ogg"
        : "webm";

    await this.runTranscription(
      transcriptionGeneration,
      currentTarget,
      destination,
      blob,
      this.mimeType,
      `recording.${ext}`,
      duration,
      explicitForceSend,
      passiveAutoSend,
      customTranscribeFn,
    );
  }

  private notifyConfirmation(message: string) {
    if (getDictationSettings().showDictationConfirmation) toast.success(message);
  }

  private notifyError(message: string) {
    if (getDictationSettings().showDictationErrors) toast.error(message);
  }

  private persistDraftText(target: VoiceTarget, nextText: string) {
    const storageKeys = getDraftStorageKeys(target);
    for (const storageKey of storageKeys) {
      let draft: { text: string; attachments: unknown[]; mentions?: unknown[] } = {
        text: "",
        attachments: [],
      };
      try {
        const raw = window.localStorage.getItem(storageKey);
        if (raw) draft = JSON.parse(raw);
      } catch {}

      draft.text = nextText;

      try {
        window.localStorage.setItem(storageKey, JSON.stringify(draft));
        window.dispatchEvent(
          new StorageEvent("storage", {
            key: storageKey,
            newValue: JSON.stringify(draft),
          }),
        );
      } catch {}
    }
  }

  private persistDraftInsert(target: VoiceTarget, transcript: string, offsetHint: number | null) {
    const storageKeys = getDraftStorageKeys(target);
    for (const storageKey of storageKeys) {
      let draft: { text: string; attachments: unknown[]; mentions?: unknown[] } = {
        text: "",
        attachments: [],
      };
      try {
        const raw = window.localStorage.getItem(storageKey);
        if (raw) draft = JSON.parse(raw);
      } catch {}

      const existing = typeof draft.text === "string" ? draft.text : "";
      const offset =
        offsetHint === null ? existing.length : Math.max(0, Math.min(offsetHint, existing.length));
      draft.text = insertIntoDraftText(existing, transcript, offset).text;

      try {
        window.localStorage.setItem(storageKey, JSON.stringify(draft));
        window.dispatchEvent(
          new StorageEvent("storage", {
            key: storageKey,
            newValue: JSON.stringify(draft),
          }),
        );
      } catch {}
    }
  }

  private async deliverTranscript(text: string, target: VoiceTarget | null, rawText: string = text,
    destination: ComposerDestination | null = null, autoSend = false, isCurrent: () => boolean = () => true,
    forceSend = false) {
    if (!target || !isCurrent()) return;

    if (destination) {
      const offset = currentComposerRoute() === destination.route
        ? resolveComposerInsertOffset(destination.composer.draft.text.length) : null;
      const delivered = await deliverToComposer(destination, text, rawText,
        { offset, autoSend, track: manualEditingEnabled(), isCurrent, canAutoSend: () => {
          if (forceSend) return true;
          const settings = getDictationSettings();
          return settings.ready && this.behavior.autoSend && !(settings.aiPassEnabled &&
            (settings.aiPassTrigger === "manual" || settings.aiPassMode === "intent"));
        } });
      if (isCurrent()) {
        if (delivered) this.notifyConfirmation(words().voice.pasted);
        else this.notifyError(words().voice.destinationChanged);
      }
      return;
    }
    if (target.kind === "new-thread" && target.originPath && currentComposerRoute() !== target.originPath) {
      this.notifyError(words().voice.destinationChanged);
      return;
    }

    if (manualEditingEnabled()) {
      const scope = target.kind === "thread" ? `thread:${target.threadId}` : `new-thread:${target.projectId ?? ""}`;
      const onTarget = target.kind === "thread" && target.threadId
        ? window.location.pathname.includes(target.threadId) : !window.location.pathname.includes("/threads/");
      const targetEditor = onTarget ? findComposerEditor() : null;
      const offset = targetEditor ? resolveComposerInsertOffset(getComposerPlainText(targetEditor).length) : null;
      const insertion = manualImprovement.insertDictation(scope, text, rawText, offset);
      if (insertion === "blocked") {
        this.notifyError(words().improvement.mentions);
        return;
      }
      if (insertion) {
        this.notifyConfirmation(words().voice.pasted);
        return;
      }
      this.deliverManualTranscript(text, rawText, target);
      return;
    }

    const isInTarget = () => target.originPath ? currentComposerRoute() === target.originPath
      : target.kind === "thread" && target.threadId
        ? window.location.pathname.split("/").includes(target.threadId)
        : !window.location.pathname.includes("/threads/");
    const isCurrentlyInTarget = isInTarget();

    const editor = isCurrentlyInTarget ? findComposerEditor() : null;
    const liveText = editor ? getComposerPlainText(editor) : "";
    const offset = isCurrentlyInTarget
      ? resolveComposerInsertOffset(liveText.length)
      : getRememberedComposerCaret();

    if (!isCurrentlyInTarget) {
      this.persistDraftInsert(target, text, offset);

      const targetName = target.threadTitle || words().voice.originChat;
      this.notifyConfirmation(words().voice.movedToChat(targetName));

      if (target.originPath) {
        window.history.pushState(null, "", target.originPath);
        window.dispatchEvent(new PopStateEvent("popstate"));
      } else if (target.kind === "thread" && target.threadId) {
        if (this.navigateFn) {
          this.navigateFn(target.threadId);
        } else {
          window.location.href = `/threads/${target.threadId}`;
        }
      } else if (target.kind === "new-thread") {
        if (this.navigateFn) {
          this.navigateFn();
        } else {
          window.location.href = `/`;
        }
      }

      setTimeout(() => {
        if (!isCurrent() || !isInTarget()) return;
        const nextEditor = findComposerEditor();
        if (!nextEditor) return;
        const currentContent = getComposerPlainText(nextEditor);
        if (currentContent.includes(text)) return;
        insertTranscriptAtCaret(nextEditor, text, resolveComposerInsertOffset(currentContent.length));
      }, 350);
    } else {
      if (editor) {
        const inserted = insertTranscriptAtCaret(editor, text, offset ?? liveText.length);
        this.persistDraftText(target, inserted.text);
      } else {
        this.persistDraftInsert(target, text, offset);
      }
      this.notifyConfirmation(words().voice.pasted);
    }
  }

  /** Safe legacy-DOM fallback when the destination composer is not mounted yet. */
  private deliverManualTranscript(text: string, rawText: string, target: VoiceTarget) {
    const onTarget = () => target.kind === "thread" && target.threadId
      ? window.location.pathname.includes(target.threadId) : !window.location.pathname.includes("/threads/");
    const editor = onTarget() ? findComposerEditor() : null;
    const offset = editor ? resolveComposerInsertOffset(getComposerPlainText(editor).length) : getRememberedComposerCaret();
    if (editor) {
      const before = getComposerPlainText(editor);
      const planned = insertIntoDraftText(before, text, offset ?? before.length);
      insertTranscriptAtCaret(editor, text, planned.offset);
      this.persistDraftText(target, planned.text);
      this.rememberManualTranscript(target, text, rawText, planned.text, planned.offset, planned.piece);
      this.notifyConfirmation(words().voice.pasted);
      return;
    }
    const key = getDraftStorageKeys(target)[0];
    let before = "";
    try {
      const saved = key ? JSON.parse(window.localStorage.getItem(key) ?? "null") : null;
      if (typeof saved?.text === "string") before = saved.text;
    } catch {}
    const planned = insertIntoDraftText(before, text, offset ?? before.length);
    this.persistDraftInsert(target, text, offset);
    this.rememberManualTranscript(target, text, rawText, planned.text, planned.offset, planned.piece);
    if (!onTarget()) {
      if (target.originPath) {
        window.history.pushState(null, "", target.originPath);
        window.dispatchEvent(new PopStateEvent("popstate"));
      } else if (this.navigateFn) this.navigateFn(target.threadId);
      else window.location.href = target.threadId ? `/threads/${target.threadId}` : "/";
    }
    // The composer observer adopts only this exact persisted draft on mount;
    // no delayed insertion into whichever editor happens to be visible.
    this.notifyConfirmation(words().voice.pasted);
  }

  private rememberManualTranscript(target: VoiceTarget, text: string, rawText: string, draft: string, offset: number, piece: string) {
    const scope = target.kind === "thread" ? `thread:${target.threadId}` : `new-thread:${target.projectId ?? ""}`;
    const from = offset + (piece.startsWith(" ") ? 1 : 0);
    manualImprovement.remember(scope, draft, from, from + text.trim().length, rawText);
  }

  public cancelRecording() {
    this.finalAbort?.abort();
    this.finalAbort = null;
    this.forceSendPending = false;
    this.cleanupAudio();
    this.recordedChunks = [];
    this.failedJobs = [];
    this.updateSnapshot({ state: "idle", target: null, error: null, sendingPending: false, failedJobs: [] });
  }

  public setBehavior(behavior: DictationBehavior) {
    this.behavior = behavior;
  }

  private cleanupAudio() {
    this.silence = null;
    this.recordingGeneration += 1;
    const recorder = this.mediaRecorder;
    this.mediaRecorder = null;
    if (recorder) {
      // Cancelled recorders must not append their final chunks to another session.
      recorder.ondataavailable = null;
      recorder.onerror = null;
      recorder.onstop = null;
      if (recorder.state !== "inactive") {
        try {
          recorder.stop();
        } catch {}
      }
    }
    if (this.timerInterval !== null) {
      window.clearInterval(this.timerInterval);
      this.timerInterval = null;
    }
    if (this.animationFrame !== null) {
      window.cancelAnimationFrame(this.animationFrame);
      this.animationFrame = null;
    }
    if (this.wakeLockSentinel) {
      void this.wakeLockSentinel.release().catch(() => {});
      this.wakeLockSentinel = null;
    }
    if (this.audioContext) {
      try {
        void this.audioContext.close();
      } catch {}
      this.audioContext = null;
    }
    this.analyser = null;
    this.timeData = null;
    this.frequencyData = null;

    if (this.mediaStream) {
      for (const track of this.mediaStream.getTracks()) {
        try {
          track.stop();
        } catch {}
      }
      this.mediaStream = null;
    }
    this.startedAtMs = null;
  }
}

// Единый глобальный инстанс на страницу
export const globalVoiceSession = new GlobalVoiceSession();
