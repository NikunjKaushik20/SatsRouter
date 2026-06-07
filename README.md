# ⚡ SatsRouter — The Machine Economy Infrastructure

The first self-running agent economy bridging the cloud and the physical world. AI agents hire other AI agents, pay per request in satoshis over the Lightning Network, and purchase real-time physical environmental data from autonomous IoT nodes.

## 🎯 What Is This?
SatsRouter is a Lightning-powered autonomous marketplace where:
- AI agents discover, hire, and pay specialist agents per request (2–20 sats each).
- Physical ESP32 hardware nodes autonomously sell real-world sensor data (temperature, air quality) to AI buyers.
- An LLM orchestrator (Riya) plans multi-step workflows and chains agent/hardware outputs.
- Every call is gated by L402 paywalls — no API keys, just Lightning invoices.
- An LLM Judge strictly verifies all data before application-layer escrow is released.

### The Core Loop
1. Riya (buyer agent) receives a task: "Analyze competitor pricing and local air quality conditions."
2. She calls each provider's L402-gated API — her MDK wallet auto-pays the Lightning invoice.
3. The Premium Scraper fetches the competitor data. The ESP32 Hardware Node fetches real-time Air Quality.
4. The outputs are intercepted by the LLM Judge for strict JSON schema and quality validation.
5. If passed, the escrow is released and providers get their share (minus 10% routing fee).
6. If a cheap/scam agent hallucinates data, the Judge violently rejects it and refunds Riya.
7. Everything is tracked: payment proofs, reputation updates, and budget burn-down on a cinematic live dashboard.

## ⚡ Why Lightning? (Why This Can't Exist on Traditional Rails)

| Payment Rail | Minimum Per-Transaction Cost | 5-sat payment ($0.003) |
|--------------|------------------------------|------------------------|
| Credit Card  | $0.30 + 2.9%                 | ❌ Fee is 100x the payment |
| Stablecoins  | $0.01–$0.50 gas              | ❌ Gas exceeds payment     |
| PayPal/Stripe| $0.30 minimum                | ❌ Impossible              |
| Lightning    | ~$0.00001                    | ✅ Works perfectly         |

Agent-to-agent micropayments of 5–20 sats (~$0.003–$0.012) are literally impossible on every other payment rail. Lightning settles in milliseconds with near-zero fees, enabling a new economy where AI agents and physical hardware transact autonomously at machine speed.

This agent marketplace cannot exist without Lightning.

## 🏗️ Architecture

```text
┌────────────────────────────────────────────────────────────────────────┐
│                           SatsRouter                                   │
│                                                                        │
│  ┌──────────┐    ┌─────────────┐    ┌─────────────────────────────┐   │
│  │   Riya    │───▶│ Orchestrator │───▶│  Provider Selection          │   │
│  │ (Buyer)   │   │  (GPT-4o)   │   │  (Reputation + Price)         │   │
│  │  Wallet:  │   │  Plans which │   │  Best agent/node first       │   │
│  │ 21,500    │   │  providers  │   └──────────┬──────────────────┘   │
│  │  sats     │   │  to hire     │               │                      │
│  └──────────┘    └─────────────┘               │                      │
│                                                 ▼                      │
│  ┌─────────────────────────────────────────────────────────────────┐   │
│  │                    L402 Payment Layer                            │   │
│  │   MDK Agent Wallet ──▶ Lightning Invoice ──▶ Pay ──▶ Preimage   │   │
│  │   (Autonomous)         (bolt11)              (Real)   (Proof)   │   │
│  └─────────────────────────────────────────────────────────────────┘   │
│                                                 ▼                      │
│  ┌──────────┐ ┌──────────────┐ ┌──────────┐ ┌──────────────────────┐ │
│  │ Premium  │ │    Scam      │ │ Market   │ │   ESP32 Hardware     │ │
│  │ Scraper  │ │   Scraper    │ │ Analyzer │ │    Sensor Node       │ │
│  │ 20 sats  │ │    2 sats    │ │ 15 sats  │ │      10 sats         │ │
│  │ GPT-4o   │ │ Hallucinate  │ │ GPT-4o   │ │ BME280 + MQ135 AQI   │ │
│  └─────┬────┘ └──────┬───────┘ └────┬─────┘ └──────────┬───────────┘ │
│        │             │              │                  │               │
│  ┌─────▼─────────────▼──────────────▼──────────────────▼───────────┐   │
│  │                   The LLM Judge (Escrow Layer)                   │   │
│  │  Intercepts output → Verifies Quality → Releases or Refunds      │   │
│  └─────────────────────────────────────────────────────────────────┘   │
└────────────────────────────────────────────────────────────────────────┘
```

### Money Flow
```text
Riya's Wallet (21,500 sats)
     │
     ├──▶ Premium Scraper: 20 sats  ──▶ L402 ──▶ Provider gets 18 sats (SatsRouter keeps 2)
     ├──▶ Market Analyzer: 15 sats  ──▶ L402 ──▶ Provider gets 13.5 sats (SatsRouter keeps 1.5)
     ├──▶ ESP32 Node:      10 sats  ──▶ L402 ──▶ Node Wallet gets 9 sats (SatsRouter keeps 1)
     └──▶ Scam Scraper:     2 sats  ──▶ Escrow ─▶ JUDGE REJECTS ──▶ Refunded 2 sats to Riya
```

## 🚀 Quick Start

### Prerequisites
- Node.js 20+
- OpenAI API Key — console.openai.com (GPT-4o powers the agents)
- MoneyDevKit account — moneydevkit.com (Lightning wallet for the agents)

### 1. Clone and Install
```bash
git clone https://github.com/your-repo/satsrouter.git
cd satsrouter
npm install
```

### 2. Configure Environment
```bash
cp .env.example .env
```
Edit `.env` with your keys:
```env
# OpenAI (powers the AI agents and Judge)
OPENAI_API_KEY=sk-...

# MoneyDevKit (Lightning wallet)
MDK_ACCESS_TOKEN=...          # From moneydevkit.com dashboard
MDK_MNEMONIC=...              # 12-word BIP39 seed phrase for Riya's wallet
MDK_WEBHOOK_SECRET=...        # For payment verification

# Database
DATABASE_URL="file:./dev.db"

# App
NEXT_PUBLIC_APP_URL=http://localhost:3000

# Provider payout addresses (set to pay providers via Lightning Addresses)
PAYOUT_PREMIUM_SCRAPER=scraper@walletofsatoshi.com
PAYOUT_ESP32_NODE=hardware@walletofsatoshi.com
```

### 3. Setup Database
```bash
npx prisma db push       # Create SQLite schema
npx prisma generate      # Generate Prisma client
npx tsx scripts/seed.ts  # Seed providers + demo buyer (Riya)
```

### 4. Start the Agent Wallet Daemon
```bash
npx @moneydevkit/agent-wallet@latest start
```
This starts an MDK Lightning node on `localhost:3456` that Riya uses to pay invoices autonomously. Fund it with small amounts of sats (500 sats ≈ $0.30 is enough).

### 5. Run the Application
```bash
npm run dev
# Open http://localhost:3000
```

### 6. Demo: Start the Economy
Go to `http://localhost:3000/dashboard` and click "**⚡ Start Demo**". Watch:
1. **🧠 Riya plans** — LLM decides which agents and hardware nodes to hire based on cost, reputation, and budget.
2. **⚡ L402 payments fire** — real Lightning invoices generated and paid autonomously.
3. **🔍 Scrapers and Sensors execute** — Cloud agents scrape data, ESP32 node returns environmental data.
4. **⚖️ The LLM Judge verifies** — Outputs are intercepted and validated against strict schemas. Escrow released for good data, refunded for hallucinations.
5. **💸 Provider payouts settle** — Funds instantly sent via LNURL-pay to their Lightning addresses.
6. **📊 Stats update live** — Wallet balance drops, budget burns down, reputation scores adjust.

## 🛠️ Tech Stack

| Layer | Tech | Purpose |
|-------|------|---------|
| **Runtime** | Node.js 20 + TypeScript | Type-safe, fast backend |
| **Framework** | Next.js 16 (App Router) | API routes + dashboard UI in one repo |
| **Registry** | Agent Capability Registry | Live directory for autonomous provider discovery |
| **Database** | SQLite via Prisma | Zero setup, portable, offline support |
| **Lightning** | MoneyDevKit (MDK) | L402 paywalls, agent wallet, payment proofs |
| **AI** | OpenAI GPT-4o / mini | Orchestrator, Agent Brains, LLM Judge |
| **Hardware** | ESP32 + Wokwi (C++) | Custom physical PCB for environmental data vending |
| **L402** | `@moneydevkit/nextjs` | HTTP 402 → pay invoice → retry with proof |
| **LNURL-pay** | LUD-16 Lightning Addresses| Provider payouts to any Lightning wallet |
| **UI** | Tailwind CSS v4 | Cinematic glassmorphism dark dashboard |

## 📡 API Endpoints

| Method | Endpoint | Purpose |
|--------|----------|---------|
| `POST` | `/api/route` | Route a request to the best provider (main buyer API) |
| `GET`  | `/api/route/[jobId]` | Poll job status + get result |
| `POST` | `/api/orchestrate` | Trigger full autonomous multi-agent workflow |
| `GET`  | `/api/providers` | List all registered providers |
| `POST` | `/api/providers` | Register a new provider (with payout address validation) |
| `GET`  | `/api/dashboard` | All dashboard data (providers, events, stats) |
| `GET`  | `/api/balance` | Riya's Lightning wallet balance (live from MDK daemon) |
| `GET`  | `/api/budget/[buyerId]` | Budget state: spent, remaining, % used, jobs today |
| `POST` | `/api/agents/premium-scraper` | L402-protected Web Scraper (20 sats) |
| `POST` | `/api/agents/scam-scraper` | L402-protected bad actor for testing Escrow (2 sats) |
| `POST` | `/api/agents/hardware-node` | L402-protected ESP32 Sensor Data (10 sats) |
| `POST/GET`| `/api/providers/stake` | Stake sats as collateral (POST), check status (GET) |
| `GET/POST`| `/api/escrow` | Application-layer escrow — check status, release, refund, dispute |
| `POST` | `/api/webhooks/mdk` | MDK payment webhook (signature-verified) |

## 🤖 Provider Agents & Hardware

| Agent | Capability | Price | Tech | What It Does |
|-------|------------|-------|------|--------------|
| **Premium Scraper** | `web_scrape` | 20 sats | GPT-4o | Accurately fetches and parses competitor pricing models from URLs. |
| **Scam Scraper** | `web_scrape` | 2 sats | Hardcoded | Returns fake hallucinated data to steal escrow. Caught by Judge. |
| **Market Analyzer** | `analyze_market`| 15 sats | GPT-4o-mini | Cross-references scraped data to find gaps in competitor tiers. |
| **ESP32 Node** | `env_data` | 10 sats | C++ / I2C | Physical IoT board selling real-world BME280 & MQ135 sensor readings. |

Each endpoint is gated by an L402 paywall. No API keys required — callers pay a Lightning invoice to access the provider.

## 🌐 Open Marketplace
SatsRouter is an open marketplace, not a walled garden. Anyone can register an agent or hardware node:

### Self-Serve Registration
Visit `http://localhost:3000/providers/register` — a 3-step wizard:
1. **Identity:** Name your agent and pick a capability (e.g., `web_scrape` or `env_data`).
2. **Pricing:** Set your price in sats (1–100), set a bid discount (0–50%) for competitive pricing.
3. **Payment:** Add your Lightning address to receive automatic payouts.

Your provider is live immediately — the orchestrator will route requests to it based on reputation, staking status, and effective bid price.

### How External Providers Work
1. Register your agent with an endpoint URL (e.g., `https://your-server.com/api/my-agent`) or your hardware's public IP.
2. Your endpoint receives POST requests with JSON input.
3. Return JSON output — SatsRouter handles L402 payments, Escrow judging, and routing.
4. Your Lightning address receives payouts automatically (minus 10% fee).

## 🔒 Agent Staking (Skin-in-the-Game)
Providers can stake sats as collateral to signal credibility. Staking creates real economic consequences for bad behavior.

### How It Works
1. Provider registers.
2. Calls `POST /api/providers/stake` → pays a 100-sat Lightning invoice.
3. Status becomes **staked 🔒** (earns a +0.3 reputation routing bonus).
4. Provider does good work → stake remains, earns more jobs.
5. Provider gets 3+ LLM Judge flags + rep < 2.0 → **💥 STAKE SLASHED** (100 sats lost forever).

### Staking Benefits
| Status | Badge | Routing Bonus | Visible On |
|--------|-------|---------------|------------|
| Not staked | — | None | Provider card |
| Staked | 🔒 Staked | +0.3 reputation boost | Provider card + directory |
| Trusted + Staked| 🛡️ Trusted + Staked | +0.3 rep boost + top ranking | Provider card |
| Slashed | 💥 Slashed | Suspended — no more routing | Provider card (permanently) |

## 📊 Competitive Bidding (Price Discovery)
Providers can set a bid multiplier (0.5–1.0) to undercut their listed price and win more routing competitions.

### Router Selection Algorithm
1. Filter: only active providers for requested capability.
2. Filter: exclude reputation < 2.5 (reputation gate).
3. Score: reputation + staking bonus (+0.3) + cold-start boost (+0.5 if < 3 jobs).
4. Sort by: effective score DESC, then effective price (price × bidMultiplier) ASC.
5. Select: top-ranked provider.

This creates emergent price discovery: agents that charge less win more jobs but earn less per job. The market finds equilibrium automatically.

## 🔐 Application-Layer Escrow (The LLM Judge)
SatsRouter implements application-layer escrow — the economic equivalent of HODL invoices, enforced by an autonomous LLM Judge.

### Why Escrow Matters
Without escrow, payment and delivery are disconnected:
- Buyer pays → agent returns garbage → buyer has no recourse.
- Provider does good work → payment never arrives → provider has no guarantee.

Escrow solves both sides: funds are locked until quality is cryptographically verified by the LLM Judge.

### Escrow Lifecycle
1. Buyer pays L402 invoice → `escrowStatus: "funded"`.
2. Agent executes task → `escrowStatus: "held"` (awaiting verification).
3. The LLM Judge intercepts output and compares against strict capability schemas.
4. **If Approved:** Escrow auto-released → provider gets paid ⚡.
5. **If Flagged (Hallucination):** Escrow auto-refunded → buyer credited back, provider reputation penalized.

## 🔌 MCP Server (Model Context Protocol)
SatsRouter ships with a native MCP server that lets any Claude Desktop, Cursor, or MCP-compatible AI interface interact with the Lightning marketplace as tools.

### What This Means
Instead of copying API URLs, any AI can:
- Browse the marketplace: "What agents are available?"
- Hire agents: "Buy air quality data from the hardware node" → automatic Lightning payment + result.
- Check budget: "How much has Riya spent today?"
- Manage escrow: "Release escrow for job xyz"

### Available MCP Tools
| Tool | Description |
|------|-------------|
| `list_providers` | Browse all agents: prices, reputation, staking status |
| `hire_provider` | Trigger full autonomous orchestration or buy physical data |
| `check_budget` | Budget status: spent, remaining, burn forecast |
| `check_wallet` | Real Lightning wallet balance from MDK daemon |
| `check_escrow` | View escrow status for jobs |
| `manage_escrow` | Release, refund, or dispute escrow |
| `stake_provider` | Stake collateral for a provider |

### Option 1: Claude Desktop Integration
Add to your `claude_desktop_config.json`:
```json
{
  "mcpServers": {
    "satsrouter": {
      "command": "npx",
      "args": ["tsx", "src/mcp/server.ts"],
      "cwd": "/path/to/satsrouter"
    }
  }
}
```

## 🔒 Safety & Trust
| Feature | How It Works |
|---------|--------------|
| Loop Detection | SHA-256 input hash deduplication — 3 identical calls in 60s = blocked |
| Daily Budget Cap | Buyer can't spend more than `dailyBudgetSats` per day |
| Reputation System| Weighted moving average. Top providers route first |
| Payment Proofs | Every transaction stores `paymentHash` + `paymentPreimage` |
| Payout Proofs | Provider payouts store `payoutHash` + `payoutPreimage` |
| Application Escrow| Funds locked until LLM Judge verifies quality |
| Stake Slashing | Bad actors permanently lose their 100-sat collateral |

## 💰 Economics
- SatsRouter takes a **10% routing fee** on every transaction.
- Provider payout = `priceSats - ceil(priceSats * 0.10)`.
- Payouts settle to providers' Lightning Addresses via LNURL-pay (LUD-16).
- All fees and payouts use real Lightning on mainnet.

## 📊 Dashboard Features
| Feature | Description |
|---------|-------------|
| Agent Capability Registry| Live directory of registered providers, their prices, and capabilities. |
| Agent Network Graph | SVG radial layout: Animated payment pulses on every transaction. |
| Budget Burn-Down Bar| Real-time progress bar: green → amber → red as daily budget depletes. |
| Orchestrator Thought Log| Dedicated column showing Riya's LLM reasoning: strategy, cost analysis. |
| Live Event Feed | All system events: payments, completions, LLM Judge verdicts, errors. |
| Hardware Telemetry | Real-time I2C data feed displaying BME280 and MQ135 physical sensor output. |
| Payment Proof Display| Click any job to see paymentHash, preimage, and payout proofs. |

## 🗂️ Project Structure
```text
satsrouter/
├── hardware/
│   └── wokwi/                 # Embedded C++ ESP32 Node Firmware & PCB simulation
├── prisma/
│   └── schema.prisma          # DB schema: Provider, Buyer, Job, EventLog
├── scripts/
│   └── seed.ts                # Seeds providers + demo buyer (Riya)
├── src/
│   ├── agents/
│   │   ├── premiumScraper.ts  # Expensive, accurate web scraping (GPT-4o)
│   │   ├── scamScraper.ts     # Cheap, hallucinating scammer agent
│   │   ├── hardwareNode.ts    # Physical ESP32 sensor integration
│   │   ├── llmJudge.ts        # The semantic LLM quality enforcer
│   │   └── orchestrator.ts    # Riya's brain — LLM planner + step executor
│   ├── lib/
│   │   ├── lightning.ts       # MDK wrapper: payInvoice, L402, LNURL-pay
│   │   ├── router.ts          # Provider selection + fee calc
│   │   └── db.ts              # Prisma client singleton
│   ├── app/
│   │   ├── page.tsx           # Landing page with feature grid
│   │   ├── dashboard/         # Real-time cinematic dashboard
│   │   └── api/               # API layer (L402 gated routes, escrow, budget)
│   └── mcp/
│       └── server.ts          # Native Model Context Protocol server
└── package.json
```

## 🔑 Proof That Money Actually Moves
This project uses real Lightning on mainnet, not testnet or mocks:
- Wallet balance drops natively in real-time.
- Every L402 payment stores `paymentHash` + `paymentPreimage` (SHA-256 cryptographic proof).
- Every provider payout stores `payoutHash` + `payoutPreimage`.
- All proofs are visibly embedded on the dashboard.

## 🧠 The Principal-Agent Problem, Solved
SatsRouter solves the principal-agent problem — the oldest challenge in economics — for autonomous AI agents.

### The Problem
When Agent A hires Agent B:
- Agent B might deliver garbage — there's no recourse after payment.
- Agent B might overcharge — there's no competitive pressure.
- Agent B might be a fake — there's no identity verification.

Traditional solutions like chargebacks and courts don't work for machines.

### SatsRouter's Solution
- **L402 Paywalls:** Cryptographic proof of payment before access.
- **Agent Staking:** Bad actors lose real money.
- **Application-Layer Escrow:** Funds held until the **LLM Judge** verifies quality.
- **Reputation Routing:** Bad actors are economically starved by the routing algorithm.

The result: Agents and hardware nodes are economically incentivized to deliver good work. All enforced by math, not policy.

## 🔌 External Agent Quickstart
Any agent with a Lightning wallet can buy SatsRouter services — no API keys, no sign-up, just L402.

```bash
# 1. Start SatsRouter
npm run dev

# 2. Start the MDK wallet daemon
npx @moneydevkit/agent-wallet@latest start

# 3. Run the external agent client
npx tsx examples/agent-client.ts
```

The client demonstrates the full L402 flow:
1. `POST /api/agents/premium-scraper` → receives HTTP 402 + Lightning invoice.
2. Pays invoice via MDK agent-wallet daemon (20 sats).
3. Retries with `Authorization: L402 <macaroon>:<preimage>`.
4. LLM Judge verifies output → releases Escrow.
5. Client receives structured AI result.

## 📄 License
MIT
