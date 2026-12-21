import { createDemoAdminSession } from "./portal.mjs";

const loginForm = document.querySelector("#admin-login-form");
const loginView = document.querySelector("#admin-login-view");
const dashboard = document.querySelector("#admin-dashboard");

if (loginForm && loginView && dashboard) {
  const usernameInput = document.querySelector("#admin-username");
  const passwordInput = document.querySelector("#admin-password");
  const adminName = document.querySelector("#admin-name");
  const signoutButton = document.querySelector("#admin-signout");
  const activeCount = document.querySelector("#active-session-count");
  const feedback = document.querySelector("#session-feedback");

  loginForm.addEventListener("submit", (event) => {
    event.preventDefault();

    const session = createDemoAdminSession({
      username: usernameInput.value,
      password: passwordInput.value,
    });
    if (!session) return;

    adminName.textContent = session.username;
    loginForm.reset();
    loginView.hidden = true;
    dashboard.hidden = false;
    document.querySelector("#dashboard-title").focus();
  });

  dashboard.addEventListener("click", (event) => {
    const button = event.target.closest("[data-end-session]");
    if (!button || button.disabled) return;

    const row = button.closest("[data-session-row]");
    const guestName = row.querySelector(".session-person strong").textContent;
    const status = row.querySelector(".session-state");

    status.classList.add("session-ended");
    status.textContent = "Ended";
    button.textContent = "Ended";
    button.disabled = true;

    const remaining = Array.from(
      dashboard.querySelectorAll("[data-session-row]"),
    ).filter((sessionRow) => !sessionRow.querySelector(".session-ended")).length;
    activeCount.textContent = String(remaining);
    feedback.textContent = `${guestName} ended in this demo. No real device was disconnected.`;
  });

  signoutButton.addEventListener("click", () => {
    dashboard.hidden = true;
    loginView.hidden = false;
    feedback.textContent = "";
    usernameInput.focus();
  });
}
