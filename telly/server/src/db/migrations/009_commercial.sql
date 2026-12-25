-- Commercial foundation: subscriptions, payment events and entitlements.
--
-- Tables only. Nothing reads or writes them yet: there is no checkout, no
-- webhook and no trial. No existing table or row is touched, so accounts,
-- devices and libraries come through this exactly as they were.
--
-- Provider-neutral, so Stripe, Google Play and Amazon can all feed one
-- entitlement. Provider names and statuses are validated in application code
-- rather than by CHECK, because SQLite cannot alter a CHECK without
-- rebuilding the table. No card number, CVC or payment credential belongs in
-- any of these.

CREATE TABLE subscriptions (
  id                       INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id                  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider                 TEXT    NOT NULL,              -- 'stripe' | 'google_play' | 'amazon' | ...
  -- NULL until the provider has issued one. Not '': two rows with an empty id
  -- would collide on the UNIQUE below, and NULLs do not.
  provider_customer_id     TEXT    CHECK (provider_customer_id <> ''),
  provider_subscription_id TEXT    CHECK (provider_subscription_id <> ''),
  product_id               TEXT    NOT NULL DEFAULT 'telly_annual_1999',
  -- 'incomplete' grants nothing. A row only becomes 'trialing' or 'active'
  -- when code says so, after the provider has confirmed it.
  status                   TEXT    NOT NULL DEFAULT 'incomplete',
  trial_started_at         TEXT,
  trial_ends_at            TEXT,
  current_period_start     TEXT,
  current_period_end       TEXT,
  cancel_at_period_end     INTEGER NOT NULL DEFAULT 0,
  cancelled_at             TEXT,
  created_at               TEXT    NOT NULL,
  updated_at               TEXT    NOT NULL,
  UNIQUE (provider, provider_subscription_id),
  UNIQUE (id, user_id)                                    -- target of the entitlement's key
);
CREATE INDEX idx_subscriptions_user ON subscriptions(user_id, created_at DESC);
CREATE INDEX idx_subscriptions_status ON subscriptions(status, current_period_end);

-- One row per event a provider sends. Providers send the same event more than
-- once; the UNIQUE is what lets a webhook handler process it only once.
CREATE TABLE payment_events (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  provider          TEXT    NOT NULL,
  provider_event_id TEXT    NOT NULL CHECK (provider_event_id <> ''),
  event_type        TEXT    NOT NULL,
  received_at       TEXT    NOT NULL,
  processed_at      TEXT,
  processing_error  TEXT,
  UNIQUE (provider, provider_event_id)
);
CREATE INDEX idx_payment_events_pending ON payment_events(processed_at, received_at);

-- What a subscription currently entitles its owner to. The key covers both
-- columns, so an entitlement cannot name a different user from its
-- subscription.
CREATE TABLE subscription_entitlements (
  subscription_id INTEGER PRIMARY KEY,
  user_id         INTEGER NOT NULL,
  product_id      TEXT    NOT NULL,
  status          TEXT    NOT NULL,
  valid_until     TEXT,
  updated_at      TEXT    NOT NULL,
  FOREIGN KEY (subscription_id, user_id) REFERENCES subscriptions(id, user_id) ON DELETE CASCADE
);
CREATE INDEX idx_entitlements_user ON subscription_entitlements(user_id, status);
