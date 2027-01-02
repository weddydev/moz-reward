/**
 * The part of an emailed link's page that can't wait for React (P5-14), run in the inline <head> script on every page.
 * "Skip to content" pressed before the page has read its link would put `#main` over the link's fragment: the page
 * would find no token, and the history entry left behind would keep it. So while the address holds a fragment in the
 * shape of our links (`#<token>` or `#<id>.<token>`), a plain press of the skip link moves the focus and the scroll
 * itself and leaves the address alone; the page then reads and drops the fragment as always. A press that opens
 * another tab or window is the browser's. `#main` is no control, so it draws no focus ring (globals.css).
 */
const LINK_SHAPE = /^#([0-9a-f-]{36}\.)?[\w-]{43}$/i;

export const EARLY_LINK_SCRIPT = `(function(){document.addEventListener("click",function(e){var t=e.target,m;if(!${String(LINK_SHAPE)}.test(location.hash)||e.button||e.ctrlKey||e.metaKey||e.shiftKey||e.altKey||!t.closest||!t.closest('a[href="#main"]'))return;e.preventDefault();if(m=document.getElementById("main")){if(m.tabIndex<0)m.tabIndex=-1;m.setAttribute("data-focus-landing","");m.focus({preventScroll:true});m.scrollIntoView()}},true)})()`;
