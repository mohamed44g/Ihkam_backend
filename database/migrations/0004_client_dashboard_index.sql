CREATE INDEX idx_service_requests_client_email_created_at
  ON service_requests (client_email, created_at DESC);
