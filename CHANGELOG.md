# Changelog

## [0.3.3](https://github.com/VKirill/bb-plugin-voice-input/releases/tag/v0.3.3) — 2026-12-24

- Keep the composer DOM root and live SDK handle bound via `ImprovementBanner` (with ref-counted root bindings and multi-slot handle fallback) when BB collapses a side-chat into compact mode on window blur and unmounts `ImprovementAction`.
- Resolve the live mounted composer handle by key during transcription delivery and prevent window-focus metadata refreshes on an existing thread from discarding the transcript with a false destination-changed error (only skipping auto-send when selection metadata changed).

## [0.3.2](https://github.com/VKirill/bb-plugin-voice-input/releases/tag/v0.3.2) — 2026-12-24

- Mount the voice recording and transcription bar inside the exact chat or side-chat where recording started instead of always attaching to the first composer on the page.
- Scope compact-mode detection, inline style cleanup, return-badge visibility, and `selectionchange` caret tracking to the active session's composer pane so a collapsed main chat no longer breaks an expanded side-chat or split pane.
- Prevent an unbound side-chat or split composer from hijacking the main chat's composer by URL, delivering transcripts strictly to the originating editor.

## [0.3.1](https://github.com/VKirill/bb-plugin-voice-input/releases/tag/v0.3.1) — 2026-12-23

- Insert dictation at the exact caret position in BB's ProseMirror composer across blockquotes, multi-paragraph drafts, hard line breaks, and mentions instead of offsetting backward into quoted text.
- Place unfocused dictation below a top blockquote and invalidate stale remembered caret positions when the draft or active composer changes.
- Restore the editor caret immediately after the inserted transcript so consecutive mid-sentence dictations continue in place.

## [0.3.0](https://github.com/VKirill/bb-plugin-voice-input/releases/tag/v0.3.0) — 2026-12-21

- Recover failed dictation from its original composer: retry, download, or dismiss the recording.
- Queue Send during transcription on mobile and desktop. If the original draft, route, or selection changes, the transcript is not sent automatically.
- Keep a bounded set of failed recordings in browser memory without exposing raw provider errors.

Thanks to [@architawr](https://github.com/architawr) for [PR #18](https://github.com/VKirill/bb-plugin-voice-input/pull/18).
