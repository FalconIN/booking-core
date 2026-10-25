#!/usr/bin/env node
// Scaffolds a new venue from venues/_template: node scripts/new-venue.mjs <slug> --name="Venue Name"
// Creates venues/<slug>/{venue.json, DESIGN.md} from the template. The scaffold
// is deliberately NEUTRAL and carries no design at all: a venue's customer-facing
// frontend (theme, site, app) is venue-owned and not part of core (DECISIONS
// D11.1), so nothing here can silently share another venue's look. Each venue
// still needs its own DESIGN.md directions and bespoke site before launch
// (ONBOARDING.md).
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

writeFileSync(path.join(dest, 'DESIGN.md'), `# ${name}: design directions\n\n**Status: not started.** Research the brand (site, socials, logo, photos, audience), then propose THREE clearly different directions here (concept in one line, type pairing, palette hex values, layout approach, motion personality, signature interaction, imagery treatment). Stop for the owner's pick. Never reuse another venue's concept, display font, palette, hero composition or signature interaction.\n\n## Decision\n\n*Pending.*\n`);

console.log(`Created venues/${slug}. Next: fill venues/${slug}/venue.json (replace every TODO), then follow ONBOARDING.md.`);
