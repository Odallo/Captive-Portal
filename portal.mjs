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
  const title = document.querySelector("#portal-title");
  const passwordLabel = document.querySelector("#password-label");
  const modeToggle = document.querySelector("#portal-mode-toggle");
  const modeNotice = document.querySelector("#portal-mode-notice");
  let registering = false;

  const updateButtonState = () => {
    connectButton.disabled =
      !username.value.trim() || !password.value || !terms.checked;
  };

  const showSignedIn = (name) => {
    signedInName.textContent = name;
    portalView.hidden = true;
    connectedView.hidden = false;
  };

  const updateMode = () => {
    title.textContent = registering ? "Create guest account" : "Guest sign in";
    username.placeholder = registering
      ? "Choose a username"
      : "Your guest username";
    passwordLabel.textContent = registering
      ? "Password · at least 12 characters"
      : "Password";
    password.autocomplete = registering ? "new-password" : "current-password";
    connectButton.querySelector("span").textContent = registering
      ? "Create account"
      : "Sign in";
    modeToggle.textContent = registering
      ? "Already have an account? Sign in"
      : "Need an account? Create one";
    modeNotice.textContent = registering
      ? "Create your account with a username and password. You’ll be signed in right away."
      : "Create an account here or sign in with an existing guest account.";
  };

  modeToggle.addEventListener("click", () => {
    registering = !registering;
    feedback.textContent = "";
    updateMode();
  });

  form.addEventListener("input", updateButtonState);
  form.addEventListener("change", updateButtonState);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    feedback.textContent = "";
    connectButton.disabled = true;
    modeToggle.disabled = true;
    const isRegistering = registering;

    try {
      const { user } = await apiRequest(
        isRegistering ? "/api/auth/register" : "/api/auth/login",
        {
          method: "POST",
          body: isRegistering
            ? {
                username: username.value,
                password: password.value,
                acceptedTerms: terms.checked,
              }
            : {
                username: username.value,
                password: password.value,
                role: "guest",
                acceptedTerms: terms.checked,
              },
        },
      );
      form.reset();
      updateButtonState();
      showSignedIn(user.username);
    } catch (error) {
      feedback.textContent = error.message;
    } finally {
      modeToggle.disabled = false;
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
      registering = false;
      updateMode();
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
