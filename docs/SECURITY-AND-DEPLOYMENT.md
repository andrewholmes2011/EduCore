# Security, authorization, and deployment boundary

## Current project status

EduCore is a prototype being prepared for a possible school-district proposal. The repository and demo interfaces are not approved for operational use. All UI examples use fictional data. The Attendance Bridge stores events only in the current browser page and does not transmit them. The Worker exposes a health check only; all /v1/* operational routes return HTTP 503.

**Never enter or upload actual student names, IDs, grades, attendance, parent details, schedules, credentials, or other education records into this prototype.** Do not connect it to PowerSchool, district identity, student information, or attendance systems.

## Before any real deployment

Obtain written authorization from the district and have its IT, privacy, security, legal, and records-retention owners approve the design. Confirm FERPA responsibilities, vendor/service-provider terms where applicable, data ownership, permitted purposes, parental/student rights workflows, breach response, retention/deletion, and records export.

A district-approved production design must include:

1. **Identity** — district-approved SSO/identity provider, MFA for privileged users, lifecycle provisioning/deprovisioning, and no locally invented shared accounts.
2. **Authorization** — deny-by-default role and relationship-based access. Enforce school, student, class, and guardian scope on the server for every request. Never trust a role or student ID supplied by the browser.
3. **Data protection** — TLS in transit, managed encryption at rest, secrets in Cloudflare encrypted secret storage, key rotation, no secrets in Git, and data minimization.
4. **API security** — short-lived scoped credentials, authenticated integration identities, request validation, replay/idempotency controls, rate limits, strict CORS allowlists, and explicit revocation.
5. **Attendance integrity** — preserve source, event ID, event time, received time, actor, corrections, and reason. Prevent duplicate events. Define authoritative-source precedence and a reconciliation process before enabling writes.
6. **Auditability** — append-only audit events for access and changes; restrict audit access and avoid copying sensitive payloads into logs.
7. **Operations** — backups and tested restoration, monitoring, incident response, vulnerability management, dependency updates, accessibility, disaster recovery, and retention/deletion procedures.
8. **Independent review** — threat model, penetration test, privacy impact review, and written go-live approval.

## Cloudflare layout

- Pages: deploy the repository root as the static prototype (index.html).
- Worker: deploy separately from api/ using wrangler.toml.
- D1: a dedicated US-jurisdiction database named `educore-sis-db` is provisioned. It contains the demonstration schema and two pending username/role placeholders only. No passwords, real student records, grades, or attendance events are stored.
- CORS: configure an explicit comma-separated ALLOWED_ORIGINS Worker variable only after the actual approved origins are known. The Worker denies browser preflight requests from other origins.
- Secrets: do not create production secrets until authorized. If approved, use Cloudflare encrypted secrets, never source files or GitHub Actions logs.

## Safe prototype test

- Open the root page and navigate to the SIS and Attendance Bridge.
- Use only the built-in fictional examples.
- The Attendance Bridge Add demo event action is local to the current page and is cleared on refresh.
- The Worker GET /health endpoint reports scaffold status.
- Operational routes under /v1/ intentionally return 503.

## Not implemented

Production authentication, password enrollment, actual student/guardian records, grades, attendance writes, school integrations, notifications, imports/exports, and official reporting are not enabled. The seeded `andrewholmes` administrator and `andrew.holmes` student identities are pending placeholders only; they cannot sign in. A working UI is not evidence of authorization or compliance.