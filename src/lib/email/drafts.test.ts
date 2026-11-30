import test, { mock } from "node:test";
import assert from "node:assert/strict";
import type { EmailDraft } from "./types";

const saved = new Map<string, EmailDraft>();
let updateCalled = 0;

const collection = {
  findOne: async (filter: { accountId?: string; id?: string }) => saved.get(`${filter.accountId}:${filter.id}`) ?? null,
  find: () => ({ sort: () => ({ toArray: async () => [...saved.values()].filter((draft) => draft.accountId === "acct1") }) }),
  updateOne: async (filter: { accountId?: string; id?: string }, update: { $set: EmailDraft }) => { updateCalled++; saved.set(`${filter.accountId}:${filter.id}`, update.$set); return { acknowledged: true }; },
  deleteOne: async (filter: { accountId?: string; id?: string }) => { const key = `${filter.accountId}:${filter.id}`; const existed = saved.delete(key); return { deletedCount: existed ? 1 : 0 }; },
};

mock.module(new URL("./mongo.ts", import.meta.url).href, { namedExports: { emailCollection: async () => collection, ensureEmailIndexes: async () => {} } });

const { saveDraft, getDraft, listDrafts, deleteDraft } = await import("./drafts");

test("draft persistence is account-scoped and safe", async () => {
  const draft = await saveDraft({ accountId: "acct1", to: "guest@example.com\r\nBcc:evil@example.com".replace("\r\nBcc:evil@example.com", ""), subject: "Draft", html: `<p onclick="x">x</p><script>x</script>`, text: "x" });
  assert.equal(updateCalled, 1);
  assert.equal(draft.accountId, "acct1");
  assert.doesNotMatch(draft.html, /script|onclick/i);
  const found = await getDraft("acct1", draft.id);
  assert.equal(found?.id, draft.id);
  assert.equal(await getDraft("other", draft.id), null);
  const listed = await listDrafts("acct1");
  assert.equal(listed.length, 1);
  assert.equal(await deleteDraft("other", draft.id), false);
  assert.equal(await deleteDraft("acct1", draft.id), true);
});
