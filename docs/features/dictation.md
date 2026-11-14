---
title: Dictation
type: component
created: 2026-10-01
updated: 2026-11-14
status: active
confidence: medium
tags: [dictation, browser, composer]
sources:
  - src/frontend/voice-interceptor.ts
  - src/frontend/global-voice-session.ts
  - src/frontend/recorder-lifecycle.ts
  - src/frontend/composer-delivery.ts
  - src/frontend/dictation-behavior.ts
  - src/frontend/dictation-settings.ts
  - src/frontend/manual-improvement.ts
  - src/frontend/hotkey.ts
  - src/settings-store.ts
  - src/frontend/composer-insert.ts
  - app.tsx
  - server.ts
---
# Dictation

TL;DR: Dictation captures microphone audio in a page-level session, sends it to the configured recognition host, then inserts the transcript into the captured BB composer destination or persisted draft and optionally submits unchanged drafts (`src/frontend/global-voice-session.ts:111-172`, `src/frontend/global-voice-session.ts:583-686`, `src/frontend/composer-delivery.ts:26-69`).

## Purpose

Dictation adds a recording panel and hotkey control to BB's composer. The singleton session survives composer unmounts and page navigation because it is created at module scope (`src/frontend/global-voice-session.ts:1-3`, `src/frontend/global-voice-session.ts:784-785`), and `mountRecorderLifecycle` ensures the interceptor and server AI settings remain active even across unmount/remount cycles (`src/frontend/recorder-lifecycle.ts:9-39`).

## How it works

1. `mountRecorderLifecycle` increments an active counter on mount, installs `mountVoiceInputInterceptor` once, and loads server AI-pass settings into memory (`src/frontend/recorder-lifecycle.ts:9-39`, `src/frontend/dictation-settings.ts:54-66`).
2. `mountVoiceInputInterceptor` listens for composer microphone events; `findVoiceButton` requires a voice label, data attribute, or microphone SVG inside a prompt box (`src/frontend/voice-interceptor.ts:32-103`, `src/frontend/voice-interceptor.ts:196-284`).
3. A click or configured key captures the target thread/new-thread route, composer caret, composer SDK handle snapshot (`captureComposerDestination`), and up to 500 characters of prompt context (`src/frontend/voice-interceptor.ts:105-155`, `src/frontend/composer-delivery.ts:16-23`, `src/frontend/global-voice-session.ts:255-260`).
4. The global session increments `recordingGeneration`, asks for microphone access, and records with `MediaRecorder`; supported MIME types are tried in WebM/Opus, WebM, MP4, Ogg/Opus, WAV order (`src/frontend/global-voice-session.ts:47-64`, `src/frontend/global-voice-session.ts:250-335`).
5. A 200 ms sampler computes audio RMS and feeds `silenceStep`; when `silenceStopSeconds > 0`, detected speech arms automatic stop unless suppressed by holding push-to-talk (`src/frontend/dictation-behavior.ts:46-85`, `src/frontend/global-voice-session.ts:213-232,353`, `src/frontend/voice-interceptor.ts:291`).
6. A stop action waits for recorder stop or a 1.5-second safety timer, encodes audio as base64, and calls the injected transcribe function or plugin RPC (`src/frontend/global-voice-session.ts:395-476`).
7. On success, if `captureComposerDestination` captured a live composer handle, `deliverToComposer` inserts into that handle, optionally remembers the fragment for [manual Improve/Undo](intent-postprocessing.md), and auto-submits when safe (`src/frontend/composer-delivery.ts:26-69`, `src/frontend/global-voice-session.ts:587-600`). Otherwise fallback delivery calls `persistDraftInsert` / `persistDraftText` (`src/frontend/global-voice-session.ts:638-689`) to update BB's `localStorage` draft (`src/frontend/global-voice-session.ts:528-581`) and navigates back (`src/frontend/global-voice-session.ts:644-671`).
8. Audio tracks, timers, the analyser, and the wake lock are released on completion or cancellation (`src/frontend/global-voice-session.ts:722-781`).

### Global session states and outcomes

`GlobalVoiceSession` owns one cached snapshot (`idle`, `recording`, `transcribing`, or `error`), media resources, target, generation counter (`recordingGeneration`), captured composer destination, and subscribers. `startRecording` refuses while recording/transcribing; otherwise it increments `recordingGeneration`, captures the composer destination, resets chunks, and asks for microphone access. Stale callbacks from superseded generations release locks/tracks and exit without mutating state. Permission or recorder failures clean resources, set an error, and return to idle. `stopAndTranscribe` only acts from recording, waits for recorder stop or 1.5 seconds, then rejects captures under 500 ms or without chunks. It calls an injected transcriber when available, otherwise the browser RPC with a 60-second abort; successful non-empty text goes to transcript delivery (`deliverTranscript`), while a failed/empty response or exception returns idle and shows an error toast (`src/frontend/global-voice-session.ts:111-172`, `src/frontend/global-voice-session.ts:250-393`, `src/frontend/global-voice-session.ts:395-526`, `src/frontend/global-voice-session.ts:583-686`).

### Session lifecycle, modes, and outcomes

1. `GlobalVoiceSession` keeps a cached snapshot and media state; subscribers receive a new snapshot when `updateSnapshot` shallow-merges a patch. `startRecording` refuses while already recording or transcribing, increments `recordingGeneration`, captures `composerDestination`, clears chunks, and exposes the recording state before requesting microphone access (`src/frontend/global-voice-session.ts:111-172`, `src/frontend/global-voice-session.ts:250-265`).
2. A successful microphone request configures noise/echo processing, chooses the first supported recorder MIME type, creates an optional analyser, starts `MediaRecorder` in 250 ms chunks, and updates elapsed time, five frequency levels, and silence detection every 200 ms (`src/frontend/global-voice-session.ts:266-355`, `src/frontend/global-voice-session.ts:213-232`). Screen wake lock is requested only while the page is visible and support is present; late wake-lock resolution for a stale generation releases the sentinel immediately (`src/frontend/global-voice-session.ts:357-371`).
3. A recorder error releases audio resources, sets an error and returns to idle. A rejected microphone request also returns false and idle; `NotAllowedError`/`SecurityError` maps to permission denied, `NotFoundError` maps to microphone missing, and other errors use their message (`src/frontend/global-voice-session.ts:320-335`, `src/frontend/global-voice-session.ts:374-392`).
4. `stopAndTranscribe` acts only from recording, captures the current `recordingGeneration`, `destination`, and `autoSend` eligibility, switches to transcribing, and waits for the recorder's stop event or a 1.5-second safety timeout. It then releases audio resources; captures under 500 ms or with no chunks are discarded, target is cleared, and a too-short toast is shown (`src/frontend/global-voice-session.ts:395-445`).
5. For a usable capture, chunks become a Blob and base64. A supplied function wins over the session function; if neither exists, the session posts to plugin RPC with a 60-second abort. A nested RPC `result` is unwrapped; success requires `ok === true` and non-empty trimmed text (`src/frontend/global-voice-session.ts:446-509`).
6. A successful result goes to `deliverTranscript`, passing `rawText` (or `text` if absent) and checking generation currency (`src/frontend/global-voice-session.ts:512-514`, `src/frontend/global-voice-session.ts:583-600`). A non-success or empty response clears state and reports the returned error or generic recognition message; thrown errors clear state too, with aborts reported as timeout (`src/frontend/global-voice-session.ts:504-525`).

The session snapshot modes are `idle`, `recording`, `transcribing`, and `error`; the class uses `error` to type the snapshot, while microphone failures set a message and return the state to `idle`. A result or failed request also returns to `idle` (`src/frontend/global-voice-session.ts:16-33`, `src/frontend/global-voice-session.ts:374-392`, `src/frontend/global-voice-session.ts:504-525`).

### Stop on silence and safe composer delivery

- During recording, `silenceStep` measures speech RMS against `Math.max(0.02, noiseFloor * 2.5)` and updates `noiseFloor` during quiet frames. Once speech has lasted at least 300 ms, quiet frames reaching `silenceStopSeconds * 1000` trigger `stopAndTranscribe`, except when the auto-stop suppressor reports a held push-to-talk key (`src/frontend/dictation-behavior.ts:46-85`, `src/frontend/global-voice-session.ts:213-232`, `src/frontend/voice-interceptor.ts:291`).
- `deliverToComposer` verifies `recordingGeneration`, composer `key`, and `selection` match capture time, checks that the insertion offset does not intersect an existing mention, shifts later mentions by the inserted length, waits up to 1,500 ms for `composer.replace` to settle, and optionally records the fragment for manual improvement (`src/frontend/composer-delivery.ts:26-57`).
- Auto-send requires `settings.ready`, `behavior.autoSend`, automatic mode (disabled when enabled AI editing is `manual` or `intent`), matching route and draft unchanged since capture (`initialSignature === destination.draft`), mounted composer, and completed uploads/submission checks (`src/frontend/global-voice-session.ts:406,590-595`, `src/frontend/composer-delivery.ts:58-68`). When `deliverToComposer` returns `false`, `deliverTranscript` toasts `destinationChanged` instead of inserting or submitting through an unrelated composer (`src/frontend/global-voice-session.ts:583-599`).

### Hotkey defaults and matching

Platform detection searches User-Agent Client Hints, `navigator.platform`, then user-agent text for Windows or Mac; unmatched or absent values resolve to `other`. The non-Windows default is enabled `AltRight` with all extra modifiers false; Windows defaults to enabled `ControlRight` with all extra modifiers false (`src/frontend/hotkey.ts:18-53`). Settings parsing uses the platform's separate field family; absent or invalid code values fall back to that platform default. The Windows preset list is right/left Ctrl, right/left Alt, Caps Lock and F8; the other list is right/left Option, right/left Command and left Control (`src/frontend/hotkey.ts:65-80`, `src/frontend/hotkey.ts:108-180`).

`eventMatchesHotkey` first requires an enabled non-empty code and matching code (on macOS left/right Control are one family). A configured modifier is required unless it is the trigger key itself; for non-modifier keys, any unconfigured Alt/Ctrl/Shift/Meta modifier rejects the event. Thus modifier triggers can be used alone, while letter/F-key shortcuts require their exact configured modifier combination (`src/frontend/hotkey.ts:207-263`).

### Interceptor mounting and teardown

`mountVoiceInputInterceptor` installs delegated pointer/click and keyboard handlers, reads UI language, dictation behavior, and hotkey settings, registers the push-to-talk auto-stop suppressor, and subscribes to session changes. Leftover `click` events within 1,500 ms of a handled `pointerdown` are ignored (`isLeftoverClick`) and distinct triggers are debounced for 350 ms; hotkey events are ignored during settings capture/repeat, and nonmatching keys interrupt a pending/held push-to-talk state. Session updates create or remove the recording bar, synchronize it to the current prompt box or a floating position, and start/stop the waveform. The returned disposer removes listeners, restores patched history methods, unsubscribes observers, and clears timers/animation resources (`src/frontend/voice-interceptor.ts:196-295`, `src/frontend/voice-interceptor.ts:332-408`, `src/frontend/voice-interceptor.ts:560-630`, `src/frontend/voice-interceptor.ts:888-942`).

Mounting also starts language loading/observation, reads published hotkey and behavior snapshots, and issues a best-effort state RPC to sync saved settings when available. Mic events are accepted only when `findVoiceButton` finds a voice-labelled, marked, or recognized microphone-SVG button inside the prompt box; events inside the plugin recording bar are excluded. The handler stops propagation, suppresses duplicate pointerdown/click pairs, ignores duplicate triggers within 350 ms, remembers the composer caret, and toggles the session (`src/frontend/voice-interceptor.ts:32-103`, `src/frontend/voice-interceptor.ts:196-284`, `src/frontend/voice-interceptor.ts:385-408`).

For hotkeys, repeat events and active settings capture are ignored. A nonmatching key interrupts holding/pending; a matching hotkey in a typing target may be ignored by `shouldIgnoreTypingTarget`. If a previously latched recording already ended via silence or mic click, key-down resets push-to-talk to idle before feeding `pttKeyDown`; actions start only from idle, stop only from recording, or cancel only a recording session. Window blur uses the same interruption path. Disposal removes the listeners, clears PTT timers, restores history methods, unsubscribes observers, removes the bar, and stops animation/synchronization timers (`src/frontend/voice-interceptor.ts:296-374`, `src/frontend/voice-interceptor.ts:888-942`).

### Push-to-talk key-down transition

`pttKeyDown` maps a latched state to idle plus `stop`; a second key-down while pending and within 420 ms changes to latched with no action; key-down while holding is ignored; otherwise it enters holding and emits `start` (`src/frontend/hotkey.ts:360-374`). `pttKeyUp` ignores latched/non-holding states, stops a hold lasting at least 280 ms, and turns a shorter hold into pending with a 420 ms timer (`src/frontend/hotkey.ts:376-392`). When that timer expires in pending at or after `stopAt`, `pttTimerFired` resets to idle and emits `cancel`. A different key or window blur resets holding/pending and emits cancel, while latched and idle states are left alone (`src/frontend/hotkey.ts:398-415`, `src/frontend/voice-interceptor.ts:332-345`, `src/frontend/voice-interceptor.ts:398-408`).

## Modes

| Trigger/state | Behavior | Evidence |
|---|---|---|
| Composer mic click | Stops the original button event and toggles start/stop; suppresses leftover `click` within 1,500 ms of `pointerdown` and ignores duplicate triggers within 350 ms (`src/frontend/voice-interceptor.ts:255-284`). | `src/frontend/voice-interceptor.ts:255-284` |
| Hold hotkey | Press starts recording and suppresses stop-on-silence; release after 280 ms stops it. A short release enters a pending state for 420 ms (`src/frontend/hotkey.ts:4-8`, `src/frontend/hotkey.ts:360-392`, `src/frontend/voice-interceptor.ts:291`). | `src/frontend/hotkey.ts:360-392` |
| Double tap / latched | A second press while pending and within 420 ms latches without another action; a press in latched resets state and emits stop (`src/frontend/hotkey.ts:360-374`). | `src/frontend/hotkey.ts:360-374` |
| Short tap / cancel | If the timer fires at or after `stopAt` while pending, state resets and emits cancel. A different key or blur cancels holding/pending; idle and latched are unchanged (`src/frontend/hotkey.ts:398-415`, `src/frontend/voice-interceptor.ts:332-345`). | `src/frontend/hotkey.ts:398-415` |
| Stop on silence | After 300 ms of speech above `noiseFloor`, sustained silence matching `silenceStopSeconds` triggers stop unless push-to-talk is holding (`src/frontend/dictation-behavior.ts:46-85`, `src/frontend/voice-interceptor.ts:291`). | `src/frontend/dictation-behavior.ts:67-85` |
| Cancel | Clears captured chunks and resets state without submitting audio (`src/frontend/global-voice-session.ts:722-728`). | `src/frontend/global-voice-session.ts:722-728` |
| Captured composer unchanged | Inserts via `composer.replace`, updates mentions, optionally tracks for manual improvement, and auto-submits only if `autoSend` checks pass and `initialSignature === destination.draft` (`src/frontend/composer-delivery.ts:26-69`). | `src/frontend/composer-delivery.ts:26-69` |
| Fallback draft delivery (no captured handle) | Calls `persistDraftInsert` / `persistDraftText` to update BB's `localStorage` draft (`src/frontend/global-voice-session.ts:528-581`), navigates back to its route/thread, and repairs the live editor after 350 ms without auto-sending (`src/frontend/global-voice-session.ts:638-689`). | `src/frontend/global-voice-session.ts:638-689` |

Microphone clicks and hotkey actions share `toggleVoiceRecording`: a recording stops and transcribes; an idle session resolves the current composer target and starts. Calls while the session is transcribing do not start another capture (`src/frontend/voice-interceptor.ts:157-165`, `src/frontend/global-voice-session.ts:250-255`).

## Business rules

- Only a microphone control located in or explicitly marked for the prompt box is intercepted; the recording panel's own buttons are excluded (`src/frontend/voice-interceptor.ts:32-49`).
- `detectHotkeyPlatform` checks User-Agent Client Hints, `navigator.platform`, and user agent text to select `"windows"`, `"mac"`, or `"other"` (`src/frontend/hotkey.ts:44-54`). Windows (`platform === "windows"`) reads and writes `hotkeyWin*` fields and uses `DEFAULT_WINDOWS_HOTKEY` (`ControlRight`), while `"mac"` and `"other"` use `hotkey*` fields and `DEFAULT_HOTKEY` (`AltRight`) (`src/frontend/hotkey.ts:26-42,149-205`). `WINDOWS_HOTKEY_PRESETS` lists right/left Ctrl, right/left Alt, Caps Lock, and F8, and `HOTKEY_PRESETS` lists right/left Option, right/left Command, and left Control (`src/frontend/hotkey.ts:66-81`).
- Hotkey state has four modes: `idle`, `holding`, `pending`, and `latched`. A press starts immediately; release before 280 ms waits 420 ms for a second press, and timeout cancels the capture without recognition. Release after 280 ms stops. A second press within the pending window latches recording; pressing again while latched stops (`src/frontend/hotkey.ts:4-8`, `src/frontend/hotkey.ts:360-415`).
- A configured hotkey is ignored in input, textarea, select, or contenteditable targets only when its code is non-modifier, it has no Alt, Control, or Meta modifier, and it is not an F-key; Shift alone does not bypass this check (`src/frontend/hotkey.ts:317-330`).
- The configured hotkey handler returns without acting while the settings page captures a key or the browser marks the event as a repeat (`src/frontend/voice-interceptor.ts:340-342`).
- The settings page's key capture ends after 8 seconds; Escape cancels, Tab is ignored, and repeated keydown events are skipped (`app.tsx:385-415`).
- Composer insertion trims the transcript, clamps the requested offset to the current draft length, and adds a separating space next to non-whitespace text (`src/frontend/composer-insert.ts:22-43`).
- A session cannot start while recording or transcribing (`src/frontend/global-voice-session.ts:250-255`).
- Captures shorter than 500 ms or with no recorded chunks are discarded (`src/frontend/global-voice-session.ts:436-440`).
- Auto-send skips submission if the user edited the draft after recording began (`initialSignature !== destination.draft`), if the route or composer changed, or if AI post-processing is enabled in `manual` or `intent` mode (`src/frontend/composer-delivery.ts:58`, `src/frontend/global-voice-session.ts:406`).
- After `updateSettings` resolves successfully, `save` publishes hotkey configuration only if the patch contains a hotkey setting, and publishes dictation behavior only for behavior patches; a failed RPC shows a toast and skips those publishes (`app.tsx:530-550`).

## Public API

| Export / integration | File | Purpose |
|---|---|---|
| `mountRecorderLifecycle` | `src/frontend/recorder-lifecycle.ts:9-39` | Reference-counted mount hook that installs the voice interceptor and loads AI-pass settings. |
| `mountVoiceInputInterceptor({ signal })` | `src/frontend/voice-interceptor.ts:196-284` | Installs delegated microphone and hotkey listeners and the recording UI. |
| `globalVoiceSession` / `GlobalVoiceSession` | `src/frontend/global-voice-session.ts:111-172`, `src/frontend/global-voice-session.ts:784-785` | Page-level recording state and lifecycle. |
| `captureComposerDestination`, `deliverToComposer` | `src/frontend/composer-delivery.ts:16-69` | Capture composer handle/draft snapshot and deliver or auto-submit safely. |
| `VoiceHotkeyConfig`, `detectHotkeyPlatform`, `hotkeyFromSettings`, `hotkeyToSettings`, `pttKeyDown`, `pttKeyUp` | `src/frontend/hotkey.ts:9-24`, `src/frontend/hotkey.ts:44-53`, `src/frontend/hotkey.ts:149-205`, `src/frontend/hotkey.ts:345-392` | Platform-specific hotkey config conversion and push-to-talk state transitions. |
| Composer insertion helpers | `src/frontend/composer-insert.ts:4-5`, `src/frontend/composer-insert.ts:22-44`, `src/frontend/composer-insert.ts:140-157` | Locate the editor and insert transcript text at an offset. |
| `toggleVoiceRecording` | `src/frontend/voice-interceptor.ts:157-165` | Starts the current target from idle or stops an active recording for transcription. |

## Gotchas

- Before navigation, `rememberComposerCaret` stores the caret (`src/frontend/composer-insert.ts:9-20`) and `captureComposerDestination` snapshots the composer handle (`src/frontend/composer-delivery.ts:16-23`). Only when `destination` is null does fallback delivery call `persistDraftInsert` / `persistDraftText` (`src/frontend/global-voice-session.ts:587-689`) to write `localStorage` drafts (`src/frontend/global-voice-session.ts:528-581`).
- The session's browser fallback request uses a 60-second abort timer, while the server's host transcription timeout is 10 minutes. The fallback timer can end the browser wait first (`src/frontend/global-voice-session.ts:460-476`, `server.ts:33-37`).
- Permission denial, missing microphone, recorder errors, empty recognition results, and request errors return the session to idle and show a toast (`src/frontend/global-voice-session.ts:320-335`, `src/frontend/global-voice-session.ts:374-392`, `src/frontend/global-voice-session.ts:504-525`).
- Changing the composer target or draft structure before transcript delivery causes `deliverToComposer` to return `false` (`src/frontend/composer-delivery.ts:26-52`), so `deliverTranscript` surfaces a `destinationChanged` toast rather than pasting into the wrong composer (`src/frontend/global-voice-session.ts:583-599`).

## Failures

- If browser microphone access fails, the session cleans up, returns to `idle`, sets an error message, and shows a toast (`src/frontend/global-voice-session.ts:374-392`).
- If recording errors, the stream is cleaned up and the state returns to `idle` (`src/frontend/global-voice-session.ts:320-335`).
- If capture is shorter than 500 ms or has no chunks, it is discarded without transcription (`src/frontend/global-voice-session.ts:436-440`).
- If transcription fails, returns no text, or the request times out, the session returns to `idle` and shows an error toast (`src/frontend/global-voice-session.ts:504-525`).
- If `deliverToComposer` validation fails (route/composer changed, mention overlap, or replace mismatch), it returns `false` without submitting (`src/frontend/composer-delivery.ts:26-52`), and `deliverTranscript` shows the `destinationChanged` toast (`src/frontend/global-voice-session.ts:583-599`).

<!-- lane-pilot:backlinks -->
## Referenced by

- [Architecture](../architecture.md)
- [BB Voice Input — Overview](../overview.md)
