# GearUp Inventory, Purchases, and Deposits

## Purpose of this document

This is the implementation guide for an AI agent working on the GearUp section and
the deposit/payment section of MediasBuy Bot V2. It describes the behavior that
exists in the repository, the database model, the SQL conventions, the state
transitions, and the invariants that must not be broken.

The authoritative implementation is in:

- `src/services/gearupService.js`
- `src/services/gearupCrypto.js`
- `src/handlers/user/gearup.js`
- `src/handlers/admin/gearup.js`
- `src/handlers/user/deposit.js`
- `src/services/binanceMonitor.js`
- `src/services/vodafoneMonitor.js`
- `src/handlers/admin/users.js`
- `src/database/schema.sql`
- `src/database/db.js`

Do not rely on older descriptions of the project that mention Turso/libSQL:
the current database adapter is SQL Server (`mssql`) and the current schema is
SQL Server DDL.

---

## 1. Architecture and database conventions

### 1.1 Runtime architecture

The bot is a Node.js Telegram bot. Telegram handlers collect user/admin input
and call services. Services perform validation and database writes. Background
monitors detect external payments and complete deposits.

The normal direction of dependencies is:

```text
Telegram handler
    -> domain service / database helper
        -> SQL Server

Background monitor
    -> external payment source or webhook-ingested table
        -> database state transition
            -> user balance + history + Telegram notifications
```

### 1.2 SQL language and placeholders

The application uses SQL Server SQL:

- Tables are in the `dbo` schema.
- Identity columns use `BIGINT IDENTITY(1,1)`.
- Dates use `DATETIME2`.
- Booleans are represented by `INT` values (`1` = true, `0` = false).
- SQL Server syntax such as `TOP`, `DATEADD`, filtered indexes, `OFFSET ... FETCH`,
  `OBJECT_ID`, and `SYSUTCDATETIME()` is valid.
- Application queries use `?` placeholders, not named SQL parameters.
- `src/database/db.js` converts each `?` to an `@pN` SQL Server parameter.
- Never concatenate user input into SQL. Values must be parameters. Dynamic SQL
  is only acceptable for internally generated column lists or placeholder lists
  whose values have already been selected from the database.

`db.exec()` returns `{ changes, lastInsertRowid }`. Despite the property name,
`lastInsertRowid` is the SQL Server identity returned by the adapter using
`SCOPE_IDENTITY()`. `db.one()` returns one row or `null`; `db.all()` returns an
array.

### 1.3 SQL Server is not an implicit transaction boundary

Most service operations issue multiple `db.exec()` calls. A sequence of calls is
not automatically one database transaction. Therefore:

1. Use conditional updates (`... WHERE status = 'pending'`) as claims.
2. Check `changes` after every claim/update that controls ownership.
3. Use the existing operation locks for same-user or same-package concurrency.
4. If adding a multi-table operation that must be all-or-nothing, add a proper
   SQL Server transaction through the database layer rather than assuming
   sequential awaits are atomic.

---

## 2. User balances and financial history

### `dbo.users`

Relevant columns:

| Column        | Meaning                                                            |
| ------------- | ------------------------------------------------------------------ |
| `id`          | Internal `BIGINT` primary key                                      |
| `telegram_id` | Unique Telegram ID stored as text                                  |
| `approved`    | User approval state; deposit handlers require `approved = 1`       |
| `balance`     | Legacy/general USD balance kept in sync for USD credit/debit paths |
| `balance_usd` | USD/USDT wallet used by GearUp USD purchases                       |
| `balance_egp` | EGP wallet used by GearUp EGP purchases                            |
| `language`    | User locale                                                        |

GearUp must use `balance_usd` for USD and `balance_egp` for EGP. The USD
implementation also updates the legacy `balance` column. Do not silently use
the legacy column as the source of truth for EGP.

### `dbo.balance_history`

Every successful deposit and every successful GearUp debit should have a
corresponding history row:

| Column             | Meaning                                                   |
| ------------------ | --------------------------------------------------------- |
| `user_id`          | User receiving or spending funds                          |
| `action_type`      | For example `deposit`, `gearup_purchase`, `admin_deposit` |
| `action_id`        | Deposit ID or `gearup_<purchaseId>`                       |
| `amount_usd`       | Positive for a USD credit, negative for a USD debit       |
| `amount_egp`       | Positive for an EGP credit, negative for an EGP debit     |
| `balance_*_before` | Snapshot before the operation                             |
| `balance_*_after`  | Snapshot after the operation                              |
| `admin_id`         | Admin actor for manual confirmation, otherwise null       |
| `admin_note`       | Reason/context for an admin operation                     |
| `created_at`       | UTC timestamp                                             |

The history is an audit trail, not the balance itself. The current balance is
read from `users`.

---

## 3. GearUp domain model

## 3.1 What “categories” mean in the current implementation

There is no separate `gearup_categories` table. A GearUp “category”, product,
or package is one row in `dbo.gearup_packages`.

If a future requirement says “add a category”, the current-compatible operation
is to add a package with:

- a display `name`,
- a USD unit price,
- an EGP unit price,
- `active = 1`.

Do not invent a category foreign key or a new table unless the product
requirement explicitly needs hierarchical categories. Existing pins belong
directly to a package through `gearup_pins.package_id`.

### `dbo.gearup_packages`

| Column       | Meaning                                                        |
| ------------ | -------------------------------------------------------------- |
| `id`         | Package/category identity                                      |
| `name`       | User-facing product name                                       |
| `price_usd`  | Price per pin when the user pays from USD balance              |
| `price_egp`  | Price per pin when the user pays from EGP balance              |
| `active`     | `1` means visible and purchasable; `0` means hidden from users |
| `created_at` | UTC creation time                                              |
| `updated_at` | UTC last-edit time                                             |

Prices are stored on the package, not copied into every pin. A purchase copies
the selected unit price into `gearup_purchases`, preserving the historical
price even if an administrator later edits the package.

The admin UI supports:

1. Creating a package: name, EGP price, USD price.
2. Editing the name.
3. Editing EGP and USD prices.
4. Toggling active/inactive.
5. Adding pins.
6. Removing available pins.
7. Viewing available, sold, and removed counts.

An inactive package cannot be purchased, but its historical purchases and
inventory remain in the database.

### `dbo.gearup_pins`

| Column          | Meaning                                                       |
| --------------- | ------------------------------------------------------------- |
| `id`            | Individual inventory item                                     |
| `package_id`    | Owning GearUp package                                         |
| `pin_encrypted` | AES-256-GCM encrypted PIN, never plaintext                    |
| `pin_hash`      | Deterministic HMAC-SHA256 hash for global duplicate detection |
| `status`        | `available`, `sold`, or `removed`                             |
| `created_at`    | Import time                                                   |
| `sold_at`       | Time the pin was assigned to a completed purchase             |
| `removed_at`    | Time an admin removed the pin from sale                       |
| `purchase_id`   | Purchase that consumed the pin, nullable until sold           |

Constraints and indexes:

- `pin_hash` is globally unique, so the same normalized PIN cannot be imported
  into two packages.
- `package_id` references `gearup_packages`.
- `purchase_id` references `gearup_purchases`.
- `(package_id, status)` supports stock counts and selection.
- `pin_hash` supports duplicate detection.

A pin has one of these lifecycle paths:

```text
available -> sold
available -> removed
```

There is no supported `sold -> available` business operation. The only internal
rollback is an immediate failure recovery when a purchase cannot finish
(for example, a race or decryption failure). Never make sold pins available as
a normal admin action.

### `dbo.gearup_purchases`

| Column                     | Meaning                                               |
| -------------------------- | ----------------------------------------------------- |
| `id`                       | Receipt/purchase ID                                   |
| `user_id`                  | Buyer                                                 |
| `package_id`               | Purchased package                                     |
| `quantity`                 | Number of pins                                        |
| `currency`                 | `usd` or `egp`                                        |
| `unit_price`               | Price copied from package at purchase time            |
| `total_price`              | `unit_price * quantity`                               |
| `balance_usd_before/after` | USD wallet snapshots                                  |
| `balance_egp_before/after` | EGP wallet snapshots                                  |
| `status`                   | Normally `completed`; failure recovery marks `failed` |
| `created_at`               | Purchase time                                         |

The purchase row is the receipt record. The actual PIN-to-purchase relationship
is stored on `gearup_pins.purchase_id`.

---

## 4. PIN security

PINs must not be stored or logged in plaintext.

`src/services/gearupCrypto.js` does the following:

1. `normalizePin(pin)` converts to string and trims whitespace.
2. `hashPin(pin)` derives key material from `GEARUP_PIN_ENCRYPTION_KEY` and
   computes HMAC-SHA256 over the normalized PIN.
3. `encryptPin(pin)` uses AES-256-GCM with a random 12-byte IV and stores:
   `base64(iv):base64(authTag):base64(ciphertext)`.
4. `decryptPin(payload)` verifies the GCM authentication tag and returns the
   plaintext only when integrity checks pass.

The environment variable `GEARUP_PIN_ENCRYPTION_KEY` is mandatory and must be
at least 16 characters. Losing or changing this key makes existing encrypted
PINs undecryptable. Never print it, the encrypted payload, or decrypted PINs
in logs.

The hash is for equality/duplicate detection; it is not a replacement for
encryption. The encrypted value is needed to deliver the PIN after purchase.

---

## 5. GearUp admin operations

### 5.1 Add a package/category

The admin sends:

1. package name;
2. positive EGP price;
3. positive USD price.

The service executes the equivalent of:

```sql
INSERT INTO dbo.gearup_packages
  (name, price_usd, price_egp, active, created_at, updated_at)
VALUES (?, ?, ?, 1, ?, ?);
```

The returned identity is the package ID. There is no initial inventory row.

### 5.2 Update name or prices

`updatePackage(packageId, fields)` builds a parameterized update only for fields
that were supplied and always updates `updated_at`.

Conceptually:

```sql
UPDATE dbo.gearup_packages
SET name = ?, price_usd = ?, price_egp = ?, updated_at = ?
WHERE id = ?;
```

Do not rewrite historical purchases when prices change. Their copied
`unit_price` and `total_price` are the accounting record.

### 5.3 Activate/deactivate a package

```sql
UPDATE dbo.gearup_packages
SET active = ?, updated_at = ?
WHERE id = ?;
```

Deactivation is a soft disable, not deletion. Existing pins stay available in
inventory and can be inspected or removed by an administrator. The purchase
query separately requires `active = 1`.

### 5.4 Import pins

The admin can send newline-separated text or a text document. The handler
trims and removes blank lines, then calls `addPins(packageId, lines)`.

For each line:

1. Normalize/trim.
2. Reject empty or overlong values.
3. Compute `pin_hash`.
4. Encrypt the PIN.
5. Insert it as `available`.
6. Count duplicate unique-constraint errors separately from invalid values.

Equivalent SQL:

```sql
INSERT INTO dbo.gearup_pins
  (package_id, pin_encrypted, pin_hash, status, created_at)
VALUES (?, ?, ?, 'available', ?);
```

The result reports `added`, `duplicates`, and `invalid`. Duplicate detection is
global across all packages because the unique constraint is on `pin_hash`.

### 5.5 Remove pins

Removal means “take available stock out of sale”, not delete rows.

The service:

1. Acquires `withKeyLock("gearup:remove:<packageId>")`.
2. Validates a positive integer count.
3. Counts available rows.
4. Selects the oldest available rows by `id`.
5. Atomically updates only rows still marked `available`.
6. Requires `changes === requestedCount`.
7. Decrypts the removed PINs for admin delivery.

The important update is:

```sql
UPDATE dbo.gearup_pins
SET status = 'removed', removed_at = ?
WHERE id IN (?, ?, ...)
  AND status = 'available';
```

If the affected-row count is not exactly the requested count, the operation
returns a race/failure result. The rows are not silently treated as removed.
The admin receives the decrypted values because the operation is an explicit
inventory-removal/export action.

### 5.6 Stock counts

Counts are derived from `gearup_pins`, not stored redundantly:

```sql
SELECT status, COUNT(*) AS count
FROM dbo.gearup_pins
WHERE package_id = ?
GROUP BY status;
```

The service exposes `available`, `sold`, and `removed` counts, defaulting missing
statuses to zero.

---

## 6. GearUp user purchase flow

### 6.1 User-facing flow

1. User opens GearUp.
2. Active packages are listed with both prices and current available stock.
3. User chooses USD or EGP for one package.
4. The bot checks package existence, active status, and stock before asking for
   quantity.
5. User enters a quantity from `1` through `50`.
6. The service validates wallet balance and stock again.
7. The service debits the selected wallet.
8. A completed purchase receipt is inserted.
9. Available pins are claimed as sold.
10. Pins are decrypted.
11. A balance history row is written.
12. The receipt and pins are sent to the user; long pin lists are sent as a
    text document.
13. Admins receive a purchase notification.

The pre-check in the Telegram handler is only UX. The service repeats every
important validation because callback/message inputs can be stale or duplicated.

### 6.2 Purchase limits and validation

`purchasePins()` rejects:

- non-positive or non-integer quantity;
- quantity greater than `MAX_BUY_QTY` (`50`);
- currency other than exactly `usd` or `egp`;
- missing user;
- missing or inactive package;
- insufficient selected-currency balance;
- insufficient available pins.

The total is calculated from the package price at execution time:

```text
unitPrice = currency == "usd" ? package.price_usd : package.price_egp
totalPrice = unitPrice * quantity
```

### 6.3 Concurrency protection

The entire purchase operation is inside:

```text
withKeyLock("gearup:buy:<telegramId>", ...)
```

This prevents duplicate simultaneous purchases from the same user. The stock
claim still uses a conditional SQL update because other users can purchase the
same package concurrently.

Do not remove the lock or replace the conditional claim with an unconditional
update.

### 6.4 Balance debit

USD debit:

```sql
UPDATE dbo.users
SET balance_usd = balance_usd - ?,
    balance = balance - ?
WHERE telegram_id = ?
  AND balance_usd >= ?;
```

EGP debit:

```sql
UPDATE dbo.users
SET balance_egp = balance_egp - ?
WHERE telegram_id = ?
  AND balance_egp >= ?;
```

The service requires a nonzero affected-row count. This protects against a
balance changing between the read and the debit. The before/after snapshots are
then read and stored in the purchase.

### 6.5 Purchase and pin claim sequence

The current sequence is:

1. Read user and package.
2. Read balance and available count.
3. Conditionally debit user.
4. Insert `gearup_purchases` with `status = 'completed'`.
5. Select the first available pins by ID.
6. Claim them:

```sql
UPDATE dbo.gearup_pins
SET status = 'sold', sold_at = ?, purchase_id = ?
WHERE id IN (?, ?, ...)
  AND status = 'available';
```

7. Require `changes === quantity`.
8. Decrypt the selected encrypted values.
9. Insert `balance_history`.

If the second stock read or claim fails, the service refunds the debit, marks
the purchase `failed`, and (where necessary) returns claimed pins to
`available`. If decryption fails after claiming, it also refunds and releases
the pins. These are recovery paths, not normal lifecycle transitions.

### 6.6 Accounting record

For a USD purchase:

```text
balance_history.amount_usd = -totalPrice
balance_history.amount_egp = 0
action_type = "gearup_purchase"
action_id = "gearup_<purchaseId>"
```

For an EGP purchase:

```text
balance_history.amount_usd = 0
balance_history.amount_egp = -totalPrice
action_type = "gearup_purchase"
action_id = "gearup_<purchaseId>"
```

The current implementation logs a warning if the history insert fails after
the sale. A future hardening change should make the debit, purchase, pin claim,
and history write one transaction, but must preserve the same accounting
meaning.

### 6.7 Delivery behavior

The receipt includes purchase ID, package, quantity, total price, before/after
balance, and date. Pins are sent in one escaped Telegram `<pre>` block when
small enough; otherwise a `gearup-pins.txt` document is sent.

The user delivery is retried up to three times. Delivery failure must not
silently create another purchase: the database sale has already happened and
the purchase ID is the support/audit reference.

---

## 7. Deposit domain model

Deposits add money to a wallet. They are separate from GearUp purchases:

```text
deposit confirmed -> balance credit -> balance_history
balance -> GearUp purchase debit -> balance_history
```

### `dbo.deposits`

| Column           | Meaning                                                            |
| ---------------- | ------------------------------------------------------------------ |
| `id`             | Invoice/deposit ID                                                 |
| `user_id`        | Internal user ID                                                   |
| `method`         | `binance_internal` or `vodafone` in the current user flow          |
| `amount`         | Main amount; USD amount for Binance, zero/base amount for Vodafone |
| `egp_amount`     | EGP amount for Vodafone                                            |
| `currency`       | `usd` or `egp`                                                     |
| `memo`           | Unique Binance memo                                                |
| `phone`          | Sender phone for Vodafone                                          |
| `tx_id`          | Matched transaction or SMS reference                               |
| `status`         | Lifecycle state                                                    |
| `expires_at`     | Invoice expiration time                                            |
| `invoice_msg_id` | User Telegram invoice message                                      |
| `notif_msg_id`   | Admin notification message                                         |
| `notif_chat_id`  | Admin notification chat                                            |
| `created_at`     | Creation time                                                      |

The filtered unique index enforces one active invoice per user:

```sql
CREATE UNIQUE INDEX idx_deposits_one_active_per_user
ON dbo.deposits(user_id)
WHERE status IN (N'pending', N'pending_review', N'processing_confirm');
```

The application also checks for an active invoice before creating one:

```sql
SELECT TOP 1 *
FROM dbo.deposits
WHERE user_id = ?
  AND status IN ('pending', 'pending_review', 'processing_confirm')
ORDER BY created_at DESC;
```

Both protections matter: the application check improves UX; the database index
is the final concurrency guard.

### `dbo.vodafone_messages`

This table is populated by the Vodafone SMS bridge/webhook:

| Column        | Meaning                                   |
| ------------- | ----------------------------------------- |
| `phone`       | Sender phone parsed from SMS              |
| `amount`      | EGP amount parsed from SMS                |
| `reference`   | SMS/provider reference                    |
| `raw_message` | Original SMS, if retained                 |
| `status`      | `pending` until consumed, then `approved` |
| `created_at`  | SMS ingestion time                        |

The Vodafone monitor matches a pending SMS by normalized phone, exact amount,
pending status, and a time window starting at the invoice creation time.

---

## 8. Deposit statuses and meaning

The code uses these statuses:

| Status               | Meaning                                                          |
| -------------------- | ---------------------------------------------------------------- |
| `pending`            | Invoice created and waiting for external payment or admin action |
| `pending_review`     | Supported by shared/admin legacy paths for manual review         |
| `processing_confirm` | A monitor/admin worker claimed the invoice and is crediting it   |
| `confirmed`          | Automatically matched deposit completed by a monitor             |
| `paid`               | Manually/admin-confirmed deposit completed                       |
| `cancelled`          | User explicitly cancelled a still-pending invoice                |
| `expired`            | Invoice passed its expiry time before confirmation               |
| `rejected`           | Admin declined the deposit                                       |

The automatic monitor path ends at `confirmed`; the admin-confirm path ends at
`paid`. Both mean the wallet was credited. Do not infer completion solely from
one terminal status; treat both `confirmed` and `paid` as credited states.

Valid primary transitions:

```text
pending -> processing_confirm -> confirmed   (automatic match)
pending -> processing_confirm -> paid        (admin confirmation)
pending_review -> processing_confirm -> paid (admin confirmation)
pending -> cancelled                         (user cancellation)
pending -> expired                           (monitor expiry)
pending/pending_review -> rejected            (admin rejection)
```

Every transition that claims work is conditional on the old state. This makes
repeated polling, duplicate webhooks, and two admins clicking simultaneously
safe.

---

## 9. Creating a Binance deposit

### User input and validation

The user must be approved. The amount must be numeric and between `0.1` and
`10000` USDT.

The handler obtains the configured Binance receiving ID and generates a unique
memo. It creates a 20-minute invoice:

```sql
INSERT INTO dbo.deposits
  (user_id, method, amount, memo, status, currency, expires_at)
VALUES (?, 'binance_internal', ?, ?, 'pending', 'usd', ?);
```

The bot then sends the user the Binance ID, amount, memo, expiry time, and
cancel button. It stores `invoice_msg_id`, notifies admins, stores the admin
notification message identifiers when available, and starts the monitor.

### Binance monitor matching

`binanceMonitor` polls every 30 seconds while pending Binance invoices exist.
It fetches transactions from Binance using credentials in `settings`:

- `binance_api_key`
- `binance_api_secret`

For each invoice:

1. Expire it if `expires_at <= now`.
2. Otherwise find a transaction with:
   - currency exactly `USDT`;
   - positive amount exactly equal to invoice amount;
   - transaction note exactly equal to the invoice memo after trimming and
     uppercasing.
3. Claim it with a conditional update.

Claim SQL:

```sql
UPDATE dbo.deposits
SET status = 'processing_confirm', tx_id = ?
WHERE id = ?
  AND status = 'pending';
```

If `changes = 0`, another worker already processed or claimed it. The monitor
must stop there for that invoice.

### Binance credit

After claiming, the monitor:

1. Reads USD/EGP balances before credit.
2. Calls `userService.adjustBalanceUsd()`.
3. Reads balances after credit.
4. Inserts a `balance_history` row with `action_type = 'deposit'`,
   `amount_usd = invoice.amount`, and `action_id = invoice.id`.
5. Completes the state transition:

```sql
UPDATE dbo.deposits
SET status = 'confirmed'
WHERE id = ?
  AND status = 'processing_confirm';
```

6. Replaces the user invoice message with success.
7. Notifies admins.

The conditional final update prevents a stale worker from changing a different
state.

---

## 10. Creating a Vodafone Cash deposit

### User input and validation

The user enters:

1. EGP amount, which must be at least `1`.
2. Sender phone number.

The handler normalizes Egyptian local numbers where applicable and requires a
10-to-15-digit phone format. It reads the configured receiving Vodafone number,
checks for an active invoice, and creates a 20-minute invoice:

```sql
INSERT INTO dbo.deposits
  (user_id, method, amount, egp_amount, phone, status, currency, expires_at)
VALUES (?, 'vodafone', 0, ?, ?, 'pending', 'egp', ?);
```

The user receives the receiving number, amount, expiry, and cancellation button.
The admin notification includes sender phone, amount, and invoice ID.

### SMS ingestion and matching

The SMS bridge inserts parsed messages into `vodafone_messages` as `pending`.
The Vodafone monitor polls every 30 seconds while pending Vodafone invoices
exist. For each invoice it:

1. Expires the invoice if its deadline passed.
2. Searches for the newest pending SMS with:
   - same phone;
   - exact `amount = invoice.egp_amount`;
   - SMS created within the matching window beginning at the invoice creation
     time.
3. Claims the deposit conditionally.

Representative match query:

```sql
SELECT TOP 1 *
FROM dbo.vodafone_messages
WHERE phone = ?
  AND amount = ?
  AND status = 'pending'
  AND created_at >= DATEADD(MINUTE, -5, CAST(? AS DATETIME2))
ORDER BY created_at DESC;
```

After claiming, the monitor marks the SMS `approved`, credits `balance_egp`,
writes `balance_history` with positive `amount_egp`, and changes the deposit to
`confirmed`.

The SMS must be consumed exactly once. A second invoice cannot reuse an
`approved` message.

---

## 11. Cancellation and expiration

### User cancellation

The cancellation button contains the deposit ID. The handler verifies:

- the user exists;
- the deposit belongs to that user;
- the status is exactly `pending`.

Then it executes:

```sql
UPDATE dbo.deposits
SET status = 'cancelled'
WHERE id = ?
  AND user_id = ?
  AND status = 'pending';
```

No balance is changed because a pending invoice has not been credited. The
invoice message is replaced/deleted, and admins are notified.

Cancellation is intentionally not allowed after a monitor has claimed the
invoice (`processing_confirm`) or after any terminal state.

### Automatic expiration

Both monitors check expiry before matching:

```text
invoice.expires_at <= current UTC time
```

They then claim expiration with:

```sql
UPDATE dbo.deposits
SET status = 'expired'
WHERE id = ?
  AND status = 'pending';
```

Expired invoices do not credit balances. The user invoice is removed or
replaced with an expiry notice and admins are notified. A payment arriving
after expiry is not automatically credited by the current matching path; it
requires the applicable admin/review procedure.

---

## 12. Admin confirmation and rejection

The admin deposit controls are in `src/handlers/admin/users.js`. Every callback
checks `isAdmin()`.

### Admin confirmation

Admin confirmation accepts `pending_review` or `pending`, then claims:

```sql
UPDATE dbo.deposits
SET status = 'processing_confirm',
    tx_id = ?
WHERE id = ?
  AND status IN ('pending_review', 'pending');
```

After claiming, it:

1. Reads balance snapshots.
2. Adds either `egp_amount` to `balance_egp` or `amount` to `balance_usd`.
3. Also updates legacy `balance` for USD.
4. Inserts `balance_history` with `action_type = 'admin_deposit'`,
   `admin_id = Telegram ID`, and `admin_note = 'admin_confirmed'`.
5. Changes the deposit to `paid` only if it is still `processing_confirm`.
6. Updates the admin message.
7. Notifies the user.

The final SQL is:

```sql
UPDATE dbo.deposits
SET status = 'paid'
WHERE id = ?
  AND status = 'processing_confirm';
```

### Admin rejection

Admin rejection also accepts only `pending_review` or `pending`:

```sql
UPDATE dbo.deposits
SET status = 'rejected'
WHERE id = ?
  AND status IN ('pending_review', 'pending');
```

Rejection does not credit or debit the user balance. It updates the admin
message and notifies the user. If the update affects zero rows, the deposit was
already processed by another action.

---

## 13. Queries an AI agent will commonly need

### List active GearUp packages with stock

```sql
SELECT p.*,
       SUM(CASE WHEN pin.status = 'available' THEN 1 ELSE 0 END) AS available,
       SUM(CASE WHEN pin.status = 'sold' THEN 1 ELSE 0 END) AS sold,
       SUM(CASE WHEN pin.status = 'removed' THEN 1 ELSE 0 END) AS removed
FROM dbo.gearup_packages AS p
LEFT JOIN dbo.gearup_pins AS pin ON pin.package_id = p.id
WHERE p.active = 1
GROUP BY p.id, p.name, p.price_usd, p.price_egp,
         p.active, p.created_at, p.updated_at
ORDER BY p.id ASC;
```

The current service instead selects packages and performs a count query per
package. Preserve the service output shape if optimizing this.

### Find a user's active deposit

```sql
SELECT TOP 1 *
FROM dbo.deposits
WHERE user_id = ?
  AND status IN ('pending', 'pending_review', 'processing_confirm')
ORDER BY created_at DESC;
```

### Reconcile GearUp sold stock

```sql
SELECT pin.purchase_id, COUNT(*) AS pin_count, purchase.quantity
FROM dbo.gearup_pins AS pin
JOIN dbo.gearup_purchases AS purchase
  ON purchase.id = pin.purchase_id
WHERE pin.status = 'sold'
GROUP BY pin.purchase_id, purchase.quantity
HAVING COUNT(*) <> purchase.quantity;
```

Any result needs investigation. Do not repair rows blindly.

### Audit a deposit credit

```sql
SELECT d.id, d.status, d.method, d.currency, d.amount, d.egp_amount,
       d.tx_id, d.created_at,
       h.action_type, h.amount_usd, h.amount_egp,
       h.balance_usd_before, h.balance_usd_after,
       h.balance_egp_before, h.balance_egp_after,
       h.admin_id, h.admin_note
FROM dbo.deposits AS d
LEFT JOIN dbo.balance_history AS h
  ON h.action_id = CONVERT(NVARCHAR(128), d.id)
WHERE d.id = ?;
```

For automatic deposits, `action_type` is `deposit`. For manual admin credits,
the current action ID is also the deposit ID but `action_type` is
`admin_deposit`.

---

## 14. Invariants and safe extension rules

An AI agent modifying this area must preserve these invariants:

1. A PIN is never stored plaintext.
2. A normalized PIN hash is globally unique.
3. Only `available` pins can be sold or removed.
4. A package must be active at the moment of purchase.
5. Quantity is an integer from `1` to `50`.
6. The selected wallet must have enough funds.
7. USD operations update both `balance_usd` and legacy `balance`.
8. EGP operations update `balance_egp`, not the USD wallet.
9. Every successful financial operation records before/after balances.
10. Every deposit user has at most one active invoice.
11. Every monitor/admin claim uses a conditional status update and checks
    affected rows.
12. A deposit is credited only after it has been claimed.
13. Expired and cancelled deposits do not credit balances.
14. A consumed Vodafone SMS is marked `approved` and cannot be reused.
15. Package price edits do not rewrite historical purchase prices.
16. Deleting inventory rows is not the normal removal mechanism; use
    `status = 'removed'` so the audit trail remains.
17. User-facing handlers are not the authority for stock, balance, status, or
    authorization; services and conditional SQL enforce those rules.
18. Errors must be logged with the repository logger and must not be converted
    into a success response.

---

## 15. Known implementation considerations

### No formal transaction around all GearUp purchase writes

The current purchase flow protects concurrency with operation locks and
conditional updates, but the debit, purchase insert, pin claim, decryption, and
history insert are separate database calls. If strict accounting atomicity is
required, implement a SQL Server transaction in `db.js` and move the complete
purchase mutation into it. Keep the existing validation, locks, conditional
status checks, and refund semantics.

### Floating-point money columns

The current schema uses `FLOAT` for balances, prices, and amounts. New code
must preserve the current schema unless a deliberate money-precision migration
is approved. Do not introduce string arithmetic or silently round values
differently in one path. A future migration could use `DECIMAL`, but it must
cover deposits, balances, package prices, purchase records, and history
together.

### Historical/legacy payment paths

`paymentService.js` contains older/general deposit helpers in addition to the
current dedicated Binance and Vodafone handlers. Before changing deposit
statuses or columns, search all `INSERT INTO deposits` and `UPDATE deposits`
statements. A change that only updates the current Telegram flow can break an
older admin or verification path.

### Documentation mismatch

Some older README sections describe an earlier SQLite/Turso architecture and
older file names. For GearUp and deposits, prefer the current SQL Server schema,
`db.js`, and the services/handlers listed at the beginning of this document.

---

## 16. Change checklist

Before submitting a GearUp or deposit change:

- Search all reads/writes of the affected status or column.
- Confirm SQL uses `?` parameters and SQL Server syntax.
- Confirm active-invoice and authorization checks remain in place.
- Confirm every claim checks `changes`.
- Confirm balance history contains correct sign, currency, and snapshots.
- Confirm retries cannot create a second purchase or second credit.
- Confirm inactive packages cannot be purchased.
- Confirm removed/sold pins are excluded from available stock.
- Confirm Telegram delivery failures do not repeat financial mutations.
- Run the narrowest relevant tests or static checks available in the repository.
