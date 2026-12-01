/**
 * Provider registration. Called once when the plugin routes load.
 * Calendly and Google Calendar register here when they are built.
 */

import { registerStripe } from "./stripe";
import { registerWhatsApp } from "./whatsapp";
import { registerRazorpay } from "./razorpay";
import { registerWordPress } from "./wordpress";
import { registerGoogleDrive } from "./google-drive";
import { registerGoogleSheets } from "./google-sheets";
import { registerGmail } from "./gmail";
import { registerOutlook } from "./outlook";
import { registerCalendly } from "./calendly";

let registered = false;

export function registerAllProviders(): void {
  if (registered) return;
  registerWhatsApp();
  registerStripe();
  registerRazorpay();
  registerWordPress();
  registerGoogleDrive();
  registerGoogleSheets();
  registerGmail();
  registerOutlook();
  registerCalendly();
  registered = true;
}