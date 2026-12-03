import { describe, it, expect, vi } from 'vitest';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';
const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

vi.mock('firebase-functions/v2/https', () => ({
  onCall: vi.fn((opts, handler) => handler),
}));

vi.mock('../init', () => ({
  db: {
    collection: vi.fn().mockReturnThis(),
    doc: vi.fn().mockReturnThis(),
    get: vi.fn(),
  },
}));

describe('buildTrackingPixel (mailConfig.ts)', () => {
  it('should have a buildTrackingPixel function', async () => {
    const fs = await import('fs');
    const path = await import('path');
    const fileContent = fs.readFileSync(
      path.resolve(__dirname, '../mail-config/mailConfig.ts'),
      'utf-8'
    );

    expect(fileContent).toContain('function buildTrackingPixel');
  });

  it('should return empty string when TRACKING_PIXEL_URL is not configured', async () => {
    const fs = await import('fs');
    const path = await import('path');
    const fileContent = fs.readFileSync(
      path.resolve(__dirname, '../mail-config/mailConfig.ts'),
      'utf-8'
    );

    // The function resolves a tracking URL (settings override → constant) and
    // returns '' when none is configured.
    expect(fileContent).toContain('const url = trackingUrl || constant.TRACKING_PIXEL_URL;');
    expect(fileContent).toContain("if (!url) return '';");
  });

  it('should build a 1x1 invisible tracking pixel img tag', async () => {
    const fs = await import('fs');
    const path = await import('path');
    const fileContent = fs.readFileSync(
      path.resolve(__dirname, '../mail-config/mailConfig.ts'),
      'utf-8'
    );

    expect(fileContent).toContain('width="1"');
    expect(fileContent).toContain('height="1"');
    expect(fileContent).toContain('opacity:0');
  });

  it('should include emailId as a URL query parameter', async () => {
    const fs = await import('fs');
    const path = await import('path');
    const fileContent = fs.readFileSync(
      path.resolve(__dirname, '../mail-config/mailConfig.ts'),
      'utf-8'
    );

    expect(fileContent).toContain('?emailId=${emailId}');
  });

  it('should use TRACKING_PIXEL_URL from constants (not hardcoded URL)', async () => {
    const fs = await import('fs');
    const path = await import('path');
    const fileContent = fs.readFileSync(
      path.resolve(__dirname, '../mail-config/mailConfig.ts'),
      'utf-8'
    );

    // Must use constant, not hardcoded tracking URL
    expect(fileContent).toContain('constant.TRACKING_PIXEL_URL');
    expect(fileContent).not.toContain('trackemailopen-4urd2w5siq');
  });

  it('should be called in all 3 email provider functions', async () => {
    const fs = await import('fs');
    const path = await import('path');
    const fileContent = fs.readFileSync(
      path.resolve(__dirname, '../mail-config/mailConfig.ts'),
      'utf-8'
    );

    // Count occurrences of buildTrackingPixel in the send functions (excluding the function definition itself)
    const callMatches = fileContent.match(/buildTrackingPixel\(emailLogsData\.id\b/g);
    // 3 calls: sendSmtpMail, sendResendMail, sendGmailMail
    expect(callMatches).not.toBeNull();
    expect(callMatches!.length).toBe(3);
  });
});

describe('sendMail — powered-by branding', () => {
  it('should import getMiscSettings from site-settings', async () => {
    const fs = await import('fs');
    const path = await import('path');
    const fileContent = fs.readFileSync(
      path.resolve(__dirname, '../mail-config/mailConfig.ts'),
      'utf-8'
    );
    expect(fileContent).toContain("import { getMiscSettings } from '../shared/site-settings.js'");
  });

  it('should import POWERED_BY_EMAIL_HTML from html-document', async () => {
    const fs = await import('fs');
    const path = await import('path');
    const fileContent = fs.readFileSync(
      path.resolve(__dirname, '../mail-config/mailConfig.ts'),
      'utf-8'
    );
    expect(fileContent).toContain('POWERED_BY_EMAIL_HTML');
  });

  it('should conditionally append branding based on showPoweredBy', async () => {
    const fs = await import('fs');
    const path = await import('path');
    const fileContent = fs.readFileSync(
      path.resolve(__dirname, '../mail-config/mailConfig.ts'),
      'utf-8'
    );
    expect(fileContent).toContain('miscSettings.showPoweredBy');
    expect(fileContent).toContain('POWERED_BY_EMAIL_HTML');
  });

  it('should wrap branding logic in try/catch (non-fatal)', async () => {
    const fs = await import('fs');
    const path = await import('path');
    const fileContent = fs.readFileSync(
      path.resolve(__dirname, '../mail-config/mailConfig.ts'),
      'utf-8'
    );
    expect(fileContent).toContain('Failed to check showPoweredBy setting');
  });
});

describe('POWERED_BY_EMAIL_HTML (html-document.ts)', () => {
  it('uses table layout for email clients', async () => {
    const { POWERED_BY_EMAIL_HTML } = await import('../shared/html-document.js');
    expect(POWERED_BY_EMAIL_HTML).toContain('<table');
    expect(POWERED_BY_EMAIL_HTML).toContain('role="presentation"');
  });

  it('reads as the pages\' line, in English, with only the name linked and no emoji', async () => {
    const { POWERED_BY_EMAIL_HTML } = await import('../shared/html-document.js');
    expect(POWERED_BY_EMAIL_HTML).toContain('Built with <a href="https://arccms.com" target="_blank" rel="noopener" title="Arc CMS: the open-source foundation for websites and apps you own"');
    expect(POWERED_BY_EMAIL_HTML).toContain('>Arc CMS</a> · your site, your code, your data</td>');
    expect(POWERED_BY_EMAIL_HTML.match(/<a /g)).toHaveLength(1);
    expect(POWERED_BY_EMAIL_HTML).not.toContain('Powered by');
    expect(POWERED_BY_EMAIL_HTML).not.toContain('dofollow');
    expect(POWERED_BY_EMAIL_HTML).not.toMatch(/\p{Extended_Pictographic}|&#9889;/u);
  });
});

describe('sendMail — email counter integration', () => {
  it('should import incrementSendCount from emailCounter', async () => {
    const fs = await import('fs');
    const path = await import('path');
    const fileContent = fs.readFileSync(
      path.resolve(__dirname, '../mail-config/mailConfig.ts'),
      'utf-8'
    );
    // Import now also pulls in quota helpers for universal rate-limit enforcement.
    expect(fileContent).toMatch(/import \{[^}]*incrementSendCount[^}]*\} from '\.\/emailCounter\.js'/);
  });

  it('should call incrementSendCount after successful email send', async () => {
    const fs = await import('fs');
    const path = await import('path');
    const fileContent = fs.readFileSync(
      path.resolve(__dirname, '../mail-config/mailConfig.ts'),
      'utf-8'
    );
    expect(fileContent).toContain('await incrementSendCount(activeProvider)');
  });

  it('should wrap counter increment in try/catch (non-fatal)', async () => {
    const fs = await import('fs');
    const path = await import('path');
    const fileContent = fs.readFileSync(
      path.resolve(__dirname, '../mail-config/mailConfig.ts'),
      'utf-8'
    );
    // The counter increment should be in its own try/catch to be non-fatal
    expect(fileContent).toContain('Failed to increment email counter');
  });
});

describe('mailConfig.ts — code hygiene', () => {
  it('should not contain commented-out console.log statements', async () => {
    const fs = await import('fs');
    const path = await import('path');
    const fileContent = fs.readFileSync(
      path.resolve(__dirname, '../mail-config/mailConfig.ts'),
      'utf-8'
    );

    expect(fileContent).not.toMatch(/\/\/\s*console\.log/);
  });

  it('should not contain commented-out BCC assignments', async () => {
    const fs = await import('fs');
    const path = await import('path');
    const fileContent = fs.readFileSync(
      path.resolve(__dirname, '../mail-config/mailConfig.ts'),
      'utf-8'
    );

    expect(fileContent).not.toMatch(/\/\/\s*mailOptions\.bcc/);
  });

  it('should include bcc in mail options', async () => {
    const fs = await import('fs');
    const path = await import('path');
    const fileContent = fs.readFileSync(
      path.resolve(__dirname, '../mail-config/mailConfig.ts'),
      'utf-8'
    );

    // BCC must be included in mail options (either inline or assigned)
    expect(fileContent).toMatch(/bcc:\s*emailLogsData\.bcc/);
  });

  it('should have timeouts on all external fetch calls', async () => {
    const fs = await import('fs');
    const path = await import('path');
    const fileContent = fs.readFileSync(
      path.resolve(__dirname, '../mail-config/mailConfig.ts'),
      'utf-8'
    );

    const fetchCount = (fileContent.match(/await fetch\(/g) || []).length;
    const timeoutCount = (fileContent.match(/AbortSignal\.timeout\(/g) || []).length;
    expect(fetchCount).toBeGreaterThan(0);
    expect(timeoutCount).toBe(fetchCount);
  });
});

describe('testProviderConnection — code hygiene', () => {
  it('should have timeouts on all external fetch calls', async () => {
    const fs = await import('fs');
    const path = await import('path');
    const fileContent = fs.readFileSync(
      path.resolve(__dirname, '../mail-config/testProviderConnection.ts'),
      'utf-8'
    );

    const fetchCount = (fileContent.match(/await fetch\(/g) || []).length;
    const timeoutCount = (fileContent.match(/AbortSignal\.timeout\(/g) || []).length;
    expect(fetchCount).toBeGreaterThan(0);
    expect(timeoutCount).toBe(fetchCount);
  });

  it('should not log response data to console', async () => {
    const fs = await import('fs');
    const path = await import('path');
    const fileContent = fs.readFileSync(
      path.resolve(__dirname, '../mail-config/testProviderConnection.ts'),
      'utf-8'
    );

    expect(fileContent).not.toMatch(/console\.log\(.*[Rr]esponse/);
  });
});

describe('Type safety — mailConfig.ts', () => {
  it('should not use bare "any" in function parameters', async () => {
    const fs = await import('fs');
    const path = await import('path');
    const fileContent = fs.readFileSync(
      path.resolve(__dirname, '../mail-config/mailConfig.ts'),
      'utf-8'
    );

    // Function params should use proper types, not bare "any"
    expect(fileContent).not.toMatch(/function\s+\w+\([^)]*:\s*any[\s,)]/);
    expect(fileContent).not.toMatch(/async function\s+\w+\([^)]*:\s*any[\s,)]/);
  });

  it('should import typed interfaces from types.ts', async () => {
    const fs = await import('fs');
    const path = await import('path');
    const fileContent = fs.readFileSync(
      path.resolve(__dirname, '../mail-config/mailConfig.ts'),
      'utf-8'
    );

    expect(fileContent).toContain("from '../types.js'");
    expect(fileContent).toContain('EmailLogData');
    expect(fileContent).toContain('EmailSettings');
    expect(fileContent).toContain('ProcessedTemplate');
  });

  it('should use typed catch blocks (error: unknown)', async () => {
    const fs = await import('fs');
    const path = await import('path');

    for (const file of ['testProviderConnection.ts', 'testSmtpConfigConnection.ts']) {
      const fileContent = fs.readFileSync(
        path.resolve(__dirname, `../mail-config/${file}`),
        'utf-8'
      );
      // Should not have catch (error: any)
      expect(fileContent).not.toMatch(/catch\s*\(\w+:\s*any\)/);
    }
  });
});

describe('Type safety — testProviderConnection.ts', () => {
  it('should use typed config parameters', async () => {
    const fs = await import('fs');
    const path = await import('path');
    const fileContent = fs.readFileSync(
      path.resolve(__dirname, '../mail-config/testProviderConnection.ts'),
      'utf-8'
    );

    expect(fileContent).toContain('SmtpConfig');
    expect(fileContent).toContain('GmailConfig');
    expect(fileContent).toContain('ResendConfig');
  });
});

describe('Type safety — testAnalyticsConnection.ts', () => {
  it('should not use onCall<any> or (request: any)', async () => {
    const fs = await import('fs');
    const path = await import('path');
    const fileContent = fs.readFileSync(
      path.resolve(__dirname, '../AnalyticsDashboard/testAnalyticsConnection.ts'),
      'utf-8'
    );

    expect(fileContent).not.toContain('onCall<any>');
    expect(fileContent).not.toMatch(/\(authClient as any\)/);
    expect(fileContent).not.toMatch(/catch\s*\(\w+:\s*any\)/);
  });
});

describe('processEmailTemplate (##NAME## tag)', () => {
  it('should have NAME mapped in defaultMappings (not just RECEIVER_NAME)', async () => {
    const fs = await import('fs');
    const path = await import('path');
    const fileContent = fs.readFileSync(
      path.resolve(__dirname, '../mail-config/mailConfig.ts'),
      'utf-8'
    );
    // NAME alias must be explicitly mapped so ##NAME## in templates resolves to toName
    expect(fileContent).toContain("NAME: () =>");
  });

  it('should replace ##NAME## with toName from emailLogsData', async () => {
    vi.mock('../init', () => ({
      db: { collection: vi.fn().mockReturnThis(), doc: vi.fn().mockReturnThis(), get: vi.fn() },
    }));
    vi.mock('../constant', () => ({
      constant: { isProduction: false, local_url: 'http://localhost/', live_url: '', TRACKING_PIXEL_URL: '' },
    }));

    const { processEmailTemplate } = await import('../mail-config/mailConfig.js');

    const emailLogsData = {
      toName: 'Anjali Verma',
      toEmail: 'anjali+test2@example.com',
      otp: '123456',
      subject: 'Your Arc CMS verification code ##NAME##',
      template: '<p>Hi ##NAME##, your code is ##OTP##.</p>',
    };

    const result = await processEmailTemplate(emailLogsData as any, {});
    expect(result.subject).toBe('Your Arc CMS verification code Anjali Verma');
    expect(result.template).toContain('Hi Anjali Verma');
    expect(result.template).not.toContain('##NAME##');
  });

  it('should NOT fall back to email prefix when toName is populated', async () => {
    const { processEmailTemplate } = await import('../mail-config/mailConfig.js');

    const emailLogsData = {
      toName: 'Anjali Verma',
      toEmail: 'anjali+test2@example.com',
      subject: 'Hello ##NAME##',
      template: '<p>Hi ##NAME##</p>',
    };

    const result = await processEmailTemplate(emailLogsData as any, {});
    expect(result.subject).not.toContain('anjali+test2');
    expect(result.subject).toBe('Hello Anjali Verma');
  });

  it('should fall back to email prefix when toName is absent', async () => {
    const { processEmailTemplate } = await import('../mail-config/mailConfig.js');

    const emailLogsData = {
      toEmail: 'anjali+test2@example.com',
      subject: 'Hello ##NAME##',
      template: '<p>Hi ##NAME##</p>',
    };

    const result = await processEmailTemplate(emailLogsData as any, {});
    expect(result.subject).toBe('Hello anjali+test2');
  });
});

describe('processEmailTemplate (a link left with no address)', () => {
  it('warns, naming the template and the tag, when a tag used as an address comes out empty', async () => {
    const { processEmailTemplate } = await import('../mail-config/mailConfig.js');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const result = await processEmailTemplate({
        id: 'log1',
        toEmail: 'reader@example.com',
        subject: 'Your voucher',
        appTemplate: 'voucher',
        appData: { LINK: '', PAGE: 'https://example.com/v/1' },
        template: '<p><a href="##LINK##">Open it</a> <a href="##PAGE##">Page</a> <a href="">Blank</a> <a name="top">x</a></p>',
      } as any, {});
      // The email still goes, with the rest of what it says.
      expect(result.template).toContain('href="https://example.com/v/1"');
      expect(result.emptyLinks).toEqual(['##LINK##', '']);
      const said = warn.mock.calls.map((call) => String(call[0])).find((line) => line.includes('no address'));
      expect(said).toContain("template 'voucher'");
      expect(said).toContain('(log log1)');
      expect(said).toContain('##LINK##, (empty)');
    } finally {
      warn.mockRestore();
    }
  });

  it('counts an unknown tag and a blank address alike, and leaves a full one alone', async () => {
    const { processEmailTemplate, linksWithoutAddress } = await import('../mail-config/mailConfig.js');
    const result = await processEmailTemplate({
      toEmail: 'reader@example.com', subject: 'Hi', type: 'welcome',
      template: "<a href='##NOT_A_KNOWN_TAG##'>a</a><a href=\"  \">b</a><a href>c</a><a href=\"https://example.com\">d</a>",
    } as any, {});
    expect(result.emptyLinks).toEqual(['##NOT_A_KNOWN_TAG##', '  ', '']);
    const full = await processEmailTemplate({ toEmail: 'r@example.com', subject: 'Hi', template: '<a href="https://example.com">d</a>' } as any, {});
    expect(full.emptyLinks).toBeUndefined();
    // Not taken in by an attribute that only ends in href.
    expect(linksWithoutAddress('<a data-href="" href="https://example.com">x</a>', (h) => h)).toEqual([]);
  });
});

describe('Mail Config Functions', () => {
  describe('testSmtpConfigConnection (source structure)', () => {
    it('should require an admin', async () => {
      const fs = await import('fs');
      const path = await import('path');
      const fileContent = fs.readFileSync(
        path.resolve(__dirname, '../mail-config/testSmtpConfigConnection.ts'),
        'utf-8'
      );

      expect(fileContent).toContain('await requireAdmin(request);');
    });

    it('should have timeouts on all external fetch calls', async () => {
      const fs = await import('fs');
      const path = await import('path');
      const fileContent = fs.readFileSync(
        path.resolve(__dirname, '../mail-config/testSmtpConfigConnection.ts'),
        'utf-8'
      );

      // Every fetch call must include AbortSignal.timeout
      const fetchCount = (fileContent.match(/await fetch\(/g) || []).length;
      const timeoutCount = (fileContent.match(/AbortSignal\.timeout\(/g) || []).length;
      expect(fetchCount).toBeGreaterThan(0);
      expect(timeoutCount).toBe(fetchCount);
    });

    it('should not contain commented-out console.log statements', async () => {
      const fs = await import('fs');
      const path = await import('path');
      const fileContent = fs.readFileSync(
        path.resolve(__dirname, '../mail-config/testSmtpConfigConnection.ts'),
        'utf-8'
      );

      expect(fileContent).not.toMatch(/\/\/\s*console\.log/);
    });

    it('should use v2 onCall API', async () => {
      const fs = await import('fs');
      const path = await import('path');
      const fileContent = fs.readFileSync(
        path.resolve(__dirname, '../mail-config/testSmtpConfigConnection.ts'),
        'utf-8'
      );

      expect(fileContent).toContain('firebase-functions/v2/https');
      expect(fileContent).toContain('onCall');
    });

    it('should accept config and activeProvider from request.data', async () => {
      const fs = await import('fs');
      const path = await import('path');
      const fileContent = fs.readFileSync(
        path.resolve(__dirname, '../mail-config/testSmtpConfigConnection.ts'),
        'utf-8'
      );

      expect(fileContent).toContain('config, activeProvider');
    });

    it('should support all three providers: smtp, gmail, resend', async () => {
      const fs = await import('fs');
      const path = await import('path');
      const fileContent = fs.readFileSync(
        path.resolve(__dirname, '../mail-config/testSmtpConfigConnection.ts'),
        'utf-8'
      );

      expect(fileContent).toContain("case 'smtp'");
      expect(fileContent).toContain("case 'gmail'");
      expect(fileContent).toContain("case 'resend'");
    });

    it('should validate SMTP config fields (host, user, password)', async () => {
      const fs = await import('fs');
      const path = await import('path');
      const fileContent = fs.readFileSync(
        path.resolve(__dirname, '../mail-config/testSmtpConfigConnection.ts'),
        'utf-8'
      );

      expect(fileContent).toContain('host');
      expect(fileContent).toContain('user');
      expect(fileContent).toContain('password');
    });

    it('should use nodemailer verify for SMTP and Gmail', async () => {
      const fs = await import('fs');
      const path = await import('path');
      const fileContent = fs.readFileSync(
        path.resolve(__dirname, '../mail-config/testSmtpConfigConnection.ts'),
        'utf-8'
      );

      expect(fileContent).toContain('nodemailer');
      expect(fileContent).toContain('verify');
    });

    it('should validate Resend API key via fetch', async () => {
      const fs = await import('fs');
      const path = await import('path');
      const fileContent = fs.readFileSync(
        path.resolve(__dirname, '../mail-config/testSmtpConfigConnection.ts'),
        'utf-8'
      );

      expect(fileContent).toContain('api.resend.com');
      expect(fileContent).toContain('apiKey');
    });

    it('should throw HttpsError for unsupported providers', async () => {
      const fs = await import('fs');
      const path = await import('path');
      const fileContent = fs.readFileSync(
        path.resolve(__dirname, '../mail-config/testSmtpConfigConnection.ts'),
        'utf-8'
      );

      expect(fileContent).toContain('Unsupported provider');
    });
  });

  describe('testProviderConnection', () => {
    it('should require an admin', async () => {
      const fs = await import('fs');
      const path = await import('path');
      const fileContent = fs.readFileSync(
        path.resolve(__dirname, '../mail-config/testProviderConnection.ts'),
        'utf-8'
      );

      expect(fileContent).toContain('await requireAdmin(request);');
    });

    it('should use v2 onCall API', async () => {
      const fs = await import('fs');
      const path = await import('path');
      const fileContent = fs.readFileSync(
        path.resolve(__dirname, '../mail-config/testProviderConnection.ts'),
        'utf-8'
      );

      expect(fileContent).toContain('firebase-functions/v2/https');
    });

    it('should handle multiple providers (SMTP, Gmail, Resend)', async () => {
      const fs = await import('fs');
      const path = await import('path');
      const fileContent = fs.readFileSync(
        path.resolve(__dirname, '../mail-config/testProviderConnection.ts'),
        'utf-8'
      );

      expect(fileContent).toContain('SMTP');
      expect(fileContent).toContain('Gmail');
      expect(fileContent).toContain('Resend');
    });
  });
});

describe('Analytics Dashboard Functions', () => {
  describe('testAnalyticsConnection', () => {
    it('should require an admin', async () => {
      const fs = await import('fs');
      const path = await import('path');
      const fileContent = fs.readFileSync(
        path.resolve(__dirname, '../AnalyticsDashboard/testAnalyticsConnection.ts'),
        'utf-8'
      );

      expect(fileContent).toContain('await requireAdmin(request);');
    });

    it('should use v2 onCall API', async () => {
      const fs = await import('fs');
      const path = await import('path');
      const fileContent = fs.readFileSync(
        path.resolve(__dirname, '../AnalyticsDashboard/testAnalyticsConnection.ts'),
        'utf-8'
      );
      
      expect(fileContent).toContain("from 'firebase-functions/v2/https'");
    });

    it('should connect to Google Analytics Data API', async () => {
      const fs = await import('fs');
      const path = await import('path');
      const fileContent = fs.readFileSync(
        path.resolve(__dirname, '../AnalyticsDashboard/testAnalyticsConnection.ts'),
        'utf-8'
      );
      
      expect(fileContent).toContain('analyticsdata');
    });

    it('should fetch analytics settings from Firestore', async () => {
      const fs = await import('fs');
      const path = await import('path');
      const fileContent = fs.readFileSync(
        path.resolve(__dirname, '../AnalyticsDashboard/testAnalyticsConnection.ts'),
        'utf-8'
      );
      
      expect(fileContent).toContain("collection('Settings')");
    });
  });
});

describe('processEmailTemplate — custom contact fields (U4.5)', () => {
  const base = { toName: 'Ana', toEmail: 'ana@example.com' };

  it('resolves ##FIELD:key## from the contact fields carried on the log', async () => {
    const { processEmailTemplate } = await import('../mail-config/mailConfig.js');

    const result = await processEmailTemplate({
      ...base,
      subject: 'News for ##FIELD:company##',
      template: '<p>Hi ##NAME##, how is ##FIELD:company##?</p>',
      contactFields: { company: 'Acme' },
    } as any, {});

    expect(result.subject).toBe('News for Acme');
    expect(result.template).toContain('how is Acme?');
    expect(result.template).toContain('Hi Ana');
  });

  it('uses the inline fallback when the contact has no value', async () => {
    // The reason fallbacks exist: two forms feeding one list collect different
    // fields, so a shared template must not render a blank gap.
    const { processEmailTemplate } = await import('../mail-config/mailConfig.js');

    const result = await processEmailTemplate({
      ...base,
      subject: 'Hello',
      template: '<p>How is ##FIELD:company|your team##?</p>',
      contactFields: {},
    } as any, {});

    expect(result.template).toContain('How is your team?');
    expect(result.template).not.toContain('##FIELD');
  });

  it('falls back when the field is present but empty', async () => {
    const { processEmailTemplate } = await import('../mail-config/mailConfig.js');

    const result = await processEmailTemplate({
      ...base,
      subject: 'Hello',
      template: '<p>At ##FIELD:company|your company##</p>',
      contactFields: { company: '' },
    } as any, {});

    expect(result.template).toContain('At your company');
  });

  it('renders empty (never the raw tag) when there is no value and no fallback', async () => {
    const { processEmailTemplate } = await import('../mail-config/mailConfig.js');

    const result = await processEmailTemplate({
      ...base,
      subject: 'Hello',
      template: '<p>At ##FIELD:company##.</p>',
      contactFields: {},
    } as any, {});

    expect(result.template).toBe('<p>At .</p>');
  });

  it('does not collide with built-in tags of a similar name', async () => {
    const { processEmailTemplate } = await import('../mail-config/mailConfig.js');

    const result = await processEmailTemplate({
      ...base,
      subject: 'Hello',
      template: '<p>##FIELD:company## vs ##COMPANY_NAME##</p>',
      contactFields: { company: 'Acme' },
    } as any, { companyName: 'Arc CMS' });

    expect(result.template).toContain('Acme vs Arc CMS');
  });

  it('handles a log with no contactFields at all (pre-U4.5 docs)', async () => {
    const { processEmailTemplate } = await import('../mail-config/mailConfig.js');

    const result = await processEmailTemplate({
      ...base,
      subject: 'Hello',
      template: '<p>At ##FIELD:company|somewhere##</p>',
    } as any, {});

    expect(result.template).toContain('At somewhere');
  });

  it('resolves several fields in one template', async () => {
    const { processEmailTemplate } = await import('../mail-config/mailConfig.js');

    const result = await processEmailTemplate({
      ...base,
      subject: 'Hello',
      template: '<p>##FIELD:role## at ##FIELD:company##</p>',
      contactFields: { role: 'CTO', company: 'Acme' },
    } as any, {});

    expect(result.template).toContain('CTO at Acme');
  });
});

describe('processEmailTemplate — app user fields (CO6.5a)', () => {
  const base = { toName: 'Asha', toEmail: 'asha@example.com' };

  it('resolves ##APP.<path>## from the host fields carried on the log, dot paths included', async () => {
    const { processEmailTemplate } = await import('../mail-config/mailConfig.js');
    const result = await processEmailTemplate({
      ...base,
      subject: 'You are on ##APP.plan.tier##',
      template: '<p>Hi ##NAME##, Pro: ##APP.isPro##</p>',
      appFields: { 'plan.tier': 'pro', isPro: 'true' },
    } as any, {});
    expect(result.subject).toBe('You are on pro');
    expect(result.template).toContain('Hi Asha, Pro: true');
  });

  it('uses the fallback for a missing or empty value, and never leaves the raw tag', async () => {
    const { processEmailTemplate } = await import('../mail-config/mailConfig.js');
    const result = await processEmailTemplate({
      ...base,
      subject: 'Hello',
      template: '<p>##APP.plan.tier|free## / ##APP.city|there## / [##APP.missing##]</p>',
      appFields: { 'plan.tier': '' },
    } as any, {});
    expect(result.template).toContain('free / there / []');
    expect(result.template).not.toContain('##APP');
  });
});


describe('processEmailTemplate — merge values are data, never tags or markup (S1, S7)', () => {
  const settings = {
    companyName: 'Arc CMS',
    senderName: 'Team Arc',
    unsubscribeSecret: 'top-secret-signing-key',
    smtpPassword: 'legacy-smtp-password',
    smtp: { host: 'smtp.example.com', password: 'nested-password' },
  };
  const base = { toName: 'Ana', toEmail: 'ana@example.com', subject: 'Hello' };

  it('never resolves a tag that arrives inside a value', async () => {
    const { processEmailTemplate } = await import('../mail-config/mailConfig.js');

    const result = await processEmailTemplate({
      ...base,
      toName: '##UNSUBSCRIBE_SECRET##',
      template: '<p>##NAME## / ##APP.name## / ##FIELD:nick##</p>',
      appFields: { name: '##SMTP_PASSWORD##' },
      contactFields: { nick: '##COMPANY_NAME##' },
    } as any, settings as any);

    expect(result.template).toBe('<p>##UNSUBSCRIBE_SECRET## / ##SMTP_PASSWORD## / ##COMPANY_NAME##</p>');
    expect(result.template).not.toContain('top-secret-signing-key');
    expect(result.template).not.toContain('legacy-smtp-password');
  });

  it('reads only the allowed settings, never secrets or credentials', async () => {
    const { processEmailTemplate } = await import('../mail-config/mailConfig.js');

    const result = await processEmailTemplate({
      ...base,
      subject: '##UNSUBSCRIBE_SECRET##',
      template: '<p>##SENDER_NAME##|##UNSUBSCRIBE_SECRET##|##SMTP_PASSWORD##|##SMTP##</p>',
    } as any, settings as any);

    expect(result.template).toBe('<p>Team Arc|||</p>');
    expect(result.subject).toBe('');
    expect(result.unmappedTags).toEqual(expect.arrayContaining(['UNSUBSCRIBE_SECRET', 'SMTP_PASSWORD', 'SMTP']));
  });

  it('keeps log plumbing (bcc, template, objects) out of tags', async () => {
    const { processEmailTemplate } = await import('../mail-config/mailConfig.js');

    const result = await processEmailTemplate({
      ...base,
      bcc: 'owner@example.com',
      template: '<p>[##BCC##][##APP_FIELDS##][##EMAIL_HASH##]</p>',
      appFields: { plan: 'pro' },
      emailHash: 'abc',
    } as any, {});

    expect(result.template).toBe('<p>[][][]</p>');
  });

  it('escapes markup in every value in the body, and keeps the subject plain', async () => {
    const { processEmailTemplate } = await import('../mail-config/mailConfig.js');

    const result = await processEmailTemplate({
      ...base,
      toName: '<a href="https://evil.example">Reset</a>',
      subject: 'Hi ##NAME##, plan ##TO##',
      template: '<p>##NAME## ##APP.bio## ##FIELD:co## ##TO##</p>',
      appFields: { bio: 'Tom & "Jerry"' },
      contactFields: { co: "<b>O'Neil</b>" },
      to: '<i>pro</i>',
    } as any, {});

    expect(result.template).toBe(
      '<p>&lt;a href=&quot;https://evil.example&quot;&gt;Reset&lt;/a&gt; Tom &amp; &quot;Jerry&quot; '
      + '&lt;b&gt;O&#39;Neil&lt;/b&gt; &lt;i&gt;pro&lt;/i&gt;</p>',
    );
    expect(result.subject).toBe('Hi <a href="https://evil.example">Reset</a>, plan <i>pro</i>');
  });

  it('turns line breaks into <br> in the body and spaces in the subject', async () => {
    const { processEmailTemplate } = await import('../mail-config/mailConfig.js');

    const result = await processEmailTemplate({
      ...base,
      subject: '##TITLE##',
      template: '<div>##BODY##</div>',
      title: 'Daily\r\nsummary',
      body: '3 new signup(s)\n1 failed email(s)',
    } as any, {});

    expect(result.template).toBe('<div>3 new signup(s)<br>1 failed email(s)</div>');
    expect(result.subject).toBe('Daily summary');
  });

  it('escapes a fallback too, and records only ##TAG## forms as used tags', async () => {
    const { processEmailTemplate } = await import('../mail-config/mailConfig.js');

    const result = await processEmailTemplate({
      ...base,
      template: '<p>##FIELD:co|A & B## ##APP.plan|free## ##NAME##</p>',
    } as any, {});

    expect(result.template).toBe('<p>A &amp; B free Ana</p>');
    expect(result.usedTags).toEqual(['NAME']);
  });
});

describe('processEmailTemplate (a link that is only a path)', () => {
  it('warns about a path, written or filled in by a tag, and still sends the email as written', async () => {
    const { processEmailTemplate } = await import('../mail-config/mailConfig.js');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const result = await processEmailTemplate({
        id: 'log2',
        toEmail: 'reader@example.com',
        subject: 'News',
        type: 'broadcast',
        appData: { LINK: '/admin/users' },
        template: '<a href="/pricing">a</a><a href="##LINK##">b</a><a href="https://example.com/x">c</a><a href="#top">d</a><a href="//cdn.example.com/x">e</a><a href="mailto:a@example.com">f</a>',
      } as any, {});
      expect(result.pathLinks).toEqual(['/pricing', '##LINK##']);
      expect(result.template).toContain('href="/pricing"');
      const said = warn.mock.calls.map((call) => String(call[0])).find((line) => line.includes('no site address'));
      expect(said).toContain("template 'broadcast'");
      expect(said).toContain('(log log2)');
    } finally {
      warn.mockRestore();
    }
  });

  it('says nothing when every link is a full address', async () => {
    const { processEmailTemplate, linksWithPathOnly } = await import('../mail-config/mailConfig.js');
    const result = await processEmailTemplate({ toEmail: 'r@example.com', subject: 'Hi', template: '<a href="https://example.com">d</a>' } as any, {});
    expect(result.pathLinks).toBeUndefined();
    expect(linksWithPathOnly('<a data-href="/x" href="https://example.com">x</a>', (h) => h)).toEqual([]);
  });
});
