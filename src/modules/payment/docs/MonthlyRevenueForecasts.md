# Monthly revenue forecasts

The yearly report separates **remaining collections** from the **full-month forecast used by the chart**.

- `timeline[].projectedContracted`, `projectedCollectible`, `projectedAtRisk`, and `projectedCharges` continue to describe remaining collections. Full-year totals and acquisition scenarios use these values.
- `timeline[].monthlyForecast` contains `contracted`, `collectible`, `atRisk`, `charges`, `collectibleCharges`, `atRiskCharges`, `source`, and `capturedAt`. The chart uses these amounts. Do not add saved forecasts to collected revenue when calculating annual totals.

## Admin subscription revenue

The dashboard and full subscription report both read `GET /payment/admin/subscription-revenue`. For the current UTC month, `currentMonth.expected.amount` and `currentMonth.expected.charges` come from the same saved `collectible` and `collectibleCharges` values used by the yearly report. The response includes `source` and `capturedAt`. A charge count can differ from a count of distinct subscriptions. Earlier snapshots without a collectible count return a null count while keeping the saved amount visible.

Gross and net variance compare actual collections with that same amount. A saved zero remains valid. When there is no snapshot, expected amount and variances are null and the admin views show no saved forecast. The yearly chart can still show its live fallback until capture. Reading either report leaves snapshots unchanged.

The live subscription count, billing cycle breakdown and prorations are available separately in `currentMonth.billingActivity`. Deploy the updated admin views before or together with the API. Older admin builds expect the previous fields.

## Saved baselines

`MonthlyRevenueForecast` stores one immutable document per USD/UTC month, keyed by `USD:YYYY-MM`. It includes the capture timestamp, calculation version, amounts, and provenance. Atomic `$setOnInsert` writes and MongoDB's `_id` uniqueness prevent repeat runs or multiple workers from overwriting a baseline.

The payment scheduler captures the current month at 00:00 UTC on the first, initializes missing months at startup, and retries before each scheduled-payment run, including manual triggers. Snapshot failures are logged and do not block collection. Development skips scheduler initialization under the existing cron policy; use the command below to persist development baselines.

- `month_boundary`: captured within the first minute of the UTC month.
- `receipt_backfill`: a completed month reconstructed from successful USD Stripe subscription and proration receipts. Setup fees, unrelated categories, refunds, fees, failed attempts, and identifiable duplicate payments are excluded. Contracted and collectible both equal successful gross collections; at-risk is zero.
- `mid_month_initialization`: successful receipts so far plus the remaining forecast, captured once. This is also the recovery behavior when a month-boundary capture was missed.

Missing months in the current calendar year are initialized, including zero-revenue months. Prior-year documents are retained; the report still returns the current year. Receipt backfills do not recreate historical billing-account state and are not refreshed automatically after late receipt recovery.

Future months use `source: live` and `capturedAt: null`. Before initialization, report reads return `receipt_fallback` or `current_month_fallback` with null capture timestamps. Report reads do not persist anything. The UI uses the same labels without estimate badges; source metadata remains available for diagnostics.

## Initialization and deployment

From the API root, using the same database environment as the API:

```powershell
npx ts-node src/modules/payment/scripts/initializeRevenueForecasts.ts --dry-run
npx ts-node src/modules/payment/scripts/initializeRevenueForecasts.ts --apply
```

Dry-run lists only missing candidates and does not create collections, indexes, or snapshots. Apply inserts missing records and leaves existing records unchanged.

If initialization fails, inspect the `[RevenueForecast]` server log, resolve database access or availability, and rerun the command or allow the next billing run to retry. Never delete saved baselines to refresh live forecasts.

## Forecast calculation

Version 3 saves separate collectible and at-risk counts. Only positive charges after credits count. Successful receipts used for backfill or mid-month initialization count as collectible. The two counts sum to `charges`. Older baselines keep their original amounts and risk rules. The December 2026 version 2 snapshot was supplemented with its verified charge counts only.

An active or trialing account needs a plan, a valid billing date, a vaulted payment method and no payment update flag. A date before the current UTC day is overdue. These exclusions apply before calculating future revenue and run rates. Renewals due today stay eligible through the UTC day. A pending cancellation on an otherwise eligible account contributes only its next renewal to contracted revenue and cancellation risk. It contributes nothing to collectible revenue or scheduled cash collections.

Credits are consumed across future charges in integer cents. Renewal dates use the role-specific billing policies in UTC for reporting. Professional monthly subscriptions recur every 30 days. Annual subscriptions preserve their anniversary. Payment collection, cancellation processing and retries use their existing rules.
