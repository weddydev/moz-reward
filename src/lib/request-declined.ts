/**
 * What a customer is told when the shop rejects their points request: the same words on the bell, in a push and in
 * the toast on the shop's open page (PRODUCT §5). The reason isn't in it.
 */
export const requestDeclinedText = (shopName: string): string =>
  `${shopName} couldn't approve your points request.`;
