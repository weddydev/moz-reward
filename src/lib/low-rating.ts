/** The one rule that reads a rating (COMPLIANCE §1): 1 or 2 stars alert the shop. It never reaches the customer. */
export const isLowRating = (stars: number): boolean => stars <= 2;
