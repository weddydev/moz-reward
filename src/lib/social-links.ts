/**
 * A shop's social links (fix-qa-1212 Visitor 3): Instagram, Facebook, TikTok, WhatsApp, X and a website, edited by
 * the owner in Settings and shown as icons on the shop's page. Whatever the owner types (a link, a handle, a phone
 * number) is turned into one canonical https link on that network's own host, or refused: a link can never point a
 * visitor somewhere other than the network its icon names. Client-safe (no server imports).
 */

export const SOCIAL_NETWORKS = [
  "instagram",
  "facebook",
  "tiktok",
  "whatsapp",
  "x",
  "website",
] as const;
export type SocialNetwork = (typeof SOCIAL_NETWORKS)[number];
export type SocialLinks = Partial<Record<SocialNetwork, string>>;

export const SOCIAL_LABEL: Record<SocialNetwork, string> = {
  instagram: "Instagram",
  facebook: "Facebook",
  tiktok: "TikTok",
  whatsapp: "WhatsApp",
  x: "X",
  website: "Website",
};

export const SOCIAL_MESSAGES: Record<SocialNetwork, string> = {
  instagram: "Enter your Instagram link or @handle, like @brewandbloom.",
  facebook: "Enter your Facebook page link, like facebook.com/brewandbloom.",
  tiktok: "Enter your TikTok link or @handle, like @brewandbloom.",
  whatsapp: "Enter the WhatsApp number customers can message, like 07700 900123.",
  x: "Enter your X link or @handle (up to 15 letters, numbers or _).",
  website: "Enter your website's https link, like https://brewandbloom.co.uk.",
};

/** The longest link stored (and the longest input looked at). */
export const SOCIAL_LINK_MAX = 200;

const HANDLE: Record<"instagram" | "tiktok" | "x", RegExp> = {
  instagram: /^[A-Za-z0-9._]{1,30}$/,
  tiktok: /^[A-Za-z0-9._]{2,24}$/,
  x: /^[A-Za-z0-9_]{1,15}$/,
};
const HOSTS: Record<Exclude<SocialNetwork, "website">, readonly string[]> = {
  instagram: ["instagram.com", "www.instagram.com"],
  facebook: ["facebook.com", "www.facebook.com", "m.facebook.com", "fb.com", "www.fb.com"],
  tiktok: ["tiktok.com", "www.tiktok.com"],
  whatsapp: ["wa.me"],
  x: ["x.com", "www.x.com", "twitter.com", "www.twitter.com", "mobile.twitter.com"],
};
const FACEBOOK_PAGE = /^[A-Za-z0-9.-]{2,50}$/;

/** A URL from what was typed: `https://` added to a bare host; anything not https is refused. */
function asHttps(raw: string, hosts: readonly string[] | null): URL | null {
  const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(raw) ? raw : `https://${raw}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username || url.password || url.port) return null;
  const host = url.hostname.toLowerCase();
  if (hosts && !hosts.includes(host)) return null;
  return url;
}

/** The first path segment of a network URL, without a trailing slash. */
const firstSegment = (url: URL): string => url.pathname.split("/").filter(Boolean)[0] ?? "";

function handleLink(network: "instagram" | "tiktok" | "x", raw: string): string | null {
  let handle: string;
  // "@brew" or a bare "brew.bloom" is a handle; anything with a slash or a scheme is read as a link.
  if (raw.startsWith("@") || /^[A-Za-z0-9._]+$/.test(raw)) {
    if (HOSTS[network].includes(raw.toLowerCase())) return null;
    handle = raw.slice(raw.startsWith("@") ? 1 : 0);
  } else {
    const url = asHttps(raw, HOSTS[network]);
    if (!url) return null;
    const segment = firstSegment(url);
    // TikTok profiles live at /@handle; the others at /handle.
    if (network === "tiktok") {
      if (!segment.startsWith("@")) return null;
      handle = segment.slice(1);
    } else {
      handle = segment;
    }
  }
  if (!HANDLE[network].test(handle)) return null;
  if (network === "instagram") return `https://www.instagram.com/${handle}`;
  if (network === "tiktok") return `https://www.tiktok.com/@${handle}`;
  return `https://x.com/${handle}`;
}

function facebookLink(raw: string): string | null {
  const url = asHttps(raw, HOSTS.facebook);
  if (!url) return null;
  const page = firstSegment(url);
  if (page === "profile.php") {
    const id = url.searchParams.get("id") ?? "";
    return /^\d{5,20}$/.test(id) ? `https://www.facebook.com/profile.php?id=${id}` : null;
  }
  return FACEBOOK_PAGE.test(page) ? `https://www.facebook.com/${page}` : null;
}

function whatsappLink(raw: string): string | null {
  let digits: string;
  if (/wa\.me/i.test(raw)) {
    const url = asHttps(raw, HOSTS.whatsapp);
    if (!url) return null;
    digits = firstSegment(url);
    if (!/^\d+$/.test(digits)) return null;
  } else {
    if (!/^\+?[\d\s()-]+$/.test(raw)) return null;
    digits = raw.replace(/\D/g, "");
    // A UK number typed the national way (07…) becomes 447…; "+44" or "0044" is already international.
    if (raw.trim().startsWith("00")) digits = digits.slice(2);
    else if (!raw.trim().startsWith("+") && digits.startsWith("0")) digits = `44${digits.slice(1)}`;
  }
  return /^[1-9]\d{7,14}$/.test(digits) ? `https://wa.me/${digits}` : null;
}

function websiteLink(raw: string): string | null {
  const url = asHttps(raw, null);
  if (!url) return null;
  const host = url.hostname.toLowerCase();
  // A real public name: has a dot, isn't an IP address, no trailing-dot tricks.
  if (!host.includes(".") || host.endsWith(".") || /^[\d.]+$/.test(host) || host.startsWith("[")) {
    return null;
  }
  url.hash = "";
  const out = url.toString();
  return out.length <= SOCIAL_LINK_MAX ? out : null;
}

/** The canonical link for what the owner typed, or null when it can't be one for that network. */
export function normaliseSocialLink(network: SocialNetwork, input: string): string | null {
  const raw = input.trim();
  if (raw === "" || raw.length > SOCIAL_LINK_MAX) return null;
  switch (network) {
    case "instagram":
    case "tiktok":
    case "x":
      return handleLink(network, raw);
    case "facebook":
      return facebookLink(raw);
    case "whatsapp":
      return whatsappLink(raw);
    case "website":
      return websiteLink(raw);
  }
}

/** The Settings form: blank fields are dropped; the first field that can't be a link is named. */
export function validateSocialLinks(
  input: Partial<Record<SocialNetwork, string>>,
): { ok: true; value: SocialLinks } | { ok: false; field: SocialNetwork } {
  const value: SocialLinks = {};
  for (const network of SOCIAL_NETWORKS) {
    const typed = input[network]?.trim() ?? "";
    if (typed === "") continue;
    const link = normaliseSocialLink(network, typed);
    if (!link) return { ok: false, field: network };
    value[network] = link;
  }
  return { ok: true, value };
}

/**
 * Stored links read back for display: only well-formed links on the network's own host survive (a row written
 * before a rule tightened, or by hand, is dropped rather than shown).
 */
export function readSocialLinks(stored: unknown): SocialLinks {
  if (!stored || typeof stored !== "object") return {};
  const out: SocialLinks = {};
  for (const network of SOCIAL_NETWORKS) {
    const v = (stored as Record<string, unknown>)[network];
    if (typeof v === "string" && normaliseSocialLink(network, v) === v) out[network] = v;
  }
  return out;
}
