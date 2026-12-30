/**
 * Who runs Moz Rewards, as the policy pages name it (P5-05). Placeholders until the client gives the company details
 * and the solicitor reviews the drafts (H-15, H-74); a unit test keeps them bracketed so a half-filled value is seen.
 */
export const OPERATOR = {
  legalName: "[Company legal name]",
  address: "[Registered address]",
  companyNumber: "[Company number]",
  icoNumber: "[ICO registration number]",
  /** Who answers privacy questions and complaints, for every country: a role until the client names a person (T-29). */
  privacyContactName: "Privacy team",
  privacyEmail: "[privacy email address]",
  supportEmail: "[support email address]",
} as const;
