#include <Wire.h>
#include <Adafruit_GFX.h>
#include <Adafruit_SSD1306.h>


#define SCREEN_WIDTH 128
#define SCREEN_HEIGHT 64
#define OLED_RESET -1
Adafruit_SSD1306 display(SCREEN_WIDTH, SCREEN_HEIGHT, &Wire, OLED_RESET);

// Physical Pins mapping our Custom PCB
#define MQ135_PIN 34
#define LED_RED_PIN 14
#define LED_YELLOW_PIN 12
#define LED_GREEN_PIN 13

// Button to simulate receiving a transaction
#define BUTTON_PIN 27 

int totalTransactions = 0;
float satsRouted = 0;

void setup() {
  Serial.begin(115200);
  Serial.println("Sats Router Booting...");

  pinMode(LED_RED_PIN, OUTPUT);
  pinMode(LED_YELLOW_PIN, OUTPUT);
  pinMode(LED_GREEN_PIN, OUTPUT);
  pinMode(BUTTON_PIN, INPUT_PULLUP);
  
  // Power-on LED sequence
  digitalWrite(LED_RED_PIN, HIGH);
  digitalWrite(LED_YELLOW_PIN, HIGH);
  digitalWrite(LED_GREEN_PIN, HIGH);
  delay(1000);
  digitalWrite(LED_RED_PIN, LOW);
  digitalWrite(LED_YELLOW_PIN, LOW);
  digitalWrite(LED_GREEN_PIN, LOW);

  // Initialize OLED
  if(!display.begin(SSD1306_SWITCHCAPVCC, 0x3C)) {
    Serial.println(F("SSD1306 allocation failed"));
  }
  display.clearDisplay();
  display.setTextColor(WHITE);
  display.setTextSize(1);
  display.setCursor(10, 25);
  display.println("Sats Router OS");
  display.display();
  delay(2000);


}

void loop() {
  // Check if someone pressed the button to simulate a transaction
  if (digitalRead(BUTTON_PIN) == LOW) {
    simulateTransaction();
    delay(500); // Debounce
  }

  // Read Sensors
  int mq135_value = analogRead(MQ135_PIN);
  float temp = 24.0 + (random(0, 10)/10.0);

  // Update Display
  display.clearDisplay();
  
  // Header
  display.setTextSize(1);
  display.setCursor(0, 0);
  display.print("SATS ROUTER STATUS");
  display.drawLine(0, 10, 128, 10, WHITE);

  // Sats Stats
  display.setCursor(0, 15);
  display.print("Txs Routed: ");
  display.print(totalTransactions);
  
  display.setCursor(0, 25);
  display.print("Sats Earned: ");
  display.print(satsRouted, 0);

  // Environmental Stats
  display.setCursor(0, 40);
  display.print("Temp: ");
  display.print(temp);
  display.print(" C");

  display.setCursor(0, 50);
  display.print("Air Qual: ");
  display.print(mq135_value);
  
  display.display();
  
  delay(100);
}

// The core hardware logic for handling a transaction
void simulateTransaction() {
  Serial.println("Incoming Lightning Transaction...");
  
  // Routing phase: Yellow LED blinks
  for (int i=0; i<3; i++) {
    digitalWrite(LED_YELLOW_PIN, HIGH);
    delay(150);
    digitalWrite(LED_YELLOW_PIN, LOW);
    delay(150);
  }
  
  // 80% chance of success
  if (random(100) < 80) {
    digitalWrite(LED_GREEN_PIN, HIGH);
    Serial.println("Transaction SUCCESS!");
    totalTransactions++;
    satsRouted += random(5, 50);
    delay(1000);
    digitalWrite(LED_GREEN_PIN, LOW);
  } else {
    // 20% chance of failure (liquidity issue, etc)
    digitalWrite(LED_RED_PIN, HIGH);
    Serial.println("Transaction FAILED (Insufficient Liquidity).");
    delay(1000);
    digitalWrite(LED_RED_PIN, LOW);
  }
}
