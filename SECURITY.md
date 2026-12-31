# Security policy

## Report a vulnerability

Please use [private vulnerability reporting](https://github.com/nhoelterhoff/pagefold/security/advisories/new), not a public issue. Include the steps to reproduce and your iOS version. Remove your token from anything you attach.

Only the latest version is supported. Installed apps update themselves.

## How the sign-in is protected

- **On the phone:** the sign-in is stored in the site's own IndexedDB, without encryption. **Sign out** in the app's settings deletes it from the phone.
- **With GitHub:** GitHub gives the app a token that ends after a few hours and a refresh token to renew it. Both can only open the repositories you chose for the KOReader GitHub Sync app.
- **The relay:** GitHub does not let web pages read the answers of its sign-in, and asks for the GitHub App's secret when someone comes back from its page. [`relay/worker.js`](relay/worker.js) adds that secret, which is stored only in Cloudflare, and passes on the answers, and later the renewals. The tokens go through it, but it does not store or log them. It only calls GitHub's two sign-in addresses, only for this GitHub App, and only answers Pagefold's site.
- **Coming back from GitHub:** the answer in the address is removed at once, works one time, and only counts if the sign-in began in the same browser (state and PKCE).
- **With your own token:** the relay is not used, and the token is sent only to `api.github.com`.
- **Everything else** goes directly between the phone and `api.github.com`. The page's Content Security Policy blocks every other address, and there is no analytics or third-party script.
- EPUB content is treated as hostile. Scripts, frames, event handlers and remote addresses are removed before a book is shown.

## What you can do

1. Give the GitHub App, or your token, access to **only your reading repository**.
2. If you use a token, allow **Contents: Read and write** and nothing else, and set an expiry date.
3. If you lose the phone, revoke the [GitHub App's authorization](https://github.com/settings/apps/authorizations) or the [token](https://github.com/settings/personal-access-tokens). Revoking the app also signs out the e-reader.
4. Publish your own copy if you do not want to trust someone else's. A published page can read the sign-in you give it. Pages from the same GitHub account share one web address, so any other site you publish there can read it too, unless Pagefold has its own domain.
