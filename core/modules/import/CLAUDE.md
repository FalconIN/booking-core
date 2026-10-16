# `core/modules/import`

CSV import of bookings from a previous system (BUILD.md 8.8). Read-mostly plus calls into other modules.

- Everything goes through `createBooking()` with `source: 'import'` (capacity enforced, conflicts reported never forced). For `import` only, `createBooking` skips the offerable-slot check (lead time, windows, max advance) because historical bookings may be in the past or off today's slot grid.
- `finalizeImportedBooking` (booking module) moves a fresh import out of `held`; `recordImportedPayment` (payments module) writes a `manual` payment with `method = 'imported'`, no Stripe call and no event, so nothing is ever notified.
- Idempotent on `bookings.external_ref` (unique per `source = 'import'`).
- Dry-run is the default and writes nothing. Two rows in one file that clash with each other are only caught on `--apply`.
- Mapping format: see `MappingSchema` and `scripts/samples/`.
