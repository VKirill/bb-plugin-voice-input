[← CLI Commands](cli.md) · [Back to README](../README.md) · [Architecture →](architecture.md)

# Troubleshooting

Common problems, their causes and what to do.

## Quick Diagnostics

| Symptom | What to check and do |
|---------|----------------------|
| Local engine setup reports that Python is missing | Install Python 3 on the recognition machine and repeat `bb voice-input setup` |
| Setup reports that `ffmpeg` is missing | Install `ffmpeg` on the recognition machine and repeat the setup |
| A cloud engine shows "needs key" | Pick a key from Env Catalog, type it into the settings or set an environment variable on the machine |
| Error "Machine … is not among the connected ones" | The machine from `machine` or `--machine` is not connected to BB; connect it or clear the setting |
| Error "No connected machines" | No machine is connected to BB; for cloud dictation without a machine, link the key to Env Catalog |
| The model download shows no percentage | GigaAM does not report the total size, and Whisper sometimes does not either — wait for it to finish |
| The browser showed a timeout | See the "Timeouts" section below |

## Cloud Dictation Stopped Together with the Machine

Keys typed into the settings and keys from environment variables live on the recognition machine. If that machine is offline, cloud dictation with such a key does not work.

**Fix:** link the engine key (and the AI pass key) to Env Catalog. The BB server then calls the provider and the AI pass itself. Note that such runs keep no history and save no recordings.

## Timeouts

| Operation | Limit |
|-----------|-------|
| Browser fallback recognition request | 60 s |
| Improve button | 40 s |
| Model call in the AI pass | 30 s |
| Recognition through the machine | 10 min |

The browser may show a timeout while the machine is still recognizing a long recording within its 10 minutes. When investigating, tell the browser fallback request apart from the normal path through the BB voice service.

Slow providers and long recordings may not fit the limits. If the optional AI pass fails, the text after ordinary cleanup is kept.

## Auto-send Did Not Fire

The plugin sends the message only if the draft has not changed since recording started. If you typed or added an attachment during recording or recognition, the text is inserted but the message is not sent. Auto-send is also disabled for AI editing in `intent` mode or with the `manual` trigger. More in [Dictation](usage.md#auto-send).

## Recordings and History

- If `saveRecordings` is off or the recording could not be saved, the audio sits in a temporary folder. After a failed recognition it cannot be retried from a saved recording.
- Old recordings are deleted according to `keepDays` only after a successful recognition, while the `history.jsonl` history is never cleared. So `audioPath` in the history may point to a file that is already gone.

## Engine Ready but No Model Yet

`bb voice-input setup` installs packages and reports readiness, but the model is downloaded on the first recognition. The first dictation may wait a long time for the download. Download the model in advance: `bb voice-input download`.

## Models Live Outside the Plugin Folder

Environments, recordings and keys are stored in the plugin data folder, while models live in `~/.cache/huggingface/hub/` and `~/.cache/gigaam/`. Backing up or deleting the plugin folder does not touch the models. Manage models from the plugin page: it shows the models on disk and can delete them.

## Whisper on an Intel Mac

The plugin treats local engines as available on any macOS machine and does not check the CPU. Yet `mlx-whisper` runs only on Apple Silicon. For Whisper, pick a Mac with Apple Silicon.

## Settings and Keys on Different Machines

Settings are stored on the BB server, while keys, recordings and history live on the recognition machine. Start debugging config and key delivery by checking which machine is selected (`bb voice-input status`).

## One Invalid Field Cancels the Whole Change

A settings change is validated as a whole: one invalid field cancels saving the others. From the CLI, change one setting at a time.

## See Also

- [Getting Started](getting-started.md) — installation and verification
- [Configuration](configuration.md) — keys, machine and data locations
- [CLI Commands](cli.md) — `status`, `setup`, `download`
