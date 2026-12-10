// MAJICK Music — its own standalone full-screen platform (no Hermetic chrome,
// no navigation back into the Hermes app). Safe to share on its own.
// Custom links: /music-theory?for=Pat&focus=guitar,voice — the name + focus are
// injected into the game so a shared link opens a personalized welcome.
import { useEffect } from "react";
import gameHtml from "./music-theory.game.html?raw";

export default function MusicTheory() {
  // The in-game exit button posts {mjk:"home"}; send it to the MUSIC home (never Hermes).
  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      if (e && e.data && (e.data as any).mjk === "home") window.location.href = "/";
      if (e && e.data && (e.data as any).mjk === "reload") window.location.reload(); // the game found a newer version on the server
    };
    window.addEventListener("message", onMsg);
    return () => window.removeEventListener("message", onMsg);
  }, []);

  // iPhone Bluetooth browsers (Bluefy) can't use Bluetooth inside a frame: go straight to the full-page app.
  if (typeof window !== "undefined" && (navigator as any).bluetooth && /iPhone|iPad|iPod/.test(navigator.userAgent)) {
    window.location.replace("/app.html" + window.location.search);
    return null;
  }
  let html = gameHtml;
  // Tell the sandboxed game where the backend is, so its login/sync can reach it.
  try {
    const apiBase = ((import.meta.env.VITE_API_URL as string) || "").replace(/\/+$/, "");
    const apiInj = "<script>window.__MJK_API__=" + JSON.stringify(apiBase) + ";</scr" + "ipt>";
    html = html.indexOf("</head>") >= 0 ? html.replace("</head>", apiInj + "</head>") : apiInj + html;
  } catch (e) {
    /* no api base */
  }
  try {
    const q = new URLSearchParams(window.location.search);
    const forName = q.get("for");
    const focus = q.get("focus");
    if (forName || focus) {
      const inj =
        "<script>window.__MJK_FOR__=" +
        JSON.stringify(forName || "") +
        ";window.__MJK_FOCUS__=" +
        JSON.stringify(focus || "") +
        ";</scr" + "ipt>";
      html = html.indexOf("</head>") >= 0 ? html.replace("</head>", inj + "</head>") : inj + html;
    }
  } catch (e) {
    /* no params — plain app */
  }

  return (
    <div style={{ position: "fixed", inset: 0, overflow: "hidden", background: "#140d28" }}>
      <iframe
        title="MAJICK Music"
        srcDoc={html}
        className="block w-full h-full border-0"
        allow="microphone; bluetooth; midi; fullscreen"
        allowFullScreen
        sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox"
      />
    </div>
  );
}
