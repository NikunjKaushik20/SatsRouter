"use client";

import { useState, useEffect, useCallback } from "react";

interface AgentResult {
  agentName: string;
  capability: string;
  priceSats: number;
  durationMs: number;
  zkProofVerified: boolean;
  judgePass: boolean;
  judgeReason: string;
  output?: unknown;
}

interface RoundResult {
  round: number;
  name: string;
  agents: AgentResult[];
  startTime: string;
  endTime: string;
  durationMs: number;
  zkVerified: boolean;
}

interface KavachState {
  status: "idle" | "running" | "completed" | "failed";
  currentRound: number;
  totalRounds: number;
  rounds: RoundResult[];
  budgetSats: number;
  spentSats: number;
  timeLimitMinutes: number;
  timeRemainingMinutes: number;
  hardwareAnomaly: boolean;
  finalRecommendation?: unknown;
  redTeamAttack?: unknown;
  startTime?: string;
}

const ROUND_NAMES = [
  "STAGE 1: INTELLIGENCE GATHERING",
  "STAGE 2: CROSS-AGENT SYNTHESIS",
  "STAGE 3: DECISION LAYER",
];

const AGENT_ICONS: Record<string, string> = {
  weather_intelligence: "[WTH]",
  railway_network: "[RAIL]",
  exam_center_mapping: "[EDU]",
  environmental_data: "[ENV]",
  route_vulnerability: "[VULN]",
  student_impact: "[IMPACT]",
  historical_pattern: "[HIST]",
  policy_recommendation: "[POLICY]",
  adversarial_red_team: "[RED_TM]",
};

export default function KavachPage() {
  const [state, setState] = useState<KavachState>({
    status: "idle",
    currentRound: 0,
    totalRounds: 3,
    rounds: [],
    budgetSats: 500,
    spentSats: 0,
    timeLimitMinutes: 47,
    timeRemainingMinutes: 47,
    hardwareAnomaly: false,
  });

  const [events, setEvents] = useState<Array<{ time: string; message: string; type: string }>>([]);
  const [showResult, setShowResult] = useState(false);

  const addEvent = useCallback((message: string, type: string = "info") => {
    setEvents((prev) => [
      { time: new Date().toLocaleTimeString(), message, type },
      ...prev.slice(0, 49),
    ]);
  }, []);

  const startOperation = useCallback(async () => {
    setState((s) => ({ ...s, status: "running", startTime: new Date().toISOString() }));
    addEvent("INIT: OP_KAVACH — WINDOW: 47 MIN", "critical");

    try {
      const res = await fetch("/api/kavach", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          buyerId: "kavach-demo",
          timeLimitMinutes: 47,
          budgetSats: 500,
        }),
      });

      const result = await res.json();

      if (result.success) {
        setState((s) => ({
          ...s,
          status: "completed",
          rounds: result.state.rounds,
          spentSats: result.totalBudgetUsed,
          timeRemainingMinutes: result.state.timeRemainingMinutes,
          hardwareAnomaly: result.hardwareAnomaly || false,
          finalRecommendation: result.finalRecommendation,
          redTeamAttack: result.redTeamAttack,
        }));
        addEvent(`HALT: OPERATION COMPLETE — COST: ${result.totalBudgetUsed} SATS`, "success");
      } else {
        setState((s) => ({
          ...s,
          status: "failed",
          rounds: result.state?.rounds || s.rounds,
          spentSats: result.totalBudgetUsed || s.spentSats,
          timeRemainingMinutes: result.state?.timeRemainingMinutes ?? s.timeRemainingMinutes,
        }));
        addEvent(`ERR: ${result.error || "Unknown server error"}`, "error");
      }
    } catch (err) {
      setState((s) => ({ ...s, status: "failed" }));
      addEvent(`SYS_ERR: ${err instanceof Error ? err.message : "Unknown"}`, "error");
    }
  }, [addEvent]);

  useEffect(() => {
    if (state.status === "running") {
      const timer = setInterval(() => {
        setState((s) => ({
          ...s,
          timeRemainingMinutes: Math.max(
            0,
            s.timeLimitMinutes - (Date.now() - new Date(s.startTime!).getTime()) / 60000
          ),
        }));
      }, 1000);
      return () => clearInterval(timer);
    }
  }, [state.status, state.startTime, state.timeLimitMinutes]);

  const budgetPercent = (state.spentSats / state.budgetSats) * 100;
  
  return (
    <div className="flex-grow p-4 font-mono text-xs w-full max-w-7xl mx-auto flex flex-col md:flex-row gap-4">
      {/* LEFT COLUMN: Orchestration Graph & Status */}
      <div className="flex-grow flex flex-col gap-4">
        {/* Top Status Bar */}
        <div className="border border-gray-900 bg-gray-950 p-4 flex justify-between items-center rounded-sm">
          <div>
            <h1 className="text-lg font-bold text-white tracking-widest">OP.KAVACH</h1>
            <div className="text-gray-500 mt-1">Autonomous Railway Safety Matrix</div>
          </div>
          <div className="text-right">
            <div className={`text-2xl font-bold tracking-widest ${
              state.timeRemainingMinutes < 10 ? "text-red-500 animate-pulse" : "text-emerald-400"
            }`}>
              T-{Math.floor(state.timeRemainingMinutes)}:{String(Math.floor((state.timeRemainingMinutes % 1) * 60)).padStart(2, "0")}
            </div>
            <div className="text-gray-500">DECISION_WINDOW</div>
          </div>
        </div>

        {/* Budget Bar */}
        <div className="border border-gray-900 bg-gray-950 p-4 rounded-sm flex flex-col gap-2">
          <div className="flex justify-between items-center text-gray-500">
            <span>ESCROW_BURN</span>
            <span className="text-white">{state.spentSats} / {state.budgetSats} SATS</span>
          </div>
          <div className="w-full h-2 bg-gray-900 rounded-sm overflow-hidden">
            <div 
              className={`h-full transition-all duration-1000 ${budgetPercent > 80 ? 'bg-red-500' : 'bg-orange-500'}`} 
              style={{ width: `${Math.min(100, budgetPercent)}%` }} 
            />
          </div>
        </div>

        {/* Start Button */}
        {state.status === "idle" && (
          <button
            onClick={startOperation}
            className="border border-red-500/50 bg-red-500/10 text-red-400 hover:bg-red-500 hover:text-white transition-all py-4 px-6 rounded-sm uppercase tracking-widest font-bold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400"
          >
            &gt; EXECUTE_OPERATION
          </button>
        )}

        {/* DAG / Agent Network */}
        <div className="border border-gray-900 bg-gray-950 p-4 rounded-sm flex-grow">
          <div className="text-gray-500 mb-4 border-b border-gray-900 pb-2">ROUTING_GRAPH</div>
          <div className="space-y-4">
            {ROUND_NAMES.map((name, idx) => {
              const round = state.rounds[idx];
              const isActive = state.status === "running" && state.currentRound === idx + 1;
              const isComplete = !!round;
              return (
                <div key={idx} className={`p-4 border rounded-sm transition-colors ${
                  isActive ? "border-emerald-500 bg-emerald-500/5" : isComplete ? "border-gray-700" : "border-gray-900 opacity-50"
                }`}>
                  <div className="flex justify-between items-center mb-3 text-gray-400">
                    <span className={isActive ? "text-emerald-400 font-bold" : "text-white"}>{name}</span>
                    {isComplete && <span>{round.durationMs}ms | NODES: {round.agents.length}</span>}
                  </div>
                  
                  {round && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      {round.agents.map((agent, aidx) => (
                        <div key={aidx} className={`p-3 border rounded-sm ${
                          agent.judgePass ? "border-emerald-900 bg-emerald-900/10" : "border-red-900 bg-red-900/10"
                        }`}>
                          <div className="flex justify-between items-start mb-2">
                            <span className="text-white font-bold">{AGENT_ICONS[agent.capability]} {agent.agentName.split(" ")[0]}</span>
                            <span className="text-gray-500">{agent.priceSats} SATS</span>
                          </div>
                          <div className="flex justify-between items-center mt-2 border-t border-gray-800 pt-2">
                            <span className={agent.judgePass ? "text-emerald-400" : "text-red-500"}>
                              {agent.judgePass ? "VERIFIED" : "SLASHED"}
                            </span>
                            {agent.zkProofVerified && <span className="text-emerald-400 bg-emerald-900/30 px-1 rounded-sm">ZK_PROOF</span>}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {/* RIGHT COLUMN: Terminal Feeds */}
      <div className="w-full md:w-96 flex flex-col gap-4">
        
        {/* Hardware Telemetry Alert */}
        <div className={`border rounded-sm p-4 transition-colors ${
          state.hardwareAnomaly ? "border-red-500 bg-red-900/20" : "border-gray-900 bg-gray-950"
        }`}>
          <div className={`mb-2 font-bold ${state.hardwareAnomaly ? "text-red-500 animate-pulse" : "text-gray-600"}`}>
            [HARDWARE_TELEMETRY]
          </div>
          <div className="text-gray-400">
            {state.hardwareAnomaly 
              ? "> WARN: I2C_BME280 ANOMALOUS SPIKE DETECTED.\n> POLICY_MATRIX_OVERRIDE INITIATED."
              : "> AWAITING_SENSOR_DATA..."}
          </div>
        </div>

        {/* Action Log / Event Feed */}
        <div className="border border-gray-900 bg-gray-950 p-4 flex-grow rounded-sm flex flex-col overflow-hidden">
          <div className="text-gray-500 mb-2 border-b border-gray-900 pb-2">SYS_LOGS</div>
          <div className="overflow-y-auto flex-grow space-y-1 pr-2">
            {events.length === 0 && <div className="text-gray-600">IDLE...</div>}
            {events.map((ev, i) => (
              <div key={i} className="flex gap-2 text-[10px] sm:text-xs">
                <span className="text-gray-600">[{ev.time}]</span>
                <span className={
                  ev.type === "critical" ? "text-red-400 font-bold" :
                  ev.type === "error" ? "text-red-500" :
                  ev.type === "success" ? "text-emerald-400" : "text-gray-300"
                }>
                  {ev.message}
                </span>
              </div>
            ))}
          </div>
        </div>

        {/* Final Results Output */}
        {state.status === "completed" && (
          <button 
            onClick={() => setShowResult(!showResult)}
            className="border border-emerald-500/50 bg-emerald-500/10 text-emerald-400 hover:bg-emerald-500 hover:text-white transition-all py-3 px-4 rounded-sm uppercase tracking-widest text-center"
          >
            {showResult ? "> HIDE_OUTPUT" : "> READ_FINAL_DOCUMENT"}
          </button>
        )}
      </div>

      {/* Full Screen Overlay for Final Result */}
      {showResult && state.status === "completed" && (
        <div className="fixed inset-0 z-50 bg-black/90 backdrop-blur-sm p-4 md:p-12 overflow-y-auto flex justify-center items-start">
          <div className="w-full max-w-4xl border border-gray-800 bg-gray-950 p-6 rounded-sm shadow-2xl relative">
            <button 
              onClick={() => setShowResult(false)}
              className="absolute top-4 right-4 text-gray-500 hover:text-white"
            >
              [CLOSE]
            </button>
            <div className="space-y-8">
              <div>
                <div className="text-emerald-400 font-bold mb-2 border-b border-gray-800 pb-2">{"\u003E\u003E\u003E"} FINAL_POLICY_ADVISORY</div>
                <pre className="text-gray-300 whitespace-pre-wrap break-words">{String(JSON.stringify(state.finalRecommendation, null, 2))}</pre>
              </div>
              {Boolean(state.redTeamAttack) && (
                <div>
                  <div className="text-red-400 font-bold mb-2 border-b border-gray-800 pb-2">{"\u003E\u003E\u003E"} ADVERSARIAL_RED_TEAM_VULNERABILITIES</div>
                  <pre className="text-gray-300 whitespace-pre-wrap break-words">{String(JSON.stringify(state.redTeamAttack, null, 2))}</pre>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}