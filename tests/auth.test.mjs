import test from "node:test";
import assert from "node:assert/strict";
import {
  hashPassword,
  isValidAdminPassword,
  isValidGuestPassword,
  normalizeUsername,
  verifyPassword,
} from "../auth.mjs";

test("normalizes usernames and rejects invalid names", () => {
  assert.equal(normalizeUsername("  Guest_One "), "guest_one");
  assert.equal(normalizeUsername("ab"), null);
  assert.equal(normalizeUsername("guest name"), null);
  assert.equal(normalizeUsername("guest<script>"), null);
});

test("enforces account password length limits", () => {
  assert.equal(isValidGuestPassword("long-enough-pass"), true);
  assert.equal(isValidGuestPassword("short"), false);
  assert.equal(isValidGuestPassword("x".repeat(129)), false);
  assert.equal(isValidAdminPassword("admin-password-long"), true);
  assert.equal(isValidAdminPassword("twelve-char"), false);
});

test("hashes passwords with unique salts and verifies them", async () => {
  const firstHash = await hashPassword("guest-password-123");
  const secondHash = await hashPassword("guest-password-123");

  assert.notEqual(firstHash, secondHash);
  assert.match(firstHash, /^scrypt\$16384\$8\$1\$/);
  assert.equal(firstHash.includes("guest-password-123"), false);
  assert.equal(await verifyPassword("guest-password-123", firstHash), true);
  assert.equal(await verifyPassword("incorrect-password", firstHash), false);
  assert.equal(await verifyPassword("guest-password-123", "not-a-hash"), false);
});
