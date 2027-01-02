import { INSTALL_SCRIPT } from "./install-prepaint";
import { EARLY_LINK_SCRIPT } from "./link-fragment-prepaint";
import { VT_DOWNGRADE_SCRIPT } from "./motion/route-transitions";
import { TIER_PREPAINT_SCRIPT } from "./motion/tier";
import { JS_ATTRIBUTE, PREPAINT_SCRIPT } from "./preferences-prepaint";

const JS_SCRIPT = `document.documentElement.setAttribute(${JSON.stringify(JS_ATTRIBUTE)},"")`;

/**
 * The one inline <head> script (with the CSP nonce): the stored display preference and reduced motion
 * (`<html class="rm">`), the effect tier (`<html class="lite">`) before first paint, and the View Transitions
 * downgrade, and what the install flow (P5-03) and the emailed links' pages (P5-14) must catch before React. Joined with ";" — two IIFEs written back to back parse as a call.
 */
export const HEAD_SCRIPT = [
  JS_SCRIPT,
  PREPAINT_SCRIPT,
  TIER_PREPAINT_SCRIPT,
  VT_DOWNGRADE_SCRIPT,
  INSTALL_SCRIPT,
  EARLY_LINK_SCRIPT,
].join(";");
