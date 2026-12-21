[← Getting Started](getting-started.md) · [Back to README](../README.md) · [Configuration →](configuration.md)

# Dictation and Text Processing

How to start and stop recording, where the text goes, and what happens to it after recognition.

## How to Dictate

| Method | What happens |
|--------|--------------|
| Microphone button in the BB composer | the first press starts recording, the second stops it and sends it for recognition |
| Holding the hotkey longer than 280 ms | recording runs while the key is held; release it and recording stops |
| Two quick presses (the second within 420 ms) | recording continues hands-free until the next press |
| A single short press with no second one | after 420 ms the recording is cancelled without recognition |

The default hotkey is **right Option** on macOS and other systems and **right Ctrl** on Windows. Windows and the other systems have separate hotkey settings.

Recordings shorter than 500 ms are discarded with a "too short" message. While recording, a bar with the sound waveform is shown above the composer. Recording is not interrupted when you move between threads, files and settings.

> [!NOTE]
> Live text preview and switching to BB's native recorder are deferred. Recording uses the plugin recorder and its hotkeys.

## Where the Text Goes

The text is inserted into the draft of **the composer where recording started**, at the cursor position. If that composer is already closed, the plugin appends the text to the saved BB draft and takes you back to it.

If the draft or the selection changed during recognition, the plugin does not insert the text into a different composer and shows a warning instead.

## Recover a Failed Recording

The original composer offers **Retry**, **Download**, and **Dismiss** when recognition fails. A canceled retry keeps the original recording available. If recognition succeeds but sending fails, the text stays in the draft; use the usual Send button.

The browser keeps up to five failed clips and 24 MiB in total, until you reload or close the page. If a clip exceeds the remaining budget, the plugin warns you and keeps the earlier clips. Download anything you want to keep.

## Stop on Silence

The `silenceStopSeconds` setting (default `0` — off) stops recording after a pause of the given length. The interface offers 1, 1.5, 2, 2.5, 3 and 5 seconds.

A pause counts only after speech has lasted at least 300 ms. While the hotkey is held, stop on silence does not trigger.

## Auto-send

The `autoSend` setting (off by default) sends the message right after the text is inserted. The plugin **does not send the message** if:

- the draft, route or selection changed after recording started;
- the text had to be appended to the saved draft rather than the open composer;
- attachments are still uploading in the composer;
- AI editing is enabled in `intent` mode or with the `manual` trigger.

Tap **Send** on the recording bar during recognition, on mobile or desktop. `Enter` during recognition or while holding Space also works when the corresponding setting is enabled. Explicit Send works with `intent` mode or the `manual` trigger, but still checks the original draft, route, and selection, including after a retry.

## Keys During Dictation

The `sendOnEnterDuringTranscription` setting (off by default) adds keyboard control while a recording is active. When it is off, `Enter` and `Escape` behave exactly as without the plugin.

| Key | During recording | During recognition |
|-----|------------------|--------------------|
| `Enter` | stops recording; the text goes into the draft without sending | sends the message as soon as the text is inserted |
| `Escape` | cancels the recording | cancels recognition |

The keys work only in the editor of the composer where the recording started, or when nothing on the page has focus. Buttons, links, the recording bar, other fields and other threads' composers keep their own `Enter` and `Escape`. While recognition runs, the recording bar shows "Transcribing and sending..." after `Enter`.

## Hold Space to Dictate

The `holdSpace` setting (off by default) starts recording when Space is held in the thread composer and stops it when Space is released. A short tap types an ordinary space.

| Setting | Default | Effect |
|---------|---------|--------|
| `spaceHoldDelayMs` | `300` | how long Space must be held before recording starts, 150–1000 ms; the interface offers 200, 250, 300, 400 and 500 ms |
| `holdSpaceAnywhere` | `false` | also start recording when nothing has focus on an open chat screen; a short tap then does nothing, so Space does not scroll the page |
| `spaceEnterSend` | `false` | `Enter` while holding Space stops recording and sends the message; when off, it stops recording into the draft |

`Escape` while holding Space cancels the recording. Stop on silence does not trigger while Space is held.

Space keeps its usual action when focus is on an input field, button, link, `summary`, tab, list option, menu item, media player, terminal or another editor. Editors of queued and sent messages are not intercepted either: recording goes only into the composer of the open thread.

## Text Processing

After recognition the text goes through a processing pipeline on the recognition machine (or on the BB server, if the cloud engine key comes from Env Catalog):

```mermaid
flowchart LR
  A[Recognized text] --> B[Vocabulary term repair]
  B --> C[Cleanup]
  C --> D{AI pass enabled and automatic?}
  D -- yes --> E[AI editing]
  D -- no --> F[Final text]
  E --> F
```

### Term Vocabulary

The vocabulary holds names of people, tools and products. It works in two ways:

- **Recognition hint** (`vocabularyPrompt`) — vocabulary words are passed to the engine as a hint. The hint is built only from the vocabulary, up to 800 characters; for OpenAI-compatible APIs it is additionally clamped to 896 characters.
- **Term repair** (`vocabularyRepair`) — garbled spellings are fixed by matching "consonant skeletons": for example, "Mail X" becomes "MLX" without listing every variant.

### Cleanup

- `cleanupFillers` removes filler words ("э", "мм", "uh", "um" and others).
- `cleanupQuotes` brings quotes and spacing in line with the norms of the language: Russian, English, German, French, Spanish, Portuguese or Italian.

### AI Pass

Optional text editing by a language model through any OpenAI-compatible API. Presets: Groq, OpenCode Zen and OpenAI.

| Setting | Values | Effect |
|---------|--------|--------|
| `aiPassMode` | `terms` (default) | strict mode: the model fixes terms only, and the result is checked by a word-level guard |
| | `intent` | contextual editing: the model restores names, removes slips and applies self-corrections; it receives the original recognized text and skips the word-level guard |
| `aiPassTrigger` | `automatic` (default) | editing runs right after recognition |
| | `manual` | editing runs only via the **Improve** button or `Mod+Shift+U` |
| `aiPassPrompt` | up to 8000 characters | a custom instruction for `intent` mode; an empty string uses the built-in one |

By default only the dictated fragment and the vocabulary are sent to the model, not the whole draft and not the chat history. Preserving meaning in `intent` mode is an instruction to the model, not a guarantee.

#### Thread Context

The `aiPassThreadContext` setting (off by default) gives the model background about the thread so it can resolve project names and terms. It works only in `intent` mode, so the settings page shows it only there; in `terms` mode the plugin neither collects nor sends the context.

| Setting | Default | What is sent |
|---------|---------|--------------|
| `aiPassThreadContext` | `false` | project name (up to 240 characters) and thread title (up to 400) |
| `aiPassContextMessages` | `6` | previews of the last 0–20 thread messages, up to 400 characters each and 2400 in total; `0` sends none |
| `aiPassContextDraft` | `true` | the draft before the cursor, up to 800 characters |

The context is passed to the model as read-only data, not as instructions. It is not written to the recognition history. When the setting is off, the browser does not send the thread title, thread, project or draft text to the BB server either.

If the optional AI pass fails, the text after ordinary cleanup is kept.

### Improve / Undo

With the `manual` trigger, thread and new-thread composers show an **Improve** button (or the `Mod+Shift+U` shortcut). It edits **the last dictated fragment**, and **Undo** restores its previous form in one step.

If you change the fragment while editing is in progress, the plugin does not replace it right away; it offers to apply the result or keep your version. Fragments are remembered only in page memory.

## See Also

- [Configuration](configuration.md) — all dictation, vocabulary and AI pass settings
- [Troubleshooting](troubleshooting.md) — timeouts and missing auto-send
- [Architecture](architecture.md) — the recording path from the browser to the recognition machine
