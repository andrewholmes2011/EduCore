-- migrations/0001_init.sql

CREATE TABLE IF NOT EXISTS teachers (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  username      TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS classrooms (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  code       TEXT NOT NULL UNIQUE,
  name       TEXT NOT NULL,
  teacher_id INTEGER NOT NULL REFERENCES teachers(id),
  active     INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS broadcasts (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  classroom_id INTEGER NOT NULL REFERENCES classrooms(id),
  teacher_id   INTEGER NOT NULL REFERENCES teachers(id),
  status       TEXT NOT NULL DEFAULT 'live',
  started_at   TEXT NOT NULL DEFAULT (datetime('now')),
  ended_at     TEXT
);

CREATE TABLE IF NOT EXISTS devices (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  classroom_id INTEGER NOT NULL REFERENCES classrooms(id),
  display_name TEXT NOT NULL,
  ip_address   TEXT,
  is_excluded  INTEGER NOT NULL DEFAULT 0,
  last_seen    TEXT NOT NULL DEFAULT (datetime('now')),
  created_at   TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_classrooms_teacher  ON classrooms(teacher_id);
CREATE INDEX IF NOT EXISTS idx_classrooms_code     ON classrooms(code);
CREATE INDEX IF NOT EXISTS idx_broadcasts_classroom ON broadcasts(classroom_id);
CREATE INDEX IF NOT EXISTS idx_devices_classroom   ON devices(classroom_id);
