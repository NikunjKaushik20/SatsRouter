import { prisma } from "../db";
import { logEvent } from "../events";
import { selectProviderTRACE } from "../trace";
import { callL402Endpoint } from "../lightning";
import { settleProviderPayout } from "../payouts";
import type {
  FederationPeer,
  FederatedProvider,
  FederationRegistrySync,
  CrossInstanceRouteRequest,
  CrossInstanceRouteResult,
  FederationMessage,
  FederationBlacklistEntry,
} from "./protocol";

const PEER_CACHE = new Map<string, FederationPeer>();
const FEDERATED_PROVIDERS = new Map<string, FederatedProvider>();
const BLACKLIST = new Map<string, FederationBlacklistEntry>();

export class FederationServer {
  private peers: Map<string, FederationPeer> = new Map();
  private heartbeatInterval: ReturnType<typeof setInterval> | null = null;

  constructor(private localPeerId: string, private localUrl: string) {
    this.peers = PEER_CACHE;
  }

  async start(port: number = 3457) {
    const { createServer } = await import("http");
    
    const server = createServer(async (req, res) => {
      if (req.method === "POST" && req.url === "/federation/message") {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(chunk);
        const body = JSON.parse(Buffer.concat(chunks).toString());
        
        try {
          const result = await this.handleMessage(body);
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify(result));
        } catch (err) {
          res.writeHead(500, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: String(err) }));
        }
      } else if (req.method === "GET" && req.url === "/federation/peers") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(Array.from(this.peers.values())));
      } else if (req.method === "GET" && req.url === "/federation/providers") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(Array.from(FEDERATED_PROVIDERS.values())));
      } else {
        res.writeHead(404);
        res.end("Not Found");
      }
    });

    server.listen(port, () => {
      console.log(`Federation server listening on port ${port}`);
    });

    this.startHeartbeat();
  }

  private startHeartbeat() {
    this.heartbeatInterval = setInterval(async () => {
      for (const [peerId, peer] of this.peers) {
        const age = Date.now() - peer.lastSeen.getTime();
        if (age > 5 * 60 * 1000) {
          this.peers.delete(peerId);
          await logEvent("federation", `Peer ${peer.name} timed out`, { peerId });
        }
      }
    }, 60_000);
  }

  async addPeer(peer: FederationPeer) {
    this.peers.set(peer.id, peer);
    await logEvent("federation", `Added peer: ${peer.name}`, { peerId: peer.id, url: peer.url });
    await this.syncRegistryWithPeer(peer);
  }

  async handleMessage(msg: FederationMessage): Promise<unknown> {
    const sender = this.peers.get(msg.from);
    if (!sender) {
      throw new Error(`Unknown peer: ${msg.from}`);
    }

    switch (msg.type) {
      case "heartbeat":
        sender.lastSeen = new Date();
        return { ok: true };

      case "registry_sync":
        return this.handleRegistrySync(msg.payload as FederationRegistrySync);

      case "route_request":
        return this.handleRouteRequest(msg.payload as CrossInstanceRouteRequest);

      case "route_result":
        return this.handleRouteResult(msg.payload as CrossInstanceRouteResult);

      case "blacklist":
        return this.handleBlacklist(msg.payload as FederationBlacklistEntry);

      default:
        return { ok: false, error: "Unknown message type" };
    }
  }

  private async handleRegistrySync(sync: FederationRegistrySync) {
    for (const peer of sync.peers) {
      this.peers.set(peer.id, peer);
    }
    for (const provider of sync.providers) {
      FEDERATED_PROVIDERS.set(provider.id, provider);
    }
    await logEvent("federation", `Registry synced: ${sync.peers.length} peers, ${sync.providers.length} providers`, {
      syncId: sync.syncId,
    });
    return { ok: true };
  }

  private async handleRouteRequest(req: CrossInstanceRouteRequest) {
    if (BLACKLIST.has(req.preferredPeerId || "")) {
      return { error: "Preferred peer is blacklisted" };
    }

    const localProviders = await prisma.provider.findMany({
      where: { capability: req.capability, isActive: true },
    });

    if (localProviders.length === 0) {
      return { error: "No local providers for capability" };
    }

    const selected = localProviders.find((p) => p.priceSats <= req.maxPriceSats);
    if (!selected) {
      return { error: "No providers within budget" };
    }

    const providerUrl = selected.endpointUrl.startsWith("/")
      ? `${process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000"}${selected.endpointUrl}`
      : selected.endpointUrl;

    const result = await callL402Endpoint(providerUrl, req.input as Record<string, unknown>);

    return {
      jobId: req.jobId,
      providerId: selected.id,
      peerId: this.localPeerId,
      providerName: selected.name,
      priceSats: selected.priceSats,
      result: await result.response.json(),
      paymentHash: result.paymentHash,
      preimage: result.preimage,
    } satisfies CrossInstanceRouteResult;
  }

  private async handleRouteResult(result: CrossInstanceRouteResult) {
    await logEvent("federation", `Cross-instance result received from ${result.peerId}`, {
      providerName: result.providerName,
      priceSats: result.priceSats,
    });
    return { ok: true };
  }

  private async handleBlacklist(entry: FederationBlacklistEntry) {
    BLACKLIST.set(entry.providerId, entry);
    await logEvent("federation", `Provider blacklisted: ${entry.providerId}`, {
      reason: entry.reason,
      reportedBy: entry.reportedBy,
    });
    return { ok: true };
  }

  async syncRegistryWithPeer(peer: FederationPeer) {
    const localProviders = await prisma.provider.findMany({
      where: { isActive: true },
    });

    const sync: FederationRegistrySync = {
      peers: Array.from(this.peers.values()),
      providers: localProviders.map((p) => ({
        id: p.id,
        name: p.name,
        capability: p.capability,
        priceSats: p.priceSats,
        reputationScore: p.reputationScore,
        peerId: this.localPeerId,
        endpointUrl: p.endpointUrl,
        isActive: p.isActive,
        lastSynced: new Date(),
      })),
      timestamp: new Date(),
      syncId: crypto.randomUUID(),
    };

    await this.sendToPeer(peer.id, { type: "registry_sync", payload: sync });
  }

  async routeAcrossFederation(req: CrossInstanceRouteRequest): Promise<CrossInstanceRouteResult | null> {
    for (const [peerId, peer] of this.peers) {
      if (req.preferredPeerId && peerId !== req.preferredPeerId) continue;
      if (BLACKLIST.has(peerId)) continue;

      try {
        const result = await this.sendToPeer(peerId, {
          type: "route_request",
          payload: req,
        });
        if (result && !result.error) {
          return result as CrossInstanceRouteResult;
        }
      } catch {
        continue;
      }
    }
    return null;
  }

  private async sendToPeer(peerId: string, data: Partial<FederationMessage>) {
    const peer = this.peers.get(peerId);
    if (!peer) return null;

    const msg: FederationMessage = {
      type: data.type || "heartbeat",
      from: this.localPeerId,
      to: peerId,
      payload: data.payload,
      timestamp: new Date(),
      signature: "",
    };

    const res = await fetch(`${peer.url}/federation/message`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(msg),
    });

    return res.json();
  }

  getFederatedProviders(): FederatedProvider[] {
    return Array.from(FEDERATED_PROVIDERS.values());
  }

  getPeers(): FederationPeer[] {
    return Array.from(this.peers.values());
  }

  stop() {
    if (this.heartbeatInterval) {
      clearInterval(this.heartbeatInterval);
    }
  }
}