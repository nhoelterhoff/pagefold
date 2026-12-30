# Contributing

Bug reports and pull requests are welcome. For a larger change, open an issue first.

## Run it

You need Node.js 22 or later and Python 3. There is no build step: the site is the `app/` folder.

```sh
npm ci
npm start               # http://127.0.0.1:8000
npm test                # formats, hashes and the sign-in relay
npx playwright install webkit chromium
BROWSER=webkit npm run test:browser
BROWSER=chromium npm run test:browser
```

The tests use a mock of GitHub, so they need no account. Signing in with GitHub only works on the published site, because the relay answers no other address. Use a token when you run the app locally. To try the app by hand, use a separate test repository.

## Commits

Start commit messages and pull request titles with a type, then say what changes for the reader or the code:

| Type | For | Example |
| --- | --- | --- |
| `feat:` | Something new for readers | `feat: show the time left in the chapter` |
| `fix:` | Something that did not work | `fix: start the voice on iOS` |
| `docs:` | Guides and documentation only | `docs: explain how to add books` |
| `chore:` | Everything else: tests, tools, code cleanup | `chore: update Playwright` |

Add `!` when it needs a new major version, as in `feat!: store notes in one file`, and explain in the pull request what people have to do. Nothing checks this automatically.

## Releases

Every merge to `main` that touches `app/` goes live at once. A release is a milestone with a number and a list of changes. Fixes never wait for one.

**Version numbers** follow [Semantic Versioning](https://semver.org), read for an app with saved data:

| Raise | When | Example |
| --- | --- | --- |
| Major, 2.0.0 | Older versions of the app or the plugin can't read the saved data or the library any more, or people have to do something | Notes move to another folder |
| Minor, 1.1.0 | There is something new, and everything saved still works | Read aloud |
| Patch, 1.0.1 | Only fixes | Covers no longer jump |

**Before 1.0.0**, the app is still being tried out: raise the middle number for anything new and for changes that older versions can't read, and the last one for fixes. So 0.0.1 is followed by 0.0.2 or 0.1.0. The owner decides when it is ready for 1.0.0.

**Release notes** are the lines in [`CHANGELOG.md`](CHANGELOG.md). Add one under "Unreleased", at the top, in the same pull request as every `feat:` and `fix:` that readers can notice. If the last release used up that heading, add it again.

- Write for someone who reads books, not code: what they can do now, or what works again, and where to find it.
- Use one line per change, in plain words. Leave out file names, pull request numbers and internal changes.
- Start with what matters most. If people have to do something, say it first.
- Name no private books, libraries or people. Everyone can read it.

**To release:**

1. Read "Unreleased" as a whole: merge lines that belong together, and check that nothing is missing since the last release.
2. In one pull request titled `chore: release 1.1.0`, rename "Unreleased" to `1.1.0` and raise `VERSION` in `app/js/version.js` to the same number. A test compares the two.
3. Get the owner's approval of the number and the text. Merging publishes them.
4. After the merge, the **Release** workflow creates the tag and the release on GitHub. Check that it is under [Releases](https://github.com/nhoelterhoff/pagefold/releases). Never create the tag by hand, and never move one. A mistake gets a new patch version.

The files in `app/library/` have their own version, because they change less often and the plugin uses them too.

## Rules for changes

- **Never write to a file the e-reader writes.** The README lists the files Pagefold may write.
- **Keep the plugin's formats.** Positions, notes and progress files must stay readable by [githubsync.koplugin](https://github.com/nhoelterhoff/githubsync.koplugin).
- **Add no runtime dependencies** and no requests to hosts other than GitHub's API and the sign-in relay.
- **Add new app files to the list in `app/sw.js`**, or they are missing offline.
- **`app/library/` is copied into every new library.** Keep `AGENTS.md` true for the KOReader plugin as well as for Pagefold. The plugin downloads these files and `app/guides/*.epub` from `main` when it creates a library, so keep their names. Raise the version in all of them when you change one. Libraries that already exist are never updated by the app: their owners ask an agent to do it.
- **Change the guide books in `guides/`**, then run `node guides/build.mjs` (with `--covers` after a change to a cover). A test checks that `app/guides/` matches.
- **Use only text you may publish in fixtures.** Never commit your own books, notes or token.
- After a change to `xpointer.js`, the position tests must still match KOReader. `tests/make-positions.lua` explains how to rebuild the expected text.

Contributions are licensed under the [MIT License](LICENSE).
