// Teacher account management. Only the administrator account can add teachers.
// The server enforces this on every request; this page only hides the form for everyone else.

const el = (id) => document.getElementById(id);

function showMessage(title, text) {
  el("msgTitle").textContent = title;
  el("msgText").textContent = text;
  el("msgView").classList.remove("hidden");
  el("adminView").classList.add("hidden");
}

async function loadTeachers() {
  const { teachers } = await api("/api/teachers");
  const list = el("teacherList");
  list.innerHTML = "";
  for (const t of teachers) {
    const li = document.createElement("li");
    li.textContent = t.is_admin ? `${t.username} (administrator)` : t.username;
    list.appendChild(li);
  }
}

el("addForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  el("addError").textContent = "";
  el("addOk").textContent = "";
  const username = el("newUsername").value.trim().toLowerCase();
  const password = el("newPassword").value;
  try {
    await api("/api/teachers", { method: "POST", body: { username, password } });
    el("addOk").textContent = `Added ${username}.`;
    el("newUsername").value = "";
    el("newPassword").value = "";
    await loadTeachers();
  } catch (err) {
    el("addError").textContent = err.message;
  }
});

(async function init() {
  let me;
  try {
    ({ teacher: me } = await api("/api/auth/me"));
  } catch {
    showMessage("Sign in first", "Open /teacher and sign in with your teacher account, then return to this page.");
    return;
  }
  if (!me.is_admin) {
    showMessage("Administrator only", "Only the administrator account can add teachers.");
    return;
  }
  el("adminView").classList.remove("hidden");
  await loadTeachers();
})();