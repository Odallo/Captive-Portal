import { apiRequest } from "./api.mjs";

const loginForm = document.querySelector("#admin-login-form");

if (loginForm) {
  const loginView = document.querySelector("#admin-login-view");
  const dashboard = document.querySelector("#admin-dashboard");
  const usernameInput = document.querySelector("#admin-username");
  const passwordInput = document.querySelector("#admin-password");
  const loginError = document.querySelector("#admin-login-error");
  const adminName = document.querySelector("#admin-name");
  const signoutButton = document.querySelector("#admin-signout");
  const guestAccountCount = document.querySelector("#guest-account-count");
  const activeSessionCount = document.querySelector("#active-session-count");
  const sessionList = document.querySelector("#active-session-list");
  const noActiveSessions = document.querySelector("#no-active-sessions");
  const adminDataError = document.querySelector("#admin-data-error");
  const guestCreateForm = document.querySelector("#guest-create-form");
  const guestCreateFeedback = document.querySelector("#guest-create-feedback");
  const guestList = document.querySelector("#guest-list");
  const guestListCount = document.querySelector("#guest-list-count");
  const noGuestAccounts = document.querySelector("#no-guest-accounts");

  const formatDate = (value) => {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "—";
    return new Intl.DateTimeFormat(undefined, {
      dateStyle: "medium",
      timeStyle: "short",
    }).format(date);
  };

  const makeText = (tagName, className, value) => {
    const element = document.createElement(tagName);
    if (className) element.className = className;
    element.textContent = value;
    return element;
  };

  const renderSessions = (sessions) => {
    sessionList.replaceChildren();
    activeSessionCount.textContent = String(sessions.length);
    noActiveSessions.hidden = sessions.length > 0;

    for (const session of sessions) {
      const row = document.createElement("li");
      row.className = "session-row";
      row.dataset.sessionId = session.id;

      const guest = document.createElement("div");
      guest.className = "session-person";
      guest.append(
        makeText("strong", "", session.username),
        makeText("span", "", `Signed in ${formatDate(session.createdAt)}`),
      );

      const expiry = document.createElement("div");
      expiry.className = "session-field";
      expiry.append(
        makeText("span", "session-label", "SESSION EXPIRES"),
        makeText("span", "", formatDate(session.expiresAt)),
      );

      const status = document.createElement("div");
      status.className = "session-field";
      status.append(
        makeText("span", "session-label", "STATUS"),
        makeText("span", "session-state", "Signed in"),
      );

      const action = document.createElement("div");
      action.className = "session-action";
      const endButton = makeText("button", "end-session", "End sign-in");
      endButton.type = "button";
      endButton.dataset.endSession = "";
      action.append(endButton);

      row.append(guest, expiry, status, action);
      sessionList.append(row);
    }
  };

  const renderGuests = (guests) => {
    guestList.replaceChildren();
    guestListCount.textContent = String(guests.length);
    noGuestAccounts.hidden = guests.length > 0;

    for (const guest of guests) {
      const item = document.createElement("li");
      item.className = "guest-list-item";
      item.dataset.guestId = guest.id;
      const details = document.createElement("div");
      details.append(
        makeText("strong", "", guest.username),
        makeText(
          "span",
          "",
          guest.active ? `Created ${formatDate(guest.createdAt)}` : "Disabled",
        ),
      );
      const state = makeText(
        "span",
        guest.active ? "guest-state" : "guest-state guest-disabled",
        guest.active ? "ACTIVE" : "DISABLED",
      );
      const action = makeText(
        "button",
        "toggle-guest",
        guest.active ? "Disable" : "Enable",
      );
      action.type = "button";
      action.dataset.toggleGuest = "";
      action.dataset.nextActive = String(!guest.active);
      item.append(details, state, action);
      guestList.append(item);
    }
  };

  const loadDashboard = async () => {
    adminDataError.textContent = "";
    try {
      const [overview, guests] = await Promise.all([
        apiRequest("/api/admin/overview"),
        apiRequest("/api/admin/guests"),
      ]);
      guestAccountCount.textContent = String(overview.guestAccountCount);
      renderSessions(overview.activeSessions);
      renderGuests(guests.guests);
    } catch (error) {
      adminDataError.textContent = error.message;
    }
  };

  const showDashboard = (username) => {
    adminName.textContent = username;
    loginView.hidden = true;
    dashboard.hidden = false;
    document.querySelector("#dashboard-title").focus();
    void loadDashboard();
  };

  loginForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    loginError.textContent = "";

    try {
      const { user } = await apiRequest("/api/auth/login", {
        method: "POST",
        body: {
          username: usernameInput.value,
          password: passwordInput.value,
          role: "admin",
        },
      });
      loginForm.reset();
      showDashboard(user.username);
    } catch (error) {
      loginError.textContent = error.message;
    }
  });

  guestCreateForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    guestCreateFeedback.textContent = "";
    const submitButton = guestCreateForm.querySelector('button[type="submit"]');
    submitButton.disabled = true;

    try {
      const { guest } = await apiRequest("/api/admin/guests", {
        method: "POST",
        body: {
          username: document.querySelector("#new-guest-username").value,
          password: document.querySelector("#new-guest-password").value,
        },
      });
      guestCreateForm.reset();
      guestCreateFeedback.textContent = `Guest account “${guest.username}” created. Share its credentials securely.`;
      await loadDashboard();
    } catch (error) {
      guestCreateFeedback.textContent = error.message;
    } finally {
      submitButton.disabled = false;
    }
  });

  guestList.addEventListener("click", async (event) => {
    const button = event.target.closest("[data-toggle-guest]");
    if (!button || button.disabled) return;

    button.disabled = true;
    adminDataError.textContent = "";
    try {
      await apiRequest(
        `/api/admin/guests/${button.closest("[data-guest-id]").dataset.guestId}/status`,
        {
          method: "POST",
          body: { active: button.dataset.nextActive === "true" },
        },
      );
      await loadDashboard();
    } catch (error) {
      button.disabled = false;
      adminDataError.textContent = error.message;
    }
  });

  sessionList.addEventListener("click", async (event) => {
    const button = event.target.closest("[data-end-session]");
    if (!button || button.disabled) return;

    const row = button.closest("[data-session-id]");
    button.disabled = true;
    adminDataError.textContent = "";
    try {
      await apiRequest(`/api/admin/sessions/${row.dataset.sessionId}/revoke`, {
        method: "POST",
        body: {},
      });
      await loadDashboard();
    } catch (error) {
      button.disabled = false;
      adminDataError.textContent = error.message;
    }
  });

  signoutButton.addEventListener("click", async () => {
    signoutButton.disabled = true;
    try {
      await apiRequest("/api/auth/logout", { method: "POST", body: {} });
      dashboard.hidden = true;
      loginView.hidden = false;
      usernameInput.focus();
    } catch (error) {
      adminDataError.textContent = error.message;
    } finally {
      signoutButton.disabled = false;
    }
  });

  apiRequest("/api/auth/me")
    .then(({ user }) => {
      if (user.role === "admin") {
        showDashboard(user.username);
      } else {
        loginError.textContent = "This account cannot open the admin dashboard.";
      }
    })
    .catch((error) => {
      if (error.status !== 401) loginError.textContent = error.message;
    });
}
