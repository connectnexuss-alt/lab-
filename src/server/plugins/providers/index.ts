/**
 * Provider registration. Called once when the plugin routes load.
 * Calendly and Google Calendar register here when they are built.
 */

import { registerStripe } from "./stripe";
import { registerWhatsApp } from "./whatsapp";
import { registerRazorpay } from "./razorpay";
import { registerWordPress } from "./wordpress";

let registered = false;

export function registerAllProviders(): void {
  if (registered) return;
  registerWhatsApp();
  registerStripe();
  registerRazorpay();
  registerWordPress();
  registered = true;
}
