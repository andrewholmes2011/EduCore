const H={"content-type":"application/json; charset=utf-8","cache-control":"no-store","x-content-type-options":"nosniff","referrer-policy":"no-referrer"};
const ITER=310000, TTL=28800, enc=new TextEncoder();
const roles=["school_admin","registrar","teacher","counselor","parent","student","substitute"];
const tables={students:{table:"students",admin:["GET","POST","PATCH","DELETE"],teacher:["GET"],substitute:["GET"],public:["GET"]},courses:{table:"courses",admin:["GET","POST","PATCH","DELETE"],teacher:["GET"],substitute:["GET"]},sections:{table:"sections",admin:["GET","POST","PATCH","DELETE"],teacher:["GET"],substitute:["GET"]},assignments:{table:"assignments",admin:["GET","POST","PATCH","DELETE"],teacher:["GET","POST","PATCH"],student:["GET"],parent:["GET"]},grades:{table:"grades",admin:["GET","POST","PATCH","DELETE"],teacher:["GET","POST","PATCH"],student:["GET"],parent:["GET"]},attendance:{table:"attendance_records",admin:["GET","POST","PATCH","DELETE"],teacher:["GET","POST","PATCH"],substitute:["GET","POST"],student:["GET"],parent:["GET"]},announcements:{table:"announcements",admin:["GET","POST","PATCH","DELETE"],teacher:["GET"],substitute:["GET"],student:["GET"],parent:["GET"]}};
const json=(o,s=200,h={})=>new Response(JSON.stringify(o),{status:s,headers:{...H,...h}});
const b64=b=>btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\\+/g,"-").replace(/\\//g,"_").replace(/=+$/,"");
const unb64=s=>Uint8Array.from(atob(s.replace(/-/g,"+").replace(/_/g,"/")+"=".repeat((4-s.length%4)%4)),c=>c.charCodeAt(0));
const rand=(n=32)=>{const b=new Uint8Array(n);crypto.getRandomValues(b);return b64(b)};
const hash=async s=>b64(await crypto.subtle.digest("SHA-256",enc.encode(s)));
const passhash=async(p,s)=>{const k=await crypto.subtle.importKey("raw",enc.encode(p),"PBKDF2",false,["deriveBits"]);return b64(await crypto.subtle.deriveBits({name:"PBKDF2",hash:"SHA-256",salt:unb64(s),iterations:ITER},k,256))};
const eq=(a,b)=>typeof a==="string"&&typeof b==="string"&&a.length===b.length&&[...a].reduce((v,c,i)=>v|(c.charCodeAt(0)^b.charCodeAt(i)),0)===0;
const cookie=(r)=>{for(const p of (r.headers.get("Cookie")||"").split(";")){const i=p.indexOf("=");if(i>0&&p.slice(0,i).trim()==="educore_session")return p.slice(i+1).trim()}return ""};
const setCookie=t=>"educore_session="+t+"; Path=/; Max-Age="+TTL+"; Secure; HttpOnly; SameSite=Lax";
const clearCookie="educore_session=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=None";
function cors(r,e){const o=r.headers.get("Origin"),a=(e.ALLOWED_ORIGINS||"").split(",").map(x=>x.trim());return o&&a.includes(o)?{"access-control-allow-origin":o,"access-control-allow-credentials":"true","access-control-allow-methods":"GET,POST,PATCH,DELETE,OPTIONS","access-control-allow-headers":"content-type,x-csrf-token","access-control-max-age":"600","vary":"Origin"}:null}
async function session(r,e){const t=cookie(r);if(!t)return null;return await e.DB.prepare("SELECT s.id session_id,s.csrf_token,u.id user_id,u.school_id,u.role,u.account_status,p.username,p.display_name FROM auth_sessions s JOIN users u ON u.id=s.user_id JOIN account_profiles p ON p.user_id=u.id WHERE s.token_hash=? AND s.expires_at>datetime('now') AND s.revoked_at IS NULL").bind(await hash(t)).first()}
async function rolesFor(e,u){const x=await e.DB.prepare("SELECT role FROM user_role_grants WHERE user_id=? AND revoked_at IS NULL").bind(u.user_id).all();return [...new Set([u.role,...(x.results||[]).map(v=>v.role)])]}
async function audit(e,u,action,resource,outcome){try{await e.DB.prepare("INSERT INTO audit_events(id,school_id,actor_user_id,action,resource_type,resource_id,source_system,outcome) VALUES(lower(hex(randomblob(16))),?,?,?,?,?,'educore-api',?)").bind(u?.school_id||"school-demo-001",u?.user_id||null,action,resource||"system",null,outcome).run()}catch{}}
async function auth(r,e){const u=await session(r,e);if(!u||u.account_status!=="active")return {error:json({error:"UNAUTHENTICATED"},401)};return {u,roles:await rolesFor(e,u)}}
function csrf(r,u){return eq(r.headers.get("X-CSRF-Token")||"",u.csrf_token)}
const body=async r=>{try{return await r.json()}catch{return null}};
const clean=(v,max=160)=>typeof v==="string"?v.trim().slice(0,max):"";
const id=()=>crypto.randomUUID();
async function adminBootstrapLogin(data,e,r){
 if(data.username?.trim().toLowerCase()!=="andrewholmes"||!e.andrewholmes_PASSWORD)return null;
 const u=await e.DB.prepare("SELECT u.id,u.school_id,u.role,u.account_status,p.username,p.display_name FROM users u JOIN account_profiles p ON p.user_id=u.id WHERE p.username='andrewholmes'").first();
 if(!u||!["pending","active"].includes(u.account_status))return null;
 let c=await e.DB.prepare("SELECT password_salt,password_hash FROM auth_credentials WHERE user_id=?").bind(u.id).first();
 if(!c){
  if(typeof data.password!=="string"||!eq(data.password,e.andrewholmes_PASSWORD))return null;
  const salt=rand(16),ph=await passhash(data.password,salt);
  await e.DB.prepare("INSERT OR IGNORE INTO auth_credentials(user_id,password_salt,password_hash,hash_iterations) VALUES(?,?,?,?)").bind(u.id,salt,ph,ITER).run();
  c=await e.DB.prepare("SELECT password_salt,password_hash FROM auth_credentials WHERE user_id=?").bind(u.id).first();
  if(!c||!eq(c.password_hash,await passhash(data.password,c.password_salt)))return null;
  await e.DB.prepare("UPDATE users SET account_status='active' WHERE id=?").bind(u.id).run();
  await e.DB.prepare("UPDATE account_profiles SET setup_status='active' WHERE user_id=?").bind(u.id).run();
  u.account_status="active";
 }
 if(!eq(c.password_hash,await passhash(data.password||"",c.password_salt)))return null;
 return u;
}
async function login(data,e,r){
 const name=clean(data?.username,64).toLowerCase(),pw=data?.password;
 if(!name||typeof pw!=="string")return json({error:"INVALID_CREDENTIALS"},401);
 const ipHash=await hash(r.headers.get("CF-Connecting-IP")||"unknown");
 const recent=await e.DB.prepare("SELECT COUNT(*) attempts FROM auth_login_attempts WHERE username_key=? AND ip_hash=? AND attempted_at>datetime('now','-15 minutes')").bind(name,ipHash).first();
 if((recent?.attempts||0)>=8)return json({error:"RATE_LIMITED",message:"Too many sign-in attempts. Try again in 15 minutes."},429);
 let u=null;
 if(name==="andrewholmes")u=await adminBootstrapLogin(data,e,r);
 if(!u){
  const row=await e.DB.prepare("SELECT u.id,u.school_id,u.role,u.account_status,p.username,p.display_name,c.password_salt,c.password_hash FROM users u JOIN account_profiles p ON p.user_id=u.id JOIN auth_credentials c ON c.user_id=u.id WHERE p.username=?").bind(name).first();
  if(row&&eq(row.password_hash,await passhash(pw,row.password_salt))&&row.account_status==="active")u=row;
 }
 if(!u){await e.DB.prepare("INSERT INTO auth_login_attempts(username_key,ip_hash) VALUES(?,?)").bind(name,ipHash).run();await audit(e,null,"login","auth","denied");return json({error:"INVALID_CREDENTIALS"},401)}
 const token=rand(),csrfToken=rand(24),expires=new Date(Date.now()+TTL*1000).toISOString().replace("T"," ").slice(0,19);
 await e.DB.prepare("INSERT INTO auth_sessions(id,user_id,token_hash,csrf_token,expires_at) VALUES(?,?,?,?,?)").bind(id(),u.id,await hash(token),csrfToken,expires).run();
 await audit(e,{...u,user_id:u.id},"login","auth","success");
 return json({success:true,csrfToken,expiresInSeconds:TTL,role:u.role,username:u.username},200,{"set-cookie":setCookie(token)});
}
async function createUser(data,e,u){
 const username=clean(data.username,64).toLowerCase(),display=clean(data.displayName,100),role=clean(data.role,30);
 if(!/^[a-z0-9][a-z0-9._-]{2,63}$/.test(username)||!display||!roles.includes(role))return json({error:"INVALID_USER"},400);
 const uid=id();
 try{
  await e.DB.prepare("INSERT INTO users(id,school_id,identity_provider,external_subject,role,account_status) VALUES(?,?,'educore',? ,?,'pending')").bind(uid,u.school_id,username,role==="substitute"?"student":role).run();
  await e.DB.prepare("INSERT INTO account_profiles(user_id,username,display_name,setup_status) VALUES(?,?,?,'pending')").bind(uid,username,display).run();
  if(role==="substitute")await e.DB.prepare("INSERT INTO user_role_grants(user_id,school_id,role,granted_by_user_id) VALUES(?,?,?,?)").bind(uid,u.school_id,role,u.user_id).run();
  const token=rand();
  await e.DB.prepare("INSERT INTO auth_setup_invites(user_id,token_hash,expires_at) VALUES(?,?,datetime('now','+24 hours'))").bind(uid,await hash(token)).run();
  await audit(e,u,"user.create","users","success");
  return json({success:true,username,role,accountStatus:"pending",setupToken:token,expiresInHours:24,message:"Copy this one-time setup token now. It will not be shown again."},201);
 }catch{return json({error:"USER_CREATE_FAILED"},409)}
}
async function dataRoute(r,e,u,rs,path){
 const parts=path.split("/").filter(Boolean),resource=parts[1],recordId=parts[2],cfg=tables[resource];
 if(!cfg)return json({error:"UNKNOWN_RESOURCE"},404);
 const method=r.method,role=rs.includes("school_admin")||rs.includes("registrar")?"admin":rs.includes("teacher")?"teacher":rs.includes("substitute")?"substitute":rs.includes("parent")?"parent":"student";
 const allowed=cfg[role]||[];if(!allowed.includes(method)){await audit(e,u,"data."+method,resource,"denied");return json({error:"FORBIDDEN"},403)}
 if(method!=="GET"&&!csrf(r,u))return json({error:"CSRF_VALIDATION_FAILED"},403);
 const school=u.school_id;
 if(resource==="students"){
  if(role==="admin"&&method==="GET"){const x=await e.DB.prepare("SELECT id,local_student_key,grade_level,enrollment_status FROM students WHERE school_id=? ORDER BY local_student_key").bind(school).all();return json({items:x.results||[]})}
  if((role==="teacher"||role==="substitute")&&method==="GET"){const q=role==="teacher"?"SELECT DISTINCT st.id,st.local_student_key,st.grade_level,st.enrollment_status FROM students st JOIN enrollments en ON en.student_id=st.id JOIN sections s ON s.id=en.section_id WHERE st.school_id=? AND s.teacher_user_id=? ORDER BY st.local_student_key":"SELECT DISTINCT st.id,st.local_student_key,st.grade_level,st.enrollment_status FROM students st JOIN enrollments en ON en.student_id=st.id JOIN sections s ON s.id=en.section_id JOIN substitute_assignments sa ON sa.section_id=s.id WHERE st.school_id=? AND sa.user_id=? AND sa.status='active' AND date('now') BETWEEN sa.starts_on AND sa.ends_on ORDER BY st.local_student_key";const x=await e.DB.prepare(q).bind(school,u.user_id).all();return json({items:x.results||[]})}
  if(role==="admin"&&method==="POST"){const d=await body(r);if(!d)return json({error:"INVALID_BODY"},400);const sid=id();await e.DB.prepare("INSERT INTO students(id,school_id,local_student_key,grade_level) VALUES(?,?,?,?)").bind(sid,school,clean(d.studentKey,40),clean(d.grade,8)).run();await audit(e,u,"student.create","students","success");return json({id:sid},201)}
 }
 if(resource==="courses"&&role==="admin"){
  if(method==="GET"){const x=await e.DB.prepare("SELECT id,course_code,title,credits,active FROM courses WHERE school_id=? ORDER BY course_code").bind(school).all();return json({items:x.results||[]})}
  if(method==="POST"){const d=await body(r);const cid=id();await e.DB.prepare("INSERT INTO courses(id,school_id,course_code,title,credits) VALUES(?,?,?,?,?)").bind(cid,school,clean(d?.code,24),clean(d?.title,100),Number(d?.credits)||0).run();return json({id:cid},201)}
 }
 if(resource==="sections"){
  if(method==="GET"){let q="SELECT s.id,s.term_code,s.section_code,c.course_code,c.title,s.teacher_user_id FROM sections s JOIN courses c ON c.id=s.course_id WHERE c.school_id=?";let args=[school];if(role==="teacher"){q+=" AND s.teacher_user_id=?";args.push(u.user_id)}else if(role==="substitute"){q+=" AND EXISTS(SELECT 1 FROM substitute_assignments sa WHERE sa.section_id=s.id AND sa.user_id=? AND sa.status='active' AND date('now') BETWEEN sa.starts_on AND sa.ends_on)";args.push(u.user_id)}const x=await e.DB.prepare(q).bind(...args).all();return json({items:x.results||[]})}
  if(method==="POST"&&role==="admin"){const d=await body(r);const sid=id();await e.DB.prepare("INSERT INTO sections(id,course_id,teacher_user_id,term_code,section_code) SELECT ?,id,?,?,? FROM courses WHERE id=? AND school_id=?").bind(sid,clean(d?.teacherId,80)||null,clean(d?.term,24),clean(d?.code,24),clean(d?.courseId,80),school).run();return json({id:sid},201)}
 }
 if(resource==="assignments"){
  if(method==="GET"){let q="SELECT a.id,a.section_id,a.title,a.due_at,a.points_possible,a.published FROM assignments a JOIN sections s ON s.id=a.section_id JOIN courses c ON c.id=s.course_id WHERE c.school_id=?";let args=[school];if(role==="teacher"||role==="substitute"){q+=" AND s.teacher_user_id=?";args.push(u.user_id)}if(role==="student"||role==="parent"){q+=" AND EXISTS(SELECT 1 FROM enrollments en JOIN student_user_access sua ON sua.student_id=en.student_id WHERE en.section_id=s.id AND sua.user_id=? AND sua.approved_at IS NOT NULL) AND a.published=1";args.push(u.user_id)}const x=await e.DB.prepare(q).bind(...args).all();return json({items:x.results||[]})}
  if(method==="POST"&&role==="teacher"){const d=await body(r);const aid=id();const ok=await e.DB.prepare("INSERT INTO assignments(id,section_id,title,due_at,points_possible,published) SELECT ?,s.id,?,?,?,0 FROM sections s JOIN courses c ON c.id=s.course_id WHERE s.id=? AND s.teacher_user_id=? AND c.school_id=?").bind(aid,clean(d?.title,120),clean(d?.dueAt,40)||null,Number(d?.points)||null,clean(d?.sectionId,80),u.user_id,school).run();return json({id:aid},201)}
 }
 if(resource==="attendance"){
  if(method==="GET"){let q="SELECT a.id,a.student_id,st.local_student_key,a.attendance_date,a.attendance_period,a.status FROM attendance_records a JOIN students st ON st.id=a.student_id WHERE a.school_id=?";let args=[school];if(role==="student"||role==="parent"){q+=" AND EXISTS(SELECT 1 FROM student_user_access x WHERE x.student_id=a.student_id AND x.user_id=? AND x.approved_at IS NOT NULL)";args.push(u.user_id)}else if(role==="teacher"||role==="substitute"){q+=" AND EXISTS(SELECT 1 FROM enrollments en JOIN sections s ON s.id=en.section_id WHERE en.student_id=a.student_id AND s.teacher_user_id=?)";args.push(u.user_id)}q+=" ORDER BY a.attendance_date DESC LIMIT 300";const x=await e.DB.prepare(q).bind(...args).all();return json({items:x.results||[]})}
  if(method==="POST"&&(role==="admin"||role==="teacher"||role==="substitute")){const d=await body(r);const student=clean(d?.studentId,80);if(role==="teacher"){const ok=await e.DB.prepare("SELECT 1 FROM enrollments en JOIN sections s ON s.id=en.section_id WHERE en.student_id=? AND s.teacher_user_id=? LIMIT 1").bind(student,u.user_id).first();if(!ok)return json({error:"FORBIDDEN"},403)}else if(role==="substitute"){const ok=await e.DB.prepare("SELECT 1 FROM enrollments en JOIN sections s ON s.id=en.section_id JOIN substitute_assignments sa ON sa.section_id=s.id WHERE en.student_id=? AND sa.user_id=? AND sa.status='active' AND date('now') BETWEEN sa.starts_on AND sa.ends_on LIMIT 1").bind(student,u.user_id).first();if(!ok)return json({error:"FORBIDDEN"},403)}const aid=id();await e.DB.prepare("INSERT INTO attendance_records(id,student_id,school_id,attendance_date,attendance_period,status,created_by_user_id) SELECT ?,id,?,?,?, ?,? FROM students WHERE id=? AND school_id=?").bind(aid,clean(d?.date,10),clean(d?.period,20)||"daily",clean(d?.status,24),u.user_id,student,school).run();await audit(e,u,"attendance.create","attendance","success");return json({id:aid},201)}
 }
 if(resource==="grades"){
  if(method==="GET"){let q="SELECT g.id,g.assignment_id,g.student_id,g.score,g.status,a.title FROM grades g JOIN assignments a ON a.id=g.assignment_id JOIN sections s ON s.id=a.section_id JOIN courses c ON c.id=s.course_id WHERE c.school_id=?";let args=[school];if(role==="teacher"){q+=" AND s.teacher_user_id=?";args.push(u.user_id)}if(role==="student"||role==="parent"){q+=" AND EXISTS(SELECT 1 FROM student_user_access x WHERE x.student_id=g.student_id AND x.user_id=? AND x.approved_at IS NOT NULL) AND a.published=1";args.push(u.user_id)}const x=await e.DB.prepare(q).bind(...args).all();return json({items:x.results||[]})}
  if(method==="POST"&&role==="teacher"){const d=await body(r);const gid=id();const ok=await e.DB.prepare("INSERT INTO grades(id,assignment_id,student_id,score,status) SELECT ?,a.id,?, ?, 'graded' FROM assignments a JOIN sections s ON s.id=a.section_id WHERE a.id=? AND s.teacher_user_id=?").bind(gid,clean(d?.studentId,80),Number(d?.score),clean(d?.assignmentId,80),u.user_id).run();return json({id:gid},201)}
 }
 if(resource==="announcements"&&method==="GET"){const x=await e.DB.prepare("SELECT id,title,body,published_at FROM announcements WHERE school_id=? AND published=1 ORDER BY published_at DESC LIMIT 100").bind(school).all();return json({items:x.results||[]})}
 return json({error:"OPERATION_NOT_IMPLEMENTED"},501);
}
async function handle(r,e){
 const ch=cors(r,e);if(!ch)return json({error:"ORIGIN_NOT_ALLOWED"},403);
 if(r.method==="OPTIONS")return new Response(null,{status:204,headers:ch});
 const p=new URL(r.url).pathname;
 if(p==="/health")return json({service:"EduCore API",status:"online",mode:"fictional-data",liveDistrictConnections:false},200,ch);
 if(p==="/v1/auth/login"&&r.method==="POST")return login(await body(r),e,r);
 if(p==="/v1/auth/enroll"&&r.method==="POST"){
  const d=await body(r);if(!d||typeof d.username!=="string"||typeof d.setupToken!=="string"||typeof d.password!=="string"||d.password.length<14||d.password.length>128)return json({error:"INVALID_ENROLLMENT"},400,ch);
  const inv=await e.DB.prepare("SELECT i.id,i.user_id FROM auth_setup_invites i JOIN account_profiles p ON p.user_id=i.user_id WHERE p.username=? AND i.token_hash=? AND i.used_at IS NULL AND i.expires_at>datetime('now')").bind(d.username.trim().toLowerCase(),await hash(d.setupToken)).first();if(!inv)return json({error:"INVALID_OR_EXPIRED_TOKEN"},403,ch);
  const salt=rand(16),ph=await passhash(d.password,salt);await e.DB.batch([e.DB.prepare("INSERT INTO auth_credentials(user_id,password_salt,password_hash,hash_iterations) VALUES(?,?,?,?)").bind(inv.user_id,salt,ph,ITER),e.DB.prepare("UPDATE auth_setup_invites SET used_at=datetime('now') WHERE id=?").bind(inv.id)]);return json({success:true,message:"Password saved. An administrator must activate this account."},201,ch);
 }
 if(p==="/v1/auth/me"&&r.method==="GET"){const a=await auth(r,e);if(a.error)return a.error;return json({authenticated:true,username:a.u.username,displayName:a.u.display_name,role:a.u.role,roles:a.roles,csrfToken:a.u.csrf_token},200,ch)}
 if(p==="/v1/auth/logout"&&r.method==="POST"){const a=await auth(r,e);if(!a.error){if(!csrf(r,a.u))return json({error:"CSRF_VALIDATION_FAILED"},403,ch);await e.DB.prepare("UPDATE auth_sessions SET revoked_at=datetime('now') WHERE id=?").bind(a.u.session_id).run()}return json({success:true},200,{...ch,"set-cookie":clearCookie})}
 const a=await auth(r,e);if(a.error)return a.error;
 if(p==="/v1/admin/users"&&r.method==="GET"){if(!a.roles.includes("school_admin")&&!a.roles.includes("registrar"))return json({error:"FORBIDDEN"},403);const x=await e.DB.prepare("SELECT u.id,p.username,p.display_name,u.role,u.account_status,p.setup_status FROM users u JOIN account_profiles p ON p.user_id=u.id WHERE u.school_id=? ORDER BY p.username").bind(a.u.school_id).all();return json({items:x.results||[]},200,ch)}
 if(p==="/v1/admin/users"&&r.method==="POST"){if(!a.roles.includes("school_admin"))return json({error:"FORBIDDEN"},403);if(!csrf(r,a.u))return json({error:"CSRF_VALIDATION_FAILED"},403);return createUser(await body(r),e,a.u)}
 if(p.startsWith("/v1/admin/users/")&&r.method==="PATCH"){if(!a.roles.includes("school_admin"))return json({error:"FORBIDDEN"},403);if(!csrf(r,a.u))return json({error:"CSRF_VALIDATION_FAILED"},403);const uid=p.split("/").pop(),d=await body(r);if(!["active","suspended","disabled","pending"].includes(d?.status))return json({error:"INVALID_STATUS"},400);await e.DB.prepare("UPDATE users SET account_status=? WHERE id=? AND school_id=?").bind(d.status,uid,a.u.school_id).run();await e.DB.prepare("UPDATE account_profiles SET setup_status=? WHERE user_id=?").bind(d.status==="active"?"active":"locked",uid).run();await audit(e,a.u,"user.status","users","success");return json({success:true})}
 if(p.startsWith("/v1/"))return dataRoute(r,e,a.u,a.roles,p);
 return json({error:"NOT_FOUND"},404,ch);
}
export default{async fetch(r,e){const ch=cors(r,e);try{const response=await handle(r,e);if(!ch)return response;const headers=new Headers(response.headers);for(const [k,v] of Object.entries(ch))headers.set(k,v);return new Response(response.body,{status:response.status,statusText:response.statusText,headers})}catch(err){const response=json({error:"INTERNAL_ERROR",message:"Request failed. Check Worker logs for the request ID."},500);if(ch){const headers=new Headers(response.headers);for(const [k,v] of Object.entries(ch))headers.set(k,v);return new Response(response.body,{status:500,headers})}return response}}};