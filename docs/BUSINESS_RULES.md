# Verified Business Rules

All rules below were verified against the Go source code (`concert-app-be`) and its migrations. They are the parity contract for the Express backend. Do not simplify, reorder, or silently alter them.

---

## 1. Authentication

### 1.1 Customer registration

1. Trim whitespace from `name`; require non-empty and ≤ 150 Unicode code points (runes).
2. Normalize `email` to lowercase + trim; require a valid single mailbox address (`net/mail.ParseAddress`) whose parsed address equals the input and contains a dot.
3. Require `password` ≥ 8 Unicode code points.
4. Validate **before** any database access.
5. Check for an existing email; if found → `409 email already registered`.
6. Hash with bcrypt (cost `DefaultCost`, i.e. 10).
7. Persist `role = 'customer'` unconditionally.
8. The database `UNIQUE(email)` remains the final guard; duplicate-key error `1062` is mapped to the same `409`.
9. A JWT is returned immediately on success.

### 1.2 Password hashing

- bcrypt only, cost 10 (Go `bcrypt.DefaultCost`).
- `password_hash` is never serialized in any response (`json:"-"`).
- Login compares with bcrypt; the hash is not rehashed.

### 1.3 JWT behavior

- Algorithm: HS256 only. Any other algorithm (including `none`) is rejected.
- Claims: `user_id` (non-zero unsigned), `role` (`customer`|`admin`), `exp`, `iat`.
- Secret: `JWT_SECRET`. TTL: `JWT_EXPIRES_IN` (default 24h).
- `expires_in` in responses is integer seconds.
- Missing, malformed, expired, or invalid-signature token → `401 authentication required`.
- Tokens with `user_id = 0` or an unknown role are rejected even if signed correctly.
- There is no refresh token, no blacklist, and no server-side logout. A token remains valid until expiry.
- The `Authorization` scheme is case-insensitive and must be exactly two fields (`Bearer <token>`).

### 1.4 Admin authorization and anti-escalation

- Admin routes require a valid token whose `role` is exactly `admin`.
- Customer routes require a valid token whose `role` is exactly `customer` (admins get `403` on customer routes).
- `/auth/me` accepts either role.
- Registration ignores any client-supplied `role`; there is no self-service admin creation.
- Admins exist only via the separate `cmd/admin` CLI, which requires `ADMIN_PASSWORD` and relies on `UNIQUE(email)`.
- The verifier identity on payment approval/rejection is always the JWT `user_id`; a body-supplied verifier is ignored.
- Order creation takes the customer from the JWT; the body cannot select another user.

---

## 2. Events and ticket categories

### 2.1 Public visibility

- Public list default: `status = 'published'` **and** `event_date >= CURDATE()`.
- Public list explicit status: only `published` or `completed`; any other value → `400 invalid status filter`.
- Public detail: only `published` or `completed`; `draft`/`cancelled`/nonexistent all → `404 event not found` (no information leak).
- `completed` events remain publicly accessible as history.
- There is no public preview of unpublished events.
- Admin endpoints are not subject to public visibility filters.

### 2.2 Event publication and validation

- `status` enum: `draft`, `published`, `cancelled`, `completed`; default `draft`.
- `sales_status` enum: `not_started`, `open`, `closed`; default `not_started`.
- Create/update requires trimmed non-empty title (≤255), description, location (≤255), and a non-zero `event_date`; optional image ≤500.
- Full update replaces all mutable event columns (status/sales_status included).
- Sales-status update changes **only** `sales_status`.
- Deleting an event with any ticket category → `409` (protects transactional data); otherwise cascades categories and artist links.
- Event–artist association replacement is transactional: empty list clears; duplicates/zero IDs/missing field → `400`; missing event/artist → `404`; failures keep prior associations.

### 2.3 Sales open/closed behavior

- Order creation requires the event to be **both** `published` and `sales_status = 'open'`.
- Closing sales (`sales_status = 'closed'`) immediately blocks new orders; it does not modify existing orders, payments, or tickets.
- `not_started` also blocks orders.

### 2.4 Category quota and price

- `quota` is total capacity, `INT UNSIGNED`, validated `≥ 0`.
- Category name: trimmed non-empty, ≤100; unique **within an event** (`UNIQUE(event_id, name)`).
- Price: `DECIMAL(12,2)`; must be `≥ 0`, at most 2 fractional digits, and `≤ 9999999999.99`.
- Updating a category's price never rewrites historical `order_items` snapshots.
- Deleting a category referenced by any `order_item` → `409`.
- Listing categories for a missing event → `404`.
- Public and admin category list ordering: `name ASC, id ASC`.

---

## 3. Orders and quota

### 3.1 Quota definition (single source of truth)

For a given ticket category:

```
sold     = SUM(order_items.quantity) for orders.status = 'paid'
reserved = SUM(order_items.quantity) for orders.status = 'pending' AND orders.expires_at > now
available = ticket_categories.quota - sold - reserved
```

- Quantities are summed, not orders.
- `cancelled` and `expired` orders consume nothing.
- The `tickets` table is not part of quota calculation.
- Exactly the same query is used for booking and admin availability.

### 3.2 Availability semantics

- `sold` = paid tickets/reserved quantities.
- `reserved` = unexpired pending quantities.
- An order past `expires_at` stops reserving capacity immediately, even though its row still says `pending` (no expiry worker).
- Booking exactly the remaining quota succeeds; booking one more fails.

### 3.3 Price snapshotting

- Unit price is read from `ticket_categories.price` at booking time.
- `subtotal = unit_price × quantity`, computed in decimal.
- `orders.total_amount = Σ subtotal`.
- Later category price changes do not affect existing order items or totals.

### 3.4 Order creation rules

- Customer taken from JWT.
- `event_id` must be non-zero and the event must be `published` + `open`; else `400 event is not available for ordering`.
- Items must be non-empty; each `ticket_category_id` non-zero, `quantity > 0`, no duplicate category IDs; else `400 invalid order items` / `invalid order data`.
- Every category must belong to the requested event; else `400 ticket category does not belong to event`.
- Insufficient quota → `409 insufficient ticket quota`.
- Order status starts `pending`.
- `expires_at = now + ORDER_PENDING_TTL` (default 15m).
- `order_code = "ORD-" + 16 lowercase hex chars` (8 random bytes), unique.
- All order + item inserts happen in the booking transaction.

### 3.5 Concurrency / overselling prevention (critical)

The Go implementation fixed a real MySQL REPEATABLE READ overselling bug. Required behavior:

1. Start a transaction.
2. Lock the relevant `ticket_categories` rows with `SELECT ... FOR UPDATE` (restricted to the event).
3. Read quota usage with a **locking current read** (`... FOR UPDATE`), not a plain snapshot read. Under REPEATABLE READ, a plain read after waiting on the category lock can miss competitors' newly committed orders.
4. Reject if `sold + reserved + requested > quota`.
5. Insert order and items in the same transaction.

Verified by real-MySQL tests: with quota 1 and two concurrent buyers, exactly one succeeds; with quota 3 and six concurrent buyers, exactly three succeed.

**Forbidden implementations:** `SELECT` → compute in application → `INSERT` without locks; relying on a Prisma `aggregate()` snapshot read; using `SERIALIZABLE` as a substitute without verifying behavior; any retry loop that can insert twice.

---

## 4. Payment

### 4.1 Methods

- `bank_transfer` display availability is `true` only when `BANK_NAME`, `BANK_ACCOUNT_HOLDER`, and `BANK_ACCOUNT_NUMBER` are all non-empty; response still includes the configured (possibly empty) bank fields.
- Empty bank configuration sets `bank_transfer.available` to `false` but does **not** block bank-transfer initiation, matching Go.
- `qris.available` is `false` because the only provider is `UnconfiguredQRIS`.
- Attempting QRIS initiation when unconfigured → `503 qris provider is not configured`. No fake QR, reference, or simulated success may ever be generated.
- The provider abstraction must remain so a real QRIS provider can be added later.

### 4.2 Initiation

- Order must belong to the JWT customer; otherwise `404`.
- Reject when order is `cancelled`, `expired`, `paid`, or `expires_at <= now` → `409 order is not eligible for payment`.
- Method must be exactly `bank_transfer` or `qris` → else `400 invalid payment method`. Go performs this check after order ownership/eligibility, and Express preserves that ordering.
- If a payment exists and is not `rejected` → `409 payment already exists`.
- If a payment exists and is `rejected` → **resubmit on the same row**: reset status `pending`, clear `rejection_reason`, `verified_by`, `verified_at`, and provider fields; keep payment id and order relationship; no second row.
- New payment amount is copied from the order total; status `pending`.
- **Initiation never marks the order paid.**

### 4.3 Proof upload

- Multipart field name: `proof`.
- Max size `PAYMENT_MAX_UPLOAD` (default 5 MiB).
- Extensions: `.jpg`, `.jpeg`, `.png`, `.webp` (case-insensitive; stored extension is normalized to lowercase).
- Client MIME is ignored. Content must have a JPEG/PNG/WebP signature; Go accepts any allowed signature with any allowed extension, so Express does too.
- Missing/not-owned order or payment → `404 payment not found` in the Go proof handler.
- Order must be `pending` and unexpired; a `verified` payment is also rejected as `409 order is not eligible for payment`.
- Any non-verified payment status, including `rejected`, can upload a new proof directly and move to `pending_verification`; rejection/verification metadata is cleared.
- File is stored under `STORAGE_PATH` with a server-generated 16-byte hex (32-character) name and normalized extension; original filename and client MIME never become storage metadata.
- Storage writes use exclusive creation. Admin reads/deletes resolve the DB path inside the configured root and reject traversal; proof paths are never serialized and there is no public proof URL.
- The new file must be stored before the DB update. The conditional update and returned-row read share a transaction. If the update fails, the new file is deleted and the old proof is preserved.
- Only after DB success is the old proof deleted, best-effort. Cleanup failure does not turn a successful upload into a failure.

### 4.4 Admin verification

Preconditions inside one transaction with row locks (payment first, then order):

1. Payment must exist → else `404`.
2. Payment status must be `pending_verification` → else `409 payment is not pending verification`.
3. Order must be `pending` → else `409 order is not pending`.
4. Order `expires_at` must be after server now → else `409 order has expired`.
5. On approve, `payment.amount` must equal `order.total_amount` → else `409 payment amount does not match order total`.
6. Action must be `approve` or `reject`; reject requires a non-empty trimmed reason → else `400`.
7. Conditional update must affect exactly one row (`WHERE status = 'pending_verification'` / `WHERE status = 'pending'`); otherwise `409`.

Effects:

- **Approve:** payment → `verified`, set `verified_by` (admin JWT) and `verified_at`; order → `paid`; issue tickets in the same transaction.
- **Reject:** payment → `rejected`, set `verified_by`, `verified_at`, `rejection_reason`; order remains `pending`; no tickets.
- Concurrent double verification: exactly one succeeds; the other fails safely with `409`.
- Verification of cancelled/expired/paid orders is impossible.

Express implementation boundaries:

- One Prisma interactive transaction with `RepeatableRead` isolation.
- Parameterized raw `SELECT ... FOR UPDATE` locks the payment first and order second; no interpolated SQL values.
- Payment and order updates use conditional `updateMany` predicates and require exactly one affected row.
- Ticket issuance receives the same transaction client; a thrown insert/code-generation error aborts and rolls back payment, order, and all partial tickets.
- Mock tests prove service rollback behavior and transaction wiring, not real MySQL behavior. The guarded MySQL suite is prepared but unexecuted; see `PAYMENT_CONCURRENCY_TEST.md`.

### 4.5 Rejected payment resubmission

- Re-initiating sets the existing rejected payment back to `pending` and clears rejection/verification metadata.
- Uploading a new proof sets it to `pending_verification` and clears previous rejection data.
- Resubmission requires the order to still be `pending` and within `expires_at`.
- Verified payments can never be resubmitted.
- The rejection reason is returned to the customer in payment responses.

---

## 5. Ticket issuance

1. Trigger: admin **approval** of a `pending_verification` payment. No manual endpoint.
2. One ticket per purchased unit; per order item, `seq` runs `1..quantity`.
3. Each ticket:
   - code `TCK-` + 32 lowercase hex chars (16 random bytes / 128 bits, `crypto/rand`);
   - status `valid`;
   - unique `code`, unique `(order_item_id, seq)`.
4. Ticket code collisions are retried up to 5 times with a fresh code; a duplicate `(order_item_id, seq)` is a hard error.
5. Issuance runs in the **same transaction** as payment verification and order update. Any failure rolls back payment `verification`, order `paid`, and all partial tickets.
6. Rejected payments, cancelled orders, expired orders, and amount mismatches produce no tickets.
7. Duplicate prevention layers: state transition guard, `FOR UPDATE` locks, transactional insert, `UNIQUE(code)`, `UNIQUE(order_item_id, seq)`.
8. Ticket QR:
   - generated on demand as PNG (256px, Medium EC);
   - payload is the ticket code only — no PII, payment data, or database IDs;
   - never stored on disk/in DB;
   - `X-Content-Type-Options: nosniff`, `Cache-Control: private, no-store`.
9. Ownership is enforced in SQL through `tickets → order_items → orders.user_id`; foreign tickets return `404`.
10. No check-in, status change, or manual issuance endpoints exist.

---

## 6. Dashboard metrics (exact definitions)

| Metric | Definition |
|---|---|
| `tickets_sold` | `SUM(order_items.quantity)` over orders with `status = 'paid'`. |
| `total_orders` | Count of all orders regardless of status. |
| `successful_payments` | Count of payments with `status = 'verified'`. |
| `total_revenue` | `SUM(payments.amount)` for `status = 'verified'`, decimal. |
| `pending_orders` | Orders with `status = 'pending'` **and** `expires_at > now`. |
| `pending_verification_payments` | Count of payments with `status = 'pending_verification'`. |
| `per_event[].tickets_sold` | Paid-order item quantities grouped by the order's event. |
| `per_event[].total_orders` | All orders grouped by the order's event. |
| `per_event[].revenue` | Verified payment amounts grouped by the order's event; each payment counted once even for multi-item orders. |
| `per_event[].event_id/title` | Event id and title; events ordered by id ascending. |

Additional rules verified against `dashboard/repository.go`:

- An order maps to exactly one event through `MIN(ticket_categories.event_id)` across its items. Orders without items do not appear in `per_event`.
- Global `total_orders` counts all orders, including pending, expired, cancelled, paid, and orders without items.
- Per-event `total_orders` counts all order statuses, but only orders with at least one item.
- Revenue is the sum of `payments.amount` where payment status is `verified`; order status is not an additional revenue filter. Pending, pending-verification, and rejected payments never contribute.
- Per-event revenue joins each payment to its order and the order→event map, so multi-item/multi-category orders do not multiply revenue.
- Tickets sold comes from `order_items.quantity` for paid orders. The `tickets` table and ticket statuses (`valid`, `used`, `cancelled`) are not queried.
- Pending orders require `status = 'pending' AND expires_at > now`; null or past expiry is excluded.
- `per_event` is the union of events reached by all-order counts, paid sales, or verified revenue, sorted by event id ascending. Events with orders but no paid sales/revenue appear with zero values; events with no orders and no verified payment are omitted.
- Event status (`draft`, `cancelled`, etc.) does not filter dashboard metrics.
- Empty data → numeric metrics `0`, decimal metrics `"0"`, and `per_event: []` (never `null`).
- No date-range filters, status filters, pagination, category breakdown, total-event metric, or separate order/payment status statistics exist. Unknown query fields are ignored.
- Metrics use SQL aggregates, not in-memory scans. Revenue uses MySQL `DECIMAL` aggregation and serializes as a trimmed decimal string, never a JavaScript float.

Express implementation:

- `PrismaDashboardRepository` runs the same separate aggregate queries as Go, including three per-event aggregates followed by event-title lookup.
- Raw SQL values are parameterized with `Prisma.sql`; the order→event subquery is static SQL.
- The service injects one server timestamp for the pending-order predicate.
- Repository errors propagate to the existing generic `500 internal server error` boundary.
- Mock tests verify DTOs, authorization, zero behavior, sorting, decimal precision, and fan-out prevention. A guarded MySQL dataset suite is prepared but unexecuted; see `DASHBOARD_MYSQL_TEST.md`.

---

## 7. Order and payment status machines

### Order

```
pending ──(admin approves verified payment)──> paid
pending ──> cancelled   (no API endpoint yet)
pending ──> expired     (no API endpoint/worker yet; time-based exclusion only)
paid / cancelled / expired are terminal for the current feature set
```

- Only `pending` orders may proceed to payment review.
- `verified` payment transitions its order to `paid` atomically.
- `rejected` payment leaves the order `pending`.
- `cancelled`/`expired` can never be treated as paid.
- Payment verification rejects cancelled/expired/paid orders and orders past `expires_at` with `409`.

### Payment

```
pending ──(proof upload)──> pending_verification ──(approve)──> verified
                                              └────(reject)──> rejected ──(re-initiate)──> pending
```

- Verified payments are immutable for resubmission.
- Rejection always records a reason and verifier metadata.
- One payment row per order (`UNIQUE(order_id)`).

---

## 8. Pagination, DTO, and serialization rules

- `page` default 1; `per_page` default 20; `per_page > 100` is clamped to 100; non-numeric or `< 1` → `400 invalid pagination`.
- All lists return `meta = {page, per_page, total}` where `per_page` is the **clamped** value for services that clamp before responding. (Event list reports the raw parsed `per_page`; this nuance must be verified per endpoint in parity tests.)
- Money: decimal strings, trailing zeros trimmed; never floats.
- Timestamps: RFC 3339 with server-local offset; `event_date` as midnight timestamp; `start_time` as a timestamp whose time part is used.
- Error bodies: `{"success":false,"message":"<stable message>"}`; raw DB/filesystem errors never exposed.
- Deletes: success envelope without `data`.
- Binary endpoints bypass the envelope.

---

## 9. Explicitly undocumented or unimplemented behavior

These are **known gaps**, not requirements to invent:

- No automatic expiry job; stale `pending` orders stay `pending` forever until a future worker exists.
- No order cancellation endpoint.
- No ticket check-in or status changes.
- No QRIS provider; QRIS must stay unavailable.
- No refresh tokens or revocation.
- No dashboard date filters.
- No customer profile/password endpoints.
- No artist/event image upload (URLs only).
- No admin user management.
- Artist create/update handler currently maps some service errors to `400` and some internal errors to `400` rather than `500`; parity tests must decide whether to preserve the observable status codes exactly.
## Express Phase 4C.3 order implementation

The Express order module preserves the Go rules: only published/open events can
be ordered; category IDs must belong to the event; quantities are positive and
unique per request; prices are snapshotted; pending orders expire using
`ORDER_PENDING_TTL`; sold quantity is paid orders and reserved quantity is
unexpired pending orders. Booking locks categories and usage rows with
parameterized `FOR UPDATE` reads in one transaction. A MySQL concurrency test is
documented but not executed without an explicitly isolated test database.

## Express Phase 4C.4 payment and ticket implementation

The Express payment module preserves the Go lifecycle: `pending` payment creation
or rejected-row reinitiation, proof upload to `pending_verification`, and admin
approval to `verified` or rejection to `rejected`. Orders remain `pending` until
approval commits. Customer DTOs omit proof paths, verifier metadata, and provider
QR data; admin DTOs expose proof presence but never the path.

`UnconfiguredQRISProvider` is the only configured provider and reports
`configured = false`; QRIS initiation fails with `503` before duplicate-payment
lookup. No static QR, fake reference, callback, or simulated success exists.

Tickets are issued only inside successful approval, one per order-item unit,
with per-item sequences, 128-bit `TCK-` codes, `valid` initial status, uniqueness
constraints, and code-collision retry. Ticket list/detail/QR enforce ownership
through the order relation. QR PNGs are generated on demand from the ticket code
only.

Known intentional divergence: Go's admin payment-list handler maps repository
errors to `400` with raw error text. Express returns generic `500 internal server
error` to avoid exposing database details. Customer payment-detail and proof
handlers map missing/not-owned records to `404 payment not found`, matching the
actual Go handlers rather than the earlier matrix wording.

## Express Phase 4D audit enforcement

- All 39 Go routes are now registered, including admin event availability and
  admin order detail.
- Artist update validates without calling create; list/detail include event
  summaries and timestamps. Event list uses raw-model omission/timestamp
  behavior, while detail/create/update use the fixed Go DTO.
- Category create/update share validation; event update trims title/location and
  defaults omitted status fields. Artist/category/order pagination rejects
  invalid values and reports clamped limits; event-list metadata keeps the Go
  raw-`per_page` nuance.
- Category/order decimals trim trailing zeros. Admin order lists exclude
  soft-deleted users; admin order/payment details suppress deleted-user PII.
- Proof update locks the payment row, returns the actual displaced path, and
  cleans that path only after commit. Multipart accepts one `proof` file and no
  extra fields. Existing empty proof files are served like Go.
- Payment verification throws on any post-write conditional-update conflict so
  Prisma cannot commit a partial approval, and returns the admin DTO from inside
  the transaction. Order creation also returns its DTO from inside the transaction.
- Registration rejects passwords over 72 UTF-8 bytes and login treats them as
  invalid credentials, preventing bcrypt truncation. JWT/JSON IDs require safe
  integer values where JavaScript numbers are used.
- Malformed JSON uses endpoint-specific Go messages; unsupported URL-encoded
  bodies are no longer accepted.

Phase 4D did not execute MySQL integration tests because no verified isolated
environment was configured. Order concurrency, payment atomicity, dashboard
aggregation, and schema constraint suites are implemented but remain unexecuted.
Public-event `CURDATE()` timezone behavior, stateless deleted-user tokens, rate
limiting, deadlock retry, and physical index/constraint-name metadata remain
documented limitations rather than unilateral contract changes.

