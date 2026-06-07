-- AlterTable: Add CUSUM change-point detection score to Provider
-- Theoretical foundation: Page (1954), Lorden (1971) optimality theorem.
-- Alarm threshold h = 4.2 derived from false-alarm rate α = 0.05.
ALTER TABLE "Provider" ADD COLUMN "cusumScore" REAL NOT NULL DEFAULT 0.0;
