-- one row per (group, game, player): their best score in that group
CREATE TABLE IF NOT EXISTS scores (
  chat  TEXT    NOT NULL,  -- Telegram chat_instance of the group
  game  TEXT    NOT NULL,
  uid   INTEGER NOT NULL,  -- Telegram user id
  name  TEXT    NOT NULL,
  score INTEGER NOT NULL,
  at    INTEGER NOT NULL,  -- when the best score was set (ms); earlier wins a tie
  PRIMARY KEY (chat, game, uid)
);
CREATE INDEX IF NOT EXISTS scores_top ON scores (chat, game, score DESC, at);
