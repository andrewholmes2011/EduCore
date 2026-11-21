const JSON_HEADERS={"content-type":"application/json; charset=utf-8","cache-control":"no-store, max-age=0","pragma":"no-cache","x-content-type-options":"nosniff","referrer-policy":"no-referrer"};
const PBKDF2_ITERATIONS=310000;
const SESSION_SECONDS=60*60*8;
const encoder=new TextEncoder();
function json(body,status=200,headers={}){return new Response(JSON.stringify(body),{status,headers:{...JSON_HEADERS,...headers}})}
function cors(request,env){const origin=request.headers.get("Origin");const allowed=(env.ALLOWED_ORIGINS||"").split(",").map(x=>x.trim()).filter(Boolean);if(!origin||!allowed.includes(origin))return null;return {"access-control-allow-origin":origin,"access-control-allow-credentials":"true","access-control-allow-methods":"GET, POST, OPTIONS","access-control-allow-headers":"content-type, x-csrf-token","access-control-max-age":"600","vary":"Origin"}}
function cookie(request,name){const raw=request.headers.get("Cookie")||"";for(const part of raw.split(";")){const i=part.indexOf("=");if(i>0&&part.slice(0,i).trim()===name)return part.slice(i+1).trim()}return ""}
function b64(bytes){return btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"")}
function unb64(value){const s=value.replace(/-/g,"+").replace(/_/g,"/");return Uint8Array.from(atob(s+"=".repeat((4-s.length%4)%4)),c=>c.charCodeAt(0))}
async function digest(value){return b64(await crypto.subtle.digest("SHA-256",encoder.encode(value)))}
async function passwordHash(password,salt){const key=await crypto.subtle.importKey("raw",encoder.encode(password),"PBKDF2",false,["deriveBits"]);const bits=await crypto.subtle.deriveBits({name:"PBKDF2",hash:"SHA-256",salt:unb64(salt),iterations:PBKDF2_ITERATIONS},key,256);return b64(bits)}
function randomToken(bytes=32){const data=new Uint8Array(bytes);crypto.getRandomValues(data);return b64(data)}
function constantTime(a,b){if(typeof a!=="string"||typeof b!=="string"||a.length!==b.length)return false;let v=0;for(let i=0;i<a.length;i++)v|=a.charCodeAt(i)^b.charCodeAt(i);return v===0}
function setSessionCookie(token){return "educore_session="+token+"; Path=/; Max-Age="+SESSION_SECONDS+"; Secure; HttpOnly; SameSite=None"}
function clearSessionCookie(){return "educore_session=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=None"}
async function bodyJson(request){try{return await request.json()}catch{return null}}
async function audit(env,userId,action,outcome){try{await env.DB.prepare("INSERT INTO audit_events (id,school_id,actor_user_id,action,resource_type,source_system,outcome) SELECT lower(hex(randomblob(16))),school_id,?,?,'auth','educore-api',? FROM users WHERE id=?").bind(userId||null,action,outcome,userId||"").run()}catch{}}
async function authSession(request,env){const token=cookie(request,"educore_session");if(!token)return null;const tokenHash=await digest(token);const row=await env.DB.prepare("SELECT s.id AS session_id,s.user_id,s.csrf_token,u.school_id,u.role,u.account_status,p.username,p.display_name FROM auth_sessions s JOIN users u ON u.id=s.user_id JOIN account_profiles p ON p.user_id=u.id WHERE s.token_hash=? AND s.expires_at>datetime('now') AND s.revoked_at IS NULL").bind(tokenHash).first();return row||null}
async function rateLimited(env,username,ipHash){const row=await env.DB.prepare("SELECT COUNT(*) AS attempts,MAX(attempted_at) AS latest FROM auth_login_attempts WHERE username_key=? AND ip_hash=? AND attempted_at>datetime('now','-15 minutes')").bind(username.toLowerCase(),ipHash).first();return (row?.attempts||0)>=8}
async function recordAttempt(env,username,ipHash){await env.DB.prepare("INSERT INTO auth_login_attempts(username_key,ip_hash) VALUES(?,?)").bind(username.toLowerCase(),ipHash).run()}
async function fetchHandler(request,env){
 const headers=cors(request,env);if(!headers)return json({error:"ORIGIN_NOT_ALLOWED"},403);
 if(request.method==="OPTIONS")return new Response(null,{status:204,headers});
 const url=new URL(request.url),path=url.pathname;
 if(path==="/health"&&request.method==="GET")return json({service:"EduCore API",status:"online",mode:"fictional-data-auth-preview",operational_data_enabled:false,student_and_attendance_routes_enabled:false},200,headers);
 if(path==="/v1/auth/setup-status"&&request.method==="GET"){
  const rows=await env.DB.prepare("SELECT p.username,p.display_name,u.role,u.account_status,p.setup_status,CASE WHEN c.user_id IS NULL THEN 0 ELSE 1 END AS credential_created,c.verified_at FROM account_profiles p JOIN users u ON u.id=p.user_id LEFT JOIN auth_credentials c ON c.user_id=p.user_id ORDER BY p.username").all();
  return json({accounts:rows.results||[],sign_in_enabled:false,note:"Demo accounts remain pending. Credential setup does not activate an account."},200,headers);
 }
 if(path==="/v1/auth/enroll"&&request.method==="POST"){
  const data=await bodyJson(request);if(!data||typeof data.username!=="string"||typeof data.inviteToken!=="string"||typeof data.password!=="string")return json({error:"INVALID_REQUEST"},400,headers);
  if(data.password.length<12||data.password.length>128)return json({error:"PASSWORD_POLICY",message:"Use a password between 12 and 128 characters."},400,headers);
  const username=data.username.trim().toLowerCase();if(!/^[a-z0-9][a-z0-9._-]{2,63}$/.test(username))return json({error:"INVALID_REQUEST"},400,headers);
  const inviteHash=await digest(data.inviteToken);const invite=await env.DB.prepare("SELECT i.id,i.user_id FROM auth_setup_invites i JOIN account_profiles p ON p.user_id=i.user_id JOIN users u ON u.id=i.user_id WHERE p.username=? AND i.token_hash=? AND i.expires_at>datetime('now') AND i.used_at IS NULL AND u.account_status='pending'").bind(username,inviteHash).first();
  if(!invite)return json({error:"INVALID_OR_EXPIRED_INVITE"},403,headers);
  const existing=await env.DB.prepare("SELECT user_id FROM auth_credentials WHERE user_id=?").bind(invite.user_id).first();if(existing)return json({error:"CREDENTIAL_ALREADY_EXISTS"},409,headers);
  const salt=randomToken(16),hash=await passwordHash(data.password,salt);
  const result=await env.DB.batch([
   env.DB.prepare("INSERT INTO auth_credentials(user_id,password_salt,password_hash,hash_iterations) VALUES(?,?,?,?)").bind(invite.user_id,salt,hash,PBKDF2_ITERATIONS),
   env.DB.prepare("UPDATE auth_setup_invites SET used_at=datetime('now') WHERE id=? AND used_at IS NULL").bind(invite.id)
  ]);
  if(!result?.length)return json({error:"SETUP_FAILED"},500,headers);
  const check=await env.DB.prepare("SELECT password_hash FROM auth_credentials WHERE user_id=?").bind(invite.user_id).first();
  if(!check||!constantTime(check.password_hash,await passwordHash(data.password,salt)))return json({error:"VERIFICATION_FAILED"},500,headers);
  return json({success:true,credential_verified:true,account_activated:false,message:"Password hash verified. The account remains pending and cannot sign in until separately approved."},201,headers);
 }
 if(path==="/v1/auth/login"&&request.method==="POST"){
  const data=await bodyJson(request);if(!data||typeof data.username!=="string"||typeof data.password!=="string")return json({error:"INVALID_CREDENTIALS"},401,headers);
  const username=data.username.trim().toLowerCase();const ipHash=await digest(request.headers.get("CF-Connecting-IP")||"unknown");
  if(await rateLimited(env,username,ipHash))return json({error:"RATE_LIMITED",message:"Too many attempts. Try again in 15 minutes."},429,headers);
  const row=await env.DB.prepare("SELECT c.password_salt,c.password_hash,c.hash_iterations,u.id,u.account_status,p.username FROM account_profiles p JOIN users u ON u.id=p.user_id JOIN auth_credentials c ON c.user_id=u.id WHERE p.username=?").bind(username).first();
  const valid=row&&constantTime(row.password_hash,await passwordHash(data.password,row.password_salt));
  if(!valid||row.account_status!=="active"){await recordAttempt(env,username,ipHash);await audit(env,row?.id||null,"login","denied");return json({error:"INVALID_CREDENTIALS",message:"The username or password is incorrect, or the account is not active."},401,headers)}
  const sessionToken=randomToken(),csrfToken=randomToken(24),expiresAt=new Date(Date.now()+SESSION_SECONDS*1000).toISOString().replace("T"," ").slice(0,19);
  await env.DB.prepare("INSERT INTO auth_sessions(id,user_id,token_hash,csrf_token,expires_at) VALUES(lower(hex(randomblob(16))),?,?,?,?)").bind(row.id,await digest(sessionToken),csrfToken,expiresAt).run();
  await audit(env,row.id,"login","success");
  return json({success:true,csrfToken,expiresInSeconds:SESSION_SECONDS},{headers:{...headers,"set-cookie":setSessionCookie(sessionToken)}});
 }
 if(path==="/v1/auth/me"&&request.method==="GET"){
  const session=await authSession(request,env);if(!session||session.account_status!=="active")return json({authenticated:false},401,headers);
  return json({authenticated:true,username:session.username,displayName:session.display_name,role:session.role,csrfToken:session.csrf_token},200,headers);
 }
 if(path==="/v1/auth/logout"&&request.method==="POST"){
  const session=await authSession(request,env);if(session){if(!constantTime(request.headers.get("X-CSRF-Token")||"",session.csrf_token))return json({error:"CSRF_VALIDATION_FAILED"},403,headers);await env.DB.prepare("UPDATE auth_sessions SET revoked_at=datetime('now') WHERE id=?").bind(session.session_id).run();await audit(env,session.user_id,"logout","success")}
  return json({success:true},200,{...headers,"set-cookie":clearSessionCookie()});
 }
 if(path.startsWith("/v1/"))return json({error:"NOT_CONFIGURED",message:"Student, grade, and attendance operations remain disabled in this development build."},503,headers);
 return json({error:"NOT_FOUND"},404,headers)
}
export default{async fetch(request,env){try{return await fetchHandler(request,env)}catch(error){return json({error:"INTERNAL_ERROR",message:"The request could not be completed."},500)}}};
