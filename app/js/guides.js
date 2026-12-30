// The books that come with the app. They are read like any other, but nothing about them ever goes to GitHub.
export const GUIDES = [
  { sha: 'guide-reading', name: 'Reading in Pagefold.epub', file: 'guides/reading.epub', folder: 'guides' },
  { sha: 'guide-library', name: 'Your Library on GitHub.epub', file: 'guides/library.epub', folder: 'guides' },
];

/** Other books go by the SHA of their file, which never looks like this. */
export const guide = (sha) => GUIDES.find((g) => g.sha === sha);
