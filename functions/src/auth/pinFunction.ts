/**
 * The options of every function that scrambles a PIN. scrypt takes 16 MB for each PIN, up to
 * four at a time, on top of about 180 MB for the libraries: on the default 256 MiB a busy
 * instance ran out while a right PIN was checked, and an account was made with no answer to
 * the page (docs/app/functions.html#pin-memory).
 */
export const PIN_FUNCTION = { memory: '512MiB' } as const;
