ALTER TABLE alert_sends ADD COLUMN seen_until INTEGER;

ALTER TABLE instant_sends ADD COLUMN seen_until INTEGER;
