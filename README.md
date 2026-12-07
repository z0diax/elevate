# HRMDO PRAISE MANAGEMENT

React frontend plus a PHP/MySQL API. Deploy the complete app to Vercel in a PHP container with a shared cloud database, or run it locally with XAMPP.

## Vercel deployment and shared data

Follow [README_VERCEL.md](README_VERCEL.md) to deploy the frontend and API together on Vercel. Records, sessions, and uploads persist in one cloud database with the existing account permissions. A local XAMPP instance alone does not make your data available outside your network.

## Development

Prerequisite: Node.js

1. Run `npm install`
2. Run `npm run dev`

## XAMPP deployment

1. Copy the project to `C:\xampp\htdocs\tacloban-praise`
2. Run `npm install`
3. Run `npm run build`
4. Start Apache and MySQL in XAMPP
5. For a fresh installation only, run `C:\xampp\php\php.exe C:\xampp\htdocs\tacloban-praise\setup_db.php` locally to import `database.sql`
6. Open `http://localhost/tacloban-praise/`

The XAMPP-specific deployment notes are in `README_XAMPP.md`.

For an existing database, apply pending `.sql` files from `database_migrations/` in filename order before serving requests. Run the `.php` audit/backfill utility separately as described in the XAMPP guide. Do not run the fresh-install setup script against an existing database.
Before deploying the relational-only evaluator code, run the evaluator assignment audit, backfill, and verification commands in `README_XAMPP.md`. The legacy column stays in place until all historical nominations have been reviewed.

## Award conferral

In **PRAISE Committee → Ranking & Deliberations**, the committee approves qualified nominees and manually confers awards through a separate confirmation. A regular award accepts one conferral per nomination award year. The category remains open for review, and other approved nominees keep their scores, evidence, approval, and history. On-the-Spot awards accept multiple recipients.

This feature uses the existing award and nomination schema. Before deploying to an existing installation, run the read-only [duplicate-conferral report](scripts/audit_award_conferrals.sql) using an authorized database connection. The report lists the award category, year, and application references for every affected conferral, including archived records. An empty report means no regular category/year has multiple Awarded records. If it returns rows, have the PRAISE Committee reconcile the official conferrals against resolutions and audit records. Record and authorize any correction through your data maintenance process, preserve the audit evidence, and rerun the report. The application preserves the historical records and blocks further conferral for those category/year pairs during review.

Deploy the frontend and PHP API from the same revision using the XAMPP or Vercel guide above. Use only backend instances that include the conferral guard for writes to the shared database. The API serializes decisions on the award's database row and checks for a winner after acquiring the lock. For TiDB, the transaction explicitly requests pessimistic locking. Existing Awarded records count while archived, and an Administrator can archive a conferred nomination. The award type becomes fixed after the first conferral.

For local verification, use a dedicated empty test database and run `npm run test:integration` with the setup in [tests/README.md](tests/README.md). For browser verification and screenshots, build the frontend and run `npm run test:mobile-browser`. Set `CONFERRAL_SCREENSHOT_DIR` to save the ranking, details, and confirmation screenshots in a specific directory.

## Mobile layout checks

Run `npm run build`, then `npm run test:mobile-browser` with Chrome or Edge installed. Set `CHROME_PATH` if the browser is outside the standard Windows installation paths. The check uses isolated fixture data and does not change the application database.

It checks login, registration, password setup, admin lists, reports, navigation, and dialogs at 320, 390, 768, and 1280 pixels. Phone and tablet admin lists use cards; desktop tables remain available from 1280 pixels. Screenshots are saved to the temporary review directory printed by the test.

Run `npm run test:nomination-browser` and `npm run test:nomination-viewer-browser` for nomination submission, touch signatures, and the shared viewer across user roles.
