# EduCore SIS

An original, modular Student Information System prototype built for evaluation and district review.

> **Prototype / not approved for operational school use.** This repository currently uses fictional interface data only. Do not enter, import, transmit, or store real student education records, credentials, attendance, grades, or other personal information. The project is not an official attendance system and must not be connected to district systems until written authorization, privacy/security review, and an approved deployment plan are in place.

## Applications

- **EduCore SIS** — student, parent, teacher, and administrator experience prototype.
- **Attendance Bridge** — independent attendance workflow prototype. It does not write real attendance records.
- **API** — Cloudflare Worker scaffold. Operational data endpoints are intentionally disabled until an authorized implementation is reviewed and configured.

## Repository layout

```text
/
├── index.html
├── apps/
│   ├── sis/
│   │   ├── index.html
│   │   ├── assets/app.css
│   │   └── assets/app.js
│   └── attendance-bridge/
│       └── index.html
├── api/
│   ├── src/index.js
│   └── wrangler.toml
├── database/schema.sql
└── docs/SECURITY-AND-DEPLOYMENT.md
```

## Local preview

Open `index.html` in a browser. The SIS and Attendance Bridge use illustrative, fictional data and browser-only interactions.

## Cloudflare

The static front end can be deployed as a Cloudflare Pages project with the repository root as the build output directory and no build command. The Worker scaffold is deployed separately from `api/` after reviewing the security/deployment document.

Do not add API tokens, secrets, real student data, or district credentials to this repository. Configure secrets through Cloudflare's encrypted secret settings only after district authorization and security review.

## Current status

Phase 0: repository foundation and non-operational UI prototypes. Authentication, production APIs, integrations, and live attendance writes are not enabled.


## Cloudflare preview

The static prototype is connected to the Cloudflare Pages project `educore-sis` at https://educore-sis.pages.dev. The deployment is a prototype only and must not receive real student information. The API remains disabled for operational data.
