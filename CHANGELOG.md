# Changes

What is new for readers. Fixes go live as soon as they are ready, so the app can already contain what is listed under "Unreleased". Settings shows the version and the date of the app on your phone.

## Unreleased

- On the iPhone Duo, a timer or music beside the clock no longer covers the buttons on the side.
- **See how long you have read.** “Stats” shows your reading time in the last seven days, on the e-reader and the phone together. Pagefold measures it like KOReader and saves it to your library in the same format. Time you read on the phone before this update is not known.
- A day you read on the phone without a connection now counts on the day you read, not on the day it syncs. A day counts from one minute of reading, as on the e-reader.
- **Add books from your phone.** In the library, open the settings and tap “Add a book”. You can read it at once, also offline, and Pagefold sends it to your library on GitHub, so your e-reader gets it too. On Android, you can also share an EPUB from another app with Pagefold.
- A tap at the very right turns to the next page, also beside the buttons and the clock on the iPhone Duo.

## 0.1.0

- **Signing in needs no code any more.** Tap “Continue with GitHub”, in the browser and in the app on the Home Screen. A token is the one backup. If you are signed in, you stay signed in.
- **See how many days in a row you have read.** The new tab “Stats” in the library counts days on your e-reader and your phone together, and shows the book you are closest to finishing. The days on the e-reader need its reading statistics in your library, which the KOReader plugin uploads.
- **Pagefold is ready for Android phones.** The back gesture closes the menu or the book before it leaves the app, and Pagefold shows how to install it. It has not been tried on a real Android phone yet, so please report what is odd.
- **Notes and places are safer.** Two phones with the same book open no longer overwrite each other's notes, and notes and pages are still saved after iOS has interrupted the app's storage. One book or note that cannot be synced no longer holds back the others.
- **Books open at the right place more reliably.** An old backup from the e-reader no longer takes you back, and a book opened right after the start also finds the newest place.
- **More books on the open iPhone Duo.** Held sideways, the library fills its whole width.
- **Fewer accidents while reading.** Swiping from the edge no longer changes the brightness or warmth, turns one page and not two on a phone held sideways, and a second finger no longer stops a highlight.
- **Marking and searching find more.** Words with hidden hyphens, common in German books, can be marked whole and found, and so can words with a curly apostrophe. Your own note on a highlight from the e-reader opens again when you tap it.
- **Calmer pages.** No more than two lines in a row end with a hyphen, a missing chapter no longer stops you, and styles in a book can no longer change the app around it.
- **Colors that fit.** The area around the clock follows brightness and warm light, and with night mode off the page stays light, also when the browser darkens other websites.
- **Better on iOS 27.** The page stays as it is when the keyboard opens for a note. The start picture can show again where the screen stayed black. If it does not, wait until the library says “Synced”, then remove Pagefold from the Home Screen and add it again.
- Coming back from another app, iOS 27 can leave an empty band above Pagefold on the open iPhone Duo. Pagefold now asks iOS to remove it. If it stays, fold and unfold the phone.
- With the phone sideways, the settings in the menu no longer cover Contents, Notes, Search and Go to.

## 0.0.1

The first release: a reader for iPhone that looks and behaves like KOReader, and shares books, reading position and notes with your e-reader through GitHub.

- **Start in a few minutes.** Create a private library with two guides and a sample newspaper in it, connect the one your e-reader already uses, or look around without an account.
- **Carry on where you stopped.** Pagefold opens a book at the newest position from your e-reader or phone. Sharing the position in both directions needs version 0.5.0 or later of the KOReader plugin.
- **Highlight in one motion.** Hold a word, drag, and let go to highlight, add a note, copy or search. Your notes go to your library on GitHub. Highlights made here do not appear on the e-reader yet.
- **Made for the iPhone Duo.** One page on the outer display, two on the inner one, with buttons and progress in the strip beside the clock.
- **Easy on the eyes in the evening.** Night mode follows the iPhone if you like, and warm light takes out most of the blue.
- **Read aloud** with the phone's own voice, from the page you are on.
- **See the time left** in the chapter, the book and the library, at your own pace.
- **Read offline.** Changes wait on the phone until there is a connection.
- **Ready for AI agents.** A new library contains instructions for agents that add a daily newspaper or work through your notes.

To get it, open https://nhoelterhoff.github.io/pagefold/ in Safari and add it to the Home Screen. If you already have it, it updates itself.
