export async function apiRequest(url, { method = "GET", body } = {}) {
  let response;
  try {
    response = await fetch(url, {
      method,
      credentials: "same-origin",
      headers: body === undefined ? {} : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new Error("The portal service is unavailable. Check the connection and try again.");
  }

  const data = response.status === 204 ? null : await response.json();
  if (!response.ok) {
    const error = new Error(
      data?.error?.message || "The request could not be completed. Try again.",
    );
    error.status = response.status;
    error.code = data?.error?.code;
    throw error;
  }
  return data;
}
