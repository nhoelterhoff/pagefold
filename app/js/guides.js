// The books that come with the app. Read without GitHub, everything about them stays on the phone.
// A library that Pagefold creates gets them as files, and from then on they are books like any other.
export const GUIDES = [
  { sha: 'guide-reading', name: 'Reading in Pagefold.epub', file: 'guides/reading.epub', folder: 'guides' },
  { sha: 'guide-library', name: 'Your Library on GitHub.epub', file: 'guides/library.epub', folder: 'guides' },
  // From githubsync.koplugin, docs/samples: a newspaper made with its converter.
  { sha: 'guide-sample', name: 'The Daily Edition - Sample.epub', file: 'guides/sample.epub', folder: 'guides' },
];

/**
 * What else a library that Pagefold creates starts with, so that people and AI agents find their way around:
 * the path there, and the file in library/. Claude Code looks for skills in a folder of its own.
 */
export const PAPERS = new Map([
  ...['README.md', 'AGENTS.md', 'CLAUDE.md'].map((name) => [name, name]),
  ...['daily-edition', 'handle-notes'].flatMap((name) => [
    [`.agents/skills/${name}/SKILL.md`, `skills/${name}/SKILL.md`],
    [`.claude/skills/${name}/SKILL.md`, `skills/${name}/claude.md`],
  ]),
]);

/** Other books go by the SHA of their file, which never looks like this. */
export const guide = (sha) => GUIDES.find((g) => g.sha === sha);
