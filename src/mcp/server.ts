#!/usr/bin/env node

/**
 * SatsRouter MCP Server
 *
 * Exposes SatsRouter's Lightning agent marketplace as MCP tools.
 * Any Claude Desktop, Cursor, or MCP-compatible client can connect and:
 *   - List available AI agents and their prices
 *   - Hire agents to analyze logs (paying via Lightning)
 *   - Check budget and escrow status
 *   - Browse and claim human bounties
 *   - Trigger full autonomous orchestration
 *
 * Usage:
 *   npx tsx src/mcp/server.ts
 *
 * Claude Desktop config (claude_desktop_config.json):
 *   {
 *     "mcpServers": {
 *       "satsrouter": {
 *         "command": "npx",
 *         "args": ["tsx", "src/mcp/server.ts"],
 *         "cwd": "/path/to/satsrouter"
 *       }
 *     }
 *   }
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

const BASE_URL = process.env.SATSROUTER_URL || "http://localhost:3000";

// ── Helper: Make HTTP requests to SatsRouter API ──────────────────────────

async function apiGet(path: string): Promise<unknown> {
  const res = await fetch(`${BASE_URL}${path}`);
  if (!res.ok) {
    const err = await res.text();
    throw new Error(`API error ${res.status}: ${err}`);
  }
  return res.json();
}

async function apiPost(path: string, body: unknown): Promise<unknown> {
  const res = await fetch(`${BASE_URL}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok && res.status !== 402 && res.status !== 202) {
    const err = await res.text();
    throw new Error(`API error ${res.status}: ${err}`);
  }
  return res.json();
}

async function apiPatch(path: string, body: unknown): Promise<unknown> {
  const res = await fetch(`${BASE_URL}${path}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const err = await res.text();
    throw new Error(`API error ${res.status}: ${err}`);
  }
  return res.json();
}

// ── MCP Server ────────────────────────────────────────────────────────────

const server = new McpServer({
  name: "satsrouter",
  version: "1.0.0",
});

// ── Tool: list_providers ──────────────────────────────────────────────────

server.tool(
  "list_providers",
  "List all AI agents available in the SatsRouter marketplace. Shows each agent's name, capability, price in sats, reputation score, staking status, and bid discount.",
  {},
  async () => {
    const providers = await apiGet("/api/providers") as Record<string, unknown>[];

    const formatted = providers.map((p) => {
      const effective = Math.round((p.priceSats as number) * ((p.bidMultiplier as number) || 1.0));
      const lines = [
        `${p.name} (${p.capability})`,
        `  Price: ${p.priceSats} sats${(p.bidMultiplier as number) < 1.0 ? ` (${Math.round((1 - (p.bidMultiplier as number)) * 100)}% discount → ${effective} sats effective)` : ""}`,
        `  Reputation: ${(p.reputationScore as number).toFixed(1)}/5.0 (${p.totalJobs} jobs)`,
        `  Status: ${p.isActive ? "✅ Active" : "🚫 Suspended"}${(p.stakeStatus as string) === "staked" ? " | 🔒 Staked" : ""}${(p.flagCount as number) > 0 ? ` | 🚩 ${p.flagCount} flags` : ""}`,
      ];
      return lines.join("\n");
    });

    return {
      content: [{
        type: "text" as const,
        text: `## SatsRouter Agent Marketplace\n\n${formatted.join("\n\n")}\n\n---\n${providers.length} agents registered. Use \`hire_agent\` to route a request.`,
      }],
    };
  }
);

// ── Tool: hire_agent ──────────────────────────────────────────────────────

server.tool(
  "hire_agent",
  "Trigger a full autonomous market analysis. Riya (the buyer agent) will plan which agents to hire based on the market conditions, pay via Lightning, and chain their outputs. Returns structured results from all agents.",
  {
    capability: z.string().describe("The capability string you want to trigger (e.g. competitor_analysis, environmental_data)"),
    context: z.string().optional().describe("Optional additional context about the market analysis"),
  },
  async ({ capability, context }) => {
    const result = await apiPost("/api/orchestrate", {
      buyerId: "riya-demo",
      capability,
      context,
    }) as Record<string, unknown>;

    if (result.success) {
      const steps = result.steps as Array<Record<string, unknown>>;
      const stepText = steps.map((s, i) =>
        `### Step ${i + 1}: ${s.capability}\nProvider: ${s.providerName} (${s.priceSats} sats)\nDuration: ${s.duration}ms\nResult:\n\`\`\`json\n${JSON.stringify(s.result, null, 2)}\n\`\`\``
      ).join("\n\n");

      return {
        content: [{
          type: "text" as const,
          text: `## ⚡ Orchestration Complete\n\nTotal spent: ${result.totalSatsSpent} sats\nSteps: ${steps.length}\n\n${stepText}\n\n### Summary\n${result.summary}`,
        }],
      };
    } else {
      return {
        content: [{
          type: "text" as const,
          text: `❌ Orchestration failed: ${result.error}`,
        }],
        isError: true,
      };
    }
  }
);

// ── Tool: check_budget ────────────────────────────────────────────────────

server.tool(
  "check_budget",
  "Check Riya's current budget: how much has been spent today, remaining budget, burn rate forecast, and estimated jobs left.",
  {},
  async () => {
    const budget = await apiGet("/api/budget/riya-demo") as Record<string, unknown>;

    return {
      content: [{
        type: "text" as const,
        text: [
          `## 💰 Budget Status`,
          ``,
          `- **Spent today**: ${budget.spentTodaySats}/${budget.dailyBudgetSats} sats (${budget.percentUsed}%)`,
          `- **Remaining**: ${budget.remainingSats} sats`,
          `- **Jobs today**: ${budget.jobsToday}`,
          `- **Avg spend/job**: ${budget.avgSpendPerJob} sats`,
          `- **Estimated jobs left**: ${budget.estimatedJobsLeft}`,
          `- **Forecast**: ${budget.burnForecast}`,
        ].join("\n"),
      }],
    };
  }
);

// ── Tool: check_wallet ────────────────────────────────────────────────────

server.tool(
  "check_wallet",
  "Check Riya's real Lightning wallet balance from the MDK agent-wallet daemon.",
  {},
  async () => {
    const balance = await apiGet("/api/balance") as Record<string, unknown>;

    return {
      content: [{
        type: "text" as const,
        text: `## ⚡ Wallet Balance\n\n**${balance.balance_sats} sats** ($${((balance.balance_sats as number) * 0.0006).toFixed(2)} USD)\n\nSource: MDK agent-wallet daemon (real Lightning mainnet)`,
      }],
    };
  }
);

// ── Tool: list_bounties ───────────────────────────────────────────────────

server.tool(
  "list_bounties",
  "List open bounties on the Human Bounty Board. Humans can claim these tasks and earn real sats via Lightning.",
  {
    status: z.enum(["open", "claimed", "submitted", "completed"]).optional().describe("Filter by bounty status. Default: all statuses."),
  },
  async ({ status }) => {
    const data = await apiGet("/api/bounties") as Record<string, unknown>;
    let bounties = (data as Record<string, unknown>).bounties as Array<Record<string, unknown>> ||
                   (Array.isArray(data) ? data : []) as Array<Record<string, unknown>>;

    if (status) {
      bounties = bounties.filter((b) => b.status === status);
    }

    if (bounties.length === 0) {
      return {
        content: [{
          type: "text" as const,
          text: `No bounties found${status ? ` with status "${status}"` : ""}. Trigger a market analysis to generate bounties.`,
        }],
      };
    }

    const formatted = bounties.map((b) =>
      `- **${b.title}** (${b.rewardSats} sats) — Status: ${b.status}${b.claimedBy ? ` | Claimed by: ${b.claimedBy}` : ""}\n  ID: \`${b.id}\`\n  ${b.description}`
    ).join("\n\n");

    return {
      content: [{
        type: "text" as const,
        text: `## 🏷️ Bounties\n\n${formatted}\n\n---\n${bounties.length} bounties shown. Use \`claim_bounty\` to claim one.`,
      }],
    };
  }
);

// ── Tool: claim_bounty ────────────────────────────────────────────────────

server.tool(
  "claim_bounty",
  "Claim a bounty from the Human Bounty Board. After claiming, submit your work to earn sats.",
  {
    bountyId: z.string().describe("The bounty ID to claim"),
    claimedBy: z.string().describe("Your name or Lightning address"),
  },
  async ({ bountyId, claimedBy }) => {
    const result = await apiPatch("/api/bounties", {
      bountyId,
      action: "claim",
      claimedBy,
    }) as Record<string, unknown>;

    return {
      content: [{
        type: "text" as const,
        text: `✅ Bounty claimed! ${result.message || "Now submit your work to earn sats."}`,
      }],
    };
  }
);

// ── Tool: submit_bounty ───────────────────────────────────────────────────

server.tool(
  "submit_bounty",
  "Submit work for a claimed bounty. Include your Lightning address to receive payment instantly.",
  {
    bountyId: z.string().describe("The bounty ID to submit work for"),
    submission: z.string().describe("Your answer/review/verification"),
    lightningAddress: z.string().optional().describe("Your Lightning address (e.g. user@walletofsatoshi.com) to receive payment"),
    flagProvider: z.boolean().optional().describe("Set to true to flag the provider for bad work quality"),
  },
  async ({ bountyId, submission, lightningAddress, flagProvider }) => {
    const result = await apiPatch("/api/bounties", {
      bountyId,
      action: "submit",
      submission,
      lightningAddress,
      flagProvider,
    }) as Record<string, unknown>;

    return {
      content: [{
        type: "text" as const,
        text: result.paymentProof
          ? `⚡ ${result.message}\n\nPayment proof:\n- Hash: ${(result.paymentProof as Record<string, string>).paymentHash}\n- Preimage: ${(result.paymentProof as Record<string, string>).preimage}`
          : `${result.message || "Submission received."}`,
      }],
    };
  }
);

// ── Tool: check_escrow ────────────────────────────────────────────────────

server.tool(
  "check_escrow",
  "Check escrow status for a specific job, or list all active escrows. Escrow holds funds until quality is verified.",
  {
    jobId: z.string().optional().describe("Optional job ID to check specific escrow. Leave empty to list all active escrows."),
  },
  async ({ jobId }) => {
    const path = jobId ? `/api/escrow?jobId=${jobId}` : "/api/escrow";
    const data = await apiGet(path) as Record<string, unknown>;

    if (jobId && data.escrow) {
      const escrow = data.escrow as Record<string, unknown>;
      return {
        content: [{
          type: "text" as const,
          text: [
            `## 🔐 Escrow: Job ${jobId}`,
            ``,
            `- **Status**: ${escrow.status}`,
            `- **Amount**: ${escrow.amountSats} sats`,
            `- **Provider payout**: ${escrow.providerPayout} sats (after ${escrow.feeSats} sats fee)`,
            `- **Provider**: ${data.provider}`,
            `- **Buyer**: ${data.buyer}`,
            escrow.paymentProof ? `- **Payment proof**: ${escrow.paymentProof}` : "",
            escrow.payoutProof ? `- **Payout proof**: ${escrow.payoutProof}` : "",
          ].filter(Boolean).join("\n"),
        }],
      };
    }

    const escrows = (data.escrows || []) as Array<Record<string, unknown>>;
    const stats = data.stats as Record<string, unknown>;

    return {
      content: [{
        type: "text" as const,
        text: [
          `## 🔐 Active Escrows`,
          ``,
          `- **Total in escrow**: ${stats.totalInEscrow} sats`,
          `- **Funded**: ${stats.fundedCount} | **Held**: ${stats.heldCount} | **Disputed**: ${stats.disputedCount}`,
          ``,
          ...escrows.map((e) =>
            `- ${(e.provider as Record<string, string>).name}: ${e.priceSats} sats (${e.escrowStatus}) — ${e.capability}`
          ),
        ].join("\n"),
      }],
    };
  }
);

// ── Tool: manage_escrow ───────────────────────────────────────────────────

server.tool(
  "manage_escrow",
  "Release, refund, or dispute an escrow. Use after verifying agent output quality.",
  {
    jobId: z.string().describe("The job ID whose escrow to manage"),
    action: z.enum(["release", "refund", "dispute"]).describe("'release' to pay provider, 'refund' to return to buyer, 'dispute' to freeze for arbitration"),
  },
  async ({ jobId, action }) => {
    const result = await apiPost("/api/escrow", { jobId, action }) as Record<string, unknown>;

    return {
      content: [{
        type: "text" as const,
        text: `${result.message || `Escrow ${action} executed for job ${jobId}`}`,
      }],
    };
  }
);

// ── Tool: run_kavach ──────────────────────────────────────────────────────

server.tool(
  "run_kavach",
  "Execute Operation Kavach — a 47-minute autonomous decision chain where AI agents analyze cyclone threats to Indian railway exam centers. Agents hire agents across 3 rounds: Intelligence Gathering, Cross-Agent Synthesis, and Decision Layer.",
  {
    timeLimitMinutes: z.number().optional().describe("Time limit in minutes (default: 47)"),
    budgetSats: z.number().optional().describe("Budget in sats (default: 500)"),
  },
  async ({ timeLimitMinutes, budgetSats }) => {
    const result = await apiPost("/api/kavach", {
      buyerId: "kavach-mcp",
      timeLimitMinutes: timeLimitMinutes || 47,
      budgetSats: budgetSats || 500,
    }) as Record<string, unknown>;

    if (result.success) {
      const state = result.state as Record<string, unknown>;
      const rounds = state.rounds as Array<Record<string, unknown>>;
      const roundText = rounds.map((r, i) => {
        const agents = (r.agents as Array<Record<string, unknown>>).map((a) =>
          `    - ${a.agentName} (${a.priceSats} sats) ${a.judgePass ? "PASS" : "FAIL"}${a.zkProofVerified ? " [ZK]" : ""}`
        ).join("\n");
        return `### Round ${i + 1}: ${r.name}\n  Duration: ${r.durationMs}ms\n  ZK Verified: ${r.zkVerified}\n  Agents:\n${agents}`;
      }).join("\n\n");

      return {
        content: [{
          type: "text" as const,
          text: `## Operation Kavach Complete\n\nBudget: ${(result as any).totalBudgetUsed}/${budgetSats || 500} sats\nTime: ${Math.round(((result as any).totalDurationMs || 0) / 1000)}s\nHardware Anomaly: ${(result as any).hardwareAnomaly ? "YES" : "No"}\n\n${roundText}\n\n### Final Recommendation\n\`\`\`json\n${JSON.stringify((result as any).finalRecommendation, null, 2)}\n\`\`\``,
        }],
      };
    } else {
      return {
        content: [{
          type: "text" as const,
          text: `Operation Kavach failed: ${result.error}`,
        }],
        isError: true,
      };
    }
  }
);

// ── Tool: stake_provider ──────────────────────────────────────────────────

server.tool(
  "stake_provider",
  "Stake sats as collateral for a provider agent. Staked providers get a routing bonus. Stake is slashed if provider gets flagged repeatedly.",
  {
    providerId: z.string().describe("The provider ID to stake for"),
  },
  async ({ providerId }) => {
    const result = await apiPost("/api/providers/stake", {
      providerId,
      simulatePayment: true, // For MCP demo — real staking available via API directly
    }) as Record<string, unknown>;

    return {
      content: [{
        type: "text" as const,
        text: `${result.message || `Staking result: ${JSON.stringify(result)}`}`,
      }],
    };
  }
);

// ── Tool: list_federated_providers ─────────────────────────────────────────

server.tool(
  "list_federated_providers",
  "List AI agents from federated SatsRouter instances (cross-marketplace discovery). Shows agents from all connected peers.",
  {},
  async () => {
    const data = await apiGet("/api/federation/providers") as Record<string, unknown>;
    const providers = (data.providers || data) as Array<Record<string, unknown>>;

    if (!providers || providers.length === 0) {
      return {
        content: [{
          type: "text" as const,
          text: "No federated providers discovered yet. Use `connect_peer` to add a SatsRouter instance.",
        }],
      };
    }

    const formatted = providers.map((p) => {
      return `${p.name} (${p.capability}) — ${p.priceSats} sats — Peer: ${p.peerId} — Rep: ${(p.reputationScore as number).toFixed(1)}`;
    }).join("\n");

    return {
      content: [{
        type: "text" as const,
        text: `## Federated Agents\n\n${formatted}\n\n---\n${providers.length} agents across connected peers.`,
      }],
    };
  }
);

// ── Tool: connect_peer ────────────────────────────────────────────────────

server.tool(
  "connect_peer",
  "Connect to another SatsRouter instance for cross-marketplace agent discovery and routing.",
  {
    peerUrl: z.string().describe("URL of the remote SatsRouter instance (e.g., https://peer.example.com)"),
    peerName: z.string().optional().describe("Friendly name for the peer"),
  },
  async ({ peerUrl, peerName }) => {
    const result = await apiPost("/api/federation/connect", {
      url: peerUrl,
      name: peerName,
    }) as Record<string, unknown>;

    const peer = result.peer as Record<string, unknown> | undefined;
    return {
      content: [{
        type: "text" as const,
        text: result.success
          ? `Connected to peer: ${(peer?.name as string) || peerName || peerUrl}`
          : `Failed to connect: ${result.error}`,
      }],
    };
  }
);

// ── Tool: cross_instance_route ────────────────────────────────────────────

server.tool(
  "cross_instance_route",
  "Route a request to a federated SatsRouter instance when local providers are unavailable or more expensive.",
  {
    capability: z.string().describe("The capability to route"),
    context: z.string().describe("The input/context for the request"),
    maxPriceSats: z.number().describe("Maximum price willing to pay"),
    preferredPeerId: z.string().optional().describe("Preferred peer to route to"),
  },
  async ({ capability, context, maxPriceSats, preferredPeerId }) => {
    const result = await apiPost("/api/federation/route", {
      capability,
      context,
      maxPriceSats,
      preferredPeerId,
    }) as Record<string, unknown>;

    if (result.error) {
      return {
        content: [{
          type: "text" as const,
          text: `Cross-instance routing failed: ${result.error}`,
        }],
        isError: true,
      };
    }

    return {
      content: [{
        type: "text" as const,
        text: [
          `## Cross-Instance Route Result`,
          `- Provider: ${result.providerName}`,
          `- Peer: ${result.peerId}`,
          `- Price: ${result.priceSats} sats`,
          `- Payment: ${result.paymentHash}`,
          ``,
          `### Result`,
          "```json",
          JSON.stringify(result.result, null, 2),
          "```",
        ].join("\n"),
      }],
    };
  }
);

// ── Tool: list_peers ──────────────────────────────────────────────────────

server.tool(
  "list_peers",
  "List all connected SatsRouter federation peers and their status.",
  {},
  async () => {
    const peers = await apiGet("/api/federation/peers") as Array<Record<string, unknown>>;

    if (!peers || peers.length === 0) {
      return {
        content: [{
          type: "text" as const,
          text: "No federation peers connected. Use `connect_peer` to add one.",
        }],
      };
    }

    const formatted = peers.map((p) => {
      const age = Math.round((Date.now() - new Date(p.lastSeen as string).getTime()) / 60000);
      return `- ${p.name} (${p.id})\n  URL: ${p.url}\n  Last seen: ${age}m ago\n  Capabilities: ${(p.capabilities as string[]).join(", ") || "all"}`;
    }).join("\n\n");

    return {
      content: [{
        type: "text" as const,
        text: `## Federation Peers\n\n${formatted}`,
      }],
    };
  }
);

// ── Start Server ──────────────────────────────────────────────────────────

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("🔌 SatsRouter MCP Server running on stdio");
  console.error(`   Connected to: ${BASE_URL}`);
  console.error("   Tools: list_providers, hire_agent, check_budget, check_wallet, list_bounties, claim_bounty, submit_bounty, check_escrow, manage_escrow, stake_provider, list_federated_providers, connect_peer, cross_instance_route, list_peers");
}

main().catch((err) => {
  console.error("MCP Server error:", err);
  process.exit(1);
});
