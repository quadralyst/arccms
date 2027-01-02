/**
 * What an app writes to give an AI assistant its own tools (docs/app/mcp-tools.html),
 * and who is calling when one runs.
 */
import type { z } from 'zod';

/** The admin an assistant is connected for, checked again on this very call. */
export interface McpAdmin {
    /** Their sign-in uid. */
    uid: string;
    /** The id of their `users` record. */
    userId: string;
    name: string;
    /** The site's time zone, an IANA name, `UTC` when none is set. */
    zone: string;
}

type Shape = Record<string, z.ZodType>;

/** One tool of the app's own. Write it with `mcpTool()`, which works out what `run` is given. */
export interface ArcMcpTool<Input extends Shape = any> {
    /** Lower case letters, digits and `_`, starting with a letter: `see_orders`. */
    name: string;
    /** What people read, on the page that asks for permission and in Settings: `See orders`. */
    title: string;
    /** What the assistant reads, to know when to use it and what it answers. */
    description: string;
    /** The input, field by field, each a `z` type with a `.describe()`. Leave it out for a tool that takes none. */
    input?: Input;
    /** Whether it changes anything. Such a tool needs the connection's permission to make changes. */
    changes: boolean;
    /** The work. What it returns is sent as the answer. Throw `new McpRefusal('...')` to say why it cannot. */
    run: (input: { [Key in keyof Input]: z.output<Input[Key]> }, admin: McpAdmin) => Promise<unknown> | unknown;
}

/** A reason the assistant is told, word for word. Any other error is logged, and answered with a general one. */
export class McpRefusal extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'McpRefusal';
    }
}

/** A tool as written, with `run` typed from its `input`. */
export function mcpTool<Input extends Shape>(tool: ArcMcpTool<Input>): ArcMcpTool {
    return tool;
}

// ── For Arc CMS's own tools ────────────────────────────────────────────────

/** Who is calling, with the connection it comes through, which an app's tool is not told. */
export interface McpCaller extends McpAdmin {
    connection: string;
    /** The assistant's name, '' when it gave none. */
    assistant: string;
}

/** The answer of a tool that changed an entry, with what Settings, AI assistants lists of it. */
export class Changed {
    constructor(readonly answer: unknown, readonly change: { type: string; docId: string; title: string; version?: string; keptId?: string }) {}
}

/** One of Arc CMS's own tools, with `run` typed from its `input`. */
export function arcTool<Input extends Shape>(tool: Omit<ArcMcpTool<Input>, 'run'> & { run: (input: { [Key in keyof Input]: z.output<Input[Key]> }, caller: McpCaller) => Promise<unknown> }): ArcMcpTool {
    return tool as unknown as ArcMcpTool;
}
