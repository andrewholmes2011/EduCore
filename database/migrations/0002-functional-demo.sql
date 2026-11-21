-- EduCore functional fictional-data expansion. Apply once to educore-sis-db.
PRAGMA foreign_keys=ON;
CREATE TABLE IF NOT EXISTS user_role_grants(id TEXT PRIMARY KEY DEFAULT(lower(hex(randomblob(16)))),user_id TEXT NOT NULL REFERENCES users(id),school_id TEXT NOT NULL REFERENCES schools(id),role TEXT NOT NULL CHECK(role IN ('substitute')),granted_by_user_id TEXT REFERENCES users(id),granted_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,revoked_at TEXT);
CREATE INDEX IF NOT EXISTS idx_role_grants_user ON user_role_grants(user_id,revoked_at);
CREATE TABLE IF NOT EXISTS announcements(id TEXT PRIMARY KEY,school_id TEXT NOT NULL REFERENCES schools(id),title TEXT NOT NULL,body TEXT NOT NULL,published INTEGER NOT NULL DEFAULT 0 CHECK(published IN(0,1)),published_at TEXT);
CREATE TABLE IF NOT EXISTS substitute_assignments(id TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id),section_id TEXT NOT NULL REFERENCES sections(id),starts_on TEXT NOT NULL,ends_on TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'active' CHECK(status IN('active','cancelled','completed')));
-- Synthetic demo roster and courses only.
INSERT OR IGNORE INTO students(id,school_id,local_student_key,grade_level) VALUES
('demo-student-1001','school-demo-001','DEMO-1001','10'),
('demo-student-1002','school-demo-001','DEMO-1002','11'),
('demo-student-1003','school-demo-001','DEMO-1003','9'),
('demo-student-1004','school-demo-001','DEMO-1004','12'),
('demo-student-1005','school-demo-001','DEMO-1005','10');
INSERT OR IGNORE INTO student_user_access(student_id,user_id,relationship,approved_at) VALUES('demo-student-1003','user-student-andrew-holmes','student_self',CURRENT_TIMESTAMP);
INSERT OR IGNORE INTO courses(id,school_id,course_code,title,credits) VALUES
('demo-course-math','school-demo-001','MATH-10','Algebra II',1),
('demo-course-cs','school-demo-001','CS-101','Introduction to Computer Science',1),
('demo-course-eng','school-demo-001','ENG-10','English Language Arts 10',1);
INSERT OR IGNORE INTO sections(id,course_id,teacher_user_id,term_code,section_code) VALUES
('demo-section-math','demo-course-math','user-admin-andrewholmes','2026-27','A'),
('demo-section-cs','demo-course-cs','user-admin-andrewholmes','2026-27','A'),
('demo-section-eng','demo-course-eng','user-admin-andrewholmes','2026-27','A');
INSERT OR IGNORE INTO enrollments(id,student_id,section_id,status) SELECT 'en-'||s.local_student_key||'-'||c.course_code,s.id,c.id,'enrolled' FROM students s CROSS JOIN sections c WHERE s.school_id='school-demo-001' AND c.id IN('demo-section-math','demo-section-cs','demo-section-eng');
INSERT OR IGNORE INTO assignments(id,section_id,title,due_at,points_possible,published) VALUES
('demo-assignment-math','demo-section-math','Linear equations practice','2026-11-25',20,1),
('demo-assignment-cs','demo-section-cs','Variables and data types','2026-11-26',25,1),
('demo-assignment-eng','demo-section-eng','Argument analysis','2026-11-27',30,1);
INSERT OR IGNORE INTO grades(id,assignment_id,student_id,score,status) VALUES
('demo-grade-1','demo-assignment-math','demo-student-1003',18,'graded'),
('demo-grade-2','demo-assignment-cs','demo-student-1003',22,'graded');
INSERT OR IGNORE INTO announcements(id,school_id,title,body,published,published_at) VALUES
('demo-announcement-1','school-demo-001','Welcome to EduCore','This is a fictional demonstration announcement.','1',CURRENT_TIMESTAMP);