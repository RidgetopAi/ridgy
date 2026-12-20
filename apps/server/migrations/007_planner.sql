-- Territory Planner: Master Account List & Daily Scheduling Standard Blocks

CREATE TABLE IF NOT EXISTS accounts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  account_code TEXT NOT NULL,
  name TEXT NOT NULL,
  dba_name TEXT,
  address TEXT,
  city TEXT,
  state TEXT,
  zip TEXT,
  phone TEXT,
  contact_name TEXT,
  credit_line INTEGER,
  notes TEXT,
  source_document_id UUID REFERENCES documents(id) ON DELETE SET NULL,
  last_visited_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, account_code)
);

CREATE INDEX IF NOT EXISTS idx_accounts_user_name
  ON accounts (user_id, name ASC);

CREATE INDEX IF NOT EXISTS idx_accounts_user_city
  ON accounts (user_id, city ASC);

CREATE TABLE IF NOT EXISTS planner_blocks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  plan_date DATE NOT NULL,
  slot_key TEXT NOT NULL CHECK (
    slot_key IN (
      'pop_in_1',
      'prep_1',
      'meeting_1',
      'lunch_admin',
      'pop_in_2',
      'prep_2',
      'meeting_2',
      'follow_through'
    )
  ),
  account_id UUID REFERENCES accounts(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  custom_start_time TEXT,
  custom_end_time TEXT,
  purpose TEXT,
  outcome_notes TEXT,
  contacted_prior BOOLEAN NOT NULL DEFAULT FALSE,
  completed BOOLEAN NOT NULL DEFAULT FALSE,
  completed_at TIMESTAMPTZ,
  google_event_id TEXT,
  google_event_link TEXT,
  google_account_email TEXT,
  contact_reminded_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, plan_date, slot_key)
);

CREATE INDEX IF NOT EXISTS idx_planner_blocks_user_date
  ON planner_blocks (user_id, plan_date ASC, slot_key ASC);

CREATE INDEX IF NOT EXISTS idx_planner_blocks_popin_reminder
  ON planner_blocks (plan_date, slot_key)
  WHERE slot_key IN ('pop_in_1', 'pop_in_2')
    AND contacted_prior = FALSE
    AND completed = FALSE
    AND contact_reminded_at IS NULL;
