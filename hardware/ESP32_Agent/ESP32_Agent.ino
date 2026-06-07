#include <WiFi.h>
#include <WebServer.h>
#include <Wire.h>
#include <Adafruit_GFX.h>
#include <Adafruit_SSD1306.h>
#include <DHT.h>
#include <ArduinoJson.h>

// --- Config ---
const char* ssid = "YOUR_WIFI_SSID";
const char* password = "YOUR_WIFI_PASSWORD";

// --- Hardware Pins ---
#define DHTPIN 4
#define DHTTYPE DHT22
#define MQ135_PIN 34
#define SCREEN_WIDTH 128
#define SCREEN_HEIGHT 64

DHT dht(DHTPIN, DHTTYPE);
Adafruit_SSD1306 display(SCREEN_WIDTH, SCREEN_HEIGHT, &Wire, -1);
WebServer server(80);

// --- State ---
int jobsCompleted = 0;
int satsEarned = 0;
unsigned long bootTime = 0;

void setup() {
  Serial.begin(115200);
  bootTime = millis();
  
  // Initialize Display
  if(!display.begin(SSD1306_SWITCHCAPVCC, 0x3C)) {
    Serial.println("SSD1306 allocation failed");
    for(;;);
  }
  display.clearDisplay();
  display.setTextSize(1);
  display.setTextColor(WHITE);
  display.setCursor(0, 10);
  display.println("SatsRouter Node Booting");
  display.display();

  // Initialize Sensors
  dht.begin();
  analogReadResolution(12);

  // Connect WiFi
  WiFi.begin(ssid, password);
  while (WiFi.status() != WL_CONNECTED) {
    delay(500);
    Serial.print(".");
  }
  
  // Setup Server
  server.on("/read", HTTP_POST, handleSensorRead);
  server.begin();

  updateDisplay(0, "Ready");
}

void loop() {
  server.handleClient();
}

void handleSensorRead() {
  // 1. Read Sensors
  float h = dht.readHumidity();
  float t = dht.readTemperature();
  int rawGas = analogRead(MQ135_PIN);
  
  // Simulated AQI & CO2 logic based on analog threshold
  float aqi = map(rawGas, 0, 4095, 0, 500);
  float co2 = map(rawGas, 0, 4095, 400, 2000);

  // 2. Determine Sensor Status
  // MQ135 needs 1-2 minutes to heat up before giving accurate readings
  String sensorStatus = "ready";
  if (millis() - bootTime < 60000) {
    sensorStatus = "warming_up";
  }

  // 3. Construct JSON
  DynamicJsonDocument doc(512);
  doc["aqi"] = aqi;
  doc["co2"] = co2;
  doc["temperature"] = t;
  doc["humidity"] = h;
  doc["timestamp"] = String(millis()); // Replace with NTP time if needed
  doc["sensorStatus"] = sensorStatus;

  String response;
  serializeJson(doc, response);

  // 4. Send Response
  server.send(200, "application/json", response);

  // 5. Update display if reading was valid
  if (sensorStatus == "ready") {
    jobsCompleted++;
    satsEarned += 10; // 10 sats per reading
    updateDisplay(aqi, "Paid");
  } else {
    updateDisplay(aqi, "Warming up (Unpaid)");
  }
}

void updateDisplay(float aqi, String statusMsg) {
  display.clearDisplay();
  
  // Header
  display.setCursor(0, 0);
  display.println("SatsRouter Node H");
  
  // Network stats
  display.setCursor(0, 15);
  display.print("IP: ");
  display.println(WiFi.localIP());

  // Economic stats
  display.setCursor(0, 30);
  display.print("Jobs: ");
  display.println(jobsCompleted);
  
  display.setCursor(0, 40);
  display.print("Earned: ");
  display.print(satsEarned);
  display.println(" SATS");

  // Status
  display.setCursor(0, 55);
  display.print("AQI: ");
  display.print(aqi);
  display.print(" [");
  display.print(statusMsg);
  display.print("]");

  display.display();
}
