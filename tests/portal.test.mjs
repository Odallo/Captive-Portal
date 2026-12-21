import test from "node:test";
import assert from "node:assert/strict";
import { createDemoAdminSession, createDemoSession } from "../portal.mjs";

test("does not create a guest session unless terms and credentials are present", () => {
  assert.equal(
    createDemoSession({
      acceptedTerms: false,
      username: "guest",
      password: "pass",
    }),
    null,
  );
  assert.equal(
    createDemoSession({
      acceptedTerms: true,
      username: " ",
      password: "pass",
    }),
    null,
  );
  assert.equal(
    createDemoSession({
      acceptedTerms: true,
      username: "guest",
      password: "",
    }),
    null,
  );
});

test("creates a clearly simulated guest session without retaining its password", () => {
  const startedAt = new Date("2026-12-21T12:00:00.000Z");
  const session = createDemoSession({
    acceptedTerms: true,
    username: "  guest  ",
    password: "pass",
    startedAt,
  });

  assert.equal(session.status, "simulated");
  assert.equal(session.username, "guest");
  assert.equal(session.startedAt, startedAt.toISOString());
  assert.equal("password" in session, false);
});

test("creates an admin demo session only when both fields are non-empty", () => {
  const startedAt = new Date("2026-12-21T12:00:00.000Z");

  assert.equal(createDemoAdminSession({ username: "admin", password: "" }), null);

  const session = createDemoAdminSession({
    username: " admin ",
    password: "demo",
    startedAt,
  });
  assert.equal(session.role, "admin");
  assert.equal(session.status, "simulated");
  assert.equal(session.username, "admin");
  assert.equal(session.startedAt, startedAt.toISOString());
  assert.equal("password" in session, false);
});
