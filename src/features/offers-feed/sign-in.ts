/** Where a visitor signs in to save or claim an offer: back to the offer after. */
export const signInTo = (offerId: string): string =>
  `/sign-in?returnTo=${encodeURIComponent(`/offers/${offerId}`)}`;
