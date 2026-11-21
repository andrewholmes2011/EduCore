# Security, authorization, and deployment boundary

## Current status

EduCore remains a fictional-data prototype, not an approved school system. Never enter real student names, IDs, grades, attendance, parent details, schedules, or education records. Do not connect to PowerSchool, district identity, or school systems without written district authorization.

The Cloudflare Pages preview is public. The Worker is a separate service and must be deployed/configured separately. Operational student, grade, and attendance routes remain disabled.

## Development username/password authentication

The Worker now includes a limited authentication foundation for fictional-data development:

- Passwords are hashed server-side with PBKDF2-HMAC-SHA-256 (310,000 iterations) and a unique random salt using Web Crypto. Plaintext passwords are never stored.
- Enrollment requires a one-time, expiring invite whose SHA-256 hash is stored in D1. No invite tokens or passwords are committed to Git.
- Enrollment verifies the stored hash but deliberately does **not** activate the account.
- Login rejects pending, suspended, and disabled accounts, uses a generic failure response, and rate-limits repeated username/IP-hash combinations.
- Sessions use random opaque tokens; only token hashes are stored. The browser receives an HttpOnly, Secure, SameSite=None cookie because Pages and the API are separate origins. Mutating authenticated requests require a CSRF token.
- CORS requires an exact ALLOWED_ORIGINS allowlist. Never use a wildcard with credentialed requests.
- Logout revokes the server-side session. Audit events record authentication outcomes without recording passwords or tokens.

### Account state

The seeded `andrewholmes` school-admin and `andrew.holmes` student accounts remain **pending**. No password or invite has been generated for either account. Login remains unavailable until an authorized operator separately activates an account after verifying its setup. The current prototype has no self-service activation or account-administration endpoint.

### Deployment steps (development only)

1. Apply the authentication table additions in `database/schema.sql` to the existing D1 database using a reviewed migration.
2. Deploy `api/` as a Worker.
3. Set `ALLOWED_ORIGINS` to the exact Pages origin (for example, `https://educore-sis.pages.dev`) using a Worker variable.
4. Test health and setup-status endpoints using fictional accounts only.
5. If enrollment is to be tested, create short-lived, single-use invite hashes through a controlled operator process. Never put raw invite tokens in source control, chat, browser URLs, or logs.
6. Verify enrollment hash round-trip, pending-account login denial, active-account login, CSRF rejection, logout revocation, and rate limiting before any further work.

Do not activate either seeded account as part of this setup. A successful credential verification is not approval to access school records.

## Before any real deployment

Obtain written authorization from the district and approval from IT, privacy, security, legal, and records-retention owners. Confirm FERPA responsibilities, vendor terms, data ownership, permitted purposes, student/parent rights workflows, breach response, retention/deletion, and export requirements.

A production design additionally needs district-approved SSO, MFA for privileged users, lifecycle provisioning/deprovisioning, deny-by-default school/student/class/guardian scoping on every server request, managed secrets and key rotation, scoped integration credentials, replay/idempotency controls, authoritative attendance-source rules, append-only audit review, backups, monitoring, threat modeling, independent security testing, and written go-live approval.

## Not implemented

Production-grade identity assurance, password reset, MFA, account activation UI, admin invite management, student/guardian/grade/attendance APIs, external attendance writes, district integrations, notifications, imports/exports, and official reporting are not enabled. This is not a complete PowerSchool replacement and is not certified FERPA-compliant.
