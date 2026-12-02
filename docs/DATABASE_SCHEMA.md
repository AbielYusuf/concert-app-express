# Database Contract — Tables, Columns, Constraints

**Source of truth:** `concert-app-be/migrations/000001_create_schema.sql`, `000002_manual_payments.sql`, `000003_create_tickets.sql`, and `internal/models/models.go`.
**Engine/charset:** InnoDB, `utf8mb4`, `utf8mb4_unicode_ci`.
**Rule:** This is the contract the Express backend must preserve. No migration was generated or executed in Phase 4A.

> Table order reflects FK dependencies. The migration test asserts exactly these nine tables: `artists, event_artists, events, order_items, orders, payments, ticket_categories, tickets, users`.

---

## 1. `users`

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | `BIGINT UNSIGNED` | no | auto-increment | PK |
| `name` | `VARCHAR(150)` | no | — | — |
| `email` | `VARCHAR(255)` | no | — | `UNIQUE` |
| `password_hash` | `VARCHAR(255)` | no | — | never serialized |
| `role` | `ENUM('customer','admin')` | no | `'customer'` | — |
| `created_at` | `DATETIME(6)` | no | — | — |
| `updated_at` | `DATETIME(6)` | no | — | — |
| `deleted_at` | `DATETIME(6)` | yes | `NULL` | GORM soft delete; `INDEX idx_users_deleted_at` |

**PK:** `id` |
**Unique:** `email` |
**Index:** `idx_users_deleted_at (deleted_at)` |
**Delete behavior:** soft delete in GORM; physical delete is restricted by `orders.user_id` FK.

---

## 2. `artists`

| Column | Type | Null | Notes |
|---|---|---|---|
| `id` | `BIGINT UNSIGNED` | no | PK, auto-increment |
| `name` | `VARCHAR(150)` | no | — |
| `description` | `TEXT` | yes | — |
| `photo` | `VARCHAR(500)` | yes | URL string; no upload endpoint |
| `created_at` | `DATETIME(6)` | no | — |
| `updated_at` | `DATETIME(6)` | no | — |

**PK:** `id` |
**Indexes/constraints:** none beyond PK.

---

## 3. `events`

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | `BIGINT UNSIGNED` | no | auto-increment | PK |
| `title` | `VARCHAR(255)` | no | — | — |
| `description` | `TEXT` | no | — | — |
| `location` | `VARCHAR(255)` | no | — | — |
| `event_date` | `DATE` | no | — | serialized as RFC 3339 midnight |
| `start_time` | `TIME` | yes | `NULL` | — |
| `image` | `VARCHAR(500)` | yes | `NULL` | URL string |
| `status` | `ENUM('draft','published','cancelled','completed')` | no | `'draft'` | public visibility gate |
| `sales_status` | `ENUM('not_started','open','closed')` | no | `'not_started'` | order gate |
| `created_at` | `DATETIME(6)` | no | — | — |
| `updated_at` | `DATETIME(6)` | no | — | — |

**PK:** `id` |
**Indexes:** `idx_events_date (event_date)`, `idx_events_status (status)`, `idx_events_sales_status (sales_status)` |
**Delete behavior:** deleting an event cascades `ticket_categories` and `event_artists` (FK CASCADE), but is blocked in practice by `ticket_categories → order_items` RESTRICT when transactional data exists.

---

## 4. `event_artists` (join table)

| Column | Type | Null | Notes |
|---|---|---|---|
| `event_id` | `BIGINT UNSIGNED` | no | PK part, FK → `events.id` `ON DELETE CASCADE` |
| `artist_id` | `BIGINT UNSIGNED` | no | PK part, FK → `artists.id` `ON DELETE CASCADE` |

**PK:** `(event_id, artist_id)` — also enforces no duplicate association |
**FKs:** `fk_event_artists_event`, `fk_event_artists_artist` |

---

## 5. `ticket_categories`

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | `BIGINT UNSIGNED` | no | auto-increment | PK |
| `event_id` | `BIGINT UNSIGNED` | no | — | FK → `events.id` `ON DELETE CASCADE` |
| `name` | `VARCHAR(100)` | no | — | — |
| `price` | `DECIMAL(12,2)` | no | — | monetary |
| `quota` | `INT UNSIGNED` | no | — | total capacity |
| `created_at` | `DATETIME(6)` | no | — | — |
| `updated_at` | `DATETIME(6)` | no | — | — |

**PK:** `id` |
**Unique:** `uq_ticket_categories_event_name (event_id, name)` |
**FK:** `fk_ticket_categories_event` |
**Index coverage:** `event_id` is the left prefix of `uq_ticket_categories_event_name`; the Go migration creates no separate standalone `event_id` index. |

---

## 6. `orders`

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | `BIGINT UNSIGNED` | no | auto-increment | PK |
| `order_code` | `VARCHAR(100)` | no | — | `UNIQUE`; `ORD-` + 16 hex chars |
| `user_id` | `BIGINT UNSIGNED` | no | — | FK → `users.id` `ON DELETE RESTRICT` |
| `total_amount` | `DECIMAL(12,2)` | no | — | sum of item subtotals |
| `status` | `ENUM('pending','paid','cancelled','expired')` | no | `'pending'` | — |
| `expires_at` | `DATETIME(6)` | yes | `NULL` | `now + ORDER_PENDING_TTL` |
| `created_at` | `DATETIME(6)` | no | — | — |
| `updated_at` | `DATETIME(6)` | no | — | — |

**PK:** `id` |
**Unique:** `order_code` |
**Indexes:** `idx_orders_user_id (user_id)`, `idx_orders_status (status)` |
**FK:** `fk_orders_user` (RESTRICT) |

---

## 7. `order_items`

| Column | Type | Null | Notes |
|---|---|---|---|
| `id` | `BIGINT UNSIGNED` | no | PK, auto-increment |
| `order_id` | `BIGINT UNSIGNED` | no | FK → `orders.id` `ON DELETE CASCADE` |
| `ticket_category_id` | `BIGINT UNSIGNED` | no | FK → `ticket_categories.id` `ON DELETE RESTRICT` |
| `quantity` | `INT UNSIGNED` | no | > 0 enforced by service |
| `unit_price` | `DECIMAL(12,2)` | no | price snapshot |
| `subtotal` | `DECIMAL(12,2)` | no | `unit_price × quantity` snapshot |
| `created_at` | `DATETIME(6)` | no | — |
| `updated_at` | `DATETIME(6)` | no | — |

**PK:** `id` |
**FKs:** `fk_order_items_order` (CASCADE), `fk_order_items_category` (RESTRICT) |
**Indexes:** InnoDB FK-support indexes named `fk_order_items_order (order_id)` and `fk_order_items_category (ticket_category_id)`. |

> Delete contract: deleting an order cascades its items; deleting a category with order items is restricted.

---

## 8. `payments`

Created in migration 1, extended in migration 2.

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | `BIGINT UNSIGNED` | no | auto-increment | PK |
| `order_id` | `BIGINT UNSIGNED` | no | — | FK → `orders.id` `ON DELETE CASCADE`; `UNIQUE` (one payment per order) |
| `method` | `ENUM('bank_transfer','qris')` | no | `'bank_transfer'` | added in 000002 |
| `amount` | `DECIMAL(12,2)` | no | — | must equal order total on approval |
| `status` | `ENUM('pending','pending_verification','verified','rejected')` | no | `'pending'` | `pending_verification` added in 000002 |
| `verified_by` | `BIGINT UNSIGNED` | yes | `NULL` | FK → `users.id` `ON DELETE SET NULL` |
| `verified_at` | `DATETIME(6)` | yes | `NULL` | — |
| `rejection_reason` | `TEXT` | yes | `NULL` | required when rejecting |
| `proof_path` | `VARCHAR(500)` | yes | `NULL` | added in 000002; server-side only |
| `provider_reference` | `VARCHAR(255)` | yes | `NULL` | added in 000002; QRIS only |
| `provider_qr_data` | `TEXT` | yes | `NULL` | added in 000002; QRIS only; never serialized |
| `provider_expires_at` | `DATETIME(6)` | yes | `NULL` | added in 000002; QRIS only |
| `created_at` | `DATETIME(6)` | no | — | — |
| `updated_at` | `DATETIME(6)` | no | — | — |

**PK:** `id` |
**Unique:** `order_id` (prevents duplicate initiation at the DB level) |
**Indexes:** `idx_payments_status (status)` plus the InnoDB FK-support index on `verified_by`. |
**FKs:** `fk_payments_order` (CASCADE), `fk_payments_verifier` (SET NULL) |

**Migration 1 original status enum:** `('pending','verified','rejected')`; migration 2 modifies it to include `pending_verification`.

**Down migration 000002:** drops `provider_expires_at`, `provider_qr_data`, `provider_reference`, `proof_path`; reverts status enum; drops `method`.

---

## 9. `tickets`

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | `BIGINT UNSIGNED` | no | auto-increment | PK |
| `order_item_id` | `BIGINT UNSIGNED` | no | — | FK → `order_items.id` `ON DELETE CASCADE` |
| `seq` | `INT UNSIGNED` | no | — | 1..quantity within an order item |
| `code` | `VARCHAR(64)` | no | — | `TCK-` + 32 hex chars |
| `status` | `ENUM('valid','used','cancelled')` | no | `'valid'` | no endpoint changes it yet |
| `created_at` | `DATETIME(6)` | no | — | — |
| `updated_at` | `DATETIME(6)` | no | — | — |

**PK:** `id` |
**Unique:** `uq_tickets_code (code)`, `uq_tickets_item_seq (order_item_id, seq)` |
**FK:** `fk_tickets_order_item` (CASCADE) |
**Index coverage:** `order_item_id` is the left prefix of `uq_tickets_item_seq`; the Go migration creates no separate standalone `order_item_id` index. |

---

## 10. Relationship diagram (textual)

```text
users 1 ─── * orders 1 ─── * order_items * ─── 1 ticket_categories * ─── 1 events
  │                              │                                        │
  │                              └── * tickets                            └── * event_artists * ─── 1 artists
  └── 1 orders (owner)           payments 1 ─── 1 orders (one-to-one)
  └── 0..1 payments.verified_by (SET NULL)
```

- One order belongs to exactly one user.
- One order has one or more items; by construction all items belong to categories of a single event.
- One order has at most one payment (`UNIQUE order_id`).
- One order item has exactly `quantity` tickets.
- Events ↔ artists is many-to-many through `event_artists`.

---

## 11. Monetary precision and numeric rules

- All money columns are `DECIMAL(12,2)` → max `9,999,999,999.99`, two fractional digits.
- Go uses `shopspring/decimal` end-to-end; totals are computed in decimal, never float.
- Express/Prisma must use `Decimal` (not `number`) for reads/writes/comparisons and serialize as strings with trailing zeros trimmed to match the existing API.
- Category price validation rejects > 2 fractional digits and > `9999999999.99`.
- Quota is `INT UNSIGNED`; application validation rejects negatives and the DB rejects values > `4,294,967,295`.

---

## 12. Delete-behavior matrix

| Parent deletion | Effect on child | Enforced by |
|---|---|---|
| `users` → `orders` | blocked | FK RESTRICT |
| `users` → `payments.verified_by` | set NULL | FK SET NULL |
| `events` → `ticket_categories` | cascade | FK CASCADE |
| `events` → `event_artists` | cascade | FK CASCADE |
| `artists` → `event_artists` | cascade | FK CASCADE |
| `orders` → `order_items` | cascade | FK CASCADE |
| `orders` → `payments` | cascade | FK CASCADE |
| `ticket_categories` → `order_items` | blocked | FK RESTRICT |
| `order_items` → `tickets` | cascade | FK CASCADE |

Application-level guards add earlier, friendlier `409` responses (event with categories, artist with events, category with items).

---

## 13. Order quota calculations (must be preserved exactly)

For each category:

- `sold` = `SUM(order_items.quantity)` over joined orders with `orders.status = 'paid'`.
- `reserved` = `SUM(order_items.quantity)` over joined orders with `orders.status = 'pending'` **and** `orders.expires_at > now`.
- `available` = `ticket_categories.quota - sold - reserved`.
- `cancelled` and `expired` orders consume nothing.
- Quantities are summed, not order counts. The `tickets` table is **not** involved in quota math.

Booking check: `sold + reserved + requested_quantity <= quota`, performed with a locking current read while category rows are locked `FOR UPDATE`.

---

## 14. Ticket issuance and payment verification persistence

- Approval transaction: lock payment → lock order → validate state/expiry/amount → conditional update payment → conditional update order to `paid` → insert `quantity` ticket rows per item → commit.
- `UNIQUE(order_id)` on payments, `UNIQUE(code)` and `UNIQUE(order_item_id, seq)` on tickets are the last line of defense against duplicates.
- Any insert/update failure rolls back payment, order, and tickets together.

Phase 4D schema audit result: all nine tables and logical constraints match.
Prisma currently declares extra standalone indexes for
`ticket_categories.event_id` and `tickets.order_item_id`, uses different names
for some order-item support indexes, and omits explicit names for several
unique/FK constraints. These are physical metadata differences only; no
functional Prisma schema change or database migration was made.

---

## 15. Migration structure

- Goose SQL migrations with `-- +goose Up` / `-- +goose Down`.
- No GORM `AutoMigrate`.
- No seed/dummy data.
- `000001`: base schema (users, artists, events, event_artists, ticket_categories, orders, order_items, payments).
- `000002`: manual payments (method, status enum extension, proof/provider columns).
- `000003`: tickets table.
- Integration test verifies reproducible reset from a blank schema and the required unique indexes.
