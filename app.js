"use strict";

// Camera frames are displayed locally. Nothing is uploaded or saved.
const $ = (selector) => document.querySelector(selector);
const video = $("#camera");
const still = $("#still");
const stage = $("#cameraStage");
const message = $("#cameraMessage");
const messageTitle = $("#messageTitle");
const messageDetail = $("#messageDetail");
const retryButton = $("#retryButton");
const controls = $("#controls");
const zoomRange = $("#zoomRange");
const zoomText = $("#zoomText");
const torchButton = $("#torchButton");
const freezeButton = $("#freezeButton");
const freezeLabel = $("#freezeLabel");
const freezeIcon = $("#freezeIcon");
const gestureHint = $("#gestureHint");

const MAX_USER_ZOOM = 8;
let stream = null;
let cameraTrack = null;
let userZoom = 1;
let cameraBaseZoom = 1;
let cameraMinZoom = 1;
let cameraMaxZoom = 1;
let nativeZoom = 1;
let nativeZoomAvailable = false;
let torchAvailable = false;
let torchOn = false;
let frozen = false;
let capturing = false;
let captureId = 0;
let frozenCameraFactor = 1;
let continuousFocus = false;
let updatePromise = Promise.resolve();
let opening = false;
let applying = false;
let needApply = false;
let pinch = null;

const clamp = (number, min, max) => Math.min(max, Math.max(min, number));
const round = (number, digits = 2) => Number(number.toFixed(digits));

function showMessage(title, detail, retry = false) {
  messageTitle.textContent = title;
  messageDetail.textContent = detail;
  retryButton.hidden = !retry;
  message.hidden = false;
  controls.hidden = true;
}

function showCamera() {
  message.hidden = true;
  controls.hidden = false;
}

function cameraFactor() {
  return nativeZoom / cameraBaseZoom || 1;
}

function applyPreviewZoom() {
  video.style.transform = `scale(${Math.max(1, userZoom / cameraFactor())})`;
  still.style.transform = `scale(${Math.max(1, userZoom / frozenCameraFactor)})`;
}

function setZoom(zoom) {
  const min = Number(zoomRange.min) || 1;
  userZoom = round(clamp(zoom, min, MAX_USER_ZOOM), 1);
  zoomRange.value = String(userZoom);
  zoomRange.style.setProperty("--range-pct", `${((userZoom - min) / (MAX_USER_ZOOM - min || 1)) * 100}%`);
  zoomText.textContent = `${userZoom.toFixed(1)}×`;
  applyPreviewZoom();
  queueCameraUpdate();
}

function desiredNativeZoom() {
  return clamp(round(cameraBaseZoom * userZoom), cameraMinZoom, cameraMaxZoom);
}

function queueCameraUpdate() {
  if (frozen || capturing || !cameraTrack || (!nativeZoomAvailable && !torchAvailable && !continuousFocus)) return;
  needApply = true;
  if (applying) return;
  updatePromise = runCameraUpdates();
}

async function runCameraUpdates() {
  applying = true;
  try {
    while (needApply && cameraTrack?.readyState === "live") {
      needApply = false;
      const track = cameraTrack;
      const advanced = [];
      if (continuousFocus) advanced.push({ focusMode: "continuous" });
      if (nativeZoomAvailable) advanced.push({ zoom: desiredNativeZoom() });
      if (torchAvailable) advanced.push({ torch: torchOn });
      if (!advanced.length) break;
      try {
        await track.applyConstraints({ advanced });
      } catch {
        // A camera can advertise controls that cannot be applied together.
        // Keep the video usable; CSS uses the reported zoom, not the requested value.
      }
      if (track !== cameraTrack) break;
      const settings = track.getSettings?.() ?? {};
      if (Number.isFinite(settings.zoom) && settings.zoom > 0) nativeZoom = settings.zoom;
      if (typeof settings.torch === "boolean" && !needApply && settings.torch !== torchOn) {
        torchOn = settings.torch;
        torchButton.setAttribute("aria-pressed", String(torchOn));
        torchButton.setAttribute("aria-label", torchOn ? "ライトを消す" : "ライトをつける");
      }
      applyPreviewZoom();
    }
  } finally {
    applying = false;
  }
}

function resetCameraOptions() {
  userZoom = 1;
  frozen = false;
  capturing = false;
  captureId += 1;
  frozenCameraFactor = 1;
  continuousFocus = false;
  zoomRange.min = "1";
  zoomRange.disabled = false;
  freezeButton.disabled = false;
  gestureHint.textContent = "2本指で広げる・縮める";
  torchOn = false;
  cameraBaseZoom = 1;
  cameraMinZoom = 1;
  cameraMaxZoom = 1;
  nativeZoom = 1;
  nativeZoomAvailable = false;
  torchAvailable = false;
  still.classList.remove("visible");
  freezeButton.setAttribute("aria-pressed", "false");
  freezeButton.setAttribute("aria-label", "くっきり静止");
  freezeLabel.textContent = "くっきり静止";
  freezeIcon.innerHTML = '<rect x="6" y="5" width="4" height="14" rx="1"></rect><rect x="14" y="5" width="4" height="14" rx="1"></rect>';
  torchButton.setAttribute("aria-pressed", "false");
  torchButton.setAttribute("aria-label", "ライトをつける");
  torchButton.disabled = true;
  setZoom(1);
}

function errorDescription(error) {
  if (!window.isSecureContext) return "カメラはHTTPSのサイトでのみ利用できます。GitHub Pagesで公開してから開いてください。";
  if (error?.name === "NotAllowedError" || error?.name === "PermissionDeniedError") return "ブラウザの設定でカメラを許可してから、もう一度お試しください。";
  if (error?.name === "NotFoundError" || error?.name === "DevicesNotFoundError") return "利用できるカメラが見つかりませんでした。";
  if (error?.name === "NotReadableError" || error?.name === "TrackStartError") return "ほかのアプリがカメラを使用しているかもしれません。閉じてからお試しください。";
  return "カメラの起動に失敗しました。ブラウザのカメラ設定を確認して、もう一度お試しください。";
}

async function openCamera() {
  if (opening) return;
  opening = true;
  showMessage("カメラを起動しています…", "カメラへのアクセスを許可してください。");
  try {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error("Camera API unavailable");
    if (stream) stream.getTracks().forEach((track) => track.stop());
    const videoOptions = {
      facingMode: { ideal: "environment" }, width: { ideal: 1920 }, height: { ideal: 1080 }
    };
    const canRequestZoom = navigator.mediaDevices.getSupportedConstraints?.().zoom === true;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: false, video: canRequestZoom ? { ...videoOptions, zoom: true } : videoOptions
      });
    } catch (error) {
      if (!canRequestZoom || !["NotAllowedError", "OverconstrainedError", "NotSupportedError", "TypeError"].includes(error?.name)) throw error;
      stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: videoOptions });
    }
    cameraTrack = stream.getVideoTracks()[0];
    video.srcObject = stream;
    await video.play();
    resetCameraOptions();
    const caps = typeof cameraTrack.getCapabilities === "function" ? cameraTrack.getCapabilities() : {};
    const settings = typeof cameraTrack.getSettings === "function" ? cameraTrack.getSettings() : {};
    if (caps.zoom && Number.isFinite(caps.zoom.min) && Number.isFinite(caps.zoom.max) && caps.zoom.max > caps.zoom.min) {
      cameraMinZoom = caps.zoom.min;
      cameraMaxZoom = caps.zoom.max;
      cameraBaseZoom = clamp(Number(settings.zoom) || 1, cameraMinZoom, cameraMaxZoom);
      nativeZoom = cameraBaseZoom;
      nativeZoomAvailable = true;
    }
    continuousFocus = Array.isArray(caps.focusMode) && caps.focusMode.includes("continuous");
    torchAvailable = caps.torch === true;
    torchButton.disabled = !torchAvailable;
    if (!torchAvailable) {
      torchButton.title = "この端末ではライトを利用できません";
      torchButton.setAttribute("aria-label", "この端末ではライトを利用できません");
    } else {
      torchButton.title = "";
    }
    queueCameraUpdate();
    showCamera();
  } catch (error) {
    console.warn("Camera unavailable:", error?.name || "unknown error");
    showMessage("カメラを使用できません", errorDescription(error), true);
  } finally {
    opening = false;
  }
}

zoomRange.addEventListener("input", () => setZoom(Number(zoomRange.value)));

// Pinch on the camera image. Controls remain normally clickable and draggable.
function touchDistance(touches) {
  return Math.hypot(touches[0].clientX - touches[1].clientX, touches[0].clientY - touches[1].clientY);
}
stage.addEventListener("touchstart", (event) => {
  if (!capturing && event.touches.length === 2) {
    pinch = { distance: touchDistance(event.touches), initialZoom: userZoom };
    event.preventDefault();
  }
}, { passive: false });
stage.addEventListener("touchmove", (event) => {
  if (!capturing && pinch && event.touches.length === 2) {
    event.preventDefault();
    const current = touchDistance(event.touches);
    if (pinch.distance > 0) setZoom(pinch.initialZoom * current / pinch.distance);
  }
}, { passive: false });
for (const type of ["touchend", "touchcancel"]) {
  stage.addEventListener(type, (event) => {
    if (event.touches.length < 2) pinch = null;
  }, { passive: true });
}

torchButton.addEventListener("click", () => {
  if (!torchAvailable || !cameraTrack || frozen || capturing) return;
  torchOn = !torchOn;
  torchButton.setAttribute("aria-pressed", String(torchOn));
  torchButton.setAttribute("aria-label", torchOn ? "ライトを消す" : "ライトをつける");
  queueCameraUpdate();
});

function withDeadline(promise, ms) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error("Camera capture timed out")), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

async function drawPhoto(blob, id) {
  let image;
  let url;
  try {
    if (typeof createImageBitmap === "function") {
      image = await createImageBitmap(blob);
    } else {
      url = URL.createObjectURL(blob);
      image = new Image();
      image.src = url;
      await image.decode();
    }
    if (id !== captureId) return false;
    const width = image.naturalWidth || image.width;
    const height = image.naturalHeight || image.height;
    if (!width || !height) return false;
    // Limit canvas memory on devices whose still camera takes very large photos.
    const scale = Math.min(1, 4096 / Math.max(width, height));
    still.width = Math.max(1, Math.round(width * scale));
    still.height = Math.max(1, Math.round(height * scale));
    still.getContext("2d", { alpha: false }).drawImage(image, 0, 0, still.width, still.height);
    return true;
  } finally {
    image?.close?.();
    if (url) URL.revokeObjectURL(url);
  }
}

function resetFrozenView() {
  frozen = false;
  still.classList.remove("visible");
  still.width = still.height = 1;
  zoomRange.min = "1";
  torchButton.disabled = !torchAvailable;
  freezeButton.setAttribute("aria-pressed", "false");
  freezeButton.setAttribute("aria-label", "くっきり静止");
  freezeLabel.textContent = "くっきり静止";
  freezeIcon.innerHTML = '<rect x="6" y="5" width="4" height="14" rx="1"></rect><rect x="14" y="5" width="4" height="14" rx="1"></rect>';
  gestureHint.textContent = "2本指で広げる・縮める";
  setZoom(userZoom);
}

async function freezeFrame() {
  const track = cameraTrack;
  if (!track || capturing || !video.videoWidth || !video.videoHeight) return;
  if (frozen) { resetFrozenView(); return; }
  const id = ++captureId;
  capturing = true;
  pinch = null;
  freezeButton.disabled = zoomRange.disabled = torchButton.disabled = true;
  freezeLabel.textContent = "撮影中…";
  try {
    await updatePromise;
    if (id !== captureId || track !== cameraTrack || track.readyState !== "live") return;
    frozenCameraFactor = clamp(cameraFactor(), 1, MAX_USER_ZOOM);
    let highQuality = false;
    if (typeof window.ImageCapture === "function") {
      try {
        const photo = await withDeadline(new ImageCapture(track).takePhoto(), 4000);
        highQuality = await drawPhoto(photo, id);
      } catch {
        // Video fallback keeps the magnifier usable on unsupported cameras.
      }
    }
    if (id !== captureId || track !== cameraTrack) return;
    if (!highQuality) {
      still.width = video.videoWidth;
      still.height = video.videoHeight;
      still.getContext("2d", { alpha: false }).drawImage(video, 0, 0, still.width, still.height);
    }
    still.classList.add("visible");
    frozen = true;
    zoomRange.min = String(Math.min(MAX_USER_ZOOM, Math.ceil(frozenCameraFactor * 10) / 10));
    setZoom(userZoom);
    freezeButton.setAttribute("aria-pressed", "true");
    freezeButton.setAttribute("aria-label", "映像を再開する");
    freezeLabel.textContent = "再開";
    freezeIcon.innerHTML = '<path d="m8 5 11 7-11 7z"></path>';
    gestureHint.textContent = highQuality ? "静止画を拡大できます" : "停止した映像を拡大できます";
  } catch {
    if (id === captureId) resetFrozenView();
  } finally {
    if (id === captureId) {
      capturing = false;
      freezeButton.disabled = zoomRange.disabled = false;
      torchButton.disabled = frozen || !torchAvailable;
    }
  }
}
freezeButton.addEventListener("click", () => void freezeFrame());
retryButton.addEventListener("click", () => void openCamera());
window.addEventListener("pagehide", () => {
  captureId += 1;
  if (stream) stream.getTracks().forEach((track) => track.stop());
  cameraTrack = null;
  needApply = false;
  still.width = still.height = 1;
});
window.addEventListener("pageshow", (event) => {
  if (event.persisted) void openCamera();
});

// Cache app files after the first visit; camera access still requires permission.
if ("serviceWorker" in navigator && window.isSecureContext) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("./sw.js").catch(() => {});
  });
}

setZoom(1);
void openCamera();
