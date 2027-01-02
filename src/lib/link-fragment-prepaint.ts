/**
 * The part of an emailed link's page that can't wait for React (P5-14), run in the inline <head> script on every page.
 * "Skip to content" pressed before the page is hydrated would put `#main` over the link's fragment: the page would find
 * no token, and the history entry left behind would keep it. So at the press itself the fragment leaves the address,
 * and with it this history entry, and waits on `window` for `readLinkFragment`. Only a fragment in the shape of our
 * links (`#<token>` or `#<id>.<token>`); once the page has read its link the address holds none, and this does nothing.
 */
declare global {
  interface Window {
    /** The fragment of an emailed link the page hasn't read yet; deleted once it has. */
    __mozLink?: string;
  }
}

const LINK_SHAPE = /^#([0-9a-f-]{36}\.)?[\w-]{43}$/i;

export const EARLY_LINK_SCRIPT = `(function(){document.addEventListener("click",function(e){var l=location,h=l.hash,t=e.target;if(!${String(LINK_SHAPE)}.test(h)||!t||!t.closest||!t.closest('a[href^="#"]'))return;window.__mozLink=h;history.replaceState(history.state,"",l.pathname+l.search)},true)})()`;
