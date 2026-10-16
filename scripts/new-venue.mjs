#!/usr/bin/env node
// Scaffolds a new venue from venues/_template: node scripts/new-venue.mjs <slug> --name="Venue Name"
// Creates venues/<slug>/{venue.json, theme/, site/, DESIGN.md}. The scaffold is
// deliberately NEUTRAL, never a copy of another venue: its theme identity
// fields say TODO(design) and are made unique to the slug, so a forgotten
// design pass is visible and never silently shares another venue's look
// (DECISIONS D8.5). Each venue needs its own DESIGN.md directions and bespoke
// site before launch (ONBOARDING.md).
import { cpSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const slug = args.find((a) => !a.startsWith('--'));
const nameArg = args.find((a) => a.startsWith('--name='));
const name = nameArg ? nameArg.slice('--name='.length) : null;

if (!slug || !/^[a-z][a-z0-9_-]*$/.test(slug) || !name) {
  console.error('usage: node scripts/new-venue.mjs <slug> --name="Venue Name"   (slug: lowercase, starts with a letter)');
  process.exit(2);
}
const destRoot = process.env.NEW_VENUE_DEST ?? path.join(root, 'venues'); // override is for tests
const dest = path.join(destRoot, slug);
if (existsSync(dest)) { console.error(`venues/${slug} already exists; refusing to overwrite`); process.exit(1); }

cpSync(path.join(root, 'venues', '_template'), dest, { recursive: true });

const venuePath = path.join(dest, 'venue.json');
const venue = JSON.parse(readFileSync(venuePath, 'utf8'));
venue.venue.slug = slug;
venue.venue.name = name;
writeFileSync(venuePath, `${JSON.stringify(venue, null, 2)}\n`);

const themePath = path.join(dest, 'theme', 'theme.json');
const theme = JSON.parse(readFileSync(themePath, 'utf8'));
Object.assign(theme, {
  concept: `TODO(design): ${slug} needs its own concept (DESIGN.md)`,
  layout: `todo-${slug}-layout`,
  signature: `todo-${slug}-signature`,
  motion: `todo-${slug}-motion`,
  provisional: true,
});
writeFileSync(themePath, `${JSON.stringify(theme, null, 2)}\n`);

writeFileSync(path.join(dest, 'DESIGN.md'), `# ${name}: design directions\n\n**Status: not started.** Research the brand (site, socials, logo, photos, audience), then propose THREE clearly different directions here (concept in one line, type pairing, palette hex values, layout approach, motion personality, signature interaction, imagery treatment). Stop for the owner's pick. Never reuse another venue's concept, display font, palette, hero composition or signature interaction.\n\n## Decision\n\n*Pending.*\n`);

console.log(`Created venues/${slug}. Next: fill venues/${slug}/venue.json (replace every TODO), then follow ONBOARDING.md.`);
