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
