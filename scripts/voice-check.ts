const base = process.env.TWIGGY_BASE_URL || "http://localhost:3000";
const phrase =
  "I would like a spicy vegetarian meal under 300 rupees, no peanuts.";
const created = await fetch(base + "/api/eval/token", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({
    city: "Bengaluru",
    diet: "veg",
    allergens: ["peanut"],
    budget: 500,
  }),
});
if (!created.ok) throw new Error("Could not create voice test user");
const { token } = await created.json();
const auth = { Authorization: "Bearer " + token };
const speech = await fetch(base + "/api/voice/speak", {
  method: "POST",
  headers: { ...auth, "Content-Type": "application/json" },
  body: JSON.stringify({ text: phrase }),
});
if (!speech.ok) throw new Error("AI speech failed: " + (await speech.text()));
const audio = Buffer.from(await speech.arrayBuffer());
if (audio.length < 44 || audio.subarray(0, 4).toString() !== "RIFF")
  throw new Error("Invalid speech WAV");
const transcribed = await fetch(base + "/api/voice/transcribe", {
  method: "POST",
  headers: { ...auth, "Content-Type": "audio/wav" },
  body: audio,
});
if (!transcribed.ok)
  throw new Error("Voice transcription failed: " + (await transcribed.text()));
const { text } = await transcribed.json();
if (
  !/spicy/i.test(text) ||
  !/vegetarian/i.test(text) ||
  !/(300|three hundred)/i.test(text) ||
  !/(?:no|without)\s+peanuts?/i.test(text)
)
  throw new Error("Transcription did not preserve the requested constraints");
const chat = await fetch(base + "/api/chat", {
  method: "POST",
  headers: { ...auth, "Content-Type": "application/json" },
  body: JSON.stringify({
    messages: [
      { role: "user", content: text.replace(/three hundred/gi, "300") },
    ],
  }),
});
const raw = await chat.text();
const events = raw
  .split("\n\n")
  .filter(Boolean)
  .map((chunk) => {
    const [event, data] = chunk.split("\n");
    return { event, data: JSON.parse(data.slice(6)) };
  });
const preview = events.some(
  (e) =>
    e.event === "event: tool_result" &&
    e.data.name === "preview_order" &&
    e.data.result.ok,
);
const cart = await (await fetch(base + "/api/cart", { headers: auth })).json();
const orders = await (
  await fetch(base + "/api/orders", { headers: auth })
).json();
if (
  !cart.items.length ||
  cart.total > 300 ||
  cart.items.some(
    (i: any) =>
      i.veg_type !== "veg" ||
      i.spice_level < 4 ||
      i.allergens.includes("peanut"),
  ) ||
  !preview ||
  orders.length
)
  throw new Error("Voice order constraints or preview failed");
console.log(
  JSON.stringify(
    {
      target: base,
      audio_bytes: audio.length,
      transcript: text,
      cart_total: cart.total,
      safe_preview: true,
      orders_before_consent: orders.length,
    },
    null,
    2,
  ),
);
