# Security policy

## Report a vulnerability

Please use [private vulnerability reporting](https://github.com/nhoelterhoff/pagefold/security/advisories/new), not a public issue. Include the steps to reproduce and your iOS version. Remove your token from anything you attach.

Only the latest version is supported. Installed apps update themselves.

## How the token is protected

- You type a fine-grained token into the app once. It is stored on the phone, in the site's own IndexedDB, without encryption. **Sign out** in the app's menu deletes it from the phone.
- It is sent only to `api.github.com`. The page's Content Security Policy blocks every other address, and there is no server, analytics or third-party script.
- EPUB content is treated as hostile. Scripts, frames, event handlers and remote addresses are removed before a book is shown.

## What you can do

1. Give the token access to **only your reading repository**, with **Contents: Read and write** and nothing else.
2. Set an expiry date.
3. Revoke the token in your [GitHub settings](https://github.com/settings/personal-access-tokens) if you lose the phone.
4. Publish your own copy if you do not want to trust someone else's. A published page can read the token you type into it. Pages from the same GitHub account share one web address, so any other site you publish there can read it too, unless Pagefold has its own domain.
