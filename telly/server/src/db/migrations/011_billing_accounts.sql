-- Which customer an account is at a payment provider, and the checkout it last
-- opened. Kept apart from subscriptions because it exists before there is one:
-- starting a checkout and walking away must not look like a subscription.
CREATE TABLE billing_accounts (
  user_id              INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider             TEXT    NOT NULL,
  provider_customer_id TEXT    NOT NULL CHECK (provider_customer_id <> ''),
  checkout_session_id  TEXT,
  updated_at           TEXT    NOT NULL,
  PRIMARY KEY (user_id, provider),
  UNIQUE (provider, provider_customer_id)
);
