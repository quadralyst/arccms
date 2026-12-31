/** One address for every spelling that reaches the same inbox: capitals, a +tag, and Gmail's dots. */
export function oneInbox(email: string): string {
    const clean = email.trim().toLowerCase();
    const at = clean.lastIndexOf('@');
    if (at < 1) return '';
    const domain = clean.slice(at + 1) === 'googlemail.com' ? 'gmail.com' : clean.slice(at + 1);
    const name = clean.slice(0, at).split('+')[0];
    return `${domain === 'gmail.com' ? name.replace(/\./g, '') : name}@${domain}`;
}
