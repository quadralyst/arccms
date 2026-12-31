/**
 * Every ArcCMS function. `index.ts` exports this module as one group, `arccms`,
 * so each deploys as `arccms-<name>` (specs/coexistence-spec.md, CO-D5). Add new
 * functions here, never to index.ts.
 *
 * Core functions are listed below. A feature's own functions live in
 * `features/<id>.ts` and are exported only when the app has the feature
 * (src/custom/features.ts, specs/feature-flags-spec.md): the generated
 * `feature-exports.gen.ts` lists the files of the features that are on, so a
 * full functions deploy deletes the functions of a feature that is off.
 */

export * from './email-log/createEmailLog.js';

// Email-core (Phase 1): one-click unsubscribe endpoint. Retries run as a scheduled task.
// queueEmail() is a library helper (imported by senders), not an exported trigger.
export * from './email-core/handleUnsubscribe.js';
// U5: legacy /unsubscribe/:waitlistId/:userId links, server-side.
export * from './email-core/unsubscribeLegacyLink.js';

// Email-core (Phase 2): default-template seeding callable + signup OTP callables
// + welcome-on-signup trigger.
export * from './email-core/seedEmailTemplates.js';
export { syncAppEmailTemplates } from './email-core/syncAppEmailTemplates.js';
export * from './email-core/dedupeEmailTemplates.js';
export * from './auth/signupOtp.js';

// Sign-in with an email, Google, and moving an email or number between
// accounts. Phone sign-in is the sms feature's.
export * from './auth/emailAccount.js';
// Email sign-in with a PIN, when the site or app chooses it (docs/app/sign-in.html#email-pin),
// and what phone and email PIN sign-in share: changing the PIN, and the admin's check that
// the server can sign people in. Deployed with or without the sms feature.
export * from './auth/emailPin.js';
export * from './auth/setPin.js';
export * from './auth/phoneSignInCheck.js';
export * from './auth/passwordReset.js';
export * from './auth/linkIdentifiers.js';
export * from './auth/googleAccount.js';
// Usernames, when the app turns them on (specs/usernames-terms-dark-spec.md).
export * from './auth/usernames.js';
// The terms version members accepted.
export * from './auth/terms.js';
export * from './users/onUserWelcomeEmail.js';

// Email-core (Phase 3): the preference center.
export * from './email-core/handleEmailPreferences.js';

// Email-core (Phase 4): test-send for the block editor.
export * from './email-core/sendTestEmail.js';

// Email-core (Phase 5): notifications and the event bus. The admin digest is a scheduled task.
export * from './email-core/onNotificationCreate.js';
export * from './email-core/appEvents.js';
export * from './email-core/notificationPrefs.js';

// User role sync to Firebase Auth custom claims
export * from './users/syncUserRole.js';
export * from './users/adminCreateUser.js';
// Edit user: an admin sets a person's password, never stored in Firestore.
export * from './users/adminSetPassword.js';
// Users: role, block and delete, never leaving the site without an active admin.
export * from './users/adminUserAccess.js';
// Edit user: an admin changes a member's phone number (a lost phone).
export * from './users/adminSetPhone.js';
// Users, Team: the developers and testers left out of emails and numbers (docs/features/team.html).
export * from './users/teamCallables.js';
// The account's own: claim refresh and deleting it (docs/app/account-contract.html).
export * from './users/accountCallables.js';
// A fresh code before a sensitive action, for an app's own functions (docs/app/fresh-code.html).
export * from './auth/freshCode.js';
// Gives older records a `by`, so the users list can show only people.
export * from './users/fillAccountSources.js';
// App keys: admins save the app's own third-party keys, never readable in a browser (docs/app/app-keys.html).
export * from './integrations/saveAppKeys.js';
// Feedback button: sender details and the admins' alert (docs/features/feedback.html).
export * from './feedback/onFeedbackCreated.js';

// Add email_lookup entry when a user document is created
export * from './users/onUserCreate.js';

// Delete Firebase Auth account and email_lookup entry when a user document is deleted
export * from './users/onUserDelete.js';
// A sign-in deleted outside Arc CMS while its record stays: user.signInDeleted.
export * from './users/onSignInDeleted.js';

export * from './email-log/handleEmailWebhook.js';
export * from './email-log/trackEmailOpen.js';
export * from './email-log/purgeEmailLogs.js';

export * from './mail-config/testSmtpConfigConnection.js';
export * from './mail-config/testProviderConnection.js';

// Unsplash proxy — keeps API key server-side
export * from './integrations/searchUnsplash.js';
// Media image bytes for cropping in the browser, whatever the bucket's CORS setup
export * from './integrations/readMediaImage.js';
// Library PDFs, in parts, for taking an image from a page in the browser
export * from './integrations/readMediaFile.js';
// How many content entries use a media file, asked before it is deleted
export * from './integrations/mediaUsage.js';
// Private media per user: marks the library's files when the setting changes (specs/private-media-spec.md)
export * from './integrations/syncMediaOwnerMarks.js';
// Admin, Private files: browse, open and delete files in the private folder, each open and
// delete recorded (docs/features/private-files.html).
export { listPrivateFiles, openPrivateFile, deletePrivateFile, listPrivateFileActivity } from './private-files/callables.js';

// The one scheduled function: every minute, the scheduled tasks due (scheduled/tasks.ts).
export * from './scheduled/scheduledTasks.js';

// The features this app has (generated from src/custom/features.ts).
export * from './feature-exports.gen.js';

// The app's own functions (functions/src/custom, docs/app/custom-space.html), deployed
// as arccms-custom-<name>, so they can never collide with a core function.
export * as custom from './custom/index.js';
