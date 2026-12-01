import assert from "node:assert/strict";
import { test } from "node:test";
import { calendlyManifest } from "../src/server/plugins/providers/calendly";
import { getScheduledEvent, listInvitees } from "../src/server/plugins/providers/calendly/client";

test("calendly manifest uses token auth and has six tools", () => {
  assert.equal(calendlyManifest.id, "calendly");
  assert.equal(calendlyManifest.auth, "token");
  assert.equal(calendlyManifest.tools.length, 6);
});

test("only cancel_event is a write tool", () => {
  const writes = calendlyManifest.tools.filter((t) => t.classification === "write");
  assert.deepEqual(
    writes.map((t) => t.id),
    ["calendly.cancel_event"]
  );
});

test("every tool id is prefixed with the plugin id", () => {
  for (const tool of calendlyManifest.tools) {
    assert.equal(tool.pluginId, "calendly");
    assert.ok(tool.id.startsWith("calendly."));
  }
});

test("invalid event id is rejected before any network call", async () => {
  await assert.rejects(() => getScheduledEvent({ eventId: "../etc/passwd" }), /eventId/);
  await assert.rejects(() => listInvitees({ eventId: "bad id!" }), /eventId/);
});