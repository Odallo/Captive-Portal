import { apiRequest } from "./api.mjs";

const form = document.querySelector("#portal-form");

if (form) {
  const username = document.querySelector("#guest-username");
  const password = document.querySelector("#guest-password");
  const terms = document.querySelector("#terms-accepted");
  const connectButton = document.querySelector("#connect-button");
  const portalView = document.querySelector("#portal-view");
  const connectedView = document.querySelector("#connected-view");
  const logoutButton = document.querySelector("#logout-button");
  const signedInName = document.querySelector("#connected-username");
  const feedback = document.querySelector("#portal-error");

  const updateButtonState = () => {
    connectButton.disabled =
      !username.value.trim() || !password.value || !terms.checked;
  };

  const showSignedIn = (name) => {
    signedInName.textContent = name;
    portalView.hidden = true;
    connectedView.hidden = false;
  };

  form.addEventListener("input", updateButtonState);
  form.addEventListener("change", updateButtonState);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    feedback.textContent = "";
    connectButton.disabled = true;

    try {
      const { user } = await apiRequest("/api/auth/login", {
        method: "POST",
        body: {
          username: username.value,
          password: password.value,
          role: "guest",
          acceptedTerms: terms.checked,
        },
      });
      form.reset();
      updateButtonState();
      showSignedIn(user.username);
    } catch (error) {
      feedback.textContent = error.message;
      updateButtonState();
    }
  });

  logoutButton.addEventListener("click", async () => {
    logoutButton.disabled = true;
    feedback.textContent = "";
    try {
      await apiRequest("/api/auth/logout", { method: "POST", body: {} });
      connectedView.hidden = true;
      portalView.hidden = false;
      form.reset();
      updateButtonState();
      username.focus();
    } catch (error) {
      feedback.textContent = error.message;
    } finally {
      logoutButton.disabled = false;
    }
  });

  apiRequest("/api/auth/me")
    .then(({ user }) => {
      if (user.role === "guest") {
        showSignedIn(user.username);
      } else {
        feedback.textContent = "This is an admin account. Use the admin sign-in page.";
      }
    })
    .catch((error) => {
      if (error.status !== 401) feedback.textContent = error.message;
    });
}
