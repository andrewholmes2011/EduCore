-- EduCore SIS demonstration schema. NOT APPROVED FOR SCHOOL OPERATIONS.
-- Seeded identities are pending placeholders only; no passwords or secrets are stored.
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS schools (id TEXT PRIMARY KEY, display_name TEXT NOT NULL, timezone TEXT NOT NULL DEFAULT 'America/Los_Angeles', created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, school_id TEXT NOT NULL REFERENCES schools(id), identity_provider TEXT NOT NULL, external_subject TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN ('district_admin','school_admin','registrar','teacher','counselor','parent','student')), account_status TEXT NOT NULL DEFAULT 'pending' CHECK(account_status IN ('pending','active','suspended','disabled')), created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE(identity_provider,external_subject));
CREATE TABLE IF NOT EXISTS account_profiles (user_id TEXT PRIMARY KEY REFERENCES users(id), username TEXT NOT NULL UNIQUE COLLATE NOCASE, display_name TEXT NOT NULL, setup_status TEXT NOT NULL DEFAULT 'pending' CHECK(setup_status IN ('pending','active','locked')), created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS students (id TEXT PRIMARY KEY, school_id TEXT NOT NULL REFERENCES schools(id), local_student_key TEXT NOT NULL, grade_level TEXT, enrollment_status TEXT NOT NULL DEFAULT 'active' CHECK(enrollment_status IN ('active','inactive','withdrawn')), created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE(school_id,local_student_key));
CREATE TABLE IF NOT EXISTS student_user_access (student_id TEXT NOT NULL REFERENCES students(id), user_id TEXT NOT NULL REFERENCES users(id), relationship TEXT NOT NULL CHECK(relationship IN ('student_self','parent_guardian','authorized_staff')), approved_at TEXT, PRIMARY KEY(student_id,user_id,relationship));
CREATE TABLE IF NOT EXISTS courses (id TEXT PRIMARY KEY, school_id TEXT NOT NULL REFERENCES schools(id), course_code TEXT NOT NULL, title TEXT NOT NULL, credits REAL NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)), UNIQUE(school_id,course_code));
CREATE TABLE IF NOT EXISTS sections (id TEXT PRIMARY KEY, course_id TEXT NOT NULL REFERENCES courses(id), teacher_user_id TEXT REFERENCES users(id), term_code TEXT NOT NULL, section_code TEXT NOT NULL, UNIQUE(course_id,term_code,section_code));
CREATE TABLE IF NOT EXISTS enrollments (id TEXT PRIMARY KEY, student_id TEXT NOT NULL REFERENCES students(id), section_id TEXT NOT NULL REFERENCES sections(id), status TEXT NOT NULL DEFAULT 'enrolled' CHECK(status IN ('enrolled','dropped','completed')), enrolled_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE(student_id,section_id));
CREATE TABLE IF NOT EXISTS attendance_records (id TEXT PRIMARY KEY, student_id TEXT NOT NULL REFERENCES students(id), school_id TEXT NOT NULL REFERENCES schools(id), attendance_date TEXT NOT NULL, attendance_period TEXT NOT NULL DEFAULT 'daily', status TEXT NOT NULL CHECK(status IN ('present','absent','tardy','excused','early_dismissal')), source_integration_id TEXT, created_by_user_id TEXT REFERENCES users(id), created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE(student_id,attendance_date,attendance_period));
CREATE TABLE IF NOT EXISTS attendance_events (id TEXT PRIMARY KEY, attendance_record_id TEXT NOT NULL REFERENCES attendance_records(id), event_type TEXT NOT NULL CHECK(event_type IN ('arrival','departure','correction')), occurred_at TEXT NOT NULL, source_system TEXT NOT NULL, external_event_id TEXT, received_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE(source_system,external_event_id));
CREATE TABLE IF NOT EXISTS assignments (id TEXT PRIMARY KEY, section_id TEXT NOT NULL REFERENCES sections(id), title TEXT NOT NULL, due_at TEXT, points_possible REAL, published INTEGER NOT NULL DEFAULT 0 CHECK(published IN (0,1)));
CREATE TABLE IF NOT EXISTS grades (id TEXT PRIMARY KEY, assignment_id TEXT NOT NULL REFERENCES assignments(id), student_id TEXT NOT NULL REFERENCES students(id), score REAL, status TEXT NOT NULL DEFAULT 'ungraded' CHECK(status IN ('ungraded','graded','missing','excused')), updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE(assignment_id,student_id));
CREATE TABLE IF NOT EXISTS api_integrations (id TEXT PRIMARY KEY, school_id TEXT NOT NULL REFERENCES schools(id), display_name TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'disabled' CHECK(status IN ('pending_review','enabled','disabled','revoked')), scopes TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, approved_by_user_id TEXT REFERENCES users(id), approved_at TEXT);
CREATE TABLE IF NOT EXISTS audit_events (id TEXT PRIMARY KEY, school_id TEXT NOT NULL REFERENCES schools(id), actor_user_id TEXT REFERENCES users(id), action TEXT NOT NULL, resource_type TEXT NOT NULL, resource_id TEXT, source_system TEXT NOT NULL, outcome TEXT NOT NULL CHECK(outcome IN ('success','denied','error')), occurred_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE INDEX IF NOT EXISTS idx_students_school_status ON students(school_id,enrollment_status);
CREATE INDEX IF NOT EXISTS idx_attendance_school_date ON attendance_records(school_id,attendance_date);
CREATE INDEX IF NOT EXISTS idx_attendance_student_date ON attendance_records(student_id,attendance_date);
CREATE INDEX IF NOT EXISTS idx_enrollments_section ON enrollments(section_id,status);
CREATE INDEX IF NOT EXISTS idx_audit_school_time ON audit_events(school_id,occurred_at);
INSERT OR IGNORE INTO schools (id,display_name,timezone) VALUES ('school-demo-001','EduCore Demonstration School','America/Los_Angeles');
INSERT OR IGNORE INTO users (id,school_id,identity_provider,external_subject,role,account_status) VALUES ('user-admin-andrewholmes','school-demo-001','pending_setup','andrewholmes','school_admin','pending');
INSERT OR IGNORE INTO account_profiles (user_id,username,display_name,setup_status) VALUES ('user-admin-andrewholmes','andrewholmes','EduCore Administrator','pending');
INSERT OR IGNORE INTO users (id,school_id,identity_provider,external_subject,role,account_status) VALUES ('user-student-andrew-holmes','school-demo-001','pending_setup','andrew.holmes','student','pending');
INSERT OR IGNORE INTO account_profiles (user_id,username,display_name,setup_status) VALUES ('user-student-andrew-holmes','andrew.holmes','Andrew Holmes','pending');

-- Local-password authentication for fictional-data development only.
-- Accounts remain pending until a separate authorized activation step.
CREATE TABLE IF NOT EXISTS auth_credentials (
 user_id TEXT PRIMARY KEY REFERENCES users(id),
 password_salt TEXT NOT NULL,
 password_hash TEXT NOT NULL,
 hash_iterations INTEGER NOT NULL,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS auth_setup_invites (
 id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
 user_id TEXT NOT NULL REFERENCES users(id),
 token_hash TEXT NOT NULL UNIQUE,
 expires_at TEXT NOT NULL,
 used_at TEXT,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS auth_sessions (
 id TEXT PRIMARY KEY,
 user_id TEXT NOT NULL REFERENCES users(id),
 token_hash TEXT NOT NULL UNIQUE,
 csrf_token TEXT NOT NULL,
 expires_at TEXT NOT NULL,
 revoked_at TEXT,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS auth_login_attempts (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 username_key TEXT NOT NULL,
 ip_hash TEXT NOT NULL,
 attempted_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_auth_sessions_user_expiry ON auth_sessions(user_id,expires_at);
CREATE INDEX IF NOT EXISTS idx_auth_attempts_window ON auth_login_attempts(username_key,ip_hash,attempted_at);
