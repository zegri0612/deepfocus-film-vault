CREATE TABLE IF NOT EXISTS comments (
  film_id TEXT NOT NULL,
  person TEXT NOT NULL,
  text TEXT NOT NULL DEFAULT '',
  revision INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (film_id, person)
);
