/**
 * The app kit: the supported, documented way for an app's own Cloud Functions
 * (functions/src/custom/) to use ArcCMS's accounts, claims, sign-in and email
 * (docs/app/app-kit.html). Import from here only; everything else in functions/src is
 * core's to change. A test keeps this list and the docs page in step.
 */

// Accounts without email or phone (specs/app-accounts-spec.md)
export { createAppAccount, deleteAppAccount, restoreAppSignIn, setAppSignIn, APP_ACCOUNT, SIGN_IN_OFF } from './accounts.js';
export type { AppAccount, CreateAppAccountInput, SignInOff } from './accounts.js';

// Claims and sessions
export { isArcAdmin, mergeAppClaims, revokeSessions, sessionClaims } from '../users/claims.js';

// Signing a person in: a custom token for signInWithCustomToken in the browser (with
// claims for that one sign-in, read back with sessionClaims()), and whether a
// callable's caller signed in with it
export { issueSignInToken } from '../auth/accounts.js';
export { signedInByApp } from '../auth/appAccountLock.js';
// A fresh code before a sensitive action: the proof the page got from confirmFreshCode, used up once (F31)
export { useFreshCodeProof } from '../auth/freshCode.js';
export type { FreshCodePurposes, FreshCodeWords } from '../auth/freshCodeWords.js';
// A call that only starts the function, so a page can wake it before it is needed: answered at
// once with WARM, before any check (docs/app/functions.html#cold-starts, F33)
export { isWarmUp, WARM } from '../auth/warmUp.js';

// PINs an app checks itself, a check of the phone sign-in PIN for a gate, and rate limits (specs/app-pin-spec.md)
export { APP_PINS, createPinStore, hashedKey } from './pins.js';
export type { PinStore } from './pins.js';
export { createPhonePinCheck } from './phonePinCheck.js';
export type { PhonePinCheck } from './phonePinCheck.js';
// Signing a member in with their own sign-in PIN, counted as a sign-in (specs/sign-in-pin-spec.md, F32)
export { signInWithMemberPin } from './memberPin.js';
export type { MemberPinOptions } from './memberPin.js';
export { callerKey, consumeRateLimit, isValidPin, isWeakPin, pinTooEasy } from '../auth/accounts.js';
export type { PinCheck } from '../auth/accounts.js';
// The password and PIN strength the app chose in src/custom/sign-in.ts (specs/sign-in-strength-spec.md)
export { signInStrength } from '../sign-in-choice.js';
export type { SignInStrength } from '../shared/sign-in-strength.js';

// Sending the app's own email: its templates in its languages, attachments, the
// outcome back as AppEvents, and a capture for its unit tests (specs/app-email-spec.md)
export { sendAppEmail, captureAppEmails, MAX_APP_EMAIL_RECIPIENTS } from '../email-core/appEmail.js';
export type { SendAppEmailInput, SendAppEmailResult, SendAppEmailLog, CapturedAppEmail } from '../email-core/appEmail.js';
export { mergeValueHtml as escapeEmailHtml } from '../mail-config/mailConfig.js';
export { MAX_ATTACHMENTS, MAX_ATTACHMENT_BYTES } from '../email-core/emailAttachments.js';
export type { EmailAttachmentInput } from '../email-core/emailAttachments.js';
export { APP_EMAIL_EVENTS } from '../email-core/appEmailOutcome.js';
export type { AppEmailEvent } from '../email-core/appEmailOutcome.js';
export type { AppEmailTemplate, AccountEmailLanguages, EmailLanguageVersion } from '../email-core/emailLanguages.js';
export type { AppTagValue } from '../email-core/queueEmail.js';
// The app's own emails to the admins: who they go to, a page's full address, and which of
// Arc CMS's they replace, in functions/src/custom/admin-emails.ts (docs/app/admin-emails.html)
export { adminEmailAddresses, siteLink } from '../email-core/adminAlerts.js';
export type { AdminEmailHooks } from '../email-core/adminEmailHooks.js';

// Sending the app's own text messages: the ones it declared in src/custom/sms-texts.ts, with
// their blanks filled, and a capture for its unit tests (docs/app/app-sms.html)
export { sendAppSms, captureAppSms } from '../sms/appSms.js';
export type { SendAppSmsInput, SendAppSmsResult, AppSmsRefusal, CapturedAppSms } from '../sms/appSms.js';
export { MAX_SMS_BLANK } from '../shared/sms-texts.js';

// Asking a language model: the app's purposes (functions/src/custom/ai.ts), text, pictures and
// PDFs in, text or checked data out, with models, keys, limits and records set in Settings, AI,
// and a capture for its unit tests (specs/ai-spec.md, docs/app/ai.html)
export { askAi, captureAiAsks } from '../ai/askAi.js';
export type { CapturedAiAsk } from '../ai/askAi.js';
export { aiUsage } from '../ai/usage.js';
// How much of a key's daily allowance for a purpose is used today, for a "left today" line
export { allowanceUsed } from '../ai/limits.js';
// The monthly budget: what is spent and left, as askAi checks it, and an admin's change to it,
// recorded in aiBudgetActivity (docs/app/ai.html#budget)
export { aiBudget, setAiBudget } from '../ai/budget.js';
export type { AiBudget, SetAiBudgetResult } from '../ai/budget.js';
// Read-only views for the app's own admin pages: a month's use by day and purpose, the keys at a
// purpose's daily allowance today (admins only), and the mode with each allowance (docs/app/ai.html#reports)
export { aiMonthReport, aiAllowanceReached, aiAllowances } from '../ai/reports.js';
export type { AiMonthReport, AiDayTotals, AiPurposeTotals, AiAllowances, AiPurposeAllowance, AiAllowanceReached } from '../ai/reports.js';
// Files a purpose made: moved to where the app keeps them (specs/ai-media-spec.md, AM-D10)
export { moveAiFile } from '../ai/files.js';
// A long job, such as a video: its state, read from an app's function (AM-D12, AM-D13)
export { aiJob } from '../ai/jobs.js';
// What a call would cost before it is made, from the price list (AM-D21)
export { estimateAiCost } from '../ai/estimate.js';
export type { AiEstimate } from '../ai/estimate.js';
export { aiTestFailure, AI_FAILURE_REASONS, AI_TIERS, AI_KINDS, AI_UNITS } from '../ai/types.js';
export type { AiPurpose, AiPurposes, AiInputPart, AskAiInput, AskAiResult, AiUsage, AiFailureReason, AiTier, AiTestInput, AiTestAnswer, AiKind, AiUnit, AiFile, AiImageSettings, AiSpeechSettings, AiAudioSettings, AiVideoSettings, AiVoiceMap, AiAllowanceUnit, AiJob, AiJobResult, JsonSchema } from '../ai/types.js';

// Online payments on a merchant's own provider account: connect an account, start a payment, read it
// back, end it, refund it; results and alerts reach functions/src/custom/payments.ts (docs/app/merchant-payments.html)
export { connectPaymentAccount, switchPaymentMode, disconnectPaymentAccount, readPaymentAccount } from '../merchant-payments/accounts.js';
export { paymentConnectors } from '../merchant-payments/connectors/index.js';
export type { OfferedConnector } from '../merchant-payments/connectors/index.js';
export { startPayment, readPayment, endPayment, refundPayment, settleRefund, resolveHeldPayment } from '../merchant-payments/payments.js';
export { capturePaymentHooks } from '../merchant-payments/alerts.js';
export { pretendPayment } from '../merchant-payments/pretendControl.js';
export type { PretendInput, PretendOutcome } from '../merchant-payments/pretendControl.js';
export type { ConnectPaymentAccountInput, PaymentAlert, PaymentAlertType, PaymentConnectorInfo, PaymentFailure, PaymentFailureReason, PaymentField, PaymentHooks, PaymentMode, PaymentResult, PaymentResultStatus, PaymentStatus, PaymentView, PublicPaymentAccount, StartedPayment, StartPaymentInput } from '../merchant-payments/types.js';

// Who an account may buy a plan for, answered in functions/src/custom/plans.ts, and where
// such a plan is kept (docs/features/entitlements.html#member-plans)
export { MEMBER_PLANS, memberPlanRef, holdsLivePlan } from '../dodo-payments/memberPlans.js';
export { setPlanRenews } from '../dodo-payments/setPlanRenewal.js';
export type { PlanForRequest, PlanHooks, PlanPerson } from '../dodo-payments/memberPlans.js';
// Plans an admin gave without a payment: telling one apart, and where its history is kept
// (docs/features/entitlements.html#free-plans)
export { FREE_PLANS, freePlanIdOf, holdsFreePlan } from '../dodo-payments/freePlans.js';
export type { FreePlanEnd, FreePlanRecord } from '../dodo-payments/freePlans.js';

// The team, developers and testers on the live site: whether an account is one of theirs, for an
// email, and every account to leave out, for a count (docs/features/team.html#app)
export { teamAccounts, teamMember } from '../users/team.js';
export type { TeamAccounts, TeamKind, TeamMember } from '../users/team.js';

// What the app does when an admin deletes an account, in functions/src/custom/accounts.ts, so
// the person can sign up again as new (docs/app/account-contract.html#sign-up-again)
export type { AccountHooks, DeletedAccount } from '../users/accountHooks.js';

// People inviting people: the kinds of reward an app gives, in functions/src/custom/referrals.ts,
// and the one call that says a referred person now counts (docs/app/referrals.html)
export { countReferral } from '../referrals/count.js';
export type { CountResult } from '../referrals/count.js';
export type { ReferralHooks, ReferralKind, ReferralReward, ReferralSide, ReferralWords } from '../referrals/types.js';

// The private Storage folder, closed to every browser: short-lived links to read or upload a
// file, the file itself on the server, and a folder's cleanup (specs/private-files-spec.md, F55)
export { privateFileLink, privateFile, deletePrivateFolder } from './privateFiles.js';
export type { PrivateFileLinkOptions, PrivateReadLink, PrivateUploadLink, PrivateFileSetupError, PrivateStorageFile } from './privateFiles.js';

// The app's own third-party keys, declared in src/custom/integrations.ts and entered by an admin
// on Settings > Integrations, read at call time: no deploy to change one (docs/app/app-keys.html)
export { appKey, APP_KEY_CACHE_MS, forgetAppKeys } from './appKeys.js';

// The install's database for a Firestore trigger: every onDocument* trigger passes its path
// through it (docs/app/functions.html#database). The same function as in arc-config.ts.
export { arcDocument } from '../arc-config.js';

// The site's time zone, as Settings, Languages has it, else UTC (docs/app/clock-and-zones.html#site-zone)
export { siteTimeZone } from './siteTimeZone.js';

// Whether a users record is an admin who can still sign in, and the check that the site keeps
// one more before an admin is blocked or demoted (docs/app/app-accounts.html#active-admins).
// The same functions Users and deleteAppAccount use.
export { isActiveAdmin, requireAnotherActiveAdmin } from '../users/activeAdmins.js';

// Scheduled work of the app's own, run on a timetable inside Arc CMS's one scheduled function:
// listed in functions/src/custom/tasks.ts (docs/app/custom-space.html#scheduled-tasks)
export type { ArcTask, ArcTimetable, TaskZone, Weekday } from '../scheduled/tasks.js';
