import assert from "node:assert/strict";
import { test } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import IntegrationCard from "../src/opencode/components/IntegrationCard";
import PluginsScreen from "../src/opencode/screens/PluginsScreen";
import type { PluginIntegration } from "../src/services/pluginIntegrations";

function integration(overrides: Partial<PluginIntegration> = {}): PluginIntegration {
  return {
    id: "gmail",
    name: "Gmail",
    description: "Read Gmail messages with read-only access.",
    auth: "oauth",
    scopes: ["https://www.googleapis.com/auth/gmail.readonly"],
    toolCount: 2,
    status: "disconnected",
    accountRef: null,
    connectedAt: null,
    available: true,
    ...overrides,
  };
}

test("connected card shows status and friendly permissions without secrets", () => {
  const html = renderToStaticMarkup(
    <IntegrationCard
      integration={integration({
        status: "connected",
        accountRef: "lab@example.com",
        scopes: ["https://www.googleapis.com/auth/gmail.readonly"],
      })}
    />
  );

  assert.match(html, /Gmail/);
  assert.match(html, /connected/);
  assert.match(html, /Read Gmail messages/);
  assert.match(html, /lab@example\.com/);
  assert.match(html, /Disconnect/);
  assert.ok(!html.includes("https://www.googleapis.com/auth/gmail.readonly"));
  assert.ok(!html.toLowerCase().includes("access_token"));
  assert.ok(!html.includes("/oauth/start"));
});

test("disconnected card links to the existing OAuth start endpoint", () => {
  const html = renderToStaticMarkup(
    <IntegrationCard
      integration={integration({
        id: "outlook",
        name: "Microsoft Outlook",
        scopes: ["offline_access", "https://graph.microsoft.com/Mail.Read"],
      })}
    />
  );

  assert.match(html, /Microsoft Outlook/);
  assert.match(html, /href="\/api\/plugins\/outlook\/oauth\/start"/);
  assert.match(html, /Read Outlook mail/);
  assert.match(html, /Keep the connection active/);
  assert.ok(!html.includes("https://graph.microsoft.com/Mail.Read"));
});

test("busy and error states are visible on the card", () => {
  const html = renderToStaticMarkup(
    <IntegrationCard
      integration={integration({ status: "connected" })}
      busy
      error="Disconnect failed. Please try again."
    />
  );

  assert.match(html, /Disconnecting…/);
  assert.match(html, /Disconnect failed\. Please try again\./);
  assert.ok(!html.includes(">Disconnect<"));
});

test("Plugins screen renders the native integrations shell and loading state", () => {
  const html = renderToStaticMarkup(<PluginsScreen />);
  assert.match(html, /Native integrations/);
  assert.match(html, /Google Drive, Google Sheets, Gmail and Microsoft Outlook/);
  assert.match(html, /Loading plugins/);
  assert.ok(!html.toLowerCase().includes("access_token"));
});
