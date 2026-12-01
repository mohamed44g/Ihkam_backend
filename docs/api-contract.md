# Ehkam API contract — v1

Base URL: `/api/v1`  
Format: JSON (`application/json`) unless an endpoint explicitly accepts `multipart/form-data`.

Swagger is exposed only in development at `/api/v1/docs`. It describes implemented endpoints only; this document is the source contract for the next modules.

## Conventions

- Dates are ISO 8601 UTC strings.
- All monetary values are SAR and are represented as decimal strings, for example `"250.00"`.
- Public request identifiers use `requestNumber`, not the database `id`.
- Validation and domain failures use this envelope:

```json
{
  "statusCode": 422,
  "code": "VALIDATION_ERROR",
  "message": "One or more fields are invalid.",
  "details": [{ "field": "clientEmail", "message": "Must be a valid email." }]
}
```

## Implemented

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/health` | API liveness check. |
| `GET` | `/services` | Active services grouped client-side by category; accepts optional `category`. |
| `GET` | `/services/:slug` | One active service with delivery details, scope, and active price options. |
| `POST` | `/auth/register` | Create a client account and initiate email-verification OTP. |
| `POST` | `/auth/login` | Verify email/phone and password, then create a 12-hour server-side session. |
| `POST` | `/auth/verify-otp` | Verify OTP and create a 12-hour server-side session. |
| `POST` | `/auth/logout` | Revoke the current server-side session and clear its cookies. |
| `GET` | `/auth/profile` | Client profile, requests, and appointments; requires an authenticated session. |
| `GET` | `/auth/admin-dashboard` | Management overview of users, requests, appointments, and payments; admin only. |
| `POST` | `/service-requests` | Create a service request and optional consultation appointment. |

### Administration endpoints

Every `/admin/*` endpoint requires an active server-side session whose user has the `admin` role. Every mutation writes an immutable row to `admin_audit_logs`.

## Browser authentication and CSRF

- Successful login or OTP verification sets an opaque session token in an `HttpOnly`, `SameSite=Strict` cookie. The raw token is never returned in the JSON body and only its SHA-256 hash is stored in PostgreSQL.
- Production uses the `__Host-ehkam_session` cookie name with `Secure` and `Path=/`. Development uses `ehkam_session` so local HTTP remains usable.
- The readable `ehkam_csrf` cookie is a double-submit CSRF token. Every unsafe cookie-authenticated request must send the same value in `X-CSRF-Token` and must originate from the configured CORS allowlist.
- Native/internal clients may use a bearer session token, but browser clients must not persist authentication material in Web Storage.
- Authentication and intake endpoints are rate-limited. Five consecutive failed password attempts lock the account for 15 minutes.

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/admin/overview` | Summary, 14-day trend, status distribution, and recent requests. |
| `GET`, `POST` | `/admin/users` | Search users or create a client, lawyer, staff member, or administrator. |
| `PATCH` | `/admin/users/:id` | Edit role, verification, activation, name, and phone. |
| `GET`, `POST` | `/admin/services` | List active/inactive services or add a service. |
| `PATCH` | `/admin/services/:id` | Edit content, price, ordering, flags, and publication state. |
| `POST` | `/admin/services/:id/options` | Add a duration/price option. |
| `PATCH` | `/admin/service-options/:id` | Edit or disable a duration/price option. |
| `GET` | `/admin/requests` | List all service requests. |
| `PATCH` | `/admin/requests/:id` | Edit workflow status, payment status, final quote, and internal notes. |
| `GET` | `/admin/appointments` | List all appointments and assignments. |
| `PATCH` | `/admin/appointments/:id` | Reschedule, assign a lawyer, set meeting link/location, and edit status. |
| `GET` | `/admin/payments` | List gateway transactions and settlement state. |
| `GET` | `/admin/attachments` | List request files and security scan state. |
| `PATCH` | `/admin/attachments/:id` | Update the security scan state. |
| `GET`, `PATCH` | `/admin/settings` | Read or update approved website/company settings. |
| `GET` | `/admin/audit-logs` | Read the administration audit trail. |

## Planned public endpoints

| Method | Path | Request | Success |
| --- | --- | --- | --- |
| `POST` | `/service-requests/:requestNumber/attachments` | `multipart/form-data` | `201` attachment metadata. |
| `GET` | `/service-requests/:requestNumber` | Authenticated client or staff | `200` request state. |
| `POST` | `/appointments/:appointmentNumber/confirm` | Staff only | `200` confirmed appointment. |
| `POST` | `/payments` | `CreatePayment` | `201` gateway checkout URL or payment token. |
| `POST` | `/payment-webhooks/:gateway` | Gateway-signed payload | `204` after idempotent receipt. |

## Service catalogue response

`GET /services` returns only active services, ordered by category and display order. The optional query parameter `category` accepts `consultation`, `legal_review`, or `legal_drafting`.

```json
{
  "data": [
    {
      "id": "1",
      "category": "consultation",
      "title": "استشارة قانونية هاتفية",
      "slug": "phone-legal-consultation",
      "pricingType": "starting_from",
      "basePrice": "1000.00",
      "currency": "SAR",
      "durationLabel": "30 أو 60 دقيقة، وفق الباقة المختارة",
      "ctaLabel": "احجز موعداً",
      "includes": [],
      "excludes": [],
      "options": []
    }
  ]
}
```

## CreateServiceRequest

```json
{
  "serviceId": 1,
  "clientType": "individual",
  "clientName": "اسم العميل",
  "clientPhone": "+9665XXXXXXXX",
  "clientEmail": "client@example.com",
  "subjectTitle": "عنوان مختصر للموضوع",
  "subjectDescription": "وصف تفصيلي للموضوع",
  "conflictParties": ["اسم الطرف الآخر"],
  "preferredAppointmentAt": "2026-12-01T10:00:00.000Z",
  "consultationDurationMinutes": 30,
  "termsVersion": "2026-11",
  "cancellationPolicyVersion": "2026-11",
  "privacyPolicyVersion": "2026-11",
  "dataAccuracyAccepted": true,
  "scopeAndPricingAccepted": true
}
```

The API obtains the service title, selected option, price and currency from the database in the same transaction. It saves them as immutable request snapshots. Public uploads remain blocked until the conflict review is cleared; the API does not accept sensitive attachments during intake.

## CreatePayment

```json
{
  "requestNumber": "EH-2026-000001",
  "gateway": "provider-selected-by-company"
}
```

The backend must calculate the payable amount from the request snapshot. A client-supplied amount or currency is never accepted.

## Payment webhook rules

- Verify the provider signature before updating payment status.
- Store the raw webhook record first.
- Deduplicate on `(gateway, gatewayEventId)`.
- Return a success response only after the webhook is safely recorded.
