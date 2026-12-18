// Teacher account management. Any signed-in teacher can add another teacher.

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
    li.textContent = t.username;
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
  try {
    await api("/api/auth/me");
  } catch {
    showMessage("Sign in first", "Open /teacher and sign in with your teacher account, then return to this page.");
    return;
  }
  el("adminView").classList.remove("hidden");
  await loadTeachers();
})(); 
