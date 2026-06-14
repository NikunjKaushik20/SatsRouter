import { z } from "zod";

export interface FederationPeer {
  id: string;
  name: string;
  url: string;
  publicKey: string;
  lastSeen: Date;
  capabilities: string[];
  trustScore: number;
}

export interface FederationRegistrySync {
  peers: FederationPeer[];
  providers: FederatedProvider[];
  timestamp: Date;
  syncId: string;
}

export interface FederatedProvider {
  id: string;
  name: string;
  capability: string;
  priceSats: number;
  reputationScore: number;
  peerId: string;
  endpointUrl: string;
  isActive: boolean;
  lastSynced: Date;
}

export interface CrossInstanceRouteRequest {
  jobId: string;
  capability: string;
  input: unknown;
  requesterPeerId: string;
  maxPriceSats: number;
  preferredPeerId?: string;
}

export interface CrossInstanceRouteResult {
  jobId: string;
  providerId: string;
  peerId: string;
  providerName: string;
  priceSats: number;
  result: unknown;
  paymentHash: string;
  preimage: string;
  zkProofVerified?: boolean;
}

export interface FederationMessage {
  type: "registry_sync" | "route_request" | "route_result" | "payment_proof" | "heartbeat" | "blacklist";
  from: string;
  to?: string;
  payload: unknown;
  timestamp: Date;
  signature: string;
}

export interface FederationBlacklistEntry {
  providerId: string;
  reason: string;
  reportedBy: string;
  timestamp: Date;
  evidence?: string;
}

export const FederationMessageSchema = z.object({
  type: z.enum(["registry_sync", "route_request", "route_result", "payment_proof", "heartbeat", "blacklist"]),
  from: z.string(),
  to: z.string().optional(),
  payload: z.unknown(),
  timestamp: z.string().transform((s) => new Date(s)),
  signature: z.string(),
});