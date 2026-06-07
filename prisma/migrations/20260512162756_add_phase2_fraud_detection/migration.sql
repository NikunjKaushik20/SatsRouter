-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_Provider" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "capability" TEXT NOT NULL,
    "priceSats" INTEGER NOT NULL,
    "reputationScore" REAL NOT NULL DEFAULT 3.0,
    "totalJobs" INTEGER NOT NULL DEFAULT 0,
    "flagCount" INTEGER NOT NULL DEFAULT 0,
    "walletId" TEXT NOT NULL DEFAULT '',
    "payoutLightningAddress" TEXT NOT NULL DEFAULT '',
    "totalEarnedSats" INTEGER NOT NULL DEFAULT 0,
    "endpointUrl" TEXT NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "stakeSats" INTEGER NOT NULL DEFAULT 0,
    "stakeStatus" TEXT NOT NULL DEFAULT 'none',
    "stakePaymentHash" TEXT NOT NULL DEFAULT '',
    "bidMultiplier" REAL NOT NULL DEFAULT 1.0,
    "traceScore" REAL NOT NULL DEFAULT 500.0,
    "riskTier" TEXT NOT NULL DEFAULT 'B',
    "defaultProbability" REAL NOT NULL DEFAULT 0.05,
    "completionRate" REAL NOT NULL DEFAULT 1.0,
    "repaymentRate" REAL NOT NULL DEFAULT 1.0,
    "successfulEscrowRate" REAL NOT NULL DEFAULT 1.0,
    "disputeRate" REAL NOT NULL DEFAULT 0.0,
    "networkTrust" REAL NOT NULL DEFAULT 0.0,
    "sybilRisk" REAL NOT NULL DEFAULT 0.0,
    "stakeRatio" REAL NOT NULL DEFAULT 0.0,
    "scoreVolatility" REAL NOT NULL DEFAULT 0.0,
    "totalEconomicVolume" INTEGER NOT NULL DEFAULT 0,
    "successfulJobs" INTEGER NOT NULL DEFAULT 0,
    "failedJobs" INTEGER NOT NULL DEFAULT 0,
    "defaultedJobs" INTEGER NOT NULL DEFAULT 0,
    "disputedJobs" INTEGER NOT NULL DEFAULT 0,
    "isBlocked" BOOLEAN NOT NULL DEFAULT false,
    "blockReason" TEXT,
    "recentFailureWindow" INTEGER NOT NULL DEFAULT 0,
    "failureCorrelation" REAL NOT NULL DEFAULT 0.0,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
INSERT INTO "new_Provider" ("bidMultiplier", "capability", "completionRate", "createdAt", "defaultProbability", "defaultedJobs", "description", "disputeRate", "disputedJobs", "endpointUrl", "failedJobs", "flagCount", "id", "isActive", "name", "networkTrust", "payoutLightningAddress", "priceSats", "repaymentRate", "reputationScore", "riskTier", "scoreVolatility", "stakePaymentHash", "stakeRatio", "stakeSats", "stakeStatus", "successfulEscrowRate", "successfulJobs", "sybilRisk", "totalEarnedSats", "totalEconomicVolume", "totalJobs", "traceScore", "walletId") SELECT "bidMultiplier", "capability", "completionRate", "createdAt", "defaultProbability", "defaultedJobs", "description", "disputeRate", "disputedJobs", "endpointUrl", "failedJobs", "flagCount", "id", "isActive", "name", "networkTrust", "payoutLightningAddress", "priceSats", "repaymentRate", "reputationScore", "riskTier", "scoreVolatility", "stakePaymentHash", "stakeRatio", "stakeSats", "stakeStatus", "successfulEscrowRate", "successfulJobs", "sybilRisk", "totalEarnedSats", "totalEconomicVolume", "totalJobs", "traceScore", "walletId" FROM "Provider";
DROP TABLE "Provider";
ALTER TABLE "new_Provider" RENAME TO "Provider";
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;
