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

## Stop on Silence

The `silenceStopSeconds` setting (default `0` — off) stops recording after a pause of the given length. The interface offers 1, 1.5, 2, 2.5, 3 and 5 seconds.

A pause counts only after speech has lasted at least 300 ms. While the hotkey is held, stop on silence does not trigger.

## Auto-send

The `autoSend` setting (off by default) sends the message right after the text is inserted. The plugin **does not send the message** if:

- the draft, route or selection changed after recording started;
- the text had to be appended to the saved draft rather than the open composer;
- attachments are still uploading in the composer;
- AI editing is enabled in `intent` mode or with the `manual` trigger.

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

Only the dictated fragment and the vocabulary are sent to the model, not the whole draft and not the chat history. Preserving meaning in `intent` mode is an instruction to the model, not a guarantee.

If the optional AI pass fails, the text after ordinary cleanup is kept.

### Improve / Undo

With the `manual` trigger, thread and new-thread composers show an **Improve** button (or the `Mod+Shift+U` shortcut). It edits **the last dictated fragment**, and **Undo** restores its previous form in one step.

If you change the fragment while editing is in progress, the plugin does not replace it right away; it offers to apply the result or keep your version. Fragments are remembered only in page memory.

## See Also

- [Configuration](configuration.md) — all dictation, vocabulary and AI pass settings
- [Troubleshooting](troubleshooting.md) — timeouts and missing auto-send
- [Architecture](architecture.md) — the recording path from the browser to the recognition machine
