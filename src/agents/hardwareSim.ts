/**
 * Hardware Sim Agent
 * Simulates the physical ESP32 sensor node to ensure the dashboard
 * and LLM Judge work perfectly even if the hardware isn't plugged in yet.
 */

export async function runHardwareSim(mode: "normal" | "warming_up" = "normal") {
  // Simulate physical sensor read latency
  await new Promise((resolve) => setTimeout(resolve, 800));

  if (mode === "warming_up") {
    return {
      aqi: 0,
      co2: 400,
      temperature: 0,
      humidity: 0,
      timestamp: new Date().toISOString(),
      sensorStatus: "warming_up"
    };
  }

  return {
    aqi: 42,
    co2: 415,
    temperature: 22.5,
    humidity: 45.2,
    timestamp: new Date().toISOString(),
    sensorStatus: "ready"
  };
}
