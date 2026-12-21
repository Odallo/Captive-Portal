export function createDemoSession({ acceptedTerms, startedAt = new Date() }) {
  if (acceptedTerms !== true) return null;

  return {
    status: "simulated",
    startedAt: startedAt.toISOString(),
  };
}

if (typeof document !== "undefined") {
  const form = document.querySelector("#portal-form");
  const terms = document.querySelector("#terms-accepted");
  const connectButton = document.querySelector("#connect-button");
  const portalView = document.querySelector("#portal-view");
  const connectedView = document.querySelector("#connected-view");
  const restartButton = document.querySelector("#restart-button");

  terms.addEventListener("change", () => {
    connectButton.disabled = !terms.checked;
  });

  form.addEventListener("submit", (event) => {
    event.preventDefault();

    const session = createDemoSession({ acceptedTerms: terms.checked });
    if (!session) return;

    portalView.hidden = true;
    connectedView.hidden = false;
  });

  restartButton.addEventListener("click", () => {
    connectedView.hidden = true;
    portalView.hidden = false;
    terms.checked = false;
    connectButton.disabled = true;
    terms.focus();
  });
}
