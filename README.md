# Pagefold

[![CI](https://github.com/nhoelterhoff/pagefold/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/nhoelterhoff/pagefold/actions/workflows/ci.yml) [![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

A reader for iPhone and Android that shares its books, reading position and notes with KOReader through GitHub. It looks and behaves like KOReader on an e-reader, [works with the plugin GitHub Sync](#works-with-koreader) there, and is laid out for the iPhone Duo: one page on the outer display, two pages on the inner one, and buttons and progress in the strip beside the clock. Night mode and a warm light without most of the blue help in the evening.

![Two pages side by side on the inner display](docs/inner.png)

![The library and one page on the outer display](docs/outer.png)

**Status:** new. It is tested on Safari's engine and in use on an iPhone Duo. The Android version is tested in Chrome's engine at common screen sizes, but not yet on a phone. Pagefold is an independent project and is not part of KOReader.

## Works with KOReader

[GitHub Sync for KOReader](https://github.com/nhoelterhoff/githubsync.koplugin) is the plugin for the other half: it connects KOReader on a Kindle, Kobo, PocketBook or Android device to the same private GitHub repository. Pagefold also works without an e-reader.

- **Same books:** an EPUB in `epubs/` arrives on both, also one you add from the phone.
- **Same place:** stop on the e-reader and continue on the phone, or the other way around. On the e-reader, the plugin asks before it jumps.
- **Highlights and notes:** Pagefold shows the ones from your e-reader. The ones you make in Pagefold are saved to the repository, but do not appear on the e-reader.

**To start:** [install the plugin](https://github.com/nhoelterhoff/githubsync.koplugin#quickstart-with-your-ai-agent), v0.5.0 or later, and choose the same repository in both.

## Set up

1. Open **[nhoelterhoff.github.io/pagefold](https://nhoelterhoff.github.io/pagefold/)** in Safari on the iPhone. It shows how to add Pagefold to the Home Screen. Open it from there, because iOS keeps its data separate from Safari. On Android, use Chrome and tap **Install**.
2. Tap **Create a new library** if you start from nothing, or **Connect my library** if your e-reader already syncs with a repository. Tap **Continue with GitHub** and allow the app. This is the same GitHub App as on the e-reader, [KOReader GitHub Sync](https://github.com/apps/koreader-github-sync).
   - **Create** makes a private repository called `my-library`, with two guide books and a sample newspaper in `epubs/`, so an e-reader gets them too. If GitHub refuses, Pagefold opens GitHub's form with everything filled in.
   - **Connect** finds a repository you already chose for the app by itself and adds nothing to it. It warns you when the repository is public.

To look around first, tap **Read the guides without GitHub**. Your place and notes then stay on the phone, and move along if you create a library later.

As a backup that does not need the relay, you can use a fine-grained token, with **Contents: Read and write** for only your reading repository. The app opens GitHub's form with the right values filled in.

Your sign-in is stored on the phone. Books, notes and positions go directly between the phone and `api.github.com`. GitHub does not let web pages finish a sign-in, so that step, and renewing the sign-in, pass through a [small relay](relay/worker.js) that stores and logs nothing. The page's Content Security Policy blocks every other address. [Security](SECURITY.md) explains the limits.

## Reading

| Do this | To |
| --- | --- |
| Tap the right three quarters, or swipe left | Go to the next page |
| Tap the left quarter, or swipe right | Go to the previous page |
| Tap the top or bottom edge | Open the menu |
| Tap the top right corner | Bookmark the page |
| Hold a word, then drag | Highlight, add a note, copy or search |
| Hold in the bottom right corner while dragging | Continue the highlight on the next page |
| Go back, on Android | Close the menu, then the book. After a link in the book, return to where you were |

Android uses swipes from both edges of the screen for back, so start page swipes nearer the middle there.

- **Look closely:** hold a picture to open it on its own, then use two fingers or a double tap to enlarge it.
- **Night mode** follows the phone's light or dark look, or stays on or off.
- **Text size and contrast** of the menus and the library follow the iPhone's settings; on Android, contrast does. The book has its own text size.
- **Progress:** on the iPhone Duo's outer display, a line in the strip shows how far you are and where chapters start, next to the name of the chapter.
- **One number at a time:** tap it to switch between time left in the chapter, time left in the book, page, percentage and nothing. The menu shows them all.
- **Time left:** the library also shows how long each book takes. It starts from an average pace and learns yours from your page turns. Breaks and skimming do not count. Your pace stays on the phone.
- **Read aloud:** the speaker in the menu reads from the current page with the phone's own voice, marks each sentence and turns the pages. iOS may stop it when the phone is locked.
- **Stats:** the third tab of the library shows how many days in a row you have read, on the e-reader and the phone together, the book you are closest to finishing, and your reading time in the last seven days. A day counts with a minute of reading. Time is measured like in KOReader: a page counts from five seconds, and for two minutes at most.
- **Share:** send a quote with its source from the highlight menu, or all highlights and notes of a book as a Markdown file from **Notes**.

## Staying up to date

iOS gives web apps no background sync, and Pagefold works the same on Android, so Pagefold catches up whenever it is on screen:

- **On launch and on every return**, it fetches new books and the newest position. If the e-reader is ahead, the open book moves there, and **Go back** undoes it.
- **While reading**, notes are pushed after five seconds and the position every two minutes, and again when you leave the app. Offline changes wait for the next connection.
- **New versions of the app** install themselves and take over when no book is open.

## What is synced

| Path in the reading repository | Use |
| --- | --- |
| `epubs/`, `archive/` | Read. Books in `epubs/` are downloaded for offline reading. **Add a book** puts new files into `epubs/`, under a new name if that one is taken, and never replaces one. An empty repository gets `epubs/README.md`, and a library created by Pagefold the guides, once. |
| `README.md`, `AGENTS.md`, `CLAUDE.md`, `.agents/skills/`, `.claude/skills/` | Written once, only to a library created by Pagefold, from [`app/library/`](app/library). They tell AI agents how to add books, make a daily edition and act on your notes. For a library you already have, copy them over yourself; [`guides.js`](app/js/guides.js) says what goes where. |
| `metadata/progress/<EPUB blob SHA>/<device>.json` | Read from every device. Pagefold writes only its own file, in the plugin's format. |
| `metadata/*.metadata.lua` | Read for the e-reader's highlights, and for its position when it does not share progress. |
| `stats/statistics.sqlite3` | Read for the time and days you read on the e-reader. |
| `stats/iphone/<device>/<month>.sqlite3` | Written by Pagefold: your reading time on this phone, with the tables of KOReader's own statistics file. Other phones' files are read. For days before Pagefold saved time, the dates of its commits count. |
| `notes/<book>.iphone.md` | Written by Pagefold in the plugin's notes format. |
| `metadata/annotations/<EPUB blob SHA>/iphone.json` | Written by Pagefold: its highlights with exact positions. |

- **Pagefold never changes a file the e-reader writes.** The plugin replaces `notes/<book>.md` from its own highlights, so Pagefold's notes go in a file next to it.
- **Highlights made in Pagefold do not appear on the e-reader.** The plugin only uploads notes. `iphone.json` uses KOReader's field names, so a later plugin version could import it.
- **The newest position wins**, as in the plugin. Sharing the position back to the e-reader needs plugin v0.5.0 or later.
- **Archiving** happens only when you choose it at the end of a book. It moves the EPUB to `archive/` in one commit, and the e-reader backs up its own notes before it removes its copy.
- Folder names are the plugin's defaults. Changed names are not supported.

## Exact positions

KOReader stores positions as XPointers such as `/body/DocFragment[4]/body/p[10]/text().57`. [`xpointer.js`](app/js/xpointer.js) converts them in both directions with the same text rules as KOReader's engine. `tests/fixtures/positions.json` holds text that KOReader itself returned for a deliberately awkward EPUB, and [`make-positions.lua`](tests/make-positions.lua) rebuilds it. If a position cannot be found, for example because the EPUB changed, the app uses the saved passage, then the percentage, and then says "Resumed near".

## Publish your own copy

Fork this repository, turn on Actions in the fork, and set **Settings → Pages → Source** to **GitHub Actions**. For signing in on GitHub's page, deploy the relay with `npx wrangler deploy --config relay/wrangler.toml` after setting `SITES` to your site's address, and put the relay's address in `app/js/config.js` and in the Content Security Policy in `app/index.html`. Also set `CALLBACK` in `config.js` to your site's address, add that as a callback URL in the GitHub App, and store the app's client secret with `npx wrangler secret put CLIENT_SECRET --config relay/wrangler.toml`. Signing in with a token works without the relay. Then run the **Publish** workflow once. After that, every push to `main` that changes `app/` publishes the site.

## Contribute

There is no build step and no runtime dependency. [Contributing](CONTRIBUTING.md) explains how to run the app and its tests. Report security problems [privately](https://github.com/nhoelterhoff/pagefold/security/advisories/new).

## License

[MIT](LICENSE). The bundled Noto Serif and Noto Sans fonts are under the [SIL Open Font License](app/fonts/OFL.txt).
