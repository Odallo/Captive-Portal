function hasCredentials(username, password) {
  return (
    typeof username === "string" &&
    username.trim().length > 0 &&
    typeof password === "string" &&
    password.length > 0
  );
}

export function createDemoSession({
  acceptedTerms,
  username,
  password,
  startedAt = new Date(),
}) {
  if (acceptedTerms !== true || !hasCredentials(username, password)) return null;

  return {
    status: "simulated",
    username: username.trim(),
    startedAt: startedAt.toISOString(),
  };
}

export function createDemoAdminSession({
  username,
  password,
  startedAt = new Date(),
}) {
  if (!hasCredentials(username, password)) return null;

  return {
    role: "admin",
    status: "simulated",
    username: username.trim(),
    startedAt: startedAt.toISOString(),
  };
}

if (typeof document !== "undefined") {
  const form = document.querySelector("#portal-form");

  if (form) {
    const username = document.querySelector("#guest-username");
    const password = document.querySelector("#guest-password");
    const terms = document.querySelector("#terms-accepted");
    const connectButton = document.querySelector("#connect-button");
    const portalView = document.querySelector("#portal-view");
    const connectedView = document.querySelector("#connected-view");
    const restartButton = document.querySelector("#restart-button");
    const signedInName = document.querySelector("#connected-username");

    const updateButtonState = () => {
      connectButton.disabled =
        !username.value.trim() || !password.value || !terms.checked;
    };

    form.addEventListener("input", updateButtonState);
    form.addEventListener("change", updateButtonState);
    form.addEventListener("submit", (event) => {
      event.preventDefault();

      const session = createDemoSession({
        acceptedTerms: terms.checked,
        username: username.value,
        password: password.value,
      });
      if (!session) return;

      signedInName.textContent = session.username;
      form.reset();
      updateButtonState();
      portalView.hidden = true;
      connectedView.hidden = false;
    });

    restartButton.addEventListener("click", () => {
      connectedView.hidden = true;
      portalView.hidden = false;
      form.reset();
      updateButtonState();
      username.focus();
    });
  }
}
