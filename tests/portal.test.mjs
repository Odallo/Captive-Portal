import test from "node:test";
import assert from "node:assert/strict";
import { createDemoSession } from "../portal.mjs";

test("does not create a demo session unless terms are accepted", () => {
  assert.equal(createDemoSession({ acceptedTerms: false }), null);
});

test("creates a clearly simulated session after terms are accepted", () => {
  const startedAt = new Date("2026-12-21T12:00:00.000Z");
  const session = createDemoSession({ acceptedTerms: true, startedAt });

  assert.equal(session.status, "simulated");
  assert.equal(session.startedAt, startedAt.toISOString());
});
