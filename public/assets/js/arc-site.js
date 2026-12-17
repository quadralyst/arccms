/**
 * Arc CMS on published pages: the live parts of a static page, with no Angular
 * and no Firebase SDK (specs/own-website-spec.md, W5).
 *
 * The publish pipeline adds this script to the home page with its settings as
 * data attributes: data-functions (the Cloud Functions base URL), data-group
 * (the functions' name prefix, "arccms"), data-project and data-database (for
 * public Firestore reads). It provides:
 *
 * - Signup forms, <form data-waitlist-form data-waitlist-id="…">: the same steps
 *   and the same callables as the app's own signup (src/app/pages/waitlist/
 *   waitlist.service.ts): join, the emailed code when the form asks for one, then
 *   a short confirmation. The form's data-waitlist-success-title,
 *   data-waitlist-success-text, data-waitlist-existing-title and
 *   data-waitlist-existing-text attributes reword it for that form. The terms
 *   notice is added by the publish pipeline, and by the app's preview of the home
 *   page (src/app/pages/index.page.ts), which runs this same script.
 *   A failed step puts the form back as it was filled in, with a line saying why in
 *   the page's language (the server's own English is never shown). A hidden
 *   honeypot input (arc_website) goes with each signup for joinForm's spam check.
 * - Contact forms, <form data-arc-contact-form> with inputs named name, email,
 *   phone, subject and message (email and message required): sent to
 *   submitContactMessage, then replaced by a thank-you. A hidden honeypot input
 *   and the time since the page loaded go with it, for the server's spam checks
 *   (specs/site-sections-spec.md, SS5). The privacy line is added by publishing.
 * - Live counts, <span data-waitlist-count="form-id">: confirmed sign-ups.
 * - Visit details (specs/visit-details-spec.md): the same fields and visitor history
 *   as the app's VisitTracker (first source, device, UTM, visits, pages, visible time
 *   on the site, scroll depth, and the place when the site looks it up), counted on
 *   every page, and "Welcome back" for someone already on the list. Only when
 *   analytics consent allows it: the visitor accepted the site usage banner, or gave
 *   no answer on a site that shows none. Otherwise only the UTM fields, the device's
 *   time zone and the throwaway-address flag are sent, plus the place when the site
 *   chose to look it up without consent (then only after the visitor starts a form).
 * - The installable app, when the page links a manifest: registers the service
 *   worker; <button data-arc-install hidden> appears once the browser offers
 *   installing, and window.arcSite.install() asks.
 * - A signed-in hint: elements with data-arc-signed-in show for people signed in
 *   to the app on this browser, data-arc-signed-out for everyone else.
 * - Setup: a page published before the setup wizard was finished (data-setup)
 *   sends the owner to /onboarding, as the app's home page does. ?debug skips it.
 * - The admin strip (specs/visual-editing-spec.md, VE-D12 and VE-D13): a dark bar
 *   across the top with links to edit the page, for someone the admin app marked
 *   as an editor on this browser (localStorage arc_editor_strip), on a page that
 *   names what it is (<meta name="arc-entry">). It draws in a shadow root so the
 *   site's CSS and its own never meet, pushes the page down by its height, moves
 *   a header pinned to the top of the window down below it, and sets
 *   --arc-strip-height on <html> for a template that places such a header itself.
 *   It hides when printing, and its close button hides it until the page is loaded
 *   again (a link on a published page, or a refresh). Visitors
 *   get nothing. window.arcSite.drawEditorStrip(strings) draws it again for the
 *   page as it is now: the app calls it when a page it draws changes its arc-entry
 *   or its language (with its strip_* strings), and loads this script with
 *   data-parts="strip" to run only the strip.
 *
 * Callables are called over plain fetch with the callable protocol ({ data } in,
 * { result } or { error } out), like arc-search.js.
 */
(function () {
    'use strict';

    var script = document.currentScript || document.querySelector('script[src*="/assets/js/arc-site.js"]');
    var config = {
        functions: (script && script.getAttribute('data-functions')) || '',
        group: (script && script.getAttribute('data-group')) || 'arccms',
        project: (script && script.getAttribute('data-project')) || '',
        database: (script && script.getAttribute('data-database')) || '(default)',
        setup: (script && script.getAttribute('data-setup')) || '',
        /** 'strip': the app's own pages run only the admin strip. */
        parts: (script && script.getAttribute('data-parts')) || '',
    };

    /**
     * The signup panels' text in the page's language: the `signup_*` keys of
     * strings/{lang}.json, put on the script tag by publishing (the default
     * language's file too, when the site has one). English when a key is missing.
     */
    var STRINGS = (function () {
        try { return JSON.parse((script && script.getAttribute('data-strings')) || '{}') || {}; } catch (e) { return {}; }
    })();

    /** A signup panel string, with {{ name }} placeholders filled from params. */
    function t(key, english, params) {
        var text = typeof STRINGS[key] === 'string' && STRINGS[key] ? STRINGS[key] : english;
        return text.replace(/\{\{\s*(\w+)\s*\}\}/g, function (match, name) {
            return params && params[name] !== undefined ? String(params[name]) : match;
        });
    }

    /**
     * A form step's refusal in the page's language, from its code and reason, never
     * the server's English. `fallback` is the step's own failure line; `step` is
     * 'verify' while a code is being checked.
     */
    function formError(error, fallback, step) {
        var code = error && error.code;
        var reason = error && error.reason;
        if (code === 'NETWORK') return t('signup_offline', 'No internet connection. Check it and try again.');
        if (reason === 'form-closed' || reason === 'form-missing') return t('signup_form_closed', 'This form is not taking signups right now.');
        if (code === 'PERMISSION_DENIED') return t('signup_expired', 'This signup has expired. Please fill in the form again.');
        if (code === 'RESOURCE_EXHAUSTED') {
            if (reason === 'wait') return t('signup_wait', 'Please wait a minute before asking for another code.');
            if (reason === 'too-many-codes') return t('signup_too_many_codes', 'Too many codes for this address. Please try again later.');
            if (reason === 'code-locked') return t('signup_code_locked', 'Too many tries. Please ask for a new code.');
            return t('signup_too_many', 'Too many attempts. Please try again later.');
        }
        if (step === 'verify' && (code === 'INVALID_ARGUMENT' || code === 'DEADLINE_EXCEEDED' || code === 'NOT_FOUND')) {
            return t('signup_code_invalid', 'Invalid or expired code');
        }
        if (step === 'join' && code === 'INVALID_ARGUMENT') return t('signup_check_answers', 'Please check your answers and try again.');
        return fallback;
    }

    /** Where referral codes were kept before signup forms dropped referrals; cleared on load. */
    var OLD_REFERRAL_KEY = 'arc_referral';
    var SIGNED_IN_KEY = 'arc:signed-in';
    var DEFAULT_FORM = 'waitlist-form';
    /** Where installs from before the default form id kept their default form (src/shared/constants/waitlist-form.ts). */
    var LEGACY_DEFAULT_FORMS = ['get-early-access-to-arc-cms', 'default'];
    var defaultForm = null;

    // ─── Server ────────────────────────────────────────────────────────────

    /**
     * A callable by its plain name. Rejects with the server's status as `code` and
     * its reason as `reason`, or with code NETWORK when the server could not be reached.
     */
    function call(name, data) {
        return fetch(config.functions.replace(/\/+$/, '') + '/' + config.group + '-' + name, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ data: data }),
        }).catch(function () {
            var offline = new Error('Network error');
            offline.code = 'NETWORK';
            throw offline;
        }).then(function (res) {
            return res.json().catch(function () { return {}; }).then(function (body) {
                if (!res.ok || body.error) {
                    var error = new Error((body.error && body.error.message) || 'Request failed');
                    error.code = body.error && body.error.status;
                    error.reason = body.error && body.error.details && body.error.details.reason;
                    throw error;
                }
                return body.result;
            });
        });
    }

    /** A public Firestore document's fields as plain values, or null when it does not exist. */
    function readDoc(path) {
        var url = 'https://firestore.googleapis.com/v1/projects/' + encodeURIComponent(config.project)
            + '/databases/' + encodeURIComponent(config.database) + '/documents/' + path;
        return fetch(url).then(function (res) {
            if (res.status === 404) return null;
            if (!res.ok) throw new Error('Could not read ' + path);
            return res.json().then(function (doc) { return plain({ mapValue: { fields: doc.fields || {} } }); });
        });
    }

    function plain(value) {
        if (!value) return null;
        if ('stringValue' in value) return value.stringValue;
        if ('booleanValue' in value) return value.booleanValue;
        if ('integerValue' in value) return Number(value.integerValue);
        if ('doubleValue' in value) return value.doubleValue;
        if ('nullValue' in value) return null;
        if ('timestampValue' in value) return value.timestampValue;
        if ('arrayValue' in value) return (value.arrayValue.values || []).map(plain);
        if ('mapValue' in value) {
            var out = {};
            var fields = value.mapValue.fields || {};
            for (var key in fields) out[key] = plain(fields[key]);
            return out;
        }
        return null;
    }

    // ─── Forms ─────────────────────────────────────────────────────────────

    function escapeHtml(text) {
        return String(text == null ? '' : text)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }

    function firstNameFrom(email) {
        var name = (email.split('@')[0] || '').split(/[._+-]/)[0] || '';
        return name.charAt(0).toUpperCase() + name.slice(1);
    }

    // ─── Visit details ─────────────────────────────────────────────────────
    // The same fields, names and visitor history (localStorage arc_session_data,
    // sessionStorage arc_visit_entry) as the app's VisitTracker
    // (src/app/core/visit/visit-tracker.ts), so a signup from a published page records
    // what one from the app does. Field list: src/shared/utils/visit-details.ts.

    var SESSION_KEY = 'arc_session_data';
    var ENTRY_KEY = 'arc_visit_entry';
    var LEGACY_VISIT_COUNT_KEY = 'arc_visit_count';
    var LEGACY_RETURN_VISITOR_KEY = 'arc_return_visitor';
    /** A new visit after this long without a page. */
    var VISIT_GAP_MS = 30 * 60 * 1000;
    /** The place is looked up again after this long. */
    var PLACE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
    /** src/shared/data/disposable-email-domains.ts; a test keeps the two the same. */
    var DISPOSABLE_DOMAINS = ['10minutemail.com', '10minutemail.net', 'guerrillamail.com', 'guerrillamail.net', 'guerrillamail.org',
        'guerrillamail.biz', 'guerrillamail.de', 'sharklasers.com', 'maildrop.cc', 'mailinator.com',
        'mailinator.net', 'mailinator.org', 'mailinator2.com', 'tempmail.com', 'tempmail.net',
        'temp-mail.org', 'temp-mail.io', 'throwaway.email', 'throwawaymail.com', 'trashmail.com',
        'trashmail.net', 'yopmail.com', 'yopmail.fr', 'yopmail.net', 'fakeinbox.com', 'fakeemail.com',
        'disposablemail.com', 'dispostable.com', 'getnada.com', 'nada.email', 'getairmail.com', 'airmail.cc',
        'burnermail.io', 'mailcatch.com', 'inboxed.im', 'inboxed.pw', 'mytemp.email', 'mohmal.com',
        'tempinbox.com', 'tmpmail.org', 'tmpmail.net', '1secmail.com', '1secmail.org', '1secmail.net',
        'emailondeck.com', 'spambox.us', 'spamgourmet.com', 'safetymail.info', 'tempmailaddress.com',
        'tempr.email', 'discard.email', 'discardmail.com', 'mailsac.com', 'mt2015.com', 'mt2014.com',
        'minutemail.com', 'tempmailo.com', 'fakemailgenerator.com', 'hidemail.de', 'instantemailaddress.com',
        'jetable.org', 'mailfreeonline.com', 'mailpoof.com', 'mail-temp.com', 'mintemail.com', 'moakt.com',
        'nowmymail.com', 'objectmail.com', 'otherinbox.com', 'proxymail.eu', 'punkmail.com', 'rcpt.at',
        'spamevader.com', 'spamfree24.org', 'spamspot.com', 'spamtroll.net', 'superrito.com', 'teleworm.us',
        'tempemail.co.za', 'tempemail.net', 'tempinbox.co.uk', 'tempmailgen.com', 'uggsrock.com',
        'veryrealemail.com', 'whatpaas.com', 'willhackforfood.biz', 'willselfdestruct.com', 'wuzup.net',
        'wuzupmail.net', 'yepmail.net', 'yourdomain.com', 'zoemail.org'];
    var visit = {
        loadedAt: Date.now(), maxScroll: 0, clicks: 0, tabSwitches: 0, formStarted: false,
        tracking: false, allowed: false, session: null, entry: null, visibleSince: 0,
        lookup: null, memoryPlace: null, placeLookup: null, scope: null,
    };

    /** Where the app keeps this visitor's answer to the site usage banner (site-usage.model.ts). */
    var CONSENT_KEY = 'arc_site_usage';

    var siteUsageRead = null;
    /** Settings/site-usage, read once: the banner switch and the place lookup. */
    function readSiteUsage() {
        if (!siteUsageRead) {
            siteUsageRead = config.project
                ? readDoc('Settings/site-usage').catch(function () { return null; })
                : Promise.resolve(null);
        }
        return siteUsageRead;
    }

    /** The place lookup setting; missing or broken is off (site-usage.model.ts readLocationLookup). */
    function locationLookup(settings) {
        var value = settings && settings.location;
        if (!value || typeof value !== 'object') return { on: false, provider: 'ipapi', withoutConsent: false };
        return { on: value.on === true, provider: value.provider === 'ipinfo' ? 'ipinfo' : 'ipapi', withoutConsent: value.withoutConsent === true };
    }

    /** The support groups and their fields (visit-details.ts SUPPORT_GROUPS); a test keeps the two the same. */
    var SUPPORT_GROUPS = {
        device: ['deviceType', 'operatingSystem', 'browser', 'browserVersion', 'screenResolution', 'viewportSize', 'language',
            'isTouchDevice', 'prefersDarkMode'],
        connection: ['connectionType', 'downlinkSpeed', 'pageLoadTimeMs'],
        time: ['deviceTimeZone', 'timezoneOffset'],
        place: ['country', 'region', 'city', 'timezone'],
        app: ['appBuild'],
    };

    /**
     * The site's scope (visit-details.ts readVisitScope): 'consent', today's, unless
     * Settings/site-usage says 'support'; the support groups (all when missing); and how
     * exact the place is (the city when missing). docs/features/visit-details.html#scope.
     */
    function visitScope(settings) {
        var groups = settings && Array.isArray(settings.visitGroups) ? settings.visitGroups : null;
        var precision = settings && settings.location && settings.location.precision;
        return {
            scope: settings && settings.visitScope === 'support' ? 'support' : 'consent',
            groups: Object.keys(SUPPORT_GROUPS).filter(function (g) { return !groups || groups.indexOf(g) !== -1; }),
            precision: precision === 'country' || precision === 'region' ? precision : 'city',
        };
    }

    /** The place cut to the precision (visit-details.ts atPrecision). */
    function atPrecision(details, precision) {
        if (precision === 'country' || precision === 'region') delete details.city;
        if (precision === 'country') delete details.region;
        return details;
    }

    /** The support scope keeps nothing in the browser: a history kept before is deleted. */
    function forgetHistory() {
        visit.session = null;
        try {
            localStorage.removeItem(SESSION_KEY);
            localStorage.removeItem(LEGACY_VISIT_COUNT_KEY);
            localStorage.removeItem(LEGACY_RETURN_VISITOR_KEY);
            sessionStorage.removeItem(ENTRY_KEY);
        } catch (e) { /* storage off */ }
    }

    /**
     * Whether this visitor's visit may be tracked for visit details, as analytics
     * consent allows: yes once they accepted the site usage banner, never once they
     * rejected it, and without an answer only when the site shows no banner
     * (Settings/site-usage). Unknown counts as no.
     */
    function trackingAllowed() {
        var answer = '';
        try { answer = localStorage.getItem(CONSENT_KEY) || ''; } catch (e) { /* storage off */ }
        if (answer === 'accepted') return Promise.resolve(true);
        if (answer === 'rejected' || !config.project) return Promise.resolve(false);
        return readSiteUsage().then(function (settings) { return !(settings && settings.isEnabled === true); });
    }

    function detectDeviceType(ua) {
        if (/iPad|Android(?!.*Mobile)|tablet/i.test(ua)) return 'tablet';
        if (/Mobile|iPhone|iPod|Android.*Mobile|webOS|BlackBerry|IEMobile|Opera Mini/i.test(ua)) return 'mobile';
        return 'desktop';
    }

    function detectOS(ua) {
        var m;
        if (/Windows NT 10/i.test(ua)) return 'Windows 10';
        if (/Windows NT 6.3/i.test(ua)) return 'Windows 8.1';
        if (/Windows NT 6.2/i.test(ua)) return 'Windows 8';
        if (/Windows NT 6.1/i.test(ua)) return 'Windows 7';
        if (/Windows/i.test(ua)) return 'Windows';
        if (/iPhone|iPad|iPod/i.test(ua)) return (m = ua.match(/OS (\d+_\d+)/)) ? 'iOS ' + m[1].replace('_', '.') : 'iOS';
        if (/Mac OS X/i.test(ua)) return (m = ua.match(/Mac OS X (\d+[._]\d+)/)) ? 'macOS ' + m[1].replace('_', '.') : 'macOS';
        if (/Android/i.test(ua)) return (m = ua.match(/Android (\d+\.?\d*)/)) ? 'Android ' + m[1] : 'Android';
        if (/CrOS/i.test(ua)) return 'Chrome OS';
        if (/Linux/i.test(ua)) return 'Linux';
        return 'Unknown';
    }

    function detectBrowser(ua) {
        if (/Edg\//i.test(ua)) return 'Edge';
        if (/OPR\//i.test(ua) || /Opera/i.test(ua)) return 'Opera';
        if (/Chrome/i.test(ua) && !/Chromium/i.test(ua)) return 'Chrome';
        if (/Safari/i.test(ua) && !/Chrome/i.test(ua)) return 'Safari';
        if (/Firefox/i.test(ua)) return 'Firefox';
        if (/MSIE|Trident/i.test(ua)) return 'Internet Explorer';
        return 'Unknown';
    }

    function detectBrowserVersion(ua) {
        var m = null;
        if (/Edg\//i.test(ua)) m = ua.match(/Edg\/(\d+)/);
        else if (/OPR\//i.test(ua)) m = ua.match(/OPR\/(\d+)/);
        else if (/Chrome/i.test(ua)) m = ua.match(/Chrome\/(\d+)/);
        else if (/Safari/i.test(ua) && !/Chrome/i.test(ua)) m = ua.match(/Version\/(\d+)/);
        else if (/Firefox/i.test(ua)) m = ua.match(/Firefox\/(\d+)/);
        return m ? m[1] : '';
    }

    /** Old zone names some browsers still report (src/app/core/time/zones.ts RENAMED); a test keeps the two the same. */
    var RENAMED_ZONES = {
        'Africa/Asmera': 'Africa/Asmara',
        'America/Buenos_Aires': 'America/Argentina/Buenos_Aires',
        'America/Catamarca': 'America/Argentina/Catamarca',
        'America/Coral_Harbour': 'America/Atikokan',
        'America/Cordoba': 'America/Argentina/Cordoba',
        'America/Godthab': 'America/Nuuk',
        'America/Indianapolis': 'America/Indiana/Indianapolis',
        'America/Jujuy': 'America/Argentina/Jujuy',
        'America/Louisville': 'America/Kentucky/Louisville',
        'America/Mendoza': 'America/Argentina/Mendoza',
        'Asia/Calcutta': 'Asia/Kolkata',
        'Asia/Katmandu': 'Asia/Kathmandu',
        'Asia/Rangoon': 'Asia/Yangon',
        'Asia/Saigon': 'Asia/Ho_Chi_Minh',
        'Atlantic/Faeroe': 'Atlantic/Faroe',
        'Europe/Kiev': 'Europe/Kyiv',
        'Pacific/Enderbury': 'Pacific/Kanton',
        'Pacific/Ponape': 'Pacific/Pohnpei',
        'Pacific/Truk': 'Pacific/Chuuk',
    };

    /** The device's IANA zone by its current name, such as Asia/Kolkata (never Asia/Calcutta). */
    function deviceTimeZone() {
        var zone;
        try { zone = Intl.DateTimeFormat().resolvedOptions().timeZone; } catch (e) { return undefined; }
        if (!zone) return undefined;
        return RENAMED_ZONES[zone] || zone;
    }

    /** The campaign tags of this address, as utmSource and so on. */
    function utmOf(search) {
        var params = new URLSearchParams(search);
        var utm = {};
        ['source', 'medium', 'campaign', 'content', 'term'].forEach(function (k) {
            var value = params.get('utm_' + k);
            if (value) utm['utm' + k.charAt(0).toUpperCase() + k.slice(1)] = value;
        });
        return utm;
    }

    /** The first visit's source: the campaign, else another site, else direct (visit-details.ts sourceOf). */
    function sourceOf(utmSource, referrer) {
        if (utmSource) return utmSource;
        if (referrer) {
            try {
                var host = new URL(referrer).hostname;
                if (host && host !== location.hostname) return host;
            } catch (e) { /* not a URL */ }
        }
        return 'direct';
    }

    function loadSession() {
        if (visit.session) return visit.session;
        var fresh = { firstVisitTimestamp: 0, lastVisitTimestamp: 0, visitCount: 0, maxScrollDepthPercent: 0, totalTimeOnPageMs: 0, formStartCount: 0 };
        try {
            var stored = localStorage.getItem(SESSION_KEY);
            var parsed = stored ? JSON.parse(stored) : null;
            if (parsed && typeof parsed === 'object') return (visit.session = Object.assign(fresh, parsed));
            var legacyCount = parseInt(localStorage.getItem(LEGACY_VISIT_COUNT_KEY) || '0', 10);
            var legacyReturn = localStorage.getItem(LEGACY_RETURN_VISITOR_KEY) === 'true';
            fresh.visitCount = legacyCount > 0 ? legacyCount : legacyReturn ? 1 : 0;
            if (legacyCount > 0 || legacyReturn) {
                localStorage.removeItem(LEGACY_VISIT_COUNT_KEY);
                localStorage.removeItem(LEGACY_RETURN_VISITOR_KEY);
            }
        } catch (e) { /* storage off */ }
        return (visit.session = fresh);
    }

    function saveSession() {
        if (!visit.tracking) return;
        try { if (visit.session) localStorage.setItem(SESSION_KEY, JSON.stringify(visit.session)); } catch (e) { /* storage off */ }
    }

    function loadEntry() {
        try {
            var parsed = JSON.parse(sessionStorage.getItem(ENTRY_KEY) || 'null');
            return parsed && typeof parsed.entryPage === 'string' ? Object.assign({ utm: {} }, parsed) : null;
        } catch (e) { return null; }
    }

    /** Visible time since the last save goes into the history. */
    function flushTime() {
        if (!visit.tracking) return;
        var now = Date.now();
        if (visit.visibleSince) {
            var data = loadSession();
            data.totalTimeOnPageMs += Math.max(0, now - visit.visibleSince);
            data.lastVisitTimestamp = now;
            saveSession();
        }
        visit.visibleSince = document.visibilityState === 'hidden' ? 0 : now;
    }

    /** Starts counting this page: visits, pages, visible time, scroll, clicks and tab switches. */
    function startTracking() {
        if (visit.tracking) return;
        visit.tracking = true;
        var now = Date.now();
        var data = loadSession();
        var entry = loadEntry();
        // A new visit only after the gap; another tab within it is the same visit, with its own entry.
        var newVisit = !data.lastVisitTimestamp || now - data.lastVisitTimestamp > VISIT_GAP_MS;
        if (newVisit) {
            data.visitCount += 1;
            if (!data.firstVisitTimestamp) data.firstVisitTimestamp = now;
        }
        if (newVisit || !entry) {
            entry = { entryPage: location.href, referrerUrl: document.referrer || undefined, utm: utmOf(location.search), at: now };
            try { sessionStorage.setItem(ENTRY_KEY, JSON.stringify(entry)); } catch (e) { /* storage off */ }
        }
        visit.entry = entry;
        if (!data.firstTouch) {
            data.firstTouch = withoutUndefined({
                source: sourceOf(entry.utm.utmSource, entry.referrerUrl),
                medium: entry.utm.utmMedium,
                campaign: entry.utm.utmCampaign,
                referrerUrl: entry.referrerUrl,
                landingPage: entry.entryPage,
            });
        }
        data.pagesViewed = (data.pagesViewed || 0) + 1;
        data.lastVisitTimestamp = now;
        visit.visibleSince = document.visibilityState === 'hidden' ? 0 : now;
        saveSession();
        window.addEventListener('scroll', function () {
            var top = window.scrollY || document.documentElement.scrollTop;
            var height = document.documentElement.scrollHeight - window.innerHeight;
            if (height <= 0) return;
            var percent = Math.min(Math.round((top / height) * 100), 100);
            if (percent > visit.maxScroll) {
                visit.maxScroll = percent;
                if (percent > data.maxScrollDepthPercent) { data.maxScrollDepthPercent = percent; saveSession(); }
            }
        }, { passive: true });
        window.addEventListener('click', function () { visit.clicks++; }, { passive: true });
        document.addEventListener('visibilitychange', function () {
            if (document.visibilityState === 'visible') {
                visit.tabSwitches++;
                visit.visibleSince = Date.now();
            } else {
                flushTime();
            }
        });
        window.addEventListener('pagehide', flushTime);
    }

    /** ipinfo.io gives a two-letter code (IN) where ipapi.co gives the name: both are kept as the English name. */
    function countryName(country) {
        if (!country || !/^[A-Z]{2}$/.test(country)) return country;
        try { return new Intl.DisplayNames(['en'], { type: 'region' }).of(country) || country; } catch (e) { return country; }
    }

    /** The place from either keyless service's answer; the IP address is left out. */
    function placeFrom(data) {
        function text() {
            for (var i = 0; i < arguments.length; i++) {
                var value = data && data[arguments[i]];
                if (typeof value === 'string' && value.trim()) return value.trim();
            }
            return undefined;
        }
        return withoutUndefined({
            country: countryName(text('country_name', 'country')),
            region: text('region', 'region_name'),
            city: text('city'),
            timezone: text('timezone', 'time_zone'),
            at: Date.now(),
        });
    }

    /** Looks up the place once: kept in arc_session_data with consent, in memory without. */
    function lookUpPlace(lookup, store) {
        if (visit.placeLookup) return visit.placeLookup;
        if (store) {
            var cached = loadSession().location;
            if (cached && Date.now() - cached.at < PLACE_MAX_AGE_MS) return Promise.resolve();
        } else if (visit.memoryPlace) {
            return Promise.resolve();
        }
        var url = lookup.provider === 'ipinfo' ? 'https://ipinfo.io/json' : 'https://ipapi.co/json/';
        var signal;
        try { signal = AbortSignal.timeout(5000); } catch (e) { /* older browser: no timeout */ }
        visit.placeLookup = fetch(url, signal ? { signal: signal } : {})
            .then(function (response) { return response.ok ? response.json() : null; })
            .then(function (data) {
                if (!data) return;
                var place = placeFrom(data);
                if (store && visit.tracking) { loadSession().location = place; saveSession(); }
                else visit.memoryPlace = place;
            })
            .catch(function () { /* no place: never an error */ })
            .then(function () { visit.placeLookup = null; });
        return visit.placeLookup;
    }

    /** A place lookup under way, so a fast submit still carries the place (5 s at most). */
    function placeReady() {
        return visit.placeLookup || Promise.resolve();
    }

    /**
     * Counts a person starting to fill a form, once a page view; and, when the site looks
     * up the place without consent, looks it up now.
     */
    /**
     * The app's own tracker (src/app/core/visit/visit-tracker.ts), on a website page the
     * app draws: it already counts this page and the whole visit, so this script hands
     * the visit details to it instead of counting the page a second time.
     */
    function appVisits() {
        var app = window.arcVisitDetails;
        return app && typeof app.collect === 'function' ? app : null;
    }

    function trackFormStart() {
        if (appVisits()) { appVisits().signupStarted(); return; }
        if (visit.formStarted) return;
        visit.formStarted = true;
        var support = visit.scope && visit.scope.scope === 'support';
        if (visit.allowed && !support) {
            loadSession().formStartCount += 1;
            saveSession();
        } else if (visit.lookup && visit.lookup.on && (support ? visit.scope.groups.indexOf('place') !== -1 : visit.lookup.withoutConsent)) {
            lookUpPlace(visit.lookup, false);
        }
    }

    function withoutUndefined(object) {
        var out = {};
        Object.keys(object).forEach(function (key) {
            var value = object[key];
            if (value === undefined) return;
            out[key] = value && typeof value === 'object' && !Array.isArray(value) ? withoutUndefined(value) : value;
        });
        return out;
    }

    /**
     * What a signup records about the visit: VisitDetails. Without consent to track
     * (trackingAllowed), only the campaign the link named (UTM), the device's time zone,
     * whether the address is a throwaway one and, when the site chose so, the place:
     * nothing about the device or the visit.
     */
    function signupMetadata(email) {
        var utmHere = utmOf(location.search);
        var domain = String(email || '').split('@')[1];
        var disposable = !!domain && DISPOSABLE_DOMAINS.indexOf(domain.toLowerCase()) !== -1;
        var zone = deviceTimeZone();
        var scope = visit.scope || visitScope(null);
        var ua = navigator.userAgent;
        var conn = navigator.connection;
        var fcp;
        try {
            var paint = performance.getEntriesByName('first-contentful-paint');
            if (paint.length) fcp = Math.round(paint[0].startTime);
        } catch (e) { /* no Performance API */ }
        var device = {
            deviceType: detectDeviceType(ua),
            operatingSystem: detectOS(ua),
            browser: detectBrowser(ua),
            browserVersion: detectBrowserVersion(ua) || undefined,
            screenResolution: screen.width + 'x' + screen.height,
            viewportSize: window.innerWidth + 'x' + window.innerHeight,
            language: navigator.language || undefined,
            connectionType: (conn && conn.effectiveType) || undefined,
            downlinkSpeed: (conn && conn.downlink) || undefined,
            prefersDarkMode: window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)').matches : undefined,
            isTouchDevice: ('ontouchstart' in window) || navigator.maxTouchPoints > 0,
            pageLoadTimeMs: fcp,
        };
        if (scope.scope === 'support') {
            // Support details only (docs/features/visit-details.html#scope): the chosen groups, for everyone.
            var here = visit.lookup && visit.lookup.on && visit.memoryPlace ? visit.memoryPlace : {};
            var all = Object.assign({}, device, {
                deviceTimeZone: zone, timezoneOffset: new Date().getTimezoneOffset(),
                country: here.country, region: here.region, city: here.city, timezone: here.timezone,
                isDisposableEmail: disposable,
            });
            var kept = { isDisposableEmail: all.isDisposableEmail };
            scope.groups.forEach(function (group) {
                SUPPORT_GROUPS[group].forEach(function (field) { kept[field] = all[field]; });
            });
            return withoutUndefined(atPrecision(kept, scope.precision));
        }
        if (!visit.allowed) {
            var lookup = visit.lookup;
            var place = lookup && lookup.on && lookup.withoutConsent && visit.memoryPlace ? visit.memoryPlace : {};
            return withoutUndefined(atPrecision(Object.assign({}, utmHere, {
                deviceTimeZone: zone, isDisposableEmail: disposable, detailsAllowed: false,
                country: place.country, region: place.region, city: place.city, timezone: place.timezone,
            }), scope.precision));
        }
        var query = {};
        new URLSearchParams(location.search).forEach(function (value, key) { if (!/^utm_(source|medium|campaign|content|term)$|^ref$/.test(key)) query[key] = value; });
        var data = loadSession();
        var entry = visit.entry || { utm: {} };
        var first = data.firstTouch || {};
        var stored = data.location || {};
        var now = Date.now();
        var date = new Date(now);
        var running = visit.visibleSince ? Math.max(0, now - visit.visibleSince) : 0;
        return withoutUndefined(atPrecision(Object.assign({}, Object.keys(utmHere).length ? utmHere : entry.utm, {
            referrerUrl: entry.referrerUrl,
            landingPage: location.href,
            entryPage: entry.entryPage,
            queryParams: Object.keys(query).length ? query : undefined,
            firstSource: first.source,
            firstMedium: first.medium,
            firstCampaign: first.campaign,
            firstReferrerUrl: first.referrerUrl,
            firstLandingPage: first.landingPage,
        }, device, {
            deviceTimeZone: zone,
            timezoneOffset: date.getTimezoneOffset(),
            signupHour: date.getHours(),
            signupDayOfWeek: date.getDay(),
            timeOnPageMs: now - visit.loadedAt,
            scrollDepthPercent: visit.maxScroll,
            maxScrollDepthPercent: data.maxScrollDepthPercent,
            isReturnVisitor: data.visitCount > 1,
            visitCount: data.visitCount,
            pageLoadTimestamp: visit.loadedAt,
            firstVisitTimestamp: data.firstVisitTimestamp || undefined,
            lastVisitTimestamp: data.lastVisitTimestamp || undefined,
            totalTimeOnPageMs: data.totalTimeOnPageMs + running,
            formStartCount: data.formStartCount || undefined,
            clickCount: visit.clicks || undefined,
            tabSwitchCount: visit.tabSwitches || undefined,
            pagesViewed: data.pagesViewed || undefined,
            daysToSignup: data.firstVisitTimestamp && data.firstVisitTimestamp <= now ? Math.floor((now - data.firstVisitTimestamp) / 86400000) : undefined,
            country: stored.country,
            region: stored.region,
            city: stored.city,
            timezone: stored.timezone || zone,
            isDisposableEmail: disposable,
            detailsAllowed: true,
        }), scope.precision));
    }

    /** The hidden input a signup form carries for the server's spam check (joinForm's HONEYPOT_FIELD). */
    var SIGNUP_TRAP = 'arc_website';

    /**
     * An input people never see or fill; a bot filling every input does, and the
     * server then quietly drops what it sent.
     */
    function addTrap(form, name) {
        if (form.querySelector('input[name="' + name + '"]')) return;
        var trap = document.createElement('input');
        trap.type = 'text';
        trap.name = name;
        trap.tabIndex = -1;
        trap.autocomplete = 'off';
        trap.setAttribute('aria-hidden', 'true');
        trap.style.cssText = 'position:absolute;left:-9999px;width:1px;height:1px;opacity:0;';
        form.appendChild(trap);
    }

    function trapValue(form, name) {
        var trap = form.querySelector('input[name="' + name + '"]');
        return trap ? trap.value : '';
    }

    function formValues(form) {
        var data = {};
        for (var i = 0; i < form.elements.length; i++) {
            var el = form.elements[i];
            if (!el.name || el.name === SIGNUP_TRAP || el.disabled || el.type === 'submit' || el.type === 'button') continue;
            if (el.type === 'checkbox') {
                if (el.checked) data[el.name] = data[el.name] ? data[el.name] + ', ' + el.value : el.value;
            } else if (el.type === 'radio') {
                if (el.checked) data[el.name] = el.value;
            } else {
                data[el.name] = el.value;
            }
        }
        return data;
    }

    function render(form, html) { form.innerHTML = html; }

    /**
     * Takes the form's own inputs out while a step shows, keeping them, and what was
     * typed in them, for showFields to put back.
     */
    function hideFields(form, state) {
        if (state.fields) return;
        var kept = document.createDocumentFragment();
        while (form.firstChild) kept.appendChild(form.firstChild);
        state.fields = kept;
    }

    /** Puts the form's own inputs back, as they were left. */
    function showFields(form, state) {
        if (!state.fields) return;
        form.innerHTML = '';
        form.appendChild(state.fields);
        state.fields = null;
    }

    /** The line in the form saying what went wrong ('' clears it), created on first use. */
    function formStatus(form, message) {
        var el = form.querySelector('[data-waitlist-status]');
        if (!el && !message) return;
        if (!el) {
            el = document.createElement('p');
            el.setAttribute('data-waitlist-status', '');
            el.setAttribute('role', 'alert');
            el.className = 'waitlist-form-error';
            el.style.cssText = 'color:#b42318;font-size:0.9rem;margin:0.5rem 0;';
            form.appendChild(el);
        }
        el.textContent = message;
        el.hidden = !message;
    }

    /** Back to the filled-in form after a failure, with the reason under it and the address focused. */
    function backToForm(form, state, message) {
        state.step = 'signup';
        showFields(form, state);
        formStatus(form, message);
        var emailInput = form.querySelector('[data-waitlist-email], [name="email"]');
        if (emailInput) emailInput.focus();
    }

    function loading(form, message) {
        render(form, '<div class="waitlist-loading"><div class="waitlist-spinner"></div><p>' + escapeHtml(message) + '</p></div>');
    }

    function inline(form, message, ok) {
        var el = form.querySelector('.waitlist-inline-message');
        if (el) el.innerHTML = '<span class="' + (ok ? 'waitlist-success-msg' : 'waitlist-error-msg') + '">' + escapeHtml(message) + '</span>';
    }

    var CARD = 'max-width:500px;margin:20px auto;padding:30px;border-radius:12px;background:#fff;box-shadow:0 4px 20px rgba(0,0,0,.1);font-family:sans-serif;text-align:center;border:1px solid #eaeaea;';
    var BUTTON = 'width:100%;padding:14px;background-color:#007bff;color:#fff;border:none;border-radius:8px;font-size:16px;font-weight:600;cursor:pointer;';
    var LINK = 'background:none;border:none;cursor:pointer;padding:0;font-size:14px;';
    var ICON = 'width:60px;height:60px;background-color:#4BB543;color:#fff;border-radius:50%;font-size:30px;margin:0 auto 20px;display:flex;align-items:center;justify-content:center;';

    /**
     * The form an id posts to, with its document. Only the default id is looked up
     * further, as the app does: an install whose default form predates it, under a
     * legacy id, keeps using that form instead of starting a new, empty one.
     * Resolves to { id, waitlist } (waitlist null when no such form exists yet).
     */
    function resolveForm(requested) {
        var read = function (id) { return readDoc('Waitlists/' + encodeURIComponent(id)).catch(function () { return null; }); };
        if (requested !== DEFAULT_FORM) return read(requested).then(function (waitlist) { return { id: requested, waitlist: waitlist }; });
        if (!defaultForm) {
            var candidates = [DEFAULT_FORM].concat(LEGACY_DEFAULT_FORMS);
            defaultForm = candidates.reduce(function (found, id) {
                return found.then(function (result) {
                    return result || read(id).then(function (waitlist) { return waitlist ? { id: id, waitlist: waitlist } : null; });
                });
            }, Promise.resolve(null)).then(function (result) { return result || { id: DEFAULT_FORM, waitlist: null }; });
        }
        return defaultForm;
    }

    function bindForm(form) {
        var requested = form.getAttribute('data-waitlist-id') || DEFAULT_FORM;
        var state = { step: 'signup', waitlistId: requested, fields: null, email: '', firstName: '' };
        addTrap(form, SIGNUP_TRAP);

        resolveForm(requested).then(function (found) {
            state.waitlistId = found.id;
            var waitlist = found.waitlist;
            if (!waitlist) {
                // The default form is created by the server on first use. Any other
                // form needs an admin to create it, so nothing is asked for.
                if (found.id !== DEFAULT_FORM && found.id !== 'default') return null;
                return call('ensureWaitlistExists', { waitlistId: found.id }).catch(function () { return null; });
            }
            if (waitlist.isActive === false) {
                form.style.position = 'relative';
                form.insertAdjacentHTML('beforeend', '<div class="waitlist-disabled-overlay" style="position:absolute;inset:0;background:rgba(255,255,255,.95);display:flex;align-items:center;justify-content:center;z-index:10;border-radius:12px;">'
                    + '<div style="text-align:center;padding:30px;"><div style="font-size:3rem;margin-bottom:15px;">🔒</div>'
                    + '<h3 style="color:#1a202c;margin:0 0 10px;font-size:1.5rem;font-weight:700;">' + escapeHtml(t('signup_closed_title', 'Waitlist Closed')) + '</h3>'
                    + '<p style="color:#64748b;margin:0;line-height:1.5;">' + escapeHtml(waitlist.disabledMessage || t('signup_closed_body', 'This waitlist is currently full. Please check back later for updates.')) + '</p></div></div>');
                state.closed = true;
            }
            state.otpEnabled = waitlist.otpEnabled !== false;
        }).catch(function () { /* a failed read leaves the form usable */ });

        form.addEventListener('submit', function (event) { submit(event, form, state); });
        form.addEventListener('focusin', trackFormStart);
    }

    function submit(event, form, state) {
        event.preventDefault();
        if (state.step !== 'signup' || state.closed) return;
        var data = formValues(form);
        var emailInput = form.querySelector('[data-waitlist-email], [name="email"]');
        var nameInput = form.querySelector('[data-waitlist-name], [name="firstName"], [name="name"]');
        var sourceInput = form.querySelector('[data-waitlist-source], [name="source"]');
        if (!emailInput || !emailInput.value.trim()) {
            formStatus(form, t('signup_email_required', 'Email is required'));
            if (emailInput) emailInput.focus();
            return;
        }
        formStatus(form, '');

        state.email = emailInput.value.trim().toLowerCase();
        state.firstName = (nameInput && nameInput.value.trim()) || firstNameFrom(state.email);
        var source = (sourceInput && sourceInput.value) || 'direct';
        var request = {
            waitlistId: state.waitlistId,
            email: state.email,
            firstName: state.firstName,
            source: source,
            formData: data,
            origin: location.origin,
        };
        request[SIGNUP_TRAP] = trapValue(form, SIGNUP_TRAP);
        state.step = 'joining';
        hideFields(form, state);
        loading(form, t('signup_loading', 'Signing you up...'));

        var details = appVisits()
            ? appVisits().collect(state.email).catch(function () { return {}; })
            : placeReady().then(function () { return signupMetadata(state.email); });
        details.then(function (metadata) {
            request.signupMetadata = metadata;
            return call('joinForm', request);
        }).then(function (joined) {
            // A sealed, short-lived ticket, never the member id: the later steps take it.
            state.ticket = joined && joined.ticket;
            return Promise.all([
                call('requestFormOtp', { waitlistId: state.waitlistId, ticket: state.ticket }).catch(function () { return null; }),
                readDoc('Settings/email_status').catch(function () { return null; }),
            ]);
        }).then(function (results) {
            var emailOn = !!(results[1] && results[1].isEnabled);
            if (!emailOn || state.otpEnabled === false) return confirm(form, state);
            state.step = 'verify';
            showVerify(form, state);
        }).catch(function (error) {
            backToForm(form, state, formError(error, t('signup_failed', 'Failed to sign up. Please try again.'), 'join'));
        });
    }

    /** Completes a signup whose code was checked, or that needed none. */
    function confirm(form, state) {
        loading(form, t('signup_verifying', 'Verifying...'));
        return call('finalizeFormSignup', { waitlistId: state.waitlistId, ticket: state.ticket })
            .then(function (finalized) {
                state.existing = !!finalized.alreadyConfirmed;
                state.step = state.existing ? 'existing-user' : 'success';
                if (state.existing) showExisting(form, state);
                else showSuccess(form, state);
            })
            .catch(function (error) {
                backToForm(form, state, formError(error, t('signup_verify_failed', 'Verification failed. Please try again.')));
            });
    }

    function showVerify(form, state) {
        render(form, '<div class="waitlist-verify-step" style="' + CARD + '">'
            + '<h3 style="margin-top:0;color:#1a1a1a;font-size:24px;font-weight:700;">' + escapeHtml(t('signup_check_email', 'Check your email')) + '</h3>'
            + '<p style="color:#666;line-height:1.5;font-size:15px;margin-bottom:25px;">' + escapeHtml(t('signup_code_sent_to', 'We sent a 6-digit verification code to')) + '<br><strong style="color:#1a1a1a;">' + escapeHtml(state.email) + '</strong></p>'
            + '<div style="margin-bottom:15px;"><input type="text" class="waitlist-otp-input" placeholder="000000" maxlength="6" autocomplete="one-time-code" inputmode="numeric" pattern="[0-9]*" style="width:100%;padding:12px;font-size:24px;letter-spacing:8px;text-align:center;border:2px solid #ddd;border-radius:8px;box-sizing:border-box;"></div>'
            + '<div class="waitlist-inline-message" style="margin-bottom:15px;color:#d93025;font-size:13px;min-height:18px;"></div>'
            + '<button type="button" class="waitlist-verify-btn" style="' + BUTTON + '">' + escapeHtml(t('signup_verify_button', 'Verify your email')) + '</button>'
            + '<div style="margin-top:20px;font-size:14px;display:flex;align-items:center;justify-content:center;gap:10px;">'
            + '<button type="button" class="waitlist-resend-btn" style="' + LINK + 'color:#007bff;text-decoration:underline;">' + escapeHtml(t('signup_resend', 'Resend code')) + '</button><span style="color:#ccc;">|</span>'
            + '<button type="button" class="waitlist-back-btn" style="' + LINK + 'color:#666;">' + escapeHtml(t('signup_change_email', 'Change email')) + '</button></div></div>');

        var otp = form.querySelector('.waitlist-otp-input');
        form.querySelector('.waitlist-verify-btn').addEventListener('click', function () {
            var code = (otp.value || '').trim();
            if (!/^\d{6}$/.test(code)) return inline(form, t('signup_code_format', 'Please enter a 6-digit code'));
            loading(form, t('signup_verifying', 'Verifying...'));
            call('verifyFormOtp', { waitlistId: state.waitlistId, ticket: state.ticket, code: code }).then(function (result) {
                if (!result || !result.verified) throw new Error(t('signup_code_invalid', 'Invalid or expired code'));
                return confirm(form, state);
            }).catch(function (error) {
                showVerify(form, state);
                inline(form, formError(error, t('signup_code_invalid', 'Invalid or expired code'), 'verify'));
            });
        });
        form.querySelector('.waitlist-resend-btn').addEventListener('click', function () {
            call('requestFormOtp', { waitlistId: state.waitlistId, ticket: state.ticket })
                .then(function () { inline(form, t('signup_code_resent', 'New code sent to your email!'), true); })
                .catch(function (error) { inline(form, formError(error, t('signup_resend_failed', 'Failed to resend code'))); });
        });
        form.querySelector('.waitlist-back-btn').addEventListener('click', function () { reset(form, state); });
        if (otp) otp.focus();
    }

    /**
     * The form's own wording for a panel, from a data attribute on the form
     * element, with {email} and {name} filled in. Single braces, because a content
     * template empties every {{ … }} its item does not fill when it is published;
     * {{ email }} still works where it survives. Empty when the form has none.
     */
    function formText(form, attribute, state) {
        var text = form.getAttribute(attribute);
        if (!text || !text.trim()) return '';
        return text.replace(/\{\{\s*(\w+)\s*\}\}|\{(\w+)\}/g, function (match, double, single) {
            var name = double || single;
            if (name === 'email') return state.email;
            if (name === 'name') return state.firstName;
            return match;
        });
    }

    /** A tick, a title and one line: what a finished signup shows. */
    function showDone(form, stepClass, title, text) {
        render(form, '<div class="' + stepClass + '" style="' + CARD + '">'
            + '<div class="waitlist-success-icon" style="' + ICON + '">✓</div>'
            + '<h3 class="waitlist-success-title" style="margin:0 0 10px;font-size:24px;color:#1a1a1a;">' + escapeHtml(title) + '</h3>'
            + '<p class="waitlist-success-text" style="margin:0;font-size:16px;line-height:1.5;color:#666;overflow-wrap:anywhere;">' + escapeHtml(text) + '</p></div>');
    }

    function showSuccess(form, state) {
        var params = { email: state.email, name: state.firstName };
        showDone(form, 'waitlist-success-step',
            formText(form, 'data-waitlist-success-title', state) || t('signup_on_list', 'You\'re on the list!'),
            formText(form, 'data-waitlist-success-text', state) || t('signup_success_text', 'We\'ll be in touch at {{ email }}.', params));
    }

    /** Someone already on the list. */
    function showExisting(form, state) {
        var params = { email: state.email, name: state.firstName };
        showDone(form, 'waitlist-existing-step',
            formText(form, 'data-waitlist-existing-title', state)
                || (state.firstName ? t('signup_welcome_back_name', 'Welcome back, {{ name }}!', params) : t('signup_welcome_back', 'Welcome back!')),
            formText(form, 'data-waitlist-existing-text', state) || t('signup_already', 'You\'re already on the list.', params));
    }

    /** "Change email": the form again, as it was filled in. */
    function reset(form, state) {
        backToForm(form, state, '');
    }

    // ─── Counts ────────────────────────────────────────────────────────────

    function updateCounts() {
        var cache = {};
        Array.prototype.forEach.call(document.querySelectorAll('[data-waitlist-count]'), function (el) {
            var id = el.getAttribute('data-waitlist-count');
            if (!id) {
                var form = (el.closest('section') || document).querySelector('form[data-waitlist-id]') || document.querySelector('form[data-waitlist-id]');
                id = (form && form.getAttribute('data-waitlist-id')) || DEFAULT_FORM;
            }
            cache[id] = cache[id] || resolveForm(id);
            cache[id].then(function (found) {
                var count = Number((found.waitlist && found.waitlist.totalSignups) || 0);
                el.classList.remove('arc-skeleton');
                el.textContent = String(count);
                var bar = el.closest('section') && el.closest('section').querySelector('.fc-progress-fill');
                if (bar) bar.style.width = Math.min(count, 100) + '%';
            });
        });
    }

    // ─── Installable app ───────────────────────────────────────────────────

    var site = window.arcSite = window.arcSite || {};
    var deferredPrompt = null;
    site.canInstall = false;
    site.install = function () {
        if (!deferredPrompt) return Promise.resolve(false);
        var prompt = deferredPrompt;
        deferredPrompt = null;
        prompt.prompt();
        return prompt.userChoice.then(function (choice) { return choice && choice.outcome === 'accepted'; });
    };

    function setupInstall() {
        if (!document.querySelector('link[rel="manifest"]')) return;
        if ('serviceWorker' in navigator) {
            navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(function () { /* the page still works */ });
        }
        window.addEventListener('beforeinstallprompt', function (event) {
            event.preventDefault();
            deferredPrompt = event;
            site.canInstall = true;
            Array.prototype.forEach.call(document.querySelectorAll('[data-arc-install]'), function (button) {
                button.hidden = false;
            });
            document.dispatchEvent(new CustomEvent('arcsite:installable'));
        });
        document.addEventListener('click', function (event) {
            var button = event.target.closest && event.target.closest('[data-arc-install]');
            if (button) { event.preventDefault(); site.install(); }
        });
    }

    // ─── Signed in ─────────────────────────────────────────────────────────

    function applySignedIn() {
        var signedIn = false;
        try { signedIn = localStorage.getItem(SIGNED_IN_KEY) === '1'; } catch (e) { /* storage off */ }
        site.signedIn = signedIn;
        document.documentElement.classList.toggle('arc-signed-in', signedIn);
        Array.prototype.forEach.call(document.querySelectorAll('[data-arc-signed-in]'), function (el) { el.hidden = !signedIn; });
        Array.prototype.forEach.call(document.querySelectorAll('[data-arc-signed-out]'), function (el) { el.hidden = signedIn; });
    }

    // ─── Contact forms ─────────────────────────────────────────────────────

    var CONTACT_FIELDS = ['name', 'email', 'phone', 'subject', 'message'];
    var EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

    /** A line under the form for what went wrong, created on first use. */
    function contactStatus(form, message) {
        var el = form.querySelector('[data-contact-status]');
        if (!el) {
            el = document.createElement('p');
            el.setAttribute('data-contact-status', '');
            el.setAttribute('role', 'alert');
            el.className = 'arc-contact-error';
            el.style.cssText = 'color:#b42318;font-size:0.9rem;margin:0.5rem 0;';
            form.appendChild(el);
        }
        el.textContent = message;
    }

    function bindContactForm(form) {
        if (form.hasAttribute('data-arc-bound')) return;
        form.setAttribute('data-arc-bound', '');
        addTrap(form, 'website');
        form.addEventListener('submit', function (event) {
            event.preventDefault();
            sendContact(form);
        });
    }

    function sendContact(form) {
        var data = {
            page: location.pathname,
            lang: document.documentElement.lang || '',
            elapsedMs: Date.now() - visit.loadedAt,
            website: form.elements.namedItem('website') ? form.elements.namedItem('website').value : '',
        };
        CONTACT_FIELDS.forEach(function (name) {
            var input = form.elements.namedItem(name);
            if (input && typeof input.value === 'string') data[name] = input.value.trim();
        });
        if (!data.email || !EMAIL_PATTERN.test(data.email)) {
            contactStatus(form, t('contact_invalid_email', 'Please enter a valid email address.'));
            if (form.elements.namedItem('email')) form.elements.namedItem('email').focus();
            return;
        }
        if (!data.message) {
            contactStatus(form, t('contact_no_message', 'Please write a message.'));
            if (form.elements.namedItem('message')) form.elements.namedItem('message').focus();
            return;
        }

        var button = form.querySelector('button[type="submit"], input[type="submit"], button:not([type])');
        var label = button ? (button.tagName === 'INPUT' ? button.value : button.textContent) : '';
        var setButton = function (text, busy) {
            if (!button) return;
            button.disabled = busy;
            if (button.tagName === 'INPUT') button.value = text; else button.textContent = text;
        };
        setButton(t('contact_sending', 'Sending...'), true);

        call('submitContactMessage', data).then(function () {
            render(form, '<p class="arc-contact-sent" role="status" style="margin:0;">'
                + escapeHtml(t('contact_sent', 'Thank you. Your message is on its way, and we will reply soon.')) + '</p>');
        }).catch(function (error) {
            setButton(label, false);
            contactStatus(form, error.code === 'RESOURCE_EXHAUSTED'
                ? t('contact_too_many', 'You have sent several messages already. Please try again in an hour.')
                : error.code === 'INVALID_ARGUMENT'
                    ? t('contact_invalid', 'Please check your email address and message, then send again.')
                    : t('contact_error', 'Your message could not be sent. Please try again.'));
        });
    }

    // ─── Setup ─────────────────────────────────────────────────────────────

    /**
     * The same rule as the app (onboarding-setup.service.ts): a fresh install sends
     * everyone to the wizard, an unfinished one only someone signed in (who may be
     * the person running it; the wizard tells anyone else).
     */
    function checkSetup() {
        if (!config.setup || !config.project || new URLSearchParams(location.search).has('debug')) return;
        readDoc('Settings/onboarding_status').then(function (status) {
            var pending = status
                ? status.completed !== true && site.signedIn
                : config.setup === 'first-run';
            if (pending) site._internal.redirect('/onboarding');
        }).catch(function () { /* cannot tell: stay */ });
    }

    // ─── Admin strip ───────────────────────────────────────────────────────

    var EDITOR_STRIP_KEY = 'arc_editor_strip';
    /** Where the close button used to keep the strip hidden for the whole tab: cleared on start. */
    var OLD_STRIP_HIDDEN_KEY = 'arc_editor_strip_hidden';
    var STRIP_ID = 'arc-editor-strip';

    /** The page's arc-entry value: '{type}/{id}', '{type}', 'home', 'p/{name}', or ''. */
    function pageEntry() {
        var meta = document.querySelector('meta[name="arc-entry"]');
        return ((meta && meta.getAttribute('content')) || '').trim();
    }

    /** A static page whose file marks areas editors can change (VE-D56). */
    function pageEditable() {
        var meta = document.querySelector('meta[name="arc-entry"]');
        return !!meta && meta.hasAttribute('data-arc-editable');
    }

    /**
     * A strip string in the page's language: on a page the app draws, the strings it
     * hands the strip (drawEditorStrip), English where they have none, since the page's
     * language may have changed since the script tag was written; elsewhere the ones
     * publishing put on the script tag.
     */
    function stripT(key, english) {
        var given = site.stripStrings;
        if (!given) return t(key, english);
        return typeof given[key] === 'string' && given[key] ? given[key] : english;
    }

    /** A path's parts, the last without .html: what a page's own address ends in. */
    function pathParts(path) {
        var parts = String(path || '').split('/').filter(Boolean).map(function (part) {
            try { return decodeURIComponent(part); } catch (e) { return part; }
        });
        if (parts.length) parts[parts.length - 1] = parts[parts.length - 1].replace(/\.html$/, '');
        return parts;
    }

    /**
     * The strip's links for a page (VE-D13): a content page is edited on the
     * page, a list page too, where an entry of its type is added as well (VE-D65);
     * every page leads back to the admin, to the type's entries when the page has a type.
     *
     * `home` and `p/{name}` also fit a type slugged `home` or `p` (its list page, its
     * entries): the page's own address tells them apart (VE3.11). A type's list page
     * is at `/home`, never the home page; an entry of a type `p` is at `/p/{URL slug}`,
     * which is not its id, where a static page's address ends in its name.
     *
     * The home page always offers Edit home page; a static page offers Edit this
     * page only when its file marks something editors can change (`data-arc-editable`
     * on the meta). Both open the page's Visual Editor, and on both kinds of page
     * Back to admin goes to More Pages (VE-D56).
     */
    function stripLinks(entry, path, editable) {
        var enc = encodeURIComponent;
        var links = [];
        var type = '';
        var parts = entry.split('/');
        var where = pathParts(path === undefined ? location.pathname : path);
        var at = where.length ? where[where.length - 1] : '';
        var homePage = entry === 'home' && at !== 'home';
        var entryOfP = parts.length === 2 && parts[0] === 'p' && where[where.length - 2] === 'p' && at !== parts[1];
        var staticPage = parts.length === 2 && parts[0] === 'p' && !entryOfP;
        var morePages = false;
        if (!entry) {
            // Nothing to edit: only the way back.
        } else if (homePage) {
            morePages = true;
            links.push({ name: 'edit', text: stripT('strip_edit_home', 'Edit home page'), href: '/admin/edit-page/home' });
        } else if (staticPage) {
            morePages = true;
            var marked = editable === undefined ? pageEditable() : editable;
            if (marked) {
                links.push({ name: 'edit', text: stripT('strip_edit', 'Edit this page'), href: '/admin/edit-page/p/' + enc(parts[1]) });
            }
        } else if (parts.length === 2 && parts[0] && parts[1]) {
            type = parts[0];
            links.push({ name: 'edit', text: stripT('strip_edit', 'Edit this page'), href: '/admin/edit/' + enc(type) + '/' + enc(parts[1]) });
        } else if (parts.length === 1) {
            type = parts[0];
            // The list page itself in its Visual Editor: its words, its cards and its search words (VE-D65).
            links.push({ name: 'edit', text: stripT('strip_edit', 'Edit this page'), href: '/admin/edit-page/list/' + enc(type) });
            // A list page's entries have pages: a new one starts on its page, in the Visual Editor.
            links.push({ name: 'add', text: stripT('strip_add', 'Add new'), href: '/admin/edit/' + enc(type) + '/new' });
        }
        var back = morePages ? '/admin/more-pages' : type ? '/admin/contents/' + enc(type) : '/admin';
        links.push({ name: 'admin', text: stripT('strip_admin', 'Back to admin'), href: back });
        return links;
    }

    /** Whether the page names what it is: the strip shows only on a page that does. */
    function hasEntry() {
        return !!document.querySelector('meta[name="arc-entry"]');
    }

    function stripWanted() {
        var on = false;
        try { on = localStorage.getItem(EDITOR_STRIP_KEY) === '1'; } catch (e) { /* storage off */ }
        // Never inside the admin's own preview and edit screens, or any frame.
        var framed = false;
        try { framed = window.self !== window.top; } catch (e) { framed = true; }
        // Closed on this page load: kept on window.arcSite, which every copy of this script shares.
        return on && !site.stripClosed && !framed && hasEntry() && !/^\/admin(\/|$)/.test(location.pathname);
    }

    /** The strip's height: the page is pushed down by this much. */
    var STRIP_HEIGHT = 40;
    var PUSH_ID = 'arc-editor-strip-push';
    /** Marks a header the strip moved down, holding its own inline top to put back. */
    var PUSHED_ATTR = 'data-arc-strip-top';

    var STRIP_CSS = ':host{all:initial;position:fixed;z-index:2147483000;top:0;left:0;right:0;height:' + STRIP_HEIGHT + 'px;}'
        + '@media print{:host{display:none !important;}}'
        + '.bar{box-sizing:border-box;height:100%;display:flex;align-items:center;gap:8px;padding:0 12px;background:#1f2937;color:#f9fafb;'
        + 'box-shadow:0 1px 4px rgba(0,0,0,.25);font:500 13px/1.4 system-ui,-apple-system,"Segoe UI",sans-serif;white-space:nowrap;overflow-x:auto;scrollbar-width:none;}'
        + 'a,button{font:inherit;color:inherit;text-decoration:none;border:0;background:transparent;cursor:pointer;'
        + 'padding:4px 12px;border-radius:6px;margin:0;line-height:1.4;}'
        + 'a:hover,button:hover{background:#374151;}'
        + 'a:focus-visible,button:focus-visible{outline:2px solid #f9fafb;outline-offset:1px;}'
        + '.space{flex:1 1 auto;}'
        + 'a.edit,a.add{background:#f9fafb;color:#1f2937;font-weight:600;}a.edit:hover,a.add:hover{background:#e5e7eb;}'
        + 'a.admin::before{content:"\\2039";margin-right:6px;}'
        + 'button.close{padding:4px 10px;font-size:16px;line-height:1.2;}';

    /** Draws, or redraws, the strip's links for the page as it is now. */
    function fillStrip(root) {
        var entry = pageEntry();
        // The same page in the same words: the links stay, so a press that drew them again never loses its click.
        var drawn = entry + '|' + pageEditable() + '|' + location.pathname + '|' + JSON.stringify(site.stripStrings || {});
        if (root.host && root.host.getAttribute('data-entry') === drawn && root.querySelector('a')) return;
        if (root.host) root.host.setAttribute('data-entry', drawn);
        var bar = root.querySelector('.bar');
        bar.innerHTML = '';
        bar.setAttribute('aria-label', stripT('strip_label', 'Editing'));
        var links = stripLinks(entry);
        // Back to admin on the left, where a way back is looked for; the page's own action on the right.
        var add = function (link) {
            var a = document.createElement('a');
            a.href = link.href;
            a.className = link.name;
            a.setAttribute('data-arc-strip', link.name);
            a.textContent = link.text;
            bar.appendChild(a);
        };
        links.filter(function (link) { return link.name === 'admin'; }).forEach(add);
        var space = document.createElement('span');
        space.className = 'space';
        bar.appendChild(space);
        links.filter(function (link) { return link.name !== 'admin'; }).forEach(add);
        var close = document.createElement('button');
        close.type = 'button';
        close.className = 'close';
        close.setAttribute('data-arc-strip', 'close');
        close.setAttribute('aria-label', stripT('strip_close', 'Hide for now'));
        close.title = stripT('strip_close', 'Hide for now');
        close.textContent = '×';
        close.addEventListener('click', function () {
            site.stripClosed = true;
            removeStrip();
        });
        bar.appendChild(close);
    }

    /**
     * Moves down a header pinned to the top of the window (position fixed or
     * sticky, top 0), so the strip does not cover it. Read again as the page
     * scrolls, for a header that only pins once scrolled. Only what is under the
     * strip is looked at (a sticky part inside its own scroll box never is); a
     * box as tall as the window (an open menu, a lightbox) is left alone; and an
     * element that stops being pinned gets its own top back (review M9).
     */
    function pushPinned() {
        if (!document.body) return;
        Array.prototype.forEach.call(document.querySelectorAll('[' + PUSHED_ATTR + ']'), function (el) {
            var position = getComputedStyle(el).position;
            if (position !== 'fixed' && position !== 'sticky') unpush(el);
        });
        var candidates = underStrip();
        for (var i = 0; i < candidates.length; i++) {
            var el = candidates[i];
            if (el.id === STRIP_ID || el.hasAttribute(PUSHED_ATTR) || (el.closest && el.closest('#' + STRIP_ID))) continue;
            var style = getComputedStyle(el);
            if (style.position !== 'fixed' && style.position !== 'sticky') continue;
            if (Math.abs(parseFloat(style.top)) > 1 || isNaN(parseFloat(style.top))) continue;
            if (window.innerHeight && el.getBoundingClientRect().height >= window.innerHeight - 1) continue;
            el.setAttribute(PUSHED_ATTR, el.style.getPropertyValue('top') + '|' + el.style.getPropertyPriority('top'));
            el.style.setProperty('top', STRIP_HEIGHT + 'px', 'important');
        }
    }

    /**
     * The elements under the strip, at a few points across it; a browser that cannot
     * say (or a page not laid out) gets every element, as before.
     */
    function underStrip() {
        if (typeof document.elementsFromPoint !== 'function' || !window.innerWidth) {
            return document.body.getElementsByTagName('*');
        }
        var found = [];
        var xs = [8, window.innerWidth / 2, window.innerWidth - 8];
        for (var i = 0; i < xs.length; i++) {
            var at = document.elementsFromPoint(xs[i], 1) || [];
            for (var j = 0; j < at.length; j++) if (found.indexOf(at[j]) < 0) found.push(at[j]);
        }
        return found;
    }

    function unpush(el) {
        var was = (el.getAttribute(PUSHED_ATTR) || '|').split('|');
        el.removeAttribute(PUSHED_ATTR);
        if (was[0]) el.style.setProperty('top', was[0], was[1] || '');
        else el.style.removeProperty('top');
    }

    var pinTimer = null;
    function onScrollPinned() {
        if (pinTimer) return;
        pinTimer = setTimeout(function () {
            pinTimer = null;
            // Another copy of this script (the app runs one per page with forms) may have
            // taken the strip away: this copy's listeners go with it.
            if (!document.getElementById(STRIP_ID)) {
                window.removeEventListener('scroll', onScrollPinned);
                window.removeEventListener('resize', onScrollPinned);
                return;
            }
            pushPinned();
        }, 150);
    }

    function pushPage(on) {
        var style = document.getElementById(PUSH_ID);
        if (on) {
            if (!style) {
                style = document.createElement('style');
                style.id = PUSH_ID;
                style.textContent = 'html{margin-top:' + STRIP_HEIGHT + 'px !important;scroll-padding-top:' + STRIP_HEIGHT + 'px;'
                    + '--arc-strip-height:' + STRIP_HEIGHT + 'px;}@media print{html{margin-top:0 !important;}}';
                (document.head || document.documentElement).appendChild(style);
                window.addEventListener('scroll', onScrollPinned, { passive: true });
                window.addEventListener('resize', onScrollPinned);
            }
            pushPinned();
            return;
        }
        if (style) style.remove();
        window.removeEventListener('scroll', onScrollPinned);
        window.removeEventListener('resize', onScrollPinned);
        Array.prototype.forEach.call(document.querySelectorAll('[' + PUSHED_ATTR + ']'), unpush);
    }

    function removeStrip() {
        var host = document.getElementById(STRIP_ID);
        if (host) host.remove();
        pushPage(false);
    }

    /**
     * Draws the strip for the page as it is now, follows a page the app moved to, or
     * takes it away. The app passes its strings for the page's language (`strip_*`).
     */
    function drawEditorStrip(strings) {
        if (strings && typeof strings === 'object') site.stripStrings = strings;
        var old = document.getElementById(STRIP_ID);
        if (!stripWanted()) {
            removeStrip();
            return;
        }
        if (old && old.shadowRoot) {
            fillStrip(old.shadowRoot);
            pushPage(true);
            return;
        }
        if (!document.body || typeof document.body.attachShadow !== 'function') return;
        var host = document.createElement('div');
        host.id = STRIP_ID;
        var root = host.attachShadow({ mode: 'open' });
        var style = document.createElement('style');
        style.textContent = STRIP_CSS;
        var bar = document.createElement('nav');
        bar.className = 'bar';
        root.appendChild(style);
        root.appendChild(bar);
        // First in the page, as it is first on the screen: Tab reaches it before the page's own links.
        document.body.insertBefore(host, document.body.firstChild);
        fillStrip(root);
        pushPage(true);
        // A page the app draws can change without a reload: the links follow it.
        host.addEventListener('pointerenter', function () { fillStrip(root); });
    }

    // ─── Start ─────────────────────────────────────────────────────────────

    function start() {
        try { sessionStorage.removeItem(OLD_STRIP_HIDDEN_KEY); } catch (e) { /* storage off */ }
        if (config.parts === 'strip') {
            drawEditorStrip();
            return;
        }
        try { localStorage.removeItem(OLD_REFERRAL_KEY); } catch (e) { /* storage off */ }
        applySignedIn();
        drawEditorStrip();
        checkSetup();
        setupInstall();
        var forms = document.querySelectorAll('form[data-waitlist-form]');
        if (config.functions && forms.length) Array.prototype.forEach.call(forms, bindForm);
        // Visit details on every page, not only pages with a form, as consent allows,
        // unless the app draws this page and tracks the visit itself.
        // The support scope tracks nothing and keeps nothing (docs/features/visit-details.html#scope).
        if (!appVisits()) Promise.all([trackingAllowed(), readSiteUsage()]).then(function (results) {
            visit.allowed = results[0];
            visit.lookup = locationLookup(results[1]);
            visit.scope = visitScope(results[1]);
            if (visit.scope.scope === 'support') {
                visit.allowed = false;
                forgetHistory();
                // A form started before the settings arrived still gets its place.
                if (visit.formStarted && visit.lookup.on && visit.scope.groups.indexOf('place') !== -1) lookUpPlace(visit.lookup, false);
                return;
            }
            if (!visit.allowed) return;
            startTracking();
            if (visit.lookup.on) lookUpPlace(visit.lookup, true);
        });
        var contactForms = document.querySelectorAll('form[data-arc-contact-form]');
        if (config.functions) Array.prototype.forEach.call(contactForms, bindContactForm);
        if (config.project) updateCounts();
    }

    site.drawEditorStrip = drawEditorStrip;

    site._internal = {
        call: call, readDoc: readDoc, plain: plain, signupMetadata: signupMetadata, trackFormStart: trackFormStart, placeReady: placeReady,
        stripLinks: stripLinks, drawEditorStrip: drawEditorStrip,
        redirect: function (url) { location.replace(url); },
    };

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
    else start();
})();
