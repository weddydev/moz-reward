import QRCode from "qrcode";
import { expect, test } from "./support/test";

// Scratch probe (C-114, KI-96), never merged: which camera sources CI's Linux WebKit has, and which keep presenting
// frames in the product's own scanner. Every test fails with its findings as the message.

const INIT = (variant: string, qr: string): string => `(() => {
  delete window.BarcodeDetector; window.BarcodeDetector = undefined;
  const P = window.__p = { variant: ${JSON.stringify(variant)}, draws: 0, presented: 0, swaps: 0, err: null };
  const img = new Image(); img.src = ${JSON.stringify(qr)};
  const make = () => {
    const k = P.variant === "small" ? 0.5 : 1;
    const c = document.createElement("canvas"); c.width = 640 * k; c.height = 480 * k;
    const g = c.getContext("2d"); g.scale(k, k);
    const t0 = performance.now();
    setInterval(() => {
      g.fillStyle = "white"; g.fillRect(0, 0, 640, 480);
      if (performance.now() - t0 > 2000 && img.complete) g.drawImage(img, 170, 90, 300, 300);
      P.draws++;
    }, 50);
    P.canvas = c; return c;
  };
  const viaRtc = async (s) => {
    const a = new RTCPeerConnection(), b = new RTCPeerConnection();
    a.onicecandidate = (e) => { if (e.candidate) void b.addIceCandidate(e.candidate); };
    b.onicecandidate = (e) => { if (e.candidate) void a.addIceCandidate(e.candidate); };
    const got = new Promise((r) => { b.ontrack = (e) => r(new MediaStream([e.track])); });
    for (const t of s.getTracks()) a.addTrack(t, s);
    await a.setLocalDescription(await a.createOffer()); await b.setRemoteDescription(a.localDescription);
    await b.setLocalDescription(await b.createAnswer()); await a.setRemoteDescription(b.localDescription);
    window.__pcs = [a, b];
    return await got;
  };
  const viaVtg = async () => {
    const c = make();
    if (window.MediaStreamTrackGenerator) {
      const gen = new MediaStreamTrackGenerator({ kind: "video" }); const wr = gen.writable.getWriter();
      setInterval(() => { const f = new VideoFrame(c, { timestamp: performance.now() * 1000 }); void wr.write(f).then(() => { f.close(); }); }, 50);
      return new MediaStream([gen]);
    }
    const w = new Worker("/__c114-worker.js");
    const track = await new Promise((res, rej) => {
      w.onmessage = (e) => { if (e.data.track) res(e.data.track); else rej(new Error(e.data.err)); };
      w.onerror = (e) => { rej(new Error("worker " + e.message)); };
    });
    setInterval(async () => { const b = await createImageBitmap(c); w.postMessage(b, [b]); }, 50);
    return new MediaStream([track]);
  };
  const native = MediaDevices.prototype.getUserMedia;
  const gum = async function (constraints) {
    try {
      let s;
      if (P.variant === "native-mock") s = await native.call(navigator.mediaDevices, { video: true });
      else if (P.variant === "canvas-norate") s = make().captureStream();
      else if (P.variant === "rtc") s = await viaRtc(make().captureStream(20));
      else if (P.variant === "vtg") s = await viaVtg();
      else s = make().captureStream(20);
      P.stream = s;
      if (P.variant === "nudge") {
        let last = 0;
        setInterval(() => {
          if (P.presented === last) {
            const old = s.getVideoTracks()[0]; const fresh = P.canvas.captureStream(20).getVideoTracks()[0];
            s.addTrack(fresh); if (old) { s.removeTrack(old); old.stop(); }
            P.swaps++;
          }
          last = P.presented;
        }, 1000);
      }
      return s;
    } catch (e) { P.err = String(e && e.message || e); throw e; }
  };
  Object.defineProperty(MediaDevices.prototype, "getUserMedia", { value: gum, configurable: true, writable: true });
  window.__count = (v, key) => {
    P[key] = P[key] || 0;
    const cb = () => { P[key]++; v.requestVideoFrameCallback(cb); };
    v.requestVideoFrameCallback(cb);
  };
  window.__state = (v) => {
    const t = P.stream && P.stream.getVideoTracks()[0];
    return { variant: P.variant, err: P.err, draws: P.draws, presented: P.presented, swaps: P.swaps, ready: v.readyState, paused: v.paused,
      time: Math.round(v.currentTime * 100) / 100, w: v.videoWidth, muted: t && t.muted, track: t && t.readyState, vis: document.visibilityState };
  };
})();`;

const WORKER = `(async () => {
  try {
    const G = self.VideoTrackGenerator; if (!G) throw new Error("no VideoTrackGenerator; MSTG " + typeof self.MediaStreamTrackGenerator + " VideoFrame " + typeof self.VideoFrame);
    const gen = new G(); const wr = gen.writable.getWriter();
    self.onmessage = async (e) => { const f = new VideoFrame(e.data, { timestamp: Math.round(performance.now() * 1000) }); e.data.close(); await wr.write(f); };
    self.postMessage({ track: gen.track }, [gen.track]);
  } catch (e) { self.postMessage({ err: String(e && e.message || e) }); }
})();`;

const APIS = `(() => {
  const o = {};
  for (const k of ["MediaStreamTrackGenerator", "VideoTrackGenerator", "MediaStreamTrackProcessor", "VideoFrame", "VideoEncoder", "RTCPeerConnection", "MediaRecorder", "MediaSource", "ManagedMediaSource", "OffscreenCanvas", "createImageBitmap", "BarcodeDetector"]) o[k] = typeof window[k];
  o.elCapture = typeof HTMLVideoElement.prototype.captureStream;
  o.rvfc = typeof HTMLVideoElement.prototype.requestVideoFrameCallback;
  const v = document.createElement("video");
  for (const t of ["video/mp4; codecs=avc1.42E01E", "video/webm; codecs=vp8", "video/webm; codecs=vp9", "video/ogg; codecs=theora"]) o[t] = v.canPlayType(t);
  return o;
})()`;

test.use({ permissions: [] });

for (const variant of ["canvas20", "small", "rtc", "vtg"]) {
  test(`[P2-02] probe c114 ${variant}`, async ({ page, signInAs }, testInfo) => {
    test.setTimeout(60_000);
    // CI's reporter prints failures only, so the findings are the failure message.
    const said: string[] = [];
    const say = (what: string, data: unknown): void => {
      said.push(`${what} ${JSON.stringify(data)}`);
    };
    const done = (): never => {
      throw new Error(`C114 ${testInfo.project.name} ${variant} | ${said.join(" | ")}`);
    };
    const qr = await QRCode.toDataURL("https://example.com/menu", { margin: 4, width: 300 });
    await page.addInitScript({ content: INIT(variant, qr) });
    await page.route("**/__c114-worker.js", (r) =>
      r.fulfill({ contentType: "text/javascript", body: WORKER }),
    );
    if (variant === "native-mock") {
      await page
        .context()
        .grantPermissions(["camera"])
        .catch((e: unknown) => {
          say("grant", String(e).slice(0, 160));
        });
    }
    await signInAs("customer");
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/scan");
    await expect(page.locator("html")).toHaveAttribute("data-hydrated", "true");
    if (testInfo.repeatEachIndex === 0) say("apis", await page.evaluate(APIS));
    await page.evaluate(`window.__count(document.querySelector("video"), "presented")`);
    await page.getByTestId("scanner-start").click();
    const read = await page
      .getByTestId("scanner-message")
      .waitFor({ timeout: 9_000 })
      .then(() => true)
      .catch(() => false);
    say(
      read ? "READ" : "MISS",
      await page.evaluate(`window.__state(document.querySelector("video"))`),
    );
    if (read || variant === "nudge") done();
    // Which half stopped: a second element on the same stream, and one on a fresh capture of the same canvas.
    say(
      "after",
      await page.evaluate(`(async () => {
        const P = window.__p; if (!P.stream) return "no stream";
        const add = (s, key) => { const v = document.createElement("video"); v.muted = true; v.playsInline = true;
          v.style.cssText = "position:fixed;top:0;left:0;width:40px;height:30px;z-index:99"; document.body.append(v);
          v.srcObject = s; void v.play().catch(() => {}); window.__count(v, key); };
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        const out = { before: P.presented };
        const tr = P.stream.getVideoTracks()[0]; tr.enabled = false; await wait(200); tr.enabled = true;
        await wait(1500); out.afterToggle = P.presented;
        add(P.stream, "same"); if (P.canvas) add(P.canvas.captureStream(20), "fresh");
        await wait(3000); out.same = P.same; out.fresh = P.fresh; out.page1 = P.presented;
        const v = document.querySelector("video"); v.pause(); void v.play().catch(() => {});
        await wait(1500); out.afterPlay = P.presented;
        v.srcObject = null; v.srcObject = P.stream; void v.play().catch(() => {});
        await wait(1500); out.afterReattach = P.presented;
        return out;
      })()`),
    );
    done();
  });
}
