-- Dex, the Hex assistant: each person's conversations with it.
CREATE TABLE dex_conversations (
  id          serial PRIMARY KEY,
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title       text NOT NULL DEFAULT 'New conversation',
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX dex_conversations_user ON dex_conversations (user_id, updated_at DESC);

CREATE TABLE dex_messages (
  id               bigserial PRIMARY KEY,
  conversation_id  int NOT NULL REFERENCES dex_conversations(id) ON DELETE CASCADE,
  at               timestamptz NOT NULL DEFAULT now(),
  role             text NOT NULL,            -- user or dex
  text             text NOT NULL,
  data             jsonb NOT NULL DEFAULT '{}' -- links, tools used, how it answered, the page it was asked from
);
CREATE INDEX dex_messages_conv ON dex_messages (conversation_id, id);
