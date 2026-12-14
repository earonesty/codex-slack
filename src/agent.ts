import { EventEmitter } from 'node:events';
import type { LocalAttachment } from './attachments.ts';
import type { ServerRequest } from './rpc.ts';
import type { AgentOptions } from './config.ts';

export type AgentThread = {
  id: string;
  cwd: string;
  name?: string;
  preview?: string;
  createdAt?: number;
  updatedAt?: number;
  status?: { type?: string };
};

export type AgentCapabilities = {
  threadDiscovery: boolean;
  interactiveRequests: boolean;
};

export class AgentError extends Error {}

export type GoalCommand = 'status' | 'resume';

export type CodexPermissions = {
  sandbox?: 'read-only' | 'workspace-write' | 'danger-full-access';
  approvalPolicy?: 'on-request' | 'never' | 'untrusted';
};

/**
 * The Slack side consumes this normalized session/turn contract. Drivers own
 * their native process protocol and translate it to Codex-shaped turn events.
 */
export abstract class Agent extends EventEmitter {
  abstract readonly name: string;
  abstract readonly active: Map<string, string>;
  abstract readonly capabilities: AgentCapabilities;

  abstract start(): Promise<void>;
  abstract check(): Promise<void>;
  abstract close(): void;
  abstract create(cwd: string, options?: AgentOptions): Promise<string>;
  abstract resume(thread: string, cwd?: string): Promise<void>;
  abstract read(thread: string): Promise<AgentThread>;
  abstract list(cwd: string, limit?: number): Promise<{ threads: AgentThread[]; more: boolean }>;
  abstract input(thread: string, cwd: string, text: string, files?: LocalAttachment[], options?: AgentOptions): Promise<void>;
  abstract interrupt(thread: string): Promise<boolean>;
  abstract status(thread: string, cwd?: string): Promise<string>;
  async goal(_thread: string, _cwd: string, _command: GoalCommand): Promise<string> {
    return `${this.name} does not support goals through this bridge.`;
  }
  async refreshBrowser(_thread: string, _cwd: string): Promise<string> {
    return `${this.name} does not support desktop browser attachment recovery.`;
  }

  // Only drivers advertising interactiveRequests emit request events.
  abstract respond(id: string | number, result: unknown): void;
  abstract reject(id: string | number, message: string): void;
}

export type AgentRequest = ServerRequest;
