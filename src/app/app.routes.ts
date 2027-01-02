import { inject } from '@angular/core';
import { Router, Routes, UrlTree } from '@angular/router';
import { roleGuard } from './guards/role.guard';
import { unsavedChangesGuard } from './guards/unsaved-changes.guard';
import { languageRedirect, languageRouteGuard } from './guards/language.guard';
import { publicContentTypeGuard } from './core/site/public-content-types';
import { memberPagesGuard, entitledGuard } from './pages/user/user.guards';
import { CUSTOM_ADMIN_ROUTES } from '../custom/admin-routes';
import { CUSTOM_ROUTES } from '../custom/routes';
import { CUSTOM_USER_DASHBOARD } from '../custom/user-dashboard';
import { FEATURE_OFF_ROUTE, whenOn } from './core/features/feature-routes';
import { HIDDEN_SETTINGS_ROUTE, settingsLanding } from './core/settings/settings-panels';

/** The Users list with one person's Edit or View open in its side panel. */
function usersPanelUrl(panel: 'edit' | 'view', userId: string): UrlTree {
  return inject(Router).createUrlTree(['/admin/users'], { queryParams: { [panel]: userId } });
}

export const routes: Routes = [
  // A feature this app turned off (src/custom/features.ts) answers every one of
  // its URLs with the not-found page, whichever route or file would serve it.
  FEATURE_OFF_ROUTE,
  // A Settings panel this app hides (src/custom/settings-changes.ts) answers the same way.
  HIDDEN_SETTINGS_ROUTE,

  // The 403 page stands alone: someone without access to the admin has no use for its
  // side menu. Listed here, so the admin shell (pages/admin.page.ts) is never drawn around it.
  {
    path: 'admin/unauthorized',
    title: 'Unauthorized',
    data: { titleKey: 'member.titles.unauthorized' },
    loadComponent: () =>
      import('./pages/admin/unauthorized.page').then((m) => m.default),
  },
  // The live preview window (specs/visual-editing-spec.md, VE-D3): full page, outside the
  // admin shell, drawn as the public site. Listed ahead of the admin parent, which would
  // otherwise draw its side menu around it. The same people as the entry editor.
  {
    path: 'admin/preview/:type/:id',
    title: 'Preview',
    canActivate: [roleGuard],
    data: { titleKey: 'admin.titles.preview', allowedRoles: ['admin'] },
    loadComponent: () =>
      import('./pages/admin/preview/content-preview.component').then((m) => m.default),
  },
  // Live Preview of the home page, a static page or a list page (specs/visual-editing-spec.md,
  // VE-D50, VE-D65): the page drawn with its draft, outside the admin shell like the preview
  // above. The parameters are named as each page's own renderer reads them.
  ...[
    'admin/preview-page/home', 'admin/preview-page/home/:lang', 'admin/preview-page/p/:fileName',
    'admin/preview-page/list/:contentTypeSlug', 'admin/preview-page/list/:contentTypeSlug/:lang',
  ].map((path) => ({
    path,
    title: 'Live Preview',
    canActivate: [roleGuard],
    data: { titleKey: 'admin.titles.preview', allowedRoles: ['admin'] },
    loadComponent: () =>
      import('./pages/admin/more-pages/page-preview.page').then((m) => m.default),
  })),
  // The Visual Editor for the home page, a static page or a list page (specs/visual-editing-spec.md,
  // VE-D49, VE-D58): full screen like an entry's, outside the admin shell.
  ...['admin/edit-page/home', 'admin/edit-page/p/:name', 'admin/edit-page/list/:type'].map((path) => ({
    path,
    title: 'Visual Editor',
    canActivate: [roleGuard],
    // A card's form with typing not saved yet asks before leaving (VE-D54).
    canDeactivate: [unsavedChangesGuard],
    data: { titleKey: 'admin.titles.edit_on_page', allowedRoles: ['admin'], fullScreen: true },
    loadComponent: () =>
      import('./pages/admin/more-pages/page-edit.page').then((m) => m.default),
  })),
  // The edit-on-page screen (specs/visual-editing-spec.md, VE-D14): the page as on the site in
  // a frame, a strip on top and the Page settings panel, with nothing of the admin around it.
  // Outside the admin shell for the same reason as the preview; the entry editor's people.
  {
    path: 'admin/edit/:type/:id',
    title: 'Visual Editor',
    canActivate: [roleGuard],
    canDeactivate: [unsavedChangesGuard],
    data: { titleKey: 'admin.titles.edit_on_page', allowedRoles: ['admin'], fullScreen: true },
    loadComponent: () =>
      import('./pages/admin/edit/entry-edit.page').then((m) => m.default),
  },
  // The admin: one shell (pages/admin.page.ts, the side menu and layout) around every
  // page, so moving between pages keeps it, with the panel's scroll and open groups.
  // A page listed here shares it; a parent of its own would draw the shell again.
  // Each page has its own guard and the shell has none: a guard runs for the routes a
  // move opens, never again for the shell it stays in, and an app's admin page may let
  // in more roles than admins. A URL with no match here falls through to the routes
  // below, then the file-based pages (docs/app/pages-and-routes.html).
  {
    path: 'admin',
    loadComponent: () =>
      import('./pages/admin.page').then((m) => m.default),
    children: [
      { path: '', redirectTo: '/admin/dashboard', pathMatch: 'full' },
      {
        path: 'dashboard',
        title: 'Dashboard',
        canActivate: [roleGuard],
        data: { titleKey: 'admin.nav.dashboard', allowedRoles: ['admin'] },
        loadComponent: () =>
          import('./pages/admin/(dashboard)/dashboard.page').then((m) => m.default),
      },
      {
        path: 'media',
        title: 'Media',
        canActivate: [roleGuard],
        data: { titleKey: 'admin.nav.media_manager', allowedRoles: ['admin'] },
        loadComponent: () =>
          import('./pages/admin/(media)/media.page').then((m) => m.default),
      },
      // Private files: the private Storage folder, for admins only, through the server
      // (docs/features/private-files.html).
      {
        path: 'private-files',
        title: 'Private files',
        canActivate: [roleGuard],
        data: { titleKey: 'admin.nav.private_files', allowedRoles: ['admin'] },
        loadComponent: () =>
          import('./pages/admin/(private-files)/private-files.page').then((m) => m.default),
      },
      // Admin Profile Route
      {
        path: 'profile',
        title: 'Profile',
        canActivate: [roleGuard],
        data: { titleKey: 'member.titles.profile', allowedRoles: ['admin'] },
        children: [
          {
            path: '',
            loadComponent: () =>
              import('./pages/(auth)/(profile)/profile.page').then((m) => m.default),
          },
        ],
      },
      // Admin Settings Routes
      {
        path: 'settings',
        title: 'Settings',
        canActivate: [roleGuard],
        data: { titleKey: 'admin.nav.settings', allowedRoles: ['admin'] },
        children: [
          {
            path: '',
            loadComponent: () =>
              import('./pages/admin/(settings)/settings.page').then((m) => m.default),
            children: [
              // The first panel the hub shows: About, unless the app hides it.
              { path: '', redirectTo: () => settingsLanding(), pathMatch: 'full' },
              {
                path: 'about',
                title: 'Site details',
                data: { titleKey: 'admin.settings.hub.about.label' },
                loadComponent: () =>
                  import('./pages/admin/(settings)/about/about-settings.page').then((m) => m.default),
              },
              {
                path: 'email',
                title: 'Email sending',
                data: { titleKey: 'admin.settings.hub.email.label' },
                loadComponent: () =>
                  import('./pages/admin/(settings)/email-setting/email-setting.page').then((m) => m.default),
              },
              {
                path: 'integrations',
                title: 'Integrations',
                data: { titleKey: 'admin.settings.hub.integrations.label' },
                loadComponent: () =>
                  import('./pages/admin/(settings)/integrations-setting/integrations-setting.page').then((m) => m.default),
              },
              {
                path: 'user',
                title: 'Sign-up and roles',
                data: { titleKey: 'admin.settings.hub.user.label' },
                loadComponent: () =>
                  import('./pages/admin/(settings)/user-setting/user-setting.page').then((m) => m.default),
              },
              {
                path: 'sms',
                title: 'Text messages',
                data: { titleKey: 'admin.settings.hub.sms.label' },
                loadComponent: () =>
                  import('./pages/admin/(settings)/sms/sms-settings.page').then((m) => m.SmsSettingsPage),
              },
              {
                path: 'ai',
                title: 'AI',
                data: { titleKey: 'admin.settings.hub.ai.label' },
                loadComponent: () =>
                  import('./pages/admin/(settings)/ai/ai-settings.page').then((m) => m.AiSettingsPage),
              },
              {
                path: 'message',
                title: 'Announcement',
                data: { titleKey: 'admin.settings.hub.message.label' },
                loadComponent: () =>
                  import('./pages/admin/(settings)/message/message.page').then((m) => m.default),
              },
              {
                path: 'site-usage',
                title: 'Cookie notice',
                data: { titleKey: 'admin.settings.hub.site-usage.label' },
                loadComponent: () =>
                  import('./pages/admin/(settings)/site-usage/site-usage.page').then((m) => m.default),
              },
              {
                path: 'analytics',
                title: 'Analytics',
                data: { titleKey: 'admin.settings.hub.analytics.label' },
                loadComponent: () =>
                  import('./pages/admin/(settings)/analytics-setting/analytics-setting.page').then((m) => m.default),
              },
              {
                path: 'payments',
                title: 'Payments',
                data: { titleKey: 'admin.settings.hub.payments.label' },
                loadComponent: () =>
                  import('./pages/admin/(settings)/payments/payments-setting.page').then((m) => m.default),
              },
              {
                path: 'assistants',
                title: 'AI assistants',
                data: { titleKey: 'admin.settings.hub.assistants.label' },
                loadComponent: () =>
                  import('./pages/admin/(settings)/assistants/assistants-settings.page').then((m) => m.AssistantsSettingsPage),
              },
              {
                path: 'localization',
                title: 'Languages',
                data: { titleKey: 'admin.settings.hub.localization.label' },
                loadComponent: () =>
                  import('./pages/admin/(settings)/localization/localization-settings.page').then((m) => m.LocalizationSettingsPage),
              },
              {
                path: 'search',
                title: 'Search',
                data: { titleKey: 'admin.settings.hub.search.label' },
                loadComponent: () =>
                  import('./pages/admin/(settings)/search/search-settings.page').then((m) => m.SearchSettingsPage),
              },
              {
                path: 'app-audience',
                title: 'App users',
                data: { titleKey: 'admin.settings.hub.app-audience.label' },
                loadComponent: () =>
                  import('./pages/admin/(settings)/app-audience/app-audience-settings.page').then((m) => m.AppAudienceSettingsPage),
              },
              {
                path: 'automations',
                title: 'Automations',
                data: { titleKey: 'admin.settings.hub.automations.label' },
                loadComponent: () =>
                  import('./pages/admin/(settings)/automations/automations-settings.page').then((m) => m.AutomationsSettingsPage),
              },
              {
                path: 'discoverability',
                title: 'Search engines and AI',
                data: { titleKey: 'admin.settings.hub.discoverability.label' },
                loadComponent: () =>
                  import('./pages/admin/(settings)/discoverability/discoverability-settings.page').then((m) => m.DiscoverabilitySettingsPage),
              },
              {
                path: 'misc',
                title: 'Branding and uploads',
                data: { titleKey: 'admin.settings.hub.misc.label' },
                loadComponent: () =>
                  import('./pages/admin/(settings)/misc/misc-settings.page').then((m) => m.MiscSettingsPage),
              },
            ],
          },
        ],
      },
      // Admin Data Routes
      {
        path: 'data',
        title: 'Data',
        canActivate: [roleGuard],
        data: { titleKey: 'admin.nav.data', allowedRoles: ['admin'] },
        children: [
          {
            path: '',
            loadComponent: () =>
              import('./pages/admin/(data)/data.page').then((m) => m.default),
            children: [
              { path: '', redirectTo: 'export-data', pathMatch: 'full' },
              {
                path: 'export-data',
                title: 'Export data',
                data: { titleKey: 'admin.nav.export_data' },
                loadComponent: () =>
                  import('./pages/admin/(data)/export-data/export-data.page').then((m) => m.default),
              },
              {
                path: 'import-data',
                title: 'Import data',
                data: { titleKey: 'admin.nav.import_data' },
                loadComponent: () =>
                  import('./pages/admin/(data)/import-data/import-data.page').then((m) => m.default),
              },
              {
                path: 'export-files',
                title: 'Export files',
                data: { titleKey: 'admin.nav.export_files' },
                loadComponent: () =>
                  import('./pages/admin/(data)/export-files/export-files.page').then((m) => m.default),
              },
              {
                path: 'import-files',
                title: 'Import files',
                data: { titleKey: 'admin.nav.import_files' },
                loadComponent: () =>
                  import('./pages/admin/(data)/import-files/import-files.page').then((m) => m.default),
              },
            ],
          },
        ],
      },
      // Admin Waitlist Routes (Angular router-based for admin area)
      {
        path: 'waitlists',
        title: 'Forms',
        canActivate: [roleGuard],
        data: { titleKey: 'admin.nav.signup_forms', allowedRoles: ['admin'] },
        children: [
          {
            path: '',
            loadComponent: () =>
              import('./pages/admin/(waitlists)/waitlists.page').then((m) => m.default),
          },
          {
            path: 'dashboard/:waitlistId',
            title: 'Form',
            data: { titleKey: 'admin.titles.form' },
            loadComponent: () =>
              import('./pages/admin/(waitlists)/dashboard/waitlist-dashboard.component').then((m) => m.default),
          },
          {
            path: 'templates/:waitlistId',
            title: 'Form emails',
            data: { titleKey: 'admin.titles.form_emails' },
            loadComponent: () =>
              import('./pages/admin/(waitlists)/templates/templates.page').then((m) => m.default),
          },
          {
            path: 'users/:waitlistId',
            title: 'Form sign-ups',
            data: { titleKey: 'admin.titles.form_sign_ups' },
            loadComponent: () =>
              import('./pages/admin/(waitlists)/joined-users/joined-users.page').then((m) => m.default),
          },
          {
            path: 'tags',
            title: 'Form tags',
            data: { titleKey: 'admin.titles.form_tags' },
            loadComponent: () =>
              import('./pages/admin/(waitlists)/tags/tags.page').then((m) => m.default),
          },
        ],
      },
      {
        path: 'contacts',
        title: 'Contacts',
        canActivate: [roleGuard],
        data: { titleKey: 'admin.nav.contacts', allowedRoles: ['admin'] },
        loadComponent: () =>
          import('./pages/admin/(contacts)/contacts.page').then((m) => m.default),
      },
      {
        path: 'lists',
        title: 'Lists',
        canActivate: [roleGuard],
        data: { titleKey: 'admin.nav.lists', allowedRoles: ['admin'] },
        loadComponent: () =>
          import('./pages/admin/(lists)/lists.page').then((m) => m.default),
      },
      // Admin List hub (U4): one workspace per list: Members, Broadcasts, Sequence.
      {
        path: 'lists/:listId',
        title: 'List',
        canActivate: [roleGuard],
        data: { titleKey: 'admin.titles.list', allowedRoles: ['admin'] },
        children: [
          {
            path: '',
            loadComponent: () =>
              import('./pages/admin/(list-hub)/list-hub.page').then((m) => m.default),
          },
        ],
      },
      // The contents folder holds only pages below it (content types, a type's
      // entries), so the bare /admin/contents would open an empty page.
      { path: 'contents', redirectTo: '/admin/contents/content-types', pathMatch: 'full' },
      {
        path: 'contents/content-types',
        title: 'Content types',
        canActivate: [roleGuard],
        data: { titleKey: 'admin.nav.content_types', allowedRoles: ['admin'] },
        loadComponent: () =>
          import('./pages/admin/contents/content-types/index.page').then((m) => m.default),
      },
      {
        path: 'contents/content-types/add',
        title: 'New content type',
        canActivate: [roleGuard],
        data: { titleKey: 'admin.titles.new_content_type', allowedRoles: ['admin'] },
        loadComponent: () =>
          import('./pages/admin/contents/content-types/(add-content-type)/add.page').then((m) => m.default),
      },
      {
        path: 'contents/content-types/edit/:contentTypeId',
        title: 'Edit content type',
        canActivate: [roleGuard],
        data: { titleKey: 'admin.titles.edit_content_type', allowedRoles: ['admin'] },
        loadComponent: () =>
          import('./pages/admin/contents/content-types/(edit-content-type)/edit.[contentTypeId].page').then((m) => m.default),
      },
      {
        path: 'contents/content-types/tags',
        title: 'Tags',
        canActivate: [roleGuard],
        data: { titleKey: 'admin.nav.tags', allowedRoles: ['admin'] },
        loadComponent: () =>
          import('./pages/admin/contents/content-types/tags/index.page').then((m) => m.default),
      },
      {
        path: 'contents/content-types/tags/add',
        title: 'New tag',
        canActivate: [roleGuard],
        data: { titleKey: 'admin.titles.new_tag', allowedRoles: ['admin'] },
        loadComponent: () =>
          import('./pages/admin/contents/content-types/tags/(add-tag)/add.page').then((m) => m.default),
      },
      {
        path: 'contents/content-types/tags/edit/:tagId',
        title: 'Edit tag',
        canActivate: [roleGuard],
        data: { titleKey: 'admin.titles.edit_tag', allowedRoles: ['admin'] },
        loadComponent: () =>
          import('./pages/admin/contents/content-types/tags/(edit-tag)/edit.[tagId].page').then((m) => m.default),
      },
      {
        path: 'contents/:slug',
        title: 'Entries',
        canActivate: [roleGuard],
        data: { titleKey: 'admin.titles.entries', allowedRoles: ['admin'] },
        loadComponent: () =>
          import('./pages/admin/contents/[slug]/index.page').then((m) => m.default),
      },
      {
        path: 'contents/:slug/add',
        title: 'New entry',
        canActivate: [roleGuard],
        canDeactivate: [unsavedChangesGuard],
        data: { titleKey: 'admin.titles.new_entry', allowedRoles: ['admin'] },
        loadComponent: () =>
          import('./pages/admin/contents/[slug]/add.page').then((m) => m.default),
      },
      {
        path: 'contents/:slug/edit/:contentId',
        title: 'Edit entry',
        canActivate: [roleGuard],
        canDeactivate: [unsavedChangesGuard],
        data: { titleKey: 'admin.titles.edit_entry', allowedRoles: ['admin'] },
        loadComponent: () =>
          import('./pages/admin/contents/[slug]/edit.[contentId].page').then((m) => m.default),
      },
      // Content, More Pages (specs/visual-editing-spec.md, VE-D48, VE-D49, VE-D65): the home
      // page, the list pages and the static pages editors can change, and the classic editor
      // of each. Its own prefix, so a static page's address can clash neither with
      // contents/:slug nor with a static page named home.
      {
        path: 'more-pages',
        title: 'More Pages',
        canActivate: [roleGuard],
        data: { titleKey: 'admin.nav.more_pages', allowedRoles: ['admin'] },
        loadComponent: () =>
          import('./pages/admin/more-pages/more-pages.page').then((m) => m.default),
      },
      {
        path: 'more-pages/home',
        title: 'Home page',
        canActivate: [roleGuard],
        data: { titleKey: 'admin.titles.edit_home_page', allowedRoles: ['admin'] },
        loadComponent: () =>
          import('./pages/admin/more-pages/page-text-editor.page').then((m) => m.default),
      },
      {
        path: 'more-pages/p/:name',
        title: 'Edit page',
        canActivate: [roleGuard],
        data: { titleKey: 'admin.titles.edit_static_page', allowedRoles: ['admin'] },
        loadComponent: () =>
          import('./pages/admin/more-pages/page-text-editor.page').then((m) => m.default),
      },
      {
        path: 'more-pages/list/:type',
        title: 'List page',
        canActivate: [roleGuard],
        data: { titleKey: 'admin.titles.edit_list_page', allowedRoles: ['admin'] },
        loadComponent: () =>
          import('./pages/admin/more-pages/page-text-editor.page').then((m) => m.default),
      },
      // Admin Authors route (specs/discoverability-spec.md, D2). Explicit like
      // every other admin feature route.
      {
        path: 'authors',
        title: 'Authors',
        canActivate: [roleGuard],
        data: { titleKey: 'admin.nav.authors', allowedRoles: ['admin'] },
        children: [
          {
            path: '',
            loadComponent: () =>
              import('./pages/admin/(authors)/authors.page').then((m) => m.default),
          },
        ],
      },
      // Admin Audience Route (custom Fields, U4.5).
      {
        path: 'contact-fields',
        title: 'Contact fields',
        canActivate: [roleGuard],
        data: { titleKey: 'admin.titles.contact_fields', allowedRoles: ['admin'] },
        children: [
          {
            path: '',
            loadComponent: () =>
              import('./pages/admin/(contact-fields)/contact-fields.page').then((m) => m.default),
          },
        ],
      },
      // Admin Audience Route (App users, CO6.3): the host app's users, read live.
      {
        path: 'app-users',
        title: 'App users',
        canActivate: [roleGuard],
        data: { titleKey: 'admin.nav.app_users', allowedRoles: ['admin'] },
        children: [
          {
            path: '',
            loadComponent: () =>
              import('./pages/admin/(app-users)/app-users.page').then((m) => m.default),
          },
        ],
      },
      // Admin Audience Route (Tags). Declared explicitly like every other admin
      // feature route rather than relying on file-based routing, which resolves
      // server-side but does not reliably reach the client route table here — the
      // page then falls through to the public `:contentTypeSlug/:urlSlug` route and
      // renders "We could not find this page" in the public shell.
      {
        path: 'contact-tags',
        title: 'Contact tags',
        canActivate: [roleGuard],
        data: { titleKey: 'admin.titles.contact_tags', allowedRoles: ['admin'] },
        children: [
          {
            path: '',
            loadComponent: () =>
              import('./pages/admin/(contact-tags)/contact-tags.page').then((m) => m.default),
          },
        ],
      },
      // Admin search results (specs/search-spec.md, S4). Explicit like every
      // other admin route.
      {
        path: 'search',
        title: 'Search',
        canActivate: [roleGuard],
        data: { titleKey: 'admin.search.title', allowedRoles: ['admin'] },
        children: [
          {
            path: '',
            loadComponent: () =>
              import('./pages/admin/(search)/search.page').then((m) => m.default),
          },
        ],
      },
      // Admin Email Logs Route
      {
        path: 'email-logs',
        title: 'Email logs',
        canActivate: [roleGuard],
        data: { titleKey: 'admin.nav.email_logs', allowedRoles: ['admin'] },
        children: [
          {
            path: '',
            loadComponent: () =>
              import('./pages/admin/(email-logs)/email-logs.page').then((m) => m.default),
          },
        ],
      },
      // Admin Feedback: what people sent with the feedback button (docs/features/feedback.html).
      {
        path: 'feedback',
        title: 'Feedback',
        canActivate: [roleGuard],
        data: { titleKey: 'admin.nav.feedback', allowedRoles: ['admin'] },
        children: [
          {
            path: '',
            loadComponent: () =>
              import('./pages/admin/(feedback)/feedback.page').then((m) => m.default),
          },
        ],
      },
      // Admin Messages: what people sent with the site's contact form (specs/site-sections-spec.md, SS5).
      {
        path: 'messages',
        title: 'Messages',
        canActivate: [roleGuard],
        data: { titleKey: 'admin.nav.messages', allowedRoles: ['admin'] },
        children: [
          {
            path: '',
            loadComponent: () =>
              import('./pages/admin/(messages)/messages.page').then((m) => m.default),
          },
        ],
      },
      // Admin Referrals: the rules, who invited how many, and rewards to see to (docs/features/referrals.html).
      {
        path: 'referrals',
        title: 'Referrals',
        canActivate: [roleGuard],
        data: { titleKey: 'admin.nav.referrals', allowedRoles: ['admin'] },
        children: [
          {
            path: '',
            loadComponent: () =>
              import('./pages/admin/(referrals)/referrals.page').then((m) => m.default),
          },
        ],
      },
      // Admin SMS Logs Route (Email + SMS menu): every text message, like Email Logs.
      {
        path: 'sms-logs',
        title: 'SMS logs',
        canActivate: [roleGuard],
        data: { titleKey: 'admin.nav.sms_logs', allowedRoles: ['admin'] },
        children: [
          {
            path: '',
            loadComponent: () =>
              import('./pages/admin/(sms-logs)/sms-logs.page').then((m) => m.default),
          },
        ],
      },
      // Admin Email Routes (Brand Kit, Composer, Broadcasts, Drip Campaigns, Announcements)
      // Nested under a shared /admin/email/* prefix so the sidebar's Email submenu
      // maps to real, matching routes instead of scattered top-level paths.
      {
        path: 'email',
        title: 'Email',
        canActivate: [roleGuard],
        data: { titleKey: 'admin.nav.email_only', allowedRoles: ['admin'] },
        children: [
          { path: '', redirectTo: 'brand-kit', pathMatch: 'full' },
          {
            path: 'brand-kit',
            title: 'Brand kit',
            data: { titleKey: 'admin.nav.brand_kit' },
            loadComponent: () =>
              import('./pages/admin/(email-brand)/brand-kit.page').then((m) => m.default),
          },
          {
            path: 'composer',
            title: 'Composer',
            data: { titleKey: 'admin.nav.composer' },
            loadComponent: () =>
              import('./pages/admin/(email-composer)/email-composer.page').then((m) => m.default),
          },
          {
            path: 'broadcasts',
            title: 'Broadcasts',
            data: { titleKey: 'admin.nav.broadcasts' },
            loadComponent: () =>
              import('./pages/admin/(broadcasts)/broadcasts.page').then((m) => m.default),
          },
          {
            path: 'drip-campaigns',
            title: 'Drip campaigns',
            data: { titleKey: 'admin.nav.drip_campaigns' },
            loadComponent: () =>
              import('./pages/admin/(drips)/drips.page').then((m) => m.default),
          },
          {
            path: 'announcements',
            title: 'Announcements',
            data: { titleKey: 'admin.nav.announcements' },
            loadComponent: () =>
              import('./pages/admin/(announcements)/announcements.page').then((m) => m.default),
          },
        ],
      },
      // Admin Users Routes (router-based for admin area)
      {
        path: 'users',
        title: 'Users',
        canActivate: [roleGuard],
        data: { titleKey: 'admin.nav.users', allowedRoles: ['admin'] },
        children: [
          {
            path: '',
            loadComponent: () =>
              import('./pages/admin/users/index.page').then((m) => m.default),
          },
          {
            path: 'add',
            title: 'New user',
            data: { titleKey: 'admin.titles.new_user' },
            loadComponent: () =>
              import('./pages/admin/users/(add-user)/add.page').then((m) => m.default),
          },
          // One person's Edit or View opens in the list's side panel, where Save and Close
          // lead back to the list: the old addresses still work (docs/features/users-and-roles.html).
          { path: 'edit/:userId', redirectTo: ({ params }) => usersPanelUrl('edit', params['userId']) },
          { path: 'view/:userId', redirectTo: ({ params }) => usersPanelUrl('view', params['userId']) },
          // Developers and testers, left out of emails and numbers (docs/features/team.html).
          // Before ':role', which would take it for a role.
          {
            path: 'team',
            title: 'Team',
            data: { titleKey: 'admin.team.title' },
            loadComponent: () =>
              import('./pages/admin/users/(team)/team.page').then((m) => m.default),
          },
          {
            path: ':role',
            loadComponent: () =>
              import('./pages/admin/users/[role]/index.page').then((m) => m.default),
          },
        ],
      },
      // Admin Products Routes
      {
        path: 'products',
        title: 'Products',
        canActivate: [roleGuard],
        data: { titleKey: 'admin.nav.products', allowedRoles: ['admin'] },
        children: [
          {
            path: '',
            loadComponent: () =>
              import('./pages/admin/(products)/products.page').then((m) => m.default),
          },
        ],
      },
      // Admin Transactions Routes
      {
        path: 'transactions',
        title: 'Transactions',
        canActivate: [roleGuard],
        data: { titleKey: 'admin.nav.transactions', allowedRoles: ['admin'] },
        children: [
          {
            path: '',
            loadComponent: () =>
              import('./pages/admin/(transactions)/transactions.page').then((m) => m.default),
          },
        ],
      },
      // Plans given without a payment (docs/features/entitlements.html#free-plans)
      {
        path: 'free-plans',
        title: 'Free plans',
        canActivate: [roleGuard],
        data: { titleKey: 'admin.nav.free_plans', allowedRoles: ['admin'] },
        children: [
          {
            path: '',
            loadComponent: () =>
              import('./pages/admin/(free-plans)/free-plans.page').then((m) => m.default),
          },
        ],
      },
      // Admin Notifications Route (nests under the admin shell for the sidebar;
      // the same page component also renders standalone at /notifications for
      // signed-in members, self-wrapping in the user shell there).
      {
        path: 'notifications',
        title: 'Notifications',
        canActivate: [roleGuard],
        data: { titleKey: 'member.titles.notifications', allowedRoles: ['admin'] },
        children: [
          {
            path: '',
            loadComponent: () =>
              import('./pages/(notifications)/notifications.page').then((m) => m.default),
          },
        ],
      },
      // The app's own admin pages (src/custom/admin-routes.ts). After every core page, so
      // an app page never replaces a core one by accident.
      ...CUSTOM_ADMIN_ROUTES,
    ],
  },

  // Onboarding Wizard (first-run setup)
  {
    path: 'onboarding',
    title: 'Setup',
    loadComponent: () =>
      import('./pages/(onboarding)/onboarding.page').then((m) => m.default),
  },

  // Waitlist Routes
  // Public pages: search engines may list them (core/site/search-engines.ts).
  {
    path: 'waitlist',
    data: { searchEngines: 'index' },
    loadComponent: () =>
      import('./pages/waitlist/waitlist.component').then((m) => m.WaitlistComponent),
  },
  {
    path: 'waitlist/:waitlistId',
    data: { searchEngines: 'index' },
    loadComponent: () =>
      import('./pages/waitlist/waitlist.component').then((m) => m.WaitlistComponent),
  },
  // Signup forms have no leaderboard or member page any more (specs/form-gamification-spec.md).
  // Their links in emails already sent open the form, where the person sees they are on the list.
  { path: 'leaderboard', redirectTo: '', pathMatch: 'full' },
  { path: 'leaderboard/:waitlistId', redirectTo: 'waitlist/:waitlistId', pathMatch: 'full' },
  { path: 'leaderboard/:waitlistId/:memberId', redirectTo: 'waitlist/:waitlistId', pathMatch: 'full' },
  // Any three-segment /user URL fits, so it goes when signup forms are off.
  ...whenOn('forms', [{ path: 'user/:waitlistId/:userId', redirectTo: 'waitlist/:waitlistId', pathMatch: 'full' }]),
  {
    path: 'unsubscribe/:userId',
    loadComponent: () =>
      import('./pages/waitlist/unsubscribe-handling/unsubscribe-handling.component').then((m) => m.UnsubscribeHandlingComponent),
  },
  {
    path: 'unsubscribe/:waitlistId/:userId',
    loadComponent: () =>
      import('./pages/waitlist/unsubscribe-handling/unsubscribe-handling.component').then((m) => m.UnsubscribeHandlingComponent),
  },

  // The member's home: a blank core page, or the app's own (src/custom/user-dashboard.ts).
  {
    path: 'user/dashboard',
    title: 'Dashboard',
    data: { titleKey: 'member.titles.dashboard' },
    canActivate: [memberPagesGuard],
    loadComponent: CUSTOM_USER_DASHBOARD
      ?? (() => import('./pages/user/(dashboard)/dashboard.page').then((m) => m.default)),
  },

  // Member profile (rendered in the user shell, not the admin shell)
  {
    path: 'user/profile',
    title: 'Profile',
    data: { titleKey: 'member.titles.profile' },
    canActivate: [memberPagesGuard],
    loadComponent: () =>
      import('./pages/user/profile/user-profile.page').then((m) => m.default),
  },

  // Public Pricing Page (logged-in users purchase from here)
  {
    path: 'pricing',
    title: 'Pricing',
    data: { titleKey: 'member.titles.pricing', searchEngines: 'index' },
    loadComponent: () =>
      import('./pages/pricing/pricing.page').then((m) => m.default),
  },

  // Member account / billing (sign-in required)
  {
    path: 'account',
    title: 'Account',
    data: { titleKey: 'member.titles.account' },
    canActivate: [memberPagesGuard],
    loadComponent: () =>
      import('./pages/account/account.page').then((m) => m.default),
  },
  // The member's plan, credits and recent activity (the payments feature).
  ...whenOn('payments', [{
    path: 'user/payments',
    title: 'Payments',
    data: { titleKey: 'member.titles.payments' },
    canActivate: [memberPagesGuard],
    loadComponent: () =>
      import('./pages/user/payments/payments.page').then((m) => m.default),
  }]),
  // Members-only premium area (paid entitlement required)
  {
    path: 'user/premium',
    title: 'Premium',
    data: { titleKey: 'member.titles.premium' },
    canActivate: [memberPagesGuard, entitledGuard],
    loadComponent: () =>
      import('./pages/user/premium/premium.page').then((m) => m.default),
  },
  // Public payment test screens
  {
    path: 'checkout/success',
    title: 'Checkout',
    data: { titleKey: 'member.titles.checkout' },
    loadComponent: () =>
      import('./pages/checkout-success/checkout-success.page').then((m) => m.default),
  },
  {
    path: 'checkout/cancel',
    title: 'Checkout',
    data: { titleKey: 'member.titles.checkout' },
    loadComponent: () =>
      import('./pages/checkout-cancel/checkout-cancel.page').then((m) => m.default),
  },

  // Dynamic Public Pages - must be before 404
  {
    path: 'p/:fileName',
    loadComponent: () =>
      import('./pages/public-page-renderer/public-page-renderer.component').then((m) => m.PublicPageRendererComponent),
  },

  // The home page in another language, /{lang}: the same page as '/', which
  // renders the site's home.{lang}.html or home.html in that language
  // (specs/own-website-spec.md, W4). Published sites serve the static
  // /{lang}/index.html instead; this is the preview and the fallback. Listed
  // before the language content routes so the single-segment path wins.
  {
    path: ':lang',
    pathMatch: 'full',
    canMatch: [languageRouteGuard],
    loadComponent: () => import('./pages/index.page').then((m) => m.default),
  },

  // Translated public content: /{lang}/{contentTypeSlug}[/{urlSlug}].
  //
  // Published pages are served as static HTML straight from Hosting; these
  // routes are the SPA fallback that renders drafts, previews, and anything
  // not yet deployed — the same role the unprefixed content routes play.
  //
  // `canMatch` is what makes a wildcard first segment safe: a URL like
  // /admin/settings/localization has the right shape but 'admin' is not a
  // language, so the route is skipped rather than matched-and-broken.
  // Search results (specs/search-spec.md, S-D18). The default language's
  // /search is the file-based src/app/pages/search.page.ts; this is its
  // /{lang}/search twin, listed before the two-segment content route so a
  // language prefix plus 'search' is never read as a content type.
  // These fit any URL of their length, so a feature that is off leaves them out.
  ...whenOn('search', [{
    path: ':lang/search',
    canMatch: [languageRouteGuard],
    loadComponent: () =>
      import('./pages/search.page').then((m) => m.default),
  }]),
  ...whenOn('content', [{
    path: ':lang/:contentTypeSlug/:urlSlug',
    canMatch: [languageRouteGuard, publicContentTypeGuard],
    loadComponent: () =>
      import('./pages/page.parts/content-detail.component').then((m) => m.ContentDetailComponent),
  },
  {
    path: ':lang/:contentTypeSlug',
    canMatch: [languageRouteGuard, publicContentTypeGuard],
    loadComponent: () =>
      import('./pages/page.parts/content-list.component').then((m) => m.ContentListComponent),
  }]),

  // Any other address under a language prefix exists once, without it: /hi/signup
  // is /signup. Links are written that way (isLocalizedPath); this catches the rest.
  languageRedirect,

  // The app's own routes (src/custom/routes.ts, docs/app/custom-space.html). After every
  // core route, so an app page never replaces a core one by accident; still
  // ahead of the file-based pages, which Analog adds after these.
  ...CUSTOM_ROUTES,
];
