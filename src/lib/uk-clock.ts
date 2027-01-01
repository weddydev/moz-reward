/**
 * Whether this device's clock could be the UK's (UTC, or UTC+1 in summer). Anyone further off is told a postcode box
 * takes a UK one. Browser only, and only once the box is opened (the server's clock says nothing about the reader).
 */
export const onUkClock = (): boolean => [0, -60].includes(new Date().getTimezoneOffset());
