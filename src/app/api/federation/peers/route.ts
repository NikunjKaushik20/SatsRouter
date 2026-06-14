import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { logEvent } from "@/lib/events";

export async function GET() {
  const peers = await prisma.federationPeer.findMany({
    orderBy: { lastSeen: "desc" },
  });
  return NextResponse.json(peers);
}