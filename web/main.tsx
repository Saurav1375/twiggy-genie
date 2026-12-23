import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  Sparkles,
  ShoppingBag,
  Send,
  Mic,
  AudioLines,
  Square,
  UserCircle,
  Utensils,
  Clock,
  ChevronDown,
  CheckCircle2,
  Plus,
  Minus,
  LogOut,
  MapPin,
  History,
  ArrowRight,
  Volume2,
} from "lucide-react";
import "./style.css";
import { localMealTime } from "../src/meal-time.js";
type Message = { role: "user" | "assistant"; content: string; tools?: any[] };
const cities = ["Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Chennai", "Pune"];
const defaults = {
  city: "Bengaluru",
  diet: "veg",
  allergens: [] as string[],
  budget: 500,
  address: "City centre",
  lat: undefined as number | undefined,
  lng: undefined as number | undefined,
};
function App() {
  const [groupCode, setGroupCode] = useState(
    new URLSearchParams(location.search).get("group") || "",
  );
  const [sharedUrl, setSharedUrl] = useState("");
  const [group, setGroup] = useState<any>(null);
  const [groupQuery, setGroupQuery] = useState("");
  const [token, setToken] = useState(
    localStorage.getItem("twiggy-token") || "",
  );
  const [profile, setProfile] = useState(defaults);
  const [cart, setCart] = useState<any>({
    items: [],
    total: 0,
    eta_minutes: 0,
  });
  const [orders, setOrders] = useState<any[]>([]);
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState("cart");
  const [auth, setAuth] = useState("signup");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [profileOpen, setProfileOpen] = useState(false);
  const [mode, setMode] = useState("");
  const [voiceLanguage, setVoiceLanguage] = useState("en-IN");
  const [listening, setListening] = useState(false);
  const [recording, setRecording] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const audioPlayer = useRef<HTMLAudioElement | null>(null);
  const audioUrl = useRef<string | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const recordingTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (recordingTimer.current) clearTimeout(recordingTimer.current);
      streamRef.current?.getTracks().forEach((track) => track.stop());
      audioPlayer.current?.pause();
      if (audioUrl.current) URL.revokeObjectURL(audioUrl.current);
    },
    [],
  );
  const [copied, setCopied] = useState(false);
  const end = useRef<HTMLDivElement>(null);
  const api = async (url: string, body?: any, method = "POST") => {
    const res = await fetch(url, {
      method: body === undefined ? "GET" : method,
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer " + token,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = await res.json();
    if (!res.ok) throw Error(data.error || "Request failed");
    return data;
  };
  const refresh = async () => {
    try {
      setCart(await api("/api/cart"));
      setOrders(await api("/api/orders"));
    } catch (e) {
      setError(String(e));
    }
  };
  useEffect(() => {
    fetch("/health")
      .then((r) => r.json())
      .then((r) => setMode(r.agent));
  }, []);
  useEffect(() => {
    if (!token) return;
    api("/api/profile")
      .then(setProfile)
      .catch(() => {
        localStorage.removeItem("twiggy-token");
        setToken("");
      });
    void refresh();
    const controller = new AbortController();
    (async () => {
      while (!controller.signal.aborted) {
        try {
          const response = await fetch("/api/orders/stream", {
            headers: { Authorization: "Bearer " + token },
            signal: controller.signal,
          });
          if (!response.ok) break;
          const reader = response.body!.getReader();
          const decoder = new TextDecoder();
          let buffer = "";
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            const chunks = buffer.split("\n\n");
            buffer = chunks.pop() || "";
            for (const chunk of chunks) {
              if (chunk.startsWith("data: ")) {
                const state = JSON.parse(chunk.slice(6));
                setOrders(state.orders);
                setCart(state.cart);
              }
            }
          }
        } catch {}
        if (!controller.signal.aborted)
          await new Promise((resolve) => setTimeout(resolve, 3000));
      }
    })();
    return () => controller.abort();
  }, [token]);
  useEffect(() => {
    if (!token || !groupCode) return;
    api(
      "/api/groups/" +
        encodeURIComponent(groupCode) +
        "?query=" +
        encodeURIComponent(groupQuery),
    )
      .then(setGroup)
      .catch((e) => setError(String(e)));
  }, [token, groupCode, groupQuery]);
  const invite = async () => {
    try {
      const { code } = await api("/api/groups", {});
      const url = new URL(location.href);
      url.searchParams.set("group", code);
      setSharedUrl(url.toString());
      if (navigator.clipboard)
        await navigator.clipboard.writeText(url.toString()).catch(() => {});
    } catch (e) {
      setError(String(e));
    }
  };
  const leaveGroup = () => {
    setGroupCode("");
    setGroup(null);
    setError("");
    const url = new URL(location.href);
    url.searchParams.delete("group");
    history.replaceState(null, "", url.toString());
  };
  useEffect(() => {
    end.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, busy]);
  const login = async (demo = false) => {
    setError("");
    try {
      const data = await api(
        demo
          ? "/api/eval/token"
          : auth === "signup"
            ? "/api/signup"
            : "/api/login",
        demo ? profile : { email, password, profile },
      );
      localStorage.setItem("twiggy-token", data.token);
      setToken(data.token);
      setMessages([]);
    } catch (e) {
      setError(String(e));
    }
  };
  const edit = async (id: string, quantity: number) => {
    try {
      setCart(await api("/api/tools/update_cart", { dish_id: id, quantity }));
    } catch (e) {
      setError(String(e));
    }
  };
  const send = async (text = input) => {
    if (!text.trim() || busy) return;
    setInput("");
    setBusy(true);
    setError("");
    const history = [
      ...messages,
      { role: "user" as const, content: text.trim() },
    ];
    setMessages([...history, { role: "assistant", content: "", tools: [] }]);
    const update = (fn: (m: Message) => Message) =>
      setMessages((prev) => [...prev.slice(0, -1), fn(prev.at(-1)!)]);
    try {
      const response = await fetch("/api/chat", {
        method: "POST",
        headers: {
          Authorization: "Bearer " + token,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          messages: history
            .slice(-60)
            .filter((m) => m.content)
            .map(({ role, content }) => ({ role, content })),
        }),
      });
      if (!response.ok) throw Error((await response.json()).error);
      const reader = response.body!.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const chunks = buffer.split("\n\n");
        buffer = chunks.pop() || "";
        for (const chunk of chunks) {
          const event = chunk.match(/^event: (.+)/)?.[1];
          const raw = chunk.match(/\ndata: (.+)/)?.[1];
          if (!raw) continue;
          const data = JSON.parse(raw);
          if (event === "text")
            update((m) => ({ ...m, content: m.content + data.text }));
          if (event === "tool_start")
            update((m) => ({
              ...m,
              tools: [...(m.tools || []), { ...data, status: "running" }],
            }));
          if (event === "tool_result") {
            update((m) => ({
              ...m,
              tools: m.tools?.map((t, i, a) =>
                i === a.length - 1
                  ? {
                      ...t,
                      status: data.result.ok ? "done" : "error",
                      result: data.result,
                    }
                  : t,
              ),
            }));
            void refresh();
          }
          if (event === "error") throw Error(data.message);
        }
      }
    } catch (e) {
      update((m) => ({
        ...m,
        content: m.content || "Something went wrong. Please try again.",
      }));
      setError(String(e));
    } finally {
      setBusy(false);
      void refresh();
    }
  };
  const playAiVoice = async (text: string) => {
    try {
      const response = await fetch("/api/voice/speak", {
        method: "POST",
        headers: {
          Authorization: "Bearer " + token,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ text: text.slice(0, 1200) }),
      });
      if (!response.ok)
        throw new Error(
          (await response.json()).error || "AI voice unavailable",
        );
      audioPlayer.current?.pause();
      if (audioUrl.current) URL.revokeObjectURL(audioUrl.current);
      const url = URL.createObjectURL(await response.blob());
      audioUrl.current = url;
      const player = new Audio(url);
      audioPlayer.current = player;
      player.onended = () => {
        URL.revokeObjectURL(url);
        if (audioUrl.current === url) audioUrl.current = null;
      };
      await player.play();
    } catch (error) {
      setError(String(error));
    }
  };
  const speak = (text: string) => {
    if ("speechSynthesis" in window && speechSynthesis.getVoices().length) {
      audioPlayer.current?.pause();
      const msg = new SpeechSynthesisUtterance(text);
      msg.lang = /[\u0900-\u097f]/.test(text) ? "hi-IN" : voiceLanguage;
      msg.onerror = (event) => {
        if (event.error !== "canceled" && event.error !== "interrupted")
          void playAiVoice(text);
      };
      speechSynthesis.cancel();
      speechSynthesis.speak(msg);
    } else void playAiVoice(text);
  };
  const mic = () => {
    const Recognition =
      (window as any).SpeechRecognition ||
      (window as any).webkitSpeechRecognition;
    if (!Recognition) {
      setError("Voice recognition is unavailable in this browser.");
      return;
    }
    const r = new Recognition();
    r.lang = voiceLanguage;
    r.onstart = () => setListening(true);
    r.onend = () => setListening(false);
    r.onresult = (e: any) => setInput(e.results[0][0].transcript);
    r.onerror = () => setError("Could not recognize speech. Try again.");
    r.start();
  };
  const recordAudio = async () => {
    if (recorderRef.current?.state === "recording") {
      recorderRef.current.stop();
      return;
    }
    if (
      !navigator.mediaDevices?.getUserMedia ||
      typeof MediaRecorder === "undefined"
    ) {
      setError("Recorded audio is unavailable in this browser.");
      return;
    }
    setError("");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      const format = [
        "audio/webm;codecs=opus",
        "audio/ogg;codecs=opus",
        "audio/mp4",
      ].find((type) => MediaRecorder.isTypeSupported(type));
      const recorder = new MediaRecorder(
        stream,
        format ? { mimeType: format } : undefined,
      );
      recorderRef.current = recorder;
      const chunks: Blob[] = [];
      recorder.ondataavailable = (event) => {
        if (event.data.size) chunks.push(event.data);
      };
      recorder.onstop = async () => {
        if (recordingTimer.current) clearTimeout(recordingTimer.current);
        stream.getTracks().forEach((track) => track.stop());
        streamRef.current = null;
        recorderRef.current = null;
        setRecording(false);
        setTranscribing(true);
        try {
          const audio = new Blob(chunks, {
            type: recorder.mimeType || chunks[0]?.type || "audio/webm",
          });
          const response = await fetch("/api/voice/transcribe", {
            method: "POST",
            headers: {
              Authorization: "Bearer " + token,
              "Content-Type": audio.type,
            },
            body: audio,
          });
          const data = await response.json();
          if (!response.ok)
            throw new Error(data.error || "Could not transcribe recording");
          setInput(data.text);
        } catch (error) {
          setError(String(error));
        } finally {
          setTranscribing(false);
        }
      };
      recorder.onerror = () => {
        stream.getTracks().forEach((track) => track.stop());
        setRecording(false);
        setError("Audio recording failed.");
      };
      recorder.start();
      setRecording(true);
      recordingTimer.current = setTimeout(() => {
        if (recorder.state === "recording") recorder.stop();
      }, 15000);
    } catch (error) {
      streamRef.current?.getTracks().forEach((track) => track.stop());
      setError("Allow microphone access to record a request.");
    }
  };
  const profileFields = (
    <>
      <label>
        City
        <select
          value={profile.city}
          onChange={(e) =>
            setProfile({
              ...profile,
              city: e.target.value,
              lat: undefined,
              lng: undefined,
            })
          }
        >
          {cities.map((c) => (
            <option key={c}>{c}</option>
          ))}
        </select>
      </label>
      <label>
        Diet
        <select
          value={profile.diet}
          onChange={(e) => setProfile({ ...profile, diet: e.target.value })}
        >
          {["veg", "jain", "eggetarian", "nonveg"].map((d) => (
            <option key={d}>{d}</option>
          ))}
        </select>
      </label>
      <label>
        Default budget (₹)
        <input
          type="number"
          min="1"
          value={profile.budget}
          onChange={(e) =>
            setProfile({ ...profile, budget: Number(e.target.value) })
          }
        />
      </label>
      <label>
        Address
        <input
          value={profile.address}
          onChange={(e) => setProfile({ ...profile, address: e.target.value })}
        />
      </label>
      <button
        type="button"
        className="secondary"
        onClick={() => {
          if (!navigator.geolocation) {
            setError("Location is unavailable in this browser.");
            return;
          }
          navigator.geolocation.getCurrentPosition(
            (position) =>
              setProfile((p) => ({
                ...p,
                lat: position.coords.latitude,
                lng: position.coords.longitude,
              })),
            () =>
              setError(
                "Could not get your location. City-centre ETA will be used.",
              ),
          );
        }}
      >
        <MapPin size={14} />{" "}
        {profile.lat === undefined
          ? "Use current location for ETA"
          : "Location saved for ETA"}
      </button>
      <label>Allergens</label>
      <div className="allergens">
        {[
          "peanut",
          "tree_nut",
          "dairy",
          "gluten",
          "egg",
          "soy",
          "shellfish",
        ].map((a) => (
          <button
            type="button"
            key={a}
            className={profile.allergens.includes(a) ? "selected" : ""}
            onClick={() =>
              setProfile({
                ...profile,
                allergens: profile.allergens.includes(a)
                  ? profile.allergens.filter((x) => x !== a)
                  : [...profile.allergens, a],
              })
            }
          >
            {a.replace("_", " ")}
          </button>
        ))}
      </div>
    </>
  );
  if (!token)
    return (
      <div className="authPage">
        <div className="authIntro">
          <div className="brand">
            <span className="logo">
              <Utensils />
            </span>{" "}
            twiggy<span> genie</span>
          </div>
          <div className="heroIcon">
            <Sparkles size={54} />
          </div>
          <h1>
            Good food.
            <br />
            Just say the word.
          </h1>
          <p>
            Your personal food genie finds the perfect bite in your city,
            remembers your preferences and orders with your permission.
          </p>
          <div className="heroTags">
            <span>Made for your cravings</span>
            <span>Diet-aware</span>
            <span>60-second checkout</span>
          </div>
        </div>
        <form
          className="authCard"
          onSubmit={(e) => {
            e.preventDefault();
            void login();
          }}
        >
          <h2>{auth === "signup" ? "Create your account" : "Welcome back"}</h2>
          <p>Let's find something delicious.</p>
          <label>
            Email
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
            />
          </label>
          <label>
            Password
            <input
              type="password"
              minLength={8}
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="At least 8 characters"
            />
          </label>
          {auth === "signup" && profileFields}
          {error && <p className="error">{error}</p>}
          <button className="primary" type="submit">
            {auth === "signup" ? "Create account" : "Log in"}{" "}
            <ArrowRight size={16} />
          </button>
          <button
            className="secondary"
            type="button"
            onClick={() => void login(true)}
          >
            Try a demo account
          </button>
          <button
            className="link"
            type="button"
            onClick={() => setAuth(auth === "signup" ? "login" : "signup")}
          >
            {auth === "signup"
              ? "Already registered? Log in"
              : "Create an account"}
          </button>
        </form>
      </div>
    );
  if (groupCode)
    return (
      <div className="groupPage">
        <header>
          <div className="brand">
            <span className="logo">
              <Utensils size={21} />
            </span>{" "}
            twiggy<span> genie</span>
          </div>
          <button className="link" onClick={leaveGroup}>
            Back to Genie
          </button>
        </header>
        <div className="groupContent">
          <div>
            <p className="eyebrow">SHARED ORDER</p>
            <h1>Add something for yourself</h1>
            <p>
              Choose a dish that fits both your preferences and the host's. The
              host reviews and places the order.
            </p>
            <input
              className="groupSearch"
              value={groupQuery}
              onChange={(e) => setGroupQuery(e.target.value)}
              placeholder="Search for dishes"
            />
            {error && <p className="error">{error}</p>}
            <div className="groupGrid">
              {group?.dishes.map((d: any) => (
                <article key={d.id} className="groupDish">
                  <span className="foodIcon">
                    {d.veg_type === "veg" ? "🥗" : "🍛"}
                  </span>
                  <strong>{d.name}</strong>
                  <small>
                    {d.restaurant_name} · {d.eta_minutes} min
                  </small>
                  <b>₹{d.price}</b>
                  <button
                    className="secondary"
                    onClick={async () => {
                      try {
                        const updated = await api(
                          "/api/groups/" +
                            encodeURIComponent(groupCode) +
                            "/add",
                          { dish_id: d.id, quantity: 1 },
                        );
                        setGroup((g: any) => ({ ...g, cart: updated }));
                        setError("");
                      } catch (e) {
                        setError(String(e));
                      }
                    }}
                  >
                    Add to shared cart
                  </button>
                </article>
              ))}
            </div>
          </div>
          <div className="groupSummary">
            <h2>Group cart</h2>
            {group?.cart.items.map((i: any) => (
              <p key={i.id}>
                {i.quantity} × {i.name} <b>₹{i.subtotal}</b>
              </p>
            ))}
            <strong>Total ₹{group?.cart.total || 0}</strong>
            <button className="link" onClick={leaveGroup}>
              Return to your account
            </button>
          </div>
        </div>
      </div>
    );
  return (
    <div className="app">
      <header>
        <div className="brand">
          <span className="logo">
            <Utensils size={21} />
          </span>{" "}
          twiggy<span> genie</span>
        </div>
        <div className="location">
          <MapPin size={17} />
          {profile.city}
        </div>
        <div className="headerActions">
          <button onClick={() => setProfileOpen(!profileOpen)}>
            <UserCircle size={20} /> Preferences
          </button>
          <button
            title="Log out"
            onClick={async () => {
              await api("/api/logout", {});
              localStorage.removeItem("twiggy-token");
              setToken("");
            }}
          >
            <LogOut size={18} />
          </button>
        </div>
      </header>
      <main>
        <section className="chat">
          <div className="chatHead">
            <div className="genieAvatar">
              <Sparkles />
            </div>
            <div>
              <strong>Genie</strong>
              <small>
                {mode === "offline"
                  ? "Offline ordering assistant"
                  : "Your AI food companion"}
              </small>
            </div>
            <span className="online">
              <i /> Online
            </span>
          </div>
          <div className="messages">
            {!messages.length && (
              <div className="welcome">
                <div className="welcomeMark">
                  <Sparkles size={38} />
                </div>
                <p className="eyebrow">YOUR FOOD, YOUR WAY</p>
                <h1>
                  What are you
                  <br />
                  craving today?
                </h1>
                <p>
                  Tell me what you're in the mood for. I'll find food that fits
                  your taste, budget and preferences.
                </p>
                <div className="suggestions">
                  {[
                    [
                      "🌶️",
                      "Something spicy under ₹300",
                      "Find a spicy meal under 300",
                    ],
                    [
                      "🥗",
                      "A light vegetarian " + localMealTime(),
                      "Find a light vegetarian " + localMealTime(),
                    ],
                    ["🍛", "Biryani for two", "Chicken biryani for two"],
                    ["🍮", "A sweet little treat", "A dessert under 150"],
                  ].map(([emoji, label, prompt]) => (
                    <button key={label} onClick={() => void send(prompt)}>
                      <span>{emoji}</span>
                      {label}
                      <ArrowRight size={15} />
                    </button>
                  ))}
                </div>
              </div>
            )}
            {messages.map((m, i) => (
              <div className={"message " + m.role} key={i}>
                {m.role === "assistant" && (
                  <div className="miniAvatar">
                    <Sparkles size={17} />
                  </div>
                )}
                <div className="bubble">
                  {m.tools?.map((t, j) => (
                    <details className="trace" key={j}>
                      <summary>
                        {t.status === "done" ? (
                          <CheckCircle2 size={14} />
                        ) : (
                          <span className="dot" />
                        )}
                        {t.name.replaceAll("_", " ")}
                        <ChevronDown size={14} />
                      </summary>
                      <pre>
                        {JSON.stringify(
                          { arguments: t.args, result: t.result },
                          null,
                          2,
                        )}
                      </pre>
                    </details>
                  ))}
                  {m.content ||
                    (busy && i === messages.length - 1 ? "Thinking…" : "")}
                  {m.tools
                    ?.filter(
                      (t) =>
                        t.name === "place_order" &&
                        t.result?.ok &&
                        t.result.data?.order_id,
                    )
                    .map((t) => {
                      const order =
                        orders.find(
                          (o) => o.order_id === t.result.data.order_id,
                        ) ?? t.result.data;
                      const stages = [
                        "PLACED",
                        "ACCEPTED",
                        "PREPARING",
                        "OUT_FOR_DELIVERY",
                        "DELIVERED",
                      ];
                      const active = stages.indexOf(order.status);
                      return (
                        <div className="inlineTracking" key={order.order_id}>
                          <strong>Live order tracking</strong>
                          <small aria-live="polite">
                            {order.status.replaceAll("_", " ").toLowerCase()}
                          </small>
                          {order.status !== "CANCELLED" && (
                            <ol>
                              {stages.map((stage, index) => (
                                <li
                                  className={index <= active ? "reached" : ""}
                                  key={stage}
                                >
                                  <span aria-hidden="true" />
                                  {stage.replaceAll("_", " ").toLowerCase()}
                                </li>
                              ))}
                            </ol>
                          )}
                          <p>
                            Order {order.order_id.slice(0, 8)} · ₹{order.total}
                          </p>
                        </div>
                      );
                    })}
                  {m.role === "assistant" &&
                    i === messages.length - 1 &&
                    !busy &&
                    m.tools?.some(
                      (t) => t.name === "preview_order" && t.result?.ok,
                    ) && (
                      <div className="previewBox">
                        <strong>Order preview</strong>
                        <p>
                          ₹
                          {
                            m.tools.find(
                              (t) => t.name === "preview_order" && t.result?.ok,
                            ).result.data.total
                          }{" "}
                          ·{" "}
                          {
                            m.tools.find(
                              (t) => t.name === "preview_order" && t.result?.ok,
                            ).result.data.eta_minutes
                          }{" "}
                          min
                        </p>
                        <button
                          className="primary"
                          onClick={() => void send("yes")}
                        >
                          Confirm order
                        </button>
                        <button
                          className="link"
                          onClick={() => void send("no")}
                        >
                          Keep editing
                        </button>
                      </div>
                    )}
                  {m.role === "assistant" && m.content && (
                    <button
                      className="speak"
                      title="Read aloud"
                      onClick={() => speak(m.content)}
                    >
                      <Volume2 size={15} />
                    </button>
                  )}
                </div>
              </div>
            ))}
            <div ref={end} />
          </div>
          <div className="composer">
            {error && <p className="error">{error}</p>}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void send();
              }}
            >
              <button
                type="button"
                className="icon"
                title={listening ? "Listening…" : "Voice input"}
                aria-label="Voice input"
                disabled={listening || busy || recording || transcribing}
                onClick={mic}
              >
                <Mic size={21} />
              </button>
              <button
                type="button"
                className="icon recordingButton"
                title={
                  recording
                    ? "Stop recording"
                    : transcribing
                      ? "Transcribing audio"
                      : "Record audio"
                }
                aria-label={recording ? "Stop recording" : "Record audio"}
                disabled={busy || transcribing || listening}
                onClick={() => void recordAudio()}
              >
                {recording ? <Square size={19} /> : <AudioLines size={21} />}
              </button>
              <select
                className="voiceLanguage"
                aria-label="Voice language"
                value={voiceLanguage}
                onChange={(e) => setVoiceLanguage(e.target.value)}
              >
                <option value="en-IN">EN</option>
                <option value="hi-IN">HI</option>
              </select>
              <input
                value={input}
                onChange={(e) => setInput(e.target.value)}
                placeholder="Tell Genie what you'd like to eat…"
                disabled={busy}
              />
              <button
                className="send"
                disabled={busy || !input.trim()}
                title="Send"
              >
                <Send size={19} />
              </button>
            </form>
            <small aria-live="polite">
              {recording
                ? "Recording (up to 15 seconds)…"
                : transcribing
                  ? "Transcribing recording…"
                  : "Genie always asks before placing your order."}
            </small>
          </div>
        </section>
        <aside>
          <div className="tabs">
            <button
              className={tab === "cart" ? "active" : ""}
              onClick={() => setTab("cart")}
            >
              <ShoppingBag size={18} /> Cart <span>{cart.items.length}</span>
            </button>
            <button
              className={tab === "orders" ? "active" : ""}
              onClick={() => setTab("orders")}
            >
              <History size={18} /> Orders
            </button>
          </div>
          {tab === "cart" ? (
            <>
              <div className="asideTitle">
                <h2>Your cart</h2>
                <p>Review your selection before ordering.</p>
                <button className="secondary" onClick={() => void invite()}>
                  Invite friends to add dishes
                </button>
                {sharedUrl && (
                  <div className="shareBox">
                    <input
                      aria-label="Group invitation link"
                      readOnly
                      value={sharedUrl}
                    />
                    <small>
                      Share this link. Creating a new link revokes the old one.
                    </small>
                  </div>
                )}
              </div>
              <div className="cartItems">
                {cart.items.length === 0 ? (
                  <div className="empty">
                    <ShoppingBag size={38} />
                    <h3>Nothing in your bag yet</h3>
                    <p>Ask Genie for a recommendation to get started.</p>
                  </div>
                ) : (
                  cart.items.map((item: any) => (
                    <article className="cartItem" key={item.id}>
                      <div className="foodIcon">
                        {item.veg_type === "veg" ? "🥗" : "🍛"}
                      </div>
                      <div>
                        <strong>{item.name}</strong>
                        <small>{item.restaurant_name}</small>
                        <b>₹{item.price}</b>
                        <div className="qty">
                          <button
                            onClick={() =>
                              void edit(item.id, item.quantity - 1)
                            }
                          >
                            <Minus size={14} />
                          </button>
                          {item.quantity}
                          <button
                            onClick={() =>
                              void edit(item.id, item.quantity + 1)
                            }
                          >
                            <Plus size={14} />
                          </button>
                        </div>
                      </div>
                    </article>
                  ))
                )}
              </div>
              <div className="summary">
                <div>
                  <span>Subtotal</span>
                  <b>₹{cart.total}</b>
                </div>
                <div>
                  <span>Delivery estimate</span>
                  <b>{cart.eta_minutes ? cart.eta_minutes + " min" : "—"}</b>
                </div>
                <div className="total">
                  <span>Total</span>
                  <b>₹{cart.total}</b>
                </div>
                <button
                  className="primary"
                  disabled={!cart.items.length || busy}
                  onClick={() =>
                    void send("Review my cart and preview the order")
                  }
                >
                  Review order <ArrowRight size={17} />
                </button>
              </div>
            </>
          ) : (
            <div className="orderList">
              <h2>Order history</h2>
              {!orders.length && <p>No orders yet.</p>}
              {orders.map((o) => (
                <article className="orderCard" key={o.order_id}>
                  <div>
                    <strong>{o.status.replaceAll("_", " ")}</strong>
                    <b>₹{o.total}</b>
                  </div>
                  <p>
                    {o.items
                      .map((i: any) => i.quantity + " × " + i.name)
                      .join(", ")}
                  </p>
                  <small>
                    <Clock size={13} />{" "}
                    {new Date(o.created_at).toLocaleString()}
                  </small>
                  {["PLACED", "ACCEPTED", "PREPARING"].includes(o.status) && (
                    <button
                      className="secondary"
                      onClick={async () => {
                        try {
                          await api("/api/tools/cancel_order", {
                            order_id: o.order_id,
                          });
                          await refresh();
                        } catch (e) {
                          setError(String(e));
                        }
                      }}
                    >
                      Cancel order
                    </button>
                  )}
                </article>
              ))}
            </div>
          )}
          <div className="preferenceCard">
            <span className="eyebrow">YOUR PREFERENCES</span>
            <p>
              {profile.diet} · ₹{profile.budget} budget
            </p>
            <small>
              {profile.allergens.length
                ? "Avoiding " + profile.allergens.join(", ")
                : "No listed allergens"}
            </small>
            <button className="link" onClick={() => setProfileOpen(true)}>
              Edit preferences
            </button>
          </div>
        </aside>
      </main>
      {profileOpen && (
        <div className="modal">
          <form
            className="authCard"
            onSubmit={async (e) => {
              e.preventDefault();
              try {
                await api("/api/profile", profile, "PUT");
                setProfileOpen(false);
                setMessages([]);
                await refresh();
              } catch (e) {
                setError(String(e));
              }
            }}
          >
            <h2>Your preferences</h2>
            <p>Saving clears the current cart.</p>
            {profileFields}
            {error && <p className="error">{error}</p>}
            <button
              type="button"
              className="secondary"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(
                    JSON.stringify(
                      {
                        mcpServers: {
                          twiggy: {
                            url: location.origin + "/mcp",
                            headers: { Authorization: "Bearer " + token },
                          },
                        },
                      },
                      null,
                      2,
                    ),
                  );
                  setCopied(true);
                } catch {
                  setError("Could not copy MCP connection configuration.");
                }
              }}
            >
              {copied
                ? "MCP configuration copied"
                : "Copy MCP connection configuration"}
            </button>
            <button className="primary">Save preferences</button>
            <button
              type="button"
              className="secondary"
              onClick={() => {
                setProfileOpen(false);
                void api("/api/profile").then(setProfile);
              }}
            >
              Close
            </button>
          </form>
        </div>
      )}
    </div>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
