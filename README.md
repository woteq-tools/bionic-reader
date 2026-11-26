# Bionic Reader — Woteq Tools

Paste any **Markdown** and read it faster with **Bionic Reading**: the first
~40% of every word is bolded so your eyes hop from word to word instead of
fixating on each one. Optionally listen to it with text-to-speech.

**Live site:** <https://woteq-tools.github.io/bionic-reader/>

Everything runs in the browser — Markdown is parsed locally, the document is
kept in your device's local storage, and the app makes **no network requests at
all**. It is an installable PWA that keeps working offline.

## What it does

- **Live Markdown preview** — headings, lists, tables, quotes, code, links and
  images, rendered as you type.
- **Bionic highlighting** — the start of every word is bolded. A slider changes
  how much of each word is highlighted, from 0% (off) to 100% (everything), and
  short words are always bolded completely.
- **Reading controls** — text size, line spacing and a light / dark / sepia
  theme for long sessions.
- **Read aloud** — uses the browser's built-in speech synthesis, with voice and
  speed selection. Long documents are split into sentence-sized chunks so
  playback does not stall.
- **Bring your own file** — open or drag-and-drop a `.md` file, copy the
  Markdown back out, or download it again.
- **Installable & offline** — manifest, service worker and generated icons.

## Keyboard

| Shortcut            | Action                             |
| ------------------- | ---------------------------------- |
| `Ctrl`/`Cmd` + `Enter` | Switch to the reading view       |

## How the highlighting works

For every word the tool counts the letters (punctuation excluded) and bolds the
first `round(length × ratio)` of them:

| Word     | Highlighted at 40% |
| -------- | ------------------ |
| `to`     | **to** (short words are bolded fully) |
| `reading`| **rea**ding        |
| `markdown` | **mark**down     |

Code blocks, inline code and keyboard keys are never re-styled, so snippets stay
readable.

## Project layout

```
index.html                    the page
manifest.json                 PWA manifest
sw.js                         service worker (offline cache)
assets/css/style.css          styles (light / dark / sepia themes)
assets/js/app.js              markdown rendering, bionic highlighting, TTS
assets/vendor/marked.min.js   Markdown parser (vendored, MIT)
assets/vendor/purify.min.js   HTML sanitiser (vendored, Apache-2.0 / MPL-2.0)
icons/                        generated icons
tools/make-icons.mjs          regenerates the icons, zero dependencies
tools/cdp-test.mjs            end-to-end test driven through Chrome DevTools
tools/shot-element.mjs        screenshots a single element of a page
```

## Development

The app has no build step — serve the folder and open it:

```bash
npm start          # npx serve . -l 8080
npm run icons      # regenerate icons/
```

### Tests

`tools/cdp-test.mjs` drives a headless Chrome through the DevTools Protocol and
checks the whole app: Markdown rendering, the bionic highlighting (including
that code blocks are left alone), settings persistence, service-worker
registration, the manifest, the speech API, and — crucially — that the app
still boots and renders the saved document with the network switched off.

```bash
npm start &
npm test           # expects the app on http://localhost:8080
```

## Credits

The Bionic Reading technique and the original single-file implementation were
inspired by [SyedSajjadHaider/bionic_reader](https://github.com/SyedSajjadHaider/bionic_reader).
This version adds a full PWA, a live editor, reading themes and text-to-speech.

## Licence

MIT.
