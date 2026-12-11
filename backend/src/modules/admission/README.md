# Admission Module

## Purpose

Admission requests and their approval or rejection. Approval locks the request, creates the student through the student service (plan limit enforced) and records the decision with compare-and-set, all in one transaction.

## Enquiries

`enquiry.*` is the lead pipeline before an admission request (`/enquiries`, ADMISSIONS module, `institute:manage_admissions`).

- An enquiry has a source (walk-in, phone, website, referral, social media, advertisement, event, other), an optional class or course of interest, a counsellor and a next follow-up date (the reminder). One open enquiry per mobile number (`409 DUPLICATE_RESOURCE`).
- Counsellors are active members holding `institute:manage_admissions` (role or custom permission), read from the central store.
- Status moves only through follow-ups: each one is logged in the append-only `edu.enquiry_follow_ups` (channel, note, status after, next date). LOST needs a reason and clears the reminder; a later follow-up reopens a lost enquiry.
- Converting creates a MANUAL admission request from the enquiry (its mobile becomes the guardian's), marks the enquiry CONVERTED and links it, in one transaction. Converted enquiries are final.
- List filters: status, source, counsellor or `mine`, open only, due TODAY / OVERDUE / UPCOMING (India date), search. The dashboard's admissions block adds open, due-today and overdue counts.
- Reminder messages (WhatsApp/SMS) are not sent yet; they belong to the notification engine.
