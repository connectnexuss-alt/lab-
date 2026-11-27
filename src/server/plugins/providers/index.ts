/**
 * Provider registration. Called once when the plugin routes load.
 * Calendly and Google Calendar register here when they are built.
 */

import { registerWhatsApp } from "./whatsapp";

let registered = false;

export function registerAllProviders(): void {
  if (registered) return;
  registerWhatsApp();
  registered = true;
}
