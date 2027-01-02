/**
 * An AI assistant asks to connect to this site (docs/features/mcp.html#allow).
 *
 * The assistant sends the admin here with what it asks for in the address. They sign in as
 * usual if they are not, see who is asking and what it will be able to do, and press Allow.
 * Nothing is allowed without that press, and the server checks the admin and the request
 * again (functions/src/mcp). Full screen, outside the admin: no menu to wander off through.
 */
import { afterNextRender, ChangeDetectionStrategy, Component, computed, DOCUMENT, inject, signal } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { TranslocoPipe } from '@jsverse/transloco';
import { firstValueFrom } from 'rxjs';
import { LoaderComponent } from '../../../shared/components/loader/loader.component';
import { AssistantsService, arcToolKey, refusedWhy, type AskedFor, type AssistantAsking } from '../../core/assistants/assistants.service';
import { safeRedirect } from '../../core/home/home';
import { AuthState } from '../(auth)/auth.store';

/** What the sign-in standard puts in the address; anything else there is left out. */
const ASKED = ['response_type', 'client_id', 'redirect_uri', 'scope', 'state', 'code_challenge', 'code_challenge_method', 'resource'];
const PAGE = '/assistant-permission';
const KEPT = 'arc-assistant-asked';

type State = 'loading' | 'framed' | 'not-admin' | 'unknown' | 'failed' | 'asking' | 'done';

@Component({
    selector: 'arc-assistant-permission',
    imports: [TranslocoPipe, LoaderComponent],
    changeDetection: ChangeDetectionStrategy.OnPush,
    host: { ngSkipHydration: 'true' },
    templateUrl: './assistant-permission.component.html',
    styleUrl: './assistant-permission.component.css',
})
export class AssistantPermissionComponent {
    private readonly api = inject(AssistantsService);
    private readonly auth = inject(AuthState);
    private readonly router = inject(Router);
    private readonly route = inject(ActivatedRoute);
    private readonly window = inject(DOCUMENT).defaultView;

    readonly state = signal<State>('loading');
    readonly asking = signal<AssistantAsking | null>(null);
    readonly canWrite = signal(true);
    readonly busy = signal<'' | 'allow' | 'refuse'>('');
    readonly problem = signal<'' | 'full' | 'other'>('');
    readonly allowed = signal(false);
    readonly signedInAs = signal('');

    readonly toolKey = arcToolKey;
    readonly tools = computed(() => [...(this.asking()?.arcTools ?? []), ...(this.asking()?.appTools ?? [])]);
    /** Nothing to switch when no tool changes anything. */
    readonly hasChanges = computed(() => this.tools().some((tool) => tool.changes));

    private asked: AskedFor = {};

    constructor() {
        afterNextRender(() => void this.start());
    }

    async start(): Promise<void> {
        this.state.set('loading');
        // Another site showing this page inside its own could trick a press out of somebody.
        if (this.window && this.window.top !== this.window.self) return this.state.set('framed');
        this.asked = this.readAsked();
        if (!this.asked['client_id']) return this.state.set('unknown');
        try {
            const person = await this.auth.recordReady();
            if (!person) return void this.signIn();
            this.signedInAs.set(person.email || person.name || '');
            if (person.role !== 'admin') return this.state.set('not-admin');
            this.asking.set(await this.api.asking(this.asked));
            this.state.set('asking');
        } catch (error) {
            const why = refusedWhy(error);
            if (why === 'assistant-not-admin') this.state.set('not-admin');
            else if (why === 'assistant-unknown' || why === 'assistant-unreadable') this.state.set('unknown');
            else {
                console.error('Assistant permission:', error);
                this.state.set('failed');
            }
        }
    }

    async answer(allowed: boolean): Promise<void> {
        if (this.busy()) return;
        this.busy.set(allowed ? 'allow' : 'refuse');
        this.problem.set('');
        try {
            const to = await this.api.answer(this.asked, allowed, this.hasChanges() && this.canWrite());
            this.forget();
            this.allowed.set(allowed);
            // A desktop app opens beside this page, which then stays: it says the rest.
            this.state.set('done');
            this.leaveTo(to);
        } catch (error) {
            console.error('Assistant permission:', error);
            this.problem.set(refusedWhy(error) === 'assistant-full' ? 'full' : 'other');
        } finally {
            this.busy.set('');
        }
    }

    /** Signed in as somebody who may not: out, and back here as somebody else. */
    async useAnother(): Promise<void> {
        await firstValueFrom(this.auth.logout(), { defaultValue: undefined }).catch(() => undefined);
        this.signIn();
    }

    /** A method so a test can see where it goes. */
    leaveTo(address: string): void {
        this.window?.location.assign(address);
    }

    private signIn(): void {
        const whole = `${PAGE}?${new URLSearchParams(this.asked)}`;
        // A request too long to travel in the sign-in page's address waits in this tab.
        void this.router.navigate(['/signup'], { queryParams: { redirect: safeRedirect(whole) ?? PAGE }, replaceUrl: true });
    }

    private readAsked(): AskedFor {
        const params = this.route.snapshot.queryParamMap;
        if (!params.has('client_id')) return this.kept();
        const asked = Object.fromEntries(ASKED.flatMap((name) => (params.has(name) ? [[name, params.get(name) ?? '']] : [])));
        try {
            this.window?.sessionStorage.setItem(KEPT, JSON.stringify(asked));
        } catch { /* Storage is off: a long request then asks the admin to start again. */ }
        return asked;
    }

    private kept(): AskedFor {
        try {
            return JSON.parse(this.window?.sessionStorage.getItem(KEPT) ?? '{}') ?? {};
        } catch {
            return {};
        }
    }

    private forget(): void {
        try {
            this.window?.sessionStorage.removeItem(KEPT);
        } catch { /* Nothing was kept. */ }
    }
}
