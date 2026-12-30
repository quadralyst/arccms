/**
 * Arc CMS's admin menu as data (docs/app/admin-menu.html), read by the side menu
 * (src/shared/components/side-navbar/side-navbar.component.ts), which adds the content
 * types, the signup forms, the app's items and changes, and the separators.
 */
import { isOn } from '../features/features';
import { menuIds, type MenuItem } from './menu';
import type { NavLocks } from './nav-changes';

const ADMIN = 'admin';
const USER = 'user';

/** The items in their order, Dashboard, Forms, Media and Private files first: the menu puts the forms' groups after Forms and Content after Private files. */
export function coreAdminItems(): MenuItem[] {
    return [
        { id: 'dashboard', icon: 'fa-solid fa-gauge-high', label: 'Dashboard', labelKey: 'admin.nav.dashboard', route: '/admin/dashboard', allowRoles: [ADMIN] },
        // Shown as "Forms" (U3, RF5). Route, id and collection unchanged: label only.
        { id: 'signup-forms', icon: 'fa-solid fa-list-alt', label: 'Forms', labelKey: 'admin.nav.signup_forms', route: '/admin/waitlists', allowRoles: [ADMIN], feature: 'forms' },
        { id: 'media', icon: 'fa-solid fa-images', label: 'Media', labelKey: 'admin.nav.media_manager', route: '/admin/media', allowRoles: [ADMIN] },
        // Admins only. An app's menu changes can show it to another role, but the page and its functions let in admins only.
        { id: 'private-files', icon: 'fa-solid fa-lock', label: 'Private files', labelKey: 'admin.nav.private_files', route: '/admin/private-files', allowRoles: [ADMIN] },
        { id: 'users', icon: 'fa-solid fa-users', label: 'Users', labelKey: 'admin.nav.users', route: '/admin/users', allowRoles: [ADMIN] },
        {
            id: 'audience',
            icon: 'fa-solid fa-address-book',
            label: 'Audience',
            labelKey: 'admin.nav.audience',
            allowRoles: [ADMIN],
            feature: 'audience',
            subItems: [
                { id: 'contacts', label: 'Contacts', labelKey: 'admin.nav.contacts', route: '/admin/contacts', icon: 'fa-solid fa-user-group' },
                { id: 'lists', label: 'Lists', labelKey: 'admin.nav.lists', route: '/admin/lists', icon: 'fa-solid fa-rectangle-list' },
                { id: 'contact-tags', label: 'Tags', labelKey: 'admin.nav.tags', route: '/admin/contact-tags', icon: 'fa-solid fa-tags' },
                { id: 'contact-fields', label: 'Fields', labelKey: 'admin.nav.fields', route: '/admin/contact-fields', icon: 'fa-solid fa-table-columns' },
                { id: 'app-users', label: 'App users', labelKey: 'admin.nav.app_users', route: '/admin/app-users', icon: 'fa-solid fa-mobile-screen' },
            ],
        },
        {
            id: 'email',
            icon: 'fa-solid fa-palette',
            label: 'Email + SMS',
            // Without SMS the group is only email, and says so.
            labelKey: isOn('sms') ? 'admin.nav.email' : 'admin.nav.email_only',
            allowRoles: [ADMIN],
            subItems: [
                { id: 'brand-kit', label: 'Brand kit', labelKey: 'admin.nav.brand_kit', route: '/admin/email/brand-kit', icon: 'fa-solid fa-palette' },
                { id: 'composer', label: 'Composer', labelKey: 'admin.nav.composer', route: '/admin/email/composer', icon: 'fa-solid fa-pen-ruler' },
                { id: 'broadcasts', label: 'Broadcasts', labelKey: 'admin.nav.broadcasts', route: '/admin/email/broadcasts', icon: 'fa-solid fa-tower-broadcast', feature: 'email-marketing' },
                { id: 'drip-campaigns', label: 'Drip campaigns', labelKey: 'admin.nav.drip_campaigns', route: '/admin/email/drip-campaigns', icon: 'fa-solid fa-droplet', feature: 'email-marketing' },
                { id: 'announcements', label: 'Announcements', labelKey: 'admin.nav.announcements', route: '/admin/email/announcements', icon: 'fa-solid fa-bullhorn', feature: 'email-marketing' },
                { id: 'email-logs', label: 'Email logs', labelKey: 'admin.nav.email_logs', route: '/admin/email-logs', icon: 'fa-solid fa-envelope-open-text' },
                { id: 'sms-logs', label: 'SMS logs', labelKey: 'admin.nav.sms_logs', route: '/admin/sms-logs', icon: 'fa-solid fa-comment-sms', feature: 'sms' },
            ],
        },
        { id: 'feedback', icon: 'fa-solid fa-comment-dots', label: 'Feedback', labelKey: 'admin.nav.feedback', route: '/admin/feedback', allowRoles: [ADMIN] },
        { id: 'messages', icon: 'fa-solid fa-envelope', label: 'Messages', labelKey: 'admin.nav.messages', route: '/admin/messages', allowRoles: [ADMIN], feature: 'contact' },
        { id: 'referrals', icon: 'fa-solid fa-gift', label: 'Referrals', labelKey: 'admin.nav.referrals', route: '/admin/referrals', allowRoles: [ADMIN], feature: 'referrals' },
        { id: 'products', icon: 'fa-solid fa-box-open', label: 'Products', labelKey: 'admin.nav.products', route: '/admin/products', allowRoles: [ADMIN], feature: 'payments' },
        { id: 'transactions', icon: 'fa-solid fa-receipt', label: 'Transactions', labelKey: 'admin.nav.transactions', route: '/admin/transactions', allowRoles: [ADMIN], feature: 'payments' },
        { id: 'free-plans', icon: 'fa-solid fa-hand-holding-heart', label: 'Free plans', labelKey: 'admin.nav.free_plans', route: '/admin/free-plans', allowRoles: [ADMIN], feature: 'payments' },
        {
            id: 'data',
            icon: 'fa-solid fa-database',
            label: 'Data',
            labelKey: 'admin.nav.data',
            allowRoles: [ADMIN],
            feature: 'data',
            subItems: [
                { id: 'export-data', label: 'Export data', labelKey: 'admin.nav.export_data', route: '/admin/data/export-data', icon: 'fa-solid fa-file-export' },
                { id: 'import-data', label: 'Import data', labelKey: 'admin.nav.import_data', route: '/admin/data/import-data', icon: 'fa-solid fa-file-import' },
                { id: 'export-files', label: 'Export files', labelKey: 'admin.nav.export_files', route: '/admin/data/export-files', icon: 'fa-solid fa-cloud-arrow-down' },
                { id: 'import-files', label: 'Import files', labelKey: 'admin.nav.import_files', route: '/admin/data/import-files', icon: 'fa-solid fa-cloud-arrow-up' },
            ],
        },
        { id: 'profile', icon: 'fa-solid fa-user', label: 'Profile', labelKey: 'admin.nav.profile', route: '/admin/profile', allowRoles: [ADMIN, USER] },
        // Settings opens on one of its sections (/admin/settings/site): marked there too.
        { id: 'settings', icon: 'fa-solid fa-gear', label: 'Settings', labelKey: 'admin.nav.settings', route: '/admin/settings', allowRoles: [ADMIN], activeOnChildPages: true },
        { id: 'about', icon: 'fa-solid fa-circle-info', label: 'About', labelKey: 'admin.nav.about', externalUrl: 'https://arccms.com', allowRoles: [ADMIN, USER] },
        { id: 'logout', icon: 'fa-solid fa-right-from-bracket', label: 'Sign out', labelKey: 'admin.nav.logout', route: '', allowRoles: [ADMIN, USER] },
    ];
}

/** The Content group: Content types, More Pages and Authors, then a link per content type (`typeLinks`). */
export function adminContentGroup(typeLinks: MenuItem[] = []): MenuItem {
    return {
        id: 'content',
        icon: 'fa-solid fa-layer-group',
        label: 'Content',
        labelKey: 'admin.nav.content',
        allowRoles: [ADMIN],
        feature: 'content',
        subItems: [
            { id: 'content-types', label: 'Content types', labelKey: 'admin.nav.content_types', route: '/admin/contents/content-types', icon: 'fa-solid fa-newspaper' },
            // The home page and the static pages editors can change (VE-D48).
            { id: 'more-pages', label: 'More Pages', labelKey: 'admin.nav.more_pages', route: '/admin/more-pages', icon: 'fa-solid fa-file-pen' },
            { id: 'authors', label: 'Authors', labelKey: 'admin.nav.authors', route: '/admin/authors', icon: 'fa-solid fa-user-pen' },
            ...typeLinks,
        ],
    };
}

/**
 * Profile and Sign out (id `logout`) stay in the admin menu whatever an app changes: people
 * must always be able to reach their profile and sign out. Sign out always opens its dialog.
 */
export const ADMIN_LOCKS: NavLocks = {
    profile: ['hide', 'allowRoles'],
    logout: ['hide', 'allowRoles', 'route', 'queryParams', 'externalUrl'],
};

/** Every core admin menu id, in menu order: the ids an app's changes may name. */
export const ADMIN_MENU_IDS: readonly string[] = (() => {
    const [dashboard, signupForms, media, privateFiles, ...rest] = coreAdminItems();
    return menuIds([dashboard, signupForms, media, privateFiles, adminContentGroup(), ...rest]);
})();
