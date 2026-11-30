/**
 * A stand-in for the OpenCode v2 plugin context (`Plugin.Context` from @opencode/plugin):
 * only the domains the toolkit uses. It records hook registrations and MCP transforms,
 * serves canned session messages, and lets a test push server events.
 */

type Hook = (event: any) => unknown;

export type FakeOptions = {
  directory: string;
  /** What `session.context` returns, per session. */
  messages?: Record<string, unknown[]>;
  /** Parent of each child session. */
  parents?: Record<string, string>;
  /** Make the next N `session.synthetic` calls reject before admitting anything. */
  syntheticFails?: number;
  /** Make `session.synthetic` admit the message, then reject (an interrupted call). */
  syntheticFailsAfterAdmit?: boolean;
  /** A session's own directory, when it differs from the plugin instance's location. */
  sessionDirectories?: Record<string, string>;
  /** The plugin instance's remote workspace, if any. */
  workspaceID?: string;
};

export function createFakeContext(options: FakeOptions) {
  const toolHooks = new Map<string, Hook>();
  const sessionHooks = new Map<string, Hook>();
  const mcpTransforms: Array<(editor: any) => void> = [];
  const synthetic: any[] = [];
  const contextCalls: string[] = [];
  let failures = options.syntheticFails ?? 0;
  const subscribers = new Set<{ push: (event: any) => void; types?: Set<string> }>();

  const ctx = {
    location: {
      directory: options.directory,
      ...(options.workspaceID ? { workspaceID: options.workspaceID } : {}),
    },
    tool: {
      hook: async (name: string, callback: Hook) => {
        toolHooks.set(name, callback);
        return { dispose: async () => void toolHooks.delete(name) };
      },
    },
    session: {
      hook: async (name: string, callback: Hook) => {
        sessionHooks.set(name, callback);
        return { dispose: async () => void sessionHooks.delete(name) };
      },
      context: async ({ sessionID }: { sessionID: string }) => {
        contextCalls.push(sessionID);
        return options.messages?.[sessionID] ?? [];
      },
      synthetic: async (input: any) => {
        if (failures > 0) {
          failures--;
          throw new Error("admission failed");
        }
        // OpenCode's inbox admits a message id once: a second call with the same id
        // returns the first admission (SessionInbox.reconcile). Without an id it makes
        // a new one. The message row appears in context() only on delivery, later.
        if (input.id !== undefined && synthetic.some((m) => m.id === input.id)) return {};
        if (input.id !== undefined && !/^msg_/.test(input.id)) throw new Error("invalid message id");
        synthetic.push(input);
        if (options.syntheticFailsAfterAdmit) throw new Error("interrupted after admission");
        return {};
      },
      get: async ({ sessionID }: { sessionID: string }) => ({
        id: sessionID,
        location: { directory: options.sessionDirectories?.[sessionID] ?? options.directory },
        ...(options.parents?.[sessionID] ? { parentID: options.parents[sessionID] } : {}),
      }),
    },
    mcp: {
      transform: async (callback: (editor: any) => void) => {
        mcpTransforms.push(callback);
        return { dispose: async () => {} };
      },
    },
    event: {
      subscribe: (opts?: { types?: string[]; signal?: AbortSignal }) => {
        const queue: any[] = [];
        let wake: (() => void) | null = null;
        const sub = {
          types: opts?.types?.length ? new Set(opts.types) : undefined,
          push: (event: any) => {
            queue.push(event);
            wake?.();
          },
        };
        subscribers.add(sub);
        const aborted = () => opts?.signal?.aborted === true;
        opts?.signal?.addEventListener("abort", () => {
          subscribers.delete(sub);
          wake?.();
        });
        return {
          async *[Symbol.asyncIterator]() {
            while (!aborted()) {
              if (queue.length === 0) await new Promise<void>((r) => (wake = r));
              wake = null;
              while (queue.length > 0 && !aborted()) yield queue.shift();
            }
          },
        };
      },
    },
  };

  /** Run the MCP transforms against a config map, the way OpenCode's editor applies them. */
  function applyMcp(servers: Record<string, any>) {
    const editor = {
      list: () => Object.entries(servers),
      get: (name: string) => servers[name],
      set: (name: string, config: any) => void (servers[name] = config),
      update: (name: string, update: (config: any) => void) => {
        if (servers[name]) update(servers[name]);
      },
      remove: (name: string) => void delete servers[name],
    };
    for (const transform of mcpTransforms) transform(editor);
    return servers;
  }

  /** Deliver a server event to every matching subscriber, then let the loops run. */
  async function emit(event: any) {
    for (const sub of subscribers) {
      if (!sub.types || sub.types.has(event.type)) sub.push(event);
    }
    await new Promise((r) => setTimeout(r, 5));
  }

  return {
    ctx,
    toolHooks,
    sessionHooks,
    synthetic,
    contextCalls,
    subscriberCount: () => subscribers.size,
    applyMcp,
    emit,
    before: (event: any) => toolHooks.get("execute.before")!(event),
    after: (event: any) => toolHooks.get("execute.after")!(event),
    idle: (event: any) => sessionHooks.get("experimental.idle")!(event),
  };
}
