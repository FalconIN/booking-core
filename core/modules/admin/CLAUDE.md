# `core/modules/admin`

Read-mostly support for the admin API (`core/api/routes/admin.js`) and UI (`core/web/admin/`).

- `reports.js` — run sheet, food prep, revenue. Read-only. Food prep aggregates with `SUM(quantity)` over `booking_items`; a booking is malformed ONLY if its package has `requires_food_choice` and zero item rows (bugs 8, 9).
- `blocks.js` — closure/private-event blocks; `resource_key NULL` = whole venue.
- `audit.js` — audit viewer queries (admin only).
- `notes.js` — staff notes (appends to `bookings.notes`, audit-logged).
- `csv.js` — CSV writer; neutralises formula-leading cells.

Rules: bookings are only created/changed through `modules/booking` (never an INSERT here). Money movements go through `modules/payments`. Role split lives in the route's `auth:` tier — `staff` operates, `admin` refunds/deletes/exports/anonymises/views audit.
