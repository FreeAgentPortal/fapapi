export const CAPABILITIES = ['agent'] as const;
export type Capability = (typeof CAPABILITIES)[number];
export const MCP_PATH = '/api/v1/mcp';
export interface McpConfig {
  resource: string;
  origin: string;
  hosts: string[];
  origins: string[];
}
export type Modes = Record<string, 'allow' | 'ask' | 'review'>;
export type Role = 'athlete' | 'admin' | 'scout';
export interface Actor {
  grantId: string;
  clientId: string;
  ownerId: string;
  capabilities: Capability[];
  ceiling: Capability[];
  role: Role;
  profileId: string;
  name: string;
  modes: Modes;
  version: number;
  expiresAt: Date;
  scoutId?: string;
  permissions: string[];
}
