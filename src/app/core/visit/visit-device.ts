/**
 * Device facts for visit details, read from the user agent. The same rules as
 * arc-site.js on published pages, so a signup from either reads alike.
 */
export { isDisposableEmail } from '../../../shared/data/disposable-email-domains';

export function deviceTypeOf(ua: string): 'desktop' | 'mobile' | 'tablet' {
    if (/iPad|Android(?!.*Mobile)|tablet/i.test(ua)) return 'tablet';
    if (/Mobile|iPhone|iPod|Android.*Mobile|webOS|BlackBerry|IEMobile|Opera Mini/i.test(ua)) return 'mobile';
    return 'desktop';
}

export function osName(ua: string): string {
    let m: RegExpMatchArray | null;
    if (/Windows NT 10/i.test(ua)) return 'Windows 10';
    if (/Windows NT 6.3/i.test(ua)) return 'Windows 8.1';
    if (/Windows NT 6.2/i.test(ua)) return 'Windows 8';
    if (/Windows NT 6.1/i.test(ua)) return 'Windows 7';
    if (/Windows/i.test(ua)) return 'Windows';
    if (/iPhone|iPad|iPod/i.test(ua)) return (m = ua.match(/OS (\d+_\d+)/)) ? `iOS ${m[1].replace('_', '.')}` : 'iOS';
    if (/Mac OS X/i.test(ua)) return (m = ua.match(/Mac OS X (\d+[._]\d+)/)) ? `macOS ${m[1].replace('_', '.')}` : 'macOS';
    if (/Android/i.test(ua)) return (m = ua.match(/Android (\d+\.?\d*)/)) ? `Android ${m[1]}` : 'Android';
    if (/CrOS/i.test(ua)) return 'Chrome OS';
    if (/Linux/i.test(ua)) return 'Linux';
    return 'Unknown';
}

export function browserName(ua: string): string {
    if (/Edg\//i.test(ua)) return 'Edge';
    if (/OPR\//i.test(ua) || /Opera/i.test(ua)) return 'Opera';
    if (/Chrome/i.test(ua) && !/Chromium/i.test(ua)) return 'Chrome';
    if (/Safari/i.test(ua) && !/Chrome/i.test(ua)) return 'Safari';
    if (/Firefox/i.test(ua)) return 'Firefox';
    if (/MSIE|Trident/i.test(ua)) return 'Internet Explorer';
    return 'Unknown';
}

export function browserVersion(ua: string): string {
    let m: RegExpMatchArray | null = null;
    if (/Edg\//i.test(ua)) m = ua.match(/Edg\/(\d+)/);
    else if (/OPR\//i.test(ua)) m = ua.match(/OPR\/(\d+)/);
    else if (/Chrome/i.test(ua)) m = ua.match(/Chrome\/(\d+)/);
    else if (/Safari/i.test(ua) && !/Chrome/i.test(ua)) m = ua.match(/Version\/(\d+)/);
    else if (/Firefox/i.test(ua)) m = ua.match(/Firefox\/(\d+)/);
    return m ? m[1] : '';
}
