/**
 * Collections that can never be searchable (specs/feature-flags-spec.md, F-D13):
 * they grow by thousands of documents a day, hold secrets or site settings, or
 * are the index itself. Every collection firestore.rules closes to the browser
 * (read: if false) is here too: an admin cannot read it on the page, so Search
 * settings must not sample it either (searchRefused.spec.ts holds the two together). Search settings shows them greyed out with the reason;
 * naming one in functions/src/custom/search-sources.ts stops the functions from
 * loading.
 */

export const REFUSED_COLLECTIONS: Readonly<Record<string, string>> = {
    EmailLogs: 'one document per email sent',
    SmsLogs: 'one document per text message sent',
    AppEvents: 'one document per event',
    Notifications: 'one document per notification',
    WebhookEvents: 'one document per payment webhook',
    PwaStats: 'one document per day of installs',
    CreditLedger: 'one document per credit movement',
    SearchIndex: 'the search index itself',
    email_lookup: 'sign-in lookups, no text to search',
    form_otps: 'one-time codes',
    phone_otps: 'one-time codes',
    Settings: 'site settings, some of them secret',
    AiKeys: 'providers\' keys',
    AppKeys: 'the app\'s own keys',
    AssistantKeys: 'AI assistants\' keys',
    AssistantCodes: 'one-time codes',
    AssistantConnections: 'which AI assistants are connected',
    AssistantChanges: 'one document per change by an AI assistant',
    ScheduledPublishes: 'which entries wait for their time, no text to search',
    appKeyActivity: 'one document per key change',
    aiBudgetActivity: 'one document per AI budget change',
    MerchantAccountKeys: 'providers\' keys',
    MerchantWebhooks: 'webhook addresses, no text to search',
    MerchantAccounts: 'merchants\' provider accounts',
    MerchantPayments: 'merchants\' payments',
    MerchantPaymentEvents: 'one document per payment webhook',
    MerchantPretendPayments: 'test records',
    TestCheckouts: 'test records',
    signup_otps: 'one-time codes',
    phone_index: 'sign-in lookups, no text to search',
    usernames: 'sign-in lookups, no text to search',
    auth_pins: 'sign-in secrets',
    app_pins: 'sign-in secrets',
    app_phone_pin_tries: 'sign-in attempts',
    app_member_pin_tries: 'sign-in attempts',
    auth_devices: 'sign-in secrets',
    auth_fresh_proofs: 'sign-in secrets',
    CountedBuyers: 'one document per buyer counted',
    AppAudience: 'members\' contact details, read only by the functions',
    privateFileActivity: 'one document per private file opened',
    AiCache: 'one document per AI answer kept',
    referral_people: 'one document per person\'s invitations',
    referrals: 'one document per invited person',
    referral_rewards: 'one document per reward',
    referral_codes: 'referral codes, no text to search',
    referral_seen: 'scrambled numbers, no text to search',
    admin_deletes: 'which deletes were an admin\'s, no text to search',
    team_members: 'the developers\' and testers\' numbers and emails',
    AiPacing: 'AI providers\' pacing, no text to search',
};

/** Why a collection can never be searchable, or null when it can. */
export function refusedReason(collection: string): string | null {
    if (collection.startsWith('_')) return 'internal to Arc CMS (queues and its own state)';
    return REFUSED_COLLECTIONS[collection] ?? null;
}
