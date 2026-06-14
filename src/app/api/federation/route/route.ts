import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { logEvent } from "@/lib/events";

export async function POST(req: NextRequest) {
  const body = await req.json();
  const { capability, context, maxPriceSats, preferredPeerId } = body as {
    capability: string;
    context: string;
    maxPriceSats: number;
    preferredPeerId?: string;
  };

  await logEvent("federation", `Cross-instance route requested: ${capability}`, {
    capability,
    maxPriceSats,
    preferredPeerId,
  });

  // Find federated providers
  const federatedProviders = await prisma.federatedProvider.findMany({
    where: {
      capability,
      isActive: true,
      priceSats: { lte: maxPriceSats },
      ...(preferredPeerId ? { peerId: preferredPeerId } : {}),
    },
    orderBy: [{ reputationScore: "desc" }, { priceSats: "asc" }],
  });

  if (federatedProviders.length === 0) {
    // Fallback to local providers
    const localProviders = await prisma.provider.findMany({
      where: { capability, isActive: true, priceSats: { lte: maxPriceSats } },
      orderBy: [{ reputationScore: "desc" }, { priceSats: "asc" }],
    });

    if (localProviders.length === 0) {
      return NextResponse.json(
        { error: `No providers found for capability: ${capability}` },
        { status: 404 }
      );
    }

    // Use local provider
    const provider = localProviders[0];
    const baseUrl = process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000";

    try {
      const { callL402Endpoint } = await import("@/lib/lightning");
      const result = await callL402Endpoint(
        `${baseUrl}${provider.endpointUrl}`,
        { targetUrl: context } as Record<string, unknown>
      );

      const output = await result.response.json();

      return NextResponse.json({
        jobId: crypto.randomUUID(),
        providerId: provider.id,
        peerId: "local",
        providerName: provider.name,
        priceSats: provider.priceSats,
        result: output,
        paymentHash: result.paymentHash,
        preimage: result.preimage,
      });
    } catch (err) {
      return NextResponse.json(
        { error: err instanceof Error ? err.message : "Execution failed" },
        { status: 500 }
      );
    }
  }

  // Route to federated provider
  const target = federatedProviders[0];
  const peer = await prisma.federationPeer.findFirst({
    where: { peerId: target.peerId },
  });

  if (!peer) {
    return NextResponse.json(
      { error: "Peer not found" },
      { status: 404 }
    );
  }

  try {
    const msgRes = await fetch(`${peer.url}/federation/message`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "route_request",
        from: "local",
        payload: {
          jobId: crypto.randomUUID(),
          capability,
          input: { targetUrl: context },
          requesterPeerId: "local",
          maxPriceSats,
          preferredPeerId,
        },
        timestamp: new Date().toISOString(),
        signature: "",
      }),
      signal: AbortSignal.timeout(30000),
    });

    if (!msgRes.ok) {
      return NextResponse.json(
        { error: `Peer returned ${msgRes.status}` },
        { status: 502 }
      );
    }

    const result = await msgRes.json();
    return NextResponse.json(result);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Peer routing failed" },
      { status: 500 }
    );
  }
}