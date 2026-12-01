-- Public intake fields. Sensitive attachments remain unavailable until a staff member clears the conflict check.

ALTER TABLE service_requests
    ADD COLUMN client_type VARCHAR(20) NOT NULL DEFAULT 'individual'
        CHECK (client_type IN ('individual', 'company')),
    ADD COLUMN organization_name VARCHAR(255),
    ADD COLUMN subject_title VARCHAR(255) NOT NULL DEFAULT 'طلب خدمة قانونية'
        CHECK (btrim(subject_title) <> ''),
    ADD COLUMN conflict_parties TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    ADD COLUMN consultation_duration_minutes INTEGER
        CHECK (consultation_duration_minutes IN (30, 60)),
    ADD COLUMN data_accuracy_accepted_at TIMESTAMPTZ,
    ADD COLUMN scope_and_pricing_accepted_at TIMESTAMPTZ,
    ADD COLUMN cancellation_policy_version VARCHAR(50),
    ADD COLUMN cancellation_policy_accepted_at TIMESTAMPTZ;

ALTER TABLE service_requests
    ADD CONSTRAINT service_requests_company_name_check
        CHECK (client_type <> 'company' OR organization_name IS NOT NULL AND btrim(organization_name) <> ''),
    ADD CONSTRAINT service_requests_consultation_duration_check
        CHECK (consultation_duration_minutes IS NULL OR preferred_appointment_at IS NOT NULL),
    ADD CONSTRAINT service_requests_intake_consents_check
        CHECK (
            data_accuracy_accepted_at IS NOT NULL
            AND scope_and_pricing_accepted_at IS NOT NULL
            AND cancellation_policy_version IS NOT NULL
            AND cancellation_policy_accepted_at IS NOT NULL
        );

CREATE INDEX idx_service_requests_conflict_review
    ON service_requests (request_status, created_at DESC)
    WHERE request_status = 'submitted';
