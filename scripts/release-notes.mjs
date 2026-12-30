// Prints what CHANGELOG.md says about the app's version, or nothing when it is not a release yet.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { VERSION } from '../app/js/version.js';

/** The sections of the changelog by heading: "Unreleased", then versions, newest first. */
export function sections(text) {
  return new Map(text.split(/^## /m).slice(1).map((part) => {
    const [heading, ...body] = part.split('\n');
    return [heading.trim(), body.join('\n').trim()];
  }));
}

export const changelog = () => sections(readFileSync(new URL('../CHANGELOG.md', import.meta.url), 'utf8'));

if (process.argv[1] === fileURLToPath(import.meta.url)) process.stdout.write(changelog().get(VERSION) ?? '');
