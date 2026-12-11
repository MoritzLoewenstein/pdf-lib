# PDF Regression Tests

These tests render the playground PDF cases and compare normalized text-layout snapshots.

## Run

- `pnpm run test:pdf`

## Update snapshots intentionally

- `pnpm run test:pdf:update`

## Add a new regression case

1. Add a new case in `playground/cases/`.
2. Register it in `playground/cases/index.ts`.
3. Run `pnpm run test:pdf:update` once.
4. Commit the snapshot changes.
