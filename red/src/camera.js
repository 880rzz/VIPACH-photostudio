/**
 * Camera helper — mobile-first getUserMedia wrapper.
 * Handles facing-mode switching, device enumeration, orientation and cleanup.
 */

export class Camera {
  constructor(videoEl) {
    this.video = videoEl;
    this.stream = null;
    this.facing = 'environment';
    this.devices = [];
  }

  get active() { return !!this.stream; }
  get isFront() { return this.facing === 'user'; }

  static get supported() {
    return !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
  }

  async start(facing = this.facing) {
    if (!Camera.supported) throw new Error('A böngésző nem támogatja a kamerát.');
    if (!window.isSecureContext) {
      throw new Error('A kamera csak HTTPS-en (vagy localhoston) érhető el.');
    }
    this.stop();
    this.facing = facing;

    // Ask for a generous resolution; the browser clamps to what the sensor gives.
    const constraints = {
      audio: false,
      video: {
        facingMode: { ideal: facing },
        width: { ideal: 1920 },
        height: { ideal: 1080 },
        frameRate: { ideal: 30 }
      }
    };

    try {
      this.stream = await navigator.mediaDevices.getUserMedia(constraints);
    } catch (err) {
      if (err.name === 'OverconstrainedError') {
        this.stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: true });
      } else {
        throw err;
      }
    }

    this.video.srcObject = this.stream;
    this.video.setAttribute('playsinline', '');
    this.video.muted = true;
    await this.video.play();

    try {
      this.devices = (await navigator.mediaDevices.enumerateDevices())
        .filter((d) => d.kind === 'videoinput');
    } catch { /* permission-dependent, non-fatal */ }

    return this.video;
  }

  async flip() {
    return this.start(this.facing === 'environment' ? 'user' : 'environment');
  }

  get track() { return this.stream?.getVideoTracks()?.[0] ?? null; }

  /** Torch is only exposed on some Android/Chrome builds. */
  get hasTorch() {
    const c = this.track?.getCapabilities?.();
    return !!(c && 'torch' in c);
  }

  async setTorch(on) {
    if (!this.hasTorch) return false;
    await this.track.applyConstraints({ advanced: [{ torch: !!on }] });
    return true;
  }

  stop() {
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    if (this.video) this.video.srcObject = null;
  }
}

/** Friendly, Hungarian error text for the usual getUserMedia failures. */
export function cameraErrorMessage(err) {
  switch (err?.name) {
    case 'NotAllowedError':
      return 'Kamera hozzáférés megtagadva. Engedélyezd a böngésző beállításaiban, majd tölts újra.';
    case 'NotFoundError':
    case 'DevicesNotFoundError':
      return 'Nem található kamera ezen az eszközön.';
    case 'NotReadableError':
      return 'A kamerát egy másik alkalmazás használja.';
    case 'SecurityError':
      return 'A kamera csak biztonságos (HTTPS) kapcsolaton érhető el.';
    default:
      return err?.message || 'Ismeretlen kamerahiba.';
  }
}
