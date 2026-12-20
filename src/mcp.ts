#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import {
  applyMcpIdentityFromArgs,
  addNote,
  reconcileAndWake,
  authenticateAgent,
  NOTE_MAX_CHARS,
  recordCodexSessionId,
  createContext,
  createLogger,
  deniedMcpToolsFor,
  generateRequestId,
  inboxAck,
  inboxRead,
  listAgents,
  listRoles,
  loadCliRule,
  OrknexError,
  readAgentScreen,
  sendMessage,
  startAgent,
  spawnRoleDelivery,
  SUPPORTED_CLIS,
  stopAgent,
  toErrorResponse,
  writeAuditLog,
  type CallerContext,
  type Envelope,
  type OrknexContext,
} from './core/index.js';

const fallbackLogger = createLogger('orknex-mcp');

function toSuccessResult<T>(requestId: string, data: T): CallToolResult {
  const envelope: Envelope<T> = {
    ok: true,
    requestId,
    data,
  };
  return {
    content: [
      {
        type: 'text',
        text: JSON.stringify(envelope),
      },
    ],
  };
}

function toToolErrorResult(requestId: string, err: unknown): CallToolResult {
  const envelope = toErrorResponse(err, requestId);
  return {
    isError: true,
    content: [
      {
        type: 'text',
        text: JSON.stringify(envelope),
      },
    ],
  };
}

async function runAuthenticatedTool<T>(
  toolName: string,
  meta: unknown,
  handler: (ctx: OrknexContext, caller: CallerContext, requestId: string) => T | Promise<T>,
): Promise<CallToolResult> {
  const requestId = generateRequestId();
  let ctx: OrknexContext | undefined;

  try {
    ctx = createContext();

    const agentId = process.env.ORKNEX_AGENT_ID;
    const sessionToken = process.env.ORKNEX_SESSION_TOKEN;

    let caller: CallerContext;
    try {
      caller = authenticateAgent(ctx.db, agentId, sessionToken);
    } catch (authErr) {
      const errorCode = authErr instanceof OrknexError ? authErr.code : 'AUTH_INVALID';
      const callerId =
        agentId !== undefined && agentId.trim().length > 0 ? agentId.trim() : 'anonymous';
      writeAuditLog(ctx.db, {
        requestId,
        callerId,
        action: 'auth_failed',
        targetId: toolName,
        outcome: 'denied',
        errorCode,
        meta: { tool: toolName },
      });
      ctx.logger.warn('auth_failed', {
        requestId,
        tool: toolName,
        errorCode,
      });
      throw authErr;
    }

    if (caller.kind === 'agent') {
      // Codex names its conversation here; `orknex resume` needs it.
      recordCodexSessionId(ctx.db, caller.id, meta);
    }

    // Defense in depth for CLIs that run MCP tools without asking the operator (muse, grok).
    if (caller.kind === 'agent') {
      const cliRow = ctx.db.prepare('SELECT cli FROM agents WHERE id = ?').get(caller.id) as
        | { cli: string }
        | undefined;
      if (cliRow !== undefined) {
        let rule: ReturnType<typeof loadCliRule> | undefined;
        let ruleUnreadable = false;
        try {
          rule = loadCliRule(cliRow.cli, ctx.home);
        } catch {
          rule = undefined;
          ruleUnreadable = true;
        }
        // Fail closed: with no readable rule the rule-level deny list is unknown, so every mutating tool is refused.
        const denied = deniedMcpToolsFor(cliRow.cli, rule);
        if (ruleUnreadable) {
          for (const tool of ['agent_start', 'agent_stop', 'note_add']) {
            denied.add(tool);
          }
        }
        if (denied.has(toolName)) {
          writeAuditLog(ctx.db, {
            requestId,
            callerId: caller.id,
            action: 'mcp_tool_denied',
            targetId: toolName,
            outcome: 'denied',
            errorCode: 'POLICY_DENIED',
            meta: { tool: toolName, cli: cliRow.cli },
          });
          throw new OrknexError(
            'POLICY_DENIED',
            `${toolName} is not available to ${cliRow.cli} agents (they run MCP tools without operator approval)`,
          );
        }
      }
    }

    const data = await handler(ctx, caller, requestId);
    return toSuccessResult(requestId, data);
  } catch (err) {
    const errorEnvelope = toErrorResponse(err, requestId);
    const activeLogger = ctx ? ctx.logger : fallbackLogger;
    if (!errorEnvelope.ok) {
      activeLogger.warn('mcp_tool_error', {
        requestId,
        tool: toolName,
        errorCode: errorEnvelope.error.code,
        message: errorEnvelope.error.message,
      });
    }
    return toToolErrorResult(requestId, err);
  } finally {
    ctx?.close();
  }
}

/** Version from the package.json next to the compiled file; 'unknown' if it cannot be read. */
function packageVersion(): string {
  try {
    // dist/mcp.js sits one level below the package root, next to package.json in the published package.
    const pkg: unknown = JSON.parse(
      fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'package.json'), 'utf8'),
    );
    return typeof pkg === 'object' && pkg !== null && 'version' in pkg ? String(pkg.version) : 'unknown';
  } catch {
    return 'unknown';
  }
}

export function createOrknexMcpServer(): McpServer {
  const server = new McpServer({
    name: 'orknex',
    version: packageVersion(),
  });

  server.registerTool(
    'agent_start',
    {
      description: 'Start a new Orknex-managed child agent in an allowlisted directory. When the user asks for a kind of agent ("a tester", "bana bir testçi ajan aç"), pass `role`.',
      inputSchema: {
        cwd: z.string().min(1).describe('Absolute working directory; must be inside an allowed directory.'),
        cli: z.enum(SUPPORTED_CLIS).default('claude').describe('Agent CLI: claude, gemini (agy), codex, grok, muse or evren (Codex harness on the Evren LLM Gateway).'),
        name: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,31}$/).optional().describe('Optional agent name: lowercase letters, digits, - and _ (max 32). Auto-generated when omitted.'),
        idempotencyKey: z.string().min(1).max(128).optional().describe('Optional key that makes a retried start return the same agent instead of starting a second one.'),
        worktree: z.union([z.boolean(), z.string().min(1).max(64)]).optional().describe('true or a branch name: run the agent in an isolated git worktree.'),
        model: z
          .string()
          .regex(/^[a-z0-9][a-z0-9._-]{0,39}$/)
          .optional()
          .describe('Model: for cli "claude" an alias or id (sonnet, opus, claude-sonnet-5-5); for cli "evren" an Evren model id (default deepseek-v4.1-flash; tool-capable: deepseek-v4.1-flash, glm-5.3, qwen3.8-flash-next, gemma-4-31b, qwen3-vl-30b); for cli "gemini" (agy) an agy model id starting with "gemini-" as listed by `agy models`, including the effort suffix (e.g. gemini-4-hydrogen-high, gemini-4-neon-medium, gemini-3.8-flash-low).'),
        readOnly: z
          .boolean()
          .optional()
          .describe('Read-only analysis profile (claude, gemini, codex): file reads in cwd, web reads on webDomains (claude/gemini) and writes only into the returned outDir run without approval prompts; repo writes are denied. For codex the agent runs with approval policy never in a sandbox rooted at outDir (no network): commands that need more fail instead of prompting; tell it the repo path in the task. Not supported for grok (it cannot refuse writes without prompting; give grok read/grep-only tasks instead).'),
        webDomains: z
          .array(z.string().min(1).max(253))
          .max(10)
          .optional()
          .describe('Read-only profile only: hostnames the agent may fetch without a prompt (e.g. developers.google.com).'),
        role: z
          .string()
          .min(1)
          .max(64)
          .optional()
          .describe('Optional role by name; the agent receives its instructions as its first message. Ready-made: tester (testci), reviewer (inceleyici; reviews only, instruction only), coder (kodlayici), advisor (danisman; critiques a plan, writes no code). The operator may have more: see `availableRoles` in agent_list. You cannot create or change roles. Local only.'),
      },
    },
    async (args, extra) =>
      runAuthenticatedTool('agent_start', extra._meta, (ctx, caller, requestId) => {
        const started = startAgent(ctx, caller, args, requestId);
        if ((started.role !== undefined || started.notesMessageId !== undefined) && !started.deduplicated) {
          spawnRoleDelivery(fileURLToPath(new URL('./cli.js', import.meta.url)), ctx.home, started.agentId, started.role === undefined ? started.notesMessageId : undefined);
        }
        return started;
      }),
  );

  server.registerTool(
    'note_add',
    {
      description:
        'Save a short note about this project for the other agents working on it (they get it now, and new agents get it when they start). Use it for facts worth not rediscovering: how to run or test, a trap, a decision the operator made. Not for tasks or status (use agent_send). The operator is asked before it is saved.',
      inputSchema: {
        body: z.string().min(1).max(NOTE_MAX_CHARS).describe(`The note, at most ${NOTE_MAX_CHARS} characters. No secrets.`),
      },
      annotations: { readOnlyHint: false },
    },
    async (args, extra) =>
      runAuthenticatedTool('note_add', extra._meta, (ctx, caller, requestId) => {
        const { note, sentTo } = addNote(ctx, caller, { body: args.body }, requestId);
        if (sentTo.length > 0) {
          reconcileAndWake(ctx, requestId);
        }
        return { noteId: note.id, sentTo };
      }),
  );

  server.registerTool(
    'agent_list',
    {
      description: 'List Orknex-managed agents and reconcile live tmux states. Local results also name the roles agent_start accepts (`availableRoles`).',
      inputSchema: {
        includeStopped: z.boolean().optional().describe('Also list stopped/dead agents (default false).'),
        limit: z.number().int().min(1).max(100).optional().describe('Maximum number of agents to return.'),
      },
    },
    async (args, extra) =>
      runAuthenticatedTool('agent_list', extra._meta, (ctx, caller, requestId) => {
        // Names only: agents pick a role, its text goes to the agent that gets it.
        const availableRoles = listRoles(ctx.home, ctx.config.language ?? 'tr').map((r) => r.name);
        return { ...listAgents(ctx, caller, args, requestId), availableRoles };
      }),
  );

  server.registerTool(
    'agent_send',
    {
      description: 'Send a redacted message to an active agent inbox with safe wake delivery.',
      inputSchema: {
        to: z.string().min(1).max(128).describe('Recipient agent name or id, or "operator" to message the human operator.'),
        body: z.string().min(1).describe('The message text (the task or the reply). Required.'),
        idempotencyKey: z.string().min(1).max(128).describe('Required unique key for this message, e.g. "task-1". Reuse the same key only to retry the same message.'),
        replyTo: z.string().regex(/^msg_[0-9a-f]{16}$/).optional().describe('When this message answers one you received, its messageId from inbox_read (links the answer to its task).'),
      },
    },
    async (args, extra) =>
      runAuthenticatedTool('agent_send', extra._meta, (ctx, caller, requestId) => {
        return sendMessage(ctx, caller, args, requestId);
      }),
  );

  server.registerTool(
    'inbox_read',
    {
      description: "Read pending messages in the caller agent's own inbox.",
      inputSchema: {
        limit: z.number().int().min(1).max(50).optional().describe('Maximum number of pending messages to return.'),
      },
    },
    async (args, extra) =>
      runAuthenticatedTool('inbox_read', extra._meta, (ctx, caller, requestId) =>
        inboxRead(ctx, caller, args, requestId),
      ),
  );

  server.registerTool(
    'inbox_ack',
    {
      description: "Acknowledge a pending message in the caller agent's own inbox.",
      inputSchema: {
        messageId: z.string().min(1).max(128).describe('The id of a message returned by inbox_read (msg_...).'),
      },
    },
    async (args, extra) =>
      runAuthenticatedTool('inbox_ack', extra._meta, (ctx, caller, requestId) =>
        inboxAck(ctx, caller, args, requestId),
      ),
  );

  server.registerTool(
    'agent_screen',
    {
      description: "Read recent redacted terminal lines and classified state of your own, your parent's or a descendant agent's screen.",
      inputSchema: {
        agent: z.string().min(1).max(128).describe('Name or id of the agent to read (the parameter is called "agent", not "target").'),
        lines: z.number().int().min(1).max(200).optional().describe('How many tail lines to read (default 60).'),
      },
    },
    async (args, extra) =>
      runAuthenticatedTool('agent_screen', extra._meta, (ctx, caller, requestId) => {
        return readAgentScreen(ctx, caller, args, requestId);
      }),
  );

  server.registerTool(
    'agent_stop',
    {
      description: 'Stop a strict descendant agent and its active descendants bottom-up.',
      inputSchema: {
        agent: z.string().min(1).max(128).describe('Name or id of a descendant agent to stop (the parameter is called "agent", not "target").'),
      },
    },
    async (args, extra) =>
      runAuthenticatedTool('agent_stop', extra._meta, (ctx, caller, requestId) => {
        return stopAgent(ctx, caller, args, requestId);
      }),
  );

  return server;
}

function loadEnvFileIdentity(): boolean {
  try {
    // Must run before any createContext()/authenticateAgent(): it supplies ORKNEX_HOME and the identity.
    applyMcpIdentityFromArgs(process.argv.slice(2), process.env);
    return true;
  } catch (err) {
    // stdout is JSON-RPC only; the failure goes to stderr as one JSON line without the file contents.
    const envelope = toErrorResponse(err, generateRequestId());
    process.stderr.write(`${JSON.stringify(envelope)}\n`);
    process.exitCode = 1;
    return false;
  }
}

async function main(): Promise<void> {
  if (!loadEnvFileIdentity()) {
    return;
  }
  const server = createOrknexMcpServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
  fallbackLogger.info('mcp_server_started');
}

main().catch((err: unknown) => {
  fallbackLogger.error('mcp_server_fatal', {
    message: err instanceof Error ? err.message : String(err),
  });
  process.exitCode = 1;
});
