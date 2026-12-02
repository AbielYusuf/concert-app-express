# Frontend Integration Contract

**Target:** `concert-app-express`  
**Status:** documented from current source; not a production-readiness approval.

## 1. Base URL and transport

- Base URL: `{{BASE_URL}}` supplied by deployment; no host is hardcoded here.
- API prefix: `/api/v1`.
- JSON requests: `Content-Type: application/json`.
- Proof upload: `multipart/form-data`.
- QR/proof responses: binary image, not JSON.
- CORS allows one exact `FRONTEND_ORIGIN`; credentials/cookies are not enabled.
- Requests without `Origin` are allowed by CORS policy, but private endpoints still
  require Bearer authentication.

## 2. Authentication and token behavior

Header:

```http
Authorization: Bearer <access_token>
```

- JWT algorithm: HS256 only.
- Claims: `user_id`, `role`, `iat`, `exp`.
- Role is exactly `customer` or `admin`.
- Default lifetime is 24 hours when `JWT_EXPIRATION=24h`; deployment may override.
- No refresh token, logout revocation, or token blacklist exists.
- Login rejects soft-deleted users. Existing tokens are not rechecked against
  live deletion/role changes until expiry; this matches the stateless Go design.
- Passwords over 72 UTF-8 bytes are rejected to prevent bcrypt truncation.
- Frontend must not log or persist tokens in URLs, analytics, or public storage.

### Register

`POST /api/v1/auth/register`

```json
{
  "name": "Alice",
  "email": "alice@example.com",
  "password": "password123"
}
```

Success `201`:

```json
{
  "success": true,
  "message": "registration successful",
  "data": {
    "user": { "id": 1, "name": "Alice", "email": "alice@example.com", "role": "customer" },
    "access_token": "<jwt>",
    "token_type": "Bearer",
    "expires_in": 86400
  }
}
```

A client-supplied `role` is ignored. Duplicate email → `409`.

### Login

`POST /api/v1/auth/login`

```json
{ "email": "alice@example.com", "password": "password123" }
```

Success `200` uses the same data shape with message `login successful`.
Unknown email, wrong password, and deleted user all return generic `401`.

### Current user

`GET /api/v1/auth/me`

```json
{
  "success": true,
  "message": "current user",
  "data": {
    "user": { "id": 1, "name": "Alice", "email": "alice@example.com", "role": "customer" }
  }
}
```

## 3. Roles and route groups

| Area | Role |
|---|---|
| Health | public |
| Register/login | public |
| `/auth/me` | any valid token |
| Public events/artists/categories | public |
| Customer orders/payments/tickets | exact `customer` |
| Admin master/orders/payments/dashboard | exact `admin` |

Admins receive `403` on customer routes; customers receive `403` on admin routes.
Missing/invalid token receives `401`.

## 4. Response envelope and errors

Success:

```json
{ "success": true, "message": "...", "data": {} }
```

Paginated success adds:

```json
{ "meta": { "page": 1, "per_page": 20, "total": 0 } }
```

Error:

```json
{ "success": false, "message": "stable message" }
```

Common statuses:

| Status | Meaning/examples |
|---:|---|
| 400 | invalid ID/body/filter/pagination/file |
| 401 | authentication required/invalid credentials |
| 403 | forbidden role |
| 404 | resource missing or not owned |
| 409 | duplicate/state/eligibility/quota/verification conflict |
| 413 | JSON body exceeds 1 MiB |
| 429 | rate limit exceeded; includes `Retry-After` |
| 500 | generic internal error; no stack/DB/filesystem details |
| 503 | QRIS unavailable, health DB disconnected, or startup not serving |

JSON responses include `Cache-Control: private, no-store` and `X-Request-ID`.
Use the request ID when reporting client errors; do not include tokens, proof
contents, or personal data in support tickets.

## 5. Pagination, filtering, and sorting

- `page` default `1`; `per_page` default `20`; maximum effective limit `100`.
- Send single numeric values. Invalid, zero, negative, fractional, or unsafe
  offsets return `400 invalid pagination`.
- Event list intentionally reports the requested `per_page` in metadata even
  when the query is capped at 100; other lists report the clamped value.
- Supported filters:
  - events: `q`, `status=published|completed`;
  - artists: `q`;
  - admin orders: `status`, `event_id`, `q`;
  - admin payments: `status` enum; omitted defaults to `pending_verification`,
    explicit empty is invalid;
  - tickets: pagination only.
- Dashboard ignores query parameters.

## 6. Decimal, ID, null, and omission rules

- Money is always a JSON string with trailing zeros removed: `"100"`, `"0.1"`,
  `"9999999999.99"`.
- Never parse money into floating-point for calculations.
- IDs are JSON numbers. Current Express DTOs convert BigInt to Number, so IDs
  above `Number.MAX_SAFE_INTEGER` are not guaranteed; normal auto-increment IDs
  must remain in safe range.
- Path ID `0` is rejected by Express with 400; Go normally proceeds to lookup.
- `null` and omitted fields are endpoint-specific; use the DTOs below rather than
  assuming one global rule.
- Password hashes, proof paths, provider QR data, and customer verifier metadata
  are never returned to customers.

## 7. Date/time format

### Request

Event create/update requires RFC3339 timestamps:

```json
{
  "event_date": "2027-01-01T00:00:00.000Z",
  "start_time": "2027-01-01T19:00:00.000Z"
}
```

- Impossible dates, invalid leap days, non-RFC3339 strings, and Go-zero
  `0001-01-01T00:00:00Z` are rejected.
- `start_time` may be omitted/null.

### Response

Current Express serializes JavaScript `Date` values as UTC ISO strings, normally
with millisecond precision:

```json
"2027-01-01T00:00:00.000Z"
```

- `expires_at` may be null.
- MySQL `DATE`, `TIME(0)`, and `DATETIME(6)` do not all have identical JavaScript
  semantics.
- Go uses server-local RFC3339Nano values; canonical business timezone and
  sub-millisecond precision remain unresolved. Frontend must not assume local
  server offset or microsecond fidelity until that decision is approved.

## 8. Public master data

### Events list

`GET /api/v1/events`

Returns raw event-list objects. Fields include:

```json
{
  "id": 1,
  "title": "Concert",
  "description": "Description",
  "location": "Jakarta",
  "event_date": "2027-01-01T00:00:00.000Z",
  "status": "published",
  "sales_status": "open",
  "created_at": "2026-11-28T00:00:00.000Z",
  "updated_at": "2026-11-28T00:00:00.000Z"
}
```

`start_time`, `image`, `artists`, and `ticket_categories` are omitted when
null/empty. Default list includes published events with database `event_date >=
CURDATE()`.

### Event detail

`GET /api/v1/events/:id`

Fixed top-level DTO; `start_time` and `image` are always present, possibly null.
`artists` and `ticket_categories` are arrays when loaded. Only published/completed
events are public; draft/cancelled/missing return 404.

### Artists

`GET /api/v1/artists`, `GET /api/v1/artists/:id`

```json
{
  "id": 1,
  "name": "Artist",
  "description": null,
  "photo": null,
  "events": [
    { "id": 1, "title": "Concert", "event_date": "2027-01-01T00:00:00.000Z", "location": "Jakarta", "status": "published" }
  ],
  "created_at": "2026-11-28T00:00:00.000Z",
  "updated_at": "2026-11-28T00:00:00.000Z"
}
```

### Ticket categories

`GET /api/v1/events/:id/ticket-categories`

```json
{ "id": 1, "event_id": 1, "name": "VIP", "price": "100", "quota": 10 }
```

## 9. Customer orders

### Create

`POST /api/v1/orders`

```json
{
  "event_id": 1,
  "items": [{ "ticket_category_id": 1, "quantity": 2 }]
}
```

Success `201`:

```json
{
  "success": true,
  "message": "order created",
  "data": {
    "id": 1,
    "order_code": "ORD-0123456789abcdef",
    "total_amount": "200",
    "status": "pending",
    "expires_at": "2026-11-28T12:15:00.000Z",
    "items": [
      { "id": 1, "ticket_category_id": 1, "quantity": 2, "unit_price": "100", "subtotal": "200" }
    ],
    "created_at": "2026-11-28T12:00:00.000Z"
  }
}
```

- Event must be published and sales open.
- Duplicate category IDs, nonpositive quantity, invalid category/event, and quota
  exhaustion are rejected.
- Order remains pending until admin payment approval.

### History/detail

`GET /api/v1/orders`, `GET /api/v1/orders/:id` use the same customer DTO.
Foreign or missing orders return 404.

### Admin orders

`GET /api/v1/admin/orders` returns admin DTOs with customer/event/items and no
payment. Soft-deleted customers are excluded.

`GET /api/v1/admin/orders/:id` adds optional payment:

```json
{
  "payment": {
    "method": "bank_transfer",
    "amount": "200",
    "status": "pending_verification",
    "verified_by": null,
    "verified_at": null,
    "rejection_reason": null
  }
}
```

Deleted customer PII is masked. Event update is full replacement: omitting
`status`/`sales_status` resets them to `draft`/`not_started`.

## 10. Payments

### Methods

`GET /api/v1/payments/methods`

```json
{
  "bank_transfer": {
    "available": true,
    "bank_name": "Configured Bank",
    "account_holder": "Configured Holder",
    "account_number": "Configured Number"
  },
  "qris": { "available": false }
}
```

QRIS is unavailable because no real provider exists. Bank initiation remains
allowed even when display configuration is empty.

### Initiate/resubmit

`POST /api/v1/orders/:id/payment`

```json
{ "method": "bank_transfer" }
```

Success `201`:

```json
{
  "id": 1,
  "order_id": 1,
  "method": "bank_transfer",
  "amount": "200",
  "status": "pending",
  "rejection_reason": null,
  "provider_reference": null,
  "provider_expires_at": null,
  "created_at": "2026-11-28T12:00:00.000Z"
}
```

Rejected payments are reinitiated on the same row. QRIS returns 503.

### Proof upload

`POST /api/v1/orders/:id/payment/proof`

- Multipart field: `proof`.
- One file only; no extra fields/files.
- Default max size 5 MiB, configurable by `PAYMENT_MAX_UPLOAD`.
- Extensions: `.jpg`, `.jpeg`, `.png`, `.webp`.
- JPEG/PNG/WebP magic bytes required; client MIME is not trusted.
- Ownership is checked before multipart buffering.
- Server generates the filename; client filename is not a storage path.
- Success sets payment to `pending_verification`; order remains pending.
- Direct upload from `rejected` is allowed and clears rejection metadata.

Example:

```javascript
const form = new FormData();
form.append('proof', file);
const response = await fetch(`${BASE_URL}/api/v1/orders/1/payment/proof`, {
  method: 'POST',
  headers: { Authorization: `Bearer ${token}` },
  body: form,
});
```

Do not manually set multipart Content-Type; the browser boundary is required.

### Payment detail

`GET /api/v1/orders/:id/payment` returns the customer DTO above. Missing or
foreign order/payment returns 404 `payment not found`.

### Admin verification

`POST /api/v1/admin/payments/:id/verify`

```json
{ "action": "approve" }
```

or:

```json
{ "action": "reject", "rejection_reason": "Proof is unreadable" }
```

Admin DTO includes `verified_by`, `verified_at`, `has_proof`, `created_at`,
`updated_at`, `order_code`, `order_status`, and customer summary. It never
includes proof path/provider QR data.

## 11. Tickets and QR

### List/detail

`GET /api/v1/tickets`, `GET /api/v1/tickets/:id`

```json
{
  "id": 1,
  "code": "TCK-0123456789abcdef0123456789abcdef",
  "status": "valid",
  "created_at": "2026-11-28T12:05:00.000Z",
  "category_name": "VIP",
  "event": { "id": 1, "title": "Concert", "event_date": "2027-01-01T00:00:00.000Z", "location": "Jakarta" },
  "order_code": "ORD-0123456789abcdef"
}
```

Foreign/missing tickets return 404. Tickets are created only by successful
payment approval.

### QR

`GET /api/v1/tickets/:id/qr`

- Response: PNG binary, 256×256, Medium error correction.
- Payload: ticket code only.
- Headers: `Content-Type: image/png`, `X-Content-Type-Options: nosniff`,
  `Cache-Control: private, no-store`.
- Use authenticated fetch and blob/object URL; a plain `<img src>` cannot attach
  the Bearer header.

## 12. Admin dashboard

`GET /api/v1/admin/dashboard`

```json
{
  "tickets_sold": 5,
  "total_orders": 7,
  "successful_payments": 2,
  "total_revenue": "650.5",
  "pending_orders": 1,
  "pending_verification_payments": 1,
  "per_event": [
    { "event_id": 1, "title": "Concert A", "tickets_sold": 3, "total_orders": 4, "revenue": "250.5" }
  ]
}
```

No filters/pagination. Real-MySQL aggregate behavior remains unverified.

## 13. Rate limiting and operational headers

- Production defaults rate limiting on; development/test default off unless
  explicitly enabled.
- Limits are per IP and route bucket, not per account.
- 429 response:

```json
{ "success": false, "message": "rate limit exceeded" }
```

- `Retry-After` is seconds until reset.
- Multi-instance global limiting requires Redis/edge infrastructure.
- Frontend should use bounded retries with backoff and respect `Retry-After`.

## 14. Known integration limitations

- Canonical timezone and `DATETIME(6)` precision are unresolved.
- MySQL concurrency/atomicity/aggregation/constraints are not verified.
- QRIS is unavailable.
- No refresh/revocation, expiry worker, cancellation, or check-in endpoints.
- Public artist/category responses can include draft/cancelled event metadata as
  in Go; frontend must not treat those as publicly orderable events.
- Several validation/error-precedence edge cases differ from Go and are recorded
  in the Phase 4I parity matrix.
