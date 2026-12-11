# Institution Module

## Purpose

Organisation setup for an institute: its profile and logo, the signature and stamp library, per-document settings, and the onboarding checklist that the Super Admin dashboard and the vendor console both show.

Documents are not generated here. The document module (Phase 8) numbers and prints certificates and marksheets with these settings (`documentSettingsFor`, `formatDocumentNumber`), and student ID cards use the ID card settings. Marksheet settings apply to schools and coaching institutes (coaching prints them as report cards).

## Files

- `institution.constants.js`: affiliation boards, school-only and coaching-only fields, document types per institute type (templates and default prefix), upload limits.
- `onboarding.constants.js`: checklist items, whether each is required by default, and who completes it (institute or vendor).
- `institution.validation.js`: Joi schemas. Type-specific rules are checked in the service.
- `institution.repository.js`: `edu.institution_profiles`, `edu.signature_assets` and `edu.document_settings` on the tenant store (main database for shared institutes, the institute's own database for dedicated ones). Storage keys and hashes never leave the repository.
- `institution.service.js`: profile, logo, signatures and document settings, with audit entries.
- `onboarding.service.js`: checklist evaluation and the vendor's required-item settings (`edu.onboarding_requirements`, main database).

## API (`/api/v1/institute`)

Every route except `GET /institution/profile` and `GET /institution/logo` needs `institute:manage_profile`.

- `GET /institution/profile`: the profile, or an empty one before the first save (any member).
- `PUT /institution/profile`: full-form save. Later saves need the current `version`.
- `GET /institution/logo`: a short-lived signed link to the logo.
- `POST /institution/logo`: PNG, JPEG or WebP, up to 1 MB (multipart field `file`).
- `GET /institution/signatures`, `POST /institution/signatures` (multipart: `file`, `kind`, `label`, `signerName`, `designation`, `allowedDocuments` as a comma-separated list).
- `PATCH /institution/signatures/:signatureId`: label, signer, allowed documents, or `status` (`ACTIVE`/`ARCHIVED`). Needs `version`.
- `GET /institution/signatures/:signatureId/file`: a signed link to the image.
- `GET /institution/documents`: every document type of the institute, with saved settings or defaults (`saved: false`) and a preview of the first number.
- `PUT /institution/documents/:documentType`: numbering, template, logo, footer, signature, stamp and position.
- `GET /setup-checklist`: the onboarding checklist.

Vendor console (`/api/v1/operator/institutes`):

- `GET /:id/onboarding`: the same checklist, read as the institute on its own store.
- `PUT /:id/onboarding`: `{ requirements: [{ itemCode, isRequired }] }`. Audited centrally.

## Rules

- **School vs coaching.** Schools have affiliation, UDISE, recognition, principal and management fields. Coaching institutes have a director instead. Sending a field of the other type is refused (400), and CHECK constraints enforce the same in the database.
- **Affiliation.** A state board or "other" needs the board name. "No affiliation" has no board name or number. UDISE is 11 digits.
- The institute's name, code and type stay vendor-managed.
- **Signatures and stamps.** A stamp has no signer. Each asset lists the documents it may appear on (only documents of the institute's type).
- **Document settings** may only use an active asset of the right kind that is allowed on that document. An asset in use can't be archived, and can't drop a document it is used on (409 `INVALID_STATE_TRANSITION`).
- **Versions.** Profile, assets and document settings use optimistic versions. A stale version gets 409 `STALE_RESOURCE`.
- **Files** are stored privately (`branding` and `signatures` areas) and served only through signed links. An upload that fails to commit removes its object again.
- **Checklist.** Every item is evaluated live from the institute's data; nothing is ticked by hand.
  - Tenant facts are read institute-wide, whatever branch is selected.
  - Central facts (owner sign-in, modules, active messaging channels) are read from the main database. The institute role can read only the `channel` and `status` columns of its own integrations, never settings or secrets.
  - The vendor decides which items are required; items without a vendor choice use the default.
