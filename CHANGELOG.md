# Changelog

## [0.3.1](https://github.com/VKirill/bb-plugin-voice-input/releases/tag/v0.3.1) — 2026-12-23

- Insert dictation at the exact caret position in BB's ProseMirror composer across blockquotes, multi-paragraph drafts, hard line breaks, and mentions instead of offsetting backward into quoted text.
- Place unfocused dictation below a top blockquote and invalidate stale remembered caret positions when the draft or active composer changes.
- Restore the editor caret immediately after the inserted transcript so consecutive mid-sentence dictations continue in place.

## [0.3.0](https://github.com/VKirill/bb-plugin-voice-input/releases/tag/v0.3.0) — 2026-12-21

- Recover failed dictation from its original composer: retry, download, or dismiss the recording.
- Queue Send during transcription on mobile and desktop. If the original draft, route, or selection changes, the transcript is not sent automatically.
- Keep a bounded set of failed recordings in browser memory without exposing raw provider errors.

Thanks to [@architawr](https://github.com/architawr) for [PR #18](https://github.com/VKirill/bb-plugin-voice-input/pull/18).
