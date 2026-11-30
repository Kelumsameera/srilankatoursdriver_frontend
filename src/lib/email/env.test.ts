import test from "node:test";
import assert from "node:assert/strict";
import { validateEmailEnvironment, DEFAULT_GOOGLE_REDIRECT_URI, PRODUCTION_DOMAIN } from "./env";

test("actual production domain and exact Google OAuth callback", () => {
  assert.equal(PRODUCTION_DOMAIN, "www.srilankabesttourdriverandguide.com");
  assert.equal(DEFAULT_GOOGLE_REDIRECT_URI, "https://www.srilankabesttourdriverandguide.com/api/admin/email/oauth/google/callback");
});

test("environment validation reports missing secrets without values and validates AI compliance", () => {
  const env = { ...process.env };
  try {
    delete process.env.MONGODB_URI;
    delete process.env.EMAIL_MONGODB_URI;
    delete process.env.EMAIL_ENCRYPTION_KEY;
    process.env.EMAIL_AI_ENABLED = "true";
    delete process.env.GEMINI_API_KEY;
    process.env.EMAIL_AI_DATA_COMPLIANCE_CONFIRMED = "false";
    const report = validateEmailEnvironment({ production: true, requireGoogle: false });
    assert.equal(report.ok, false);
    assert.ok(report.errors.some((error) => error.includes("MONGODB")));
    assert.ok(report.errors.some((error) => error.includes("EMAIL_ENCRYPTION_KEY")));
    assert.ok(report.errors.some((error) => error.includes("EMAIL_AI_DATA_COMPLIANCE_CONFIRMED")));
    assert.ok(report.errors.some((error) => error.includes("GEMINI_API_KEY")));
    assert.doesNotMatch(JSON.stringify(report), /test-encryption-key|password|secret-value/);
  } finally {
    process.env = env;
  }
});

test("production Google OAuth requires exact production callback", () => {
  const env = { ...process.env };
  try {
    process.env.MONGODB_URI = "mongodb://localhost/test";
    process.env.EMAIL_ENCRYPTION_KEY = "test-encryption-key-test-encryption-key";
    process.env.GOOGLE_CLIENT_ID = "test.apps.googleusercontent.com";
    process.env.GOOGLE_CLIENT_SECRET = "not-printed";
    process.env.GOOGLE_REDIRECT_URI = "https://evil.example/api/admin/email/oauth/google/callback";
    const report = validateEmailEnvironment({ production: true, requireGoogle: true });
    assert.equal(report.ok, false);
    assert.ok(report.errors.some((error) => error.includes("GOOGLE_REDIRECT_URI")));
  } finally {
    process.env = env;
  }
});
