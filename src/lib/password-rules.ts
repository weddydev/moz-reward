/** A staff or admin password's length (SECURITY §2): checked by the server, and by the pages before they send one. */
export const PASSWORD_MIN = 12;
export const PASSWORD_MAX = 128;
export const PASSWORD_LENGTH_MESSAGE = `Use between ${String(PASSWORD_MIN)} and ${String(PASSWORD_MAX)} characters.`;

export const passwordLengthOk = (password: string): boolean =>
  password.length >= PASSWORD_MIN && password.length <= PASSWORD_MAX;
