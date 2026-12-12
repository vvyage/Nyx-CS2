import { useEffect, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent, ReactNode, WheelEvent as ReactWheelEvent } from "react";
import type { ProfileAvatar } from "./types";
import { errorText } from "./shared";
import { Icon } from "./Icon";

// The crop window is a square of this many CSS pixels. The saved picture is OUTPUT_PX square,
// which is far smaller than Steam's limits, so the uploaded file stays small whatever the source.
const VIEW_PX = 200;
const OUTPUT_PX = 512;
const MAX_ZOOM = 4;

export interface PictureState {
  // The picture as picked from disk. Kept so the crop can be changed later.
  original: ProfileAvatar | null;
  // The cropped square that will be saved.
  picked: ProfileAvatar | null;
  cropping: boolean;
  choose: () => Promise<void>;
  openCrop: () => void;
  useCrop: (dataUrl: string) => void;
  cancelCrop: () => void;
  clear: () => void;
}

// Picture choice for a profile form: pick a file, crop it, and keep the result. Crop reopens the
// original so a different part can be chosen.
export function usePictureCrop(onError: (text: string) => void): PictureState {
  const [original, setOriginal] = useState<ProfileAvatar | null>(null);
  const [picked, setPicked] = useState<ProfileAvatar | null>(null);
  const [cropping, setCropping] = useState(false);

  async function choose() {
    try {
      const chosen = await window.sah.pickProfileAvatar();
      if (chosen) {
        setOriginal(chosen);
        setCropping(true);
      }
    } catch (e) {
      onError(errorText(e));
    }
  }

  function useCrop(dataUrl: string) {
    setPicked({ name: original?.name ?? "avatar.jpg", dataUrl });
    setCropping(false);
  }

  function cancelCrop() {
    setCropping(false);
    if (!picked) setOriginal(null);
  }

  function clear() {
    setOriginal(null);
    setPicked(null);
    setCropping(false);
  }

  return {
    original,
    picked,
    cropping,
    choose,
    openCrop: () => setCropping(true),
    useCrop,
    cancelCrop,
    clear,
  };
}

// Shows the chosen picture with its buttons, or the cropper while a picture is being cropped.
// A square tile of `size` px. layout "stack" puts the buttons under it; layout "row" puts them beside
// it, with `aside` content (e.g. previews) under the buttons.
export function PictureEditor({
  picture,
  busy,
  size,
  placeholder,
  layout = "stack",
  aside,
}: {
  picture: PictureState;
  busy: boolean;
  size: number;
  placeholder: ReactNode;
  layout?: "stack" | "row";
  aside?: ReactNode;
}) {
  if (picture.cropping && picture.original) {
    return (
      <PictureCropper
        source={picture.original.dataUrl}
        busy={busy}
        onUse={picture.useCrop}
        onCancel={picture.cancelCrop}
      />
    );
  }
  const frame = (
    <div className={`pic-frame${layout === "row" ? " square" : ""}`} style={layout === "row" ? { width: size, height: size } : { height: size }}>
      {picture.picked ? <img src={picture.picked.dataUrl} alt="Chosen picture" /> : placeholder}
    </div>
  );
  const actions = picture.picked ? (
    <div className={`pic-actions${layout === "row" ? " column" : ""}`}>
      <button className="ghost small" disabled={busy} onClick={picture.choose}>
        <Icon name="userPlus" size={13} />
        Change
      </button>
      <button className="ghost small" disabled={busy} onClick={picture.openCrop}>
        <Icon name="layers" size={13} />
        Crop
      </button>
      <button className="ghost small" disabled={busy} onClick={picture.clear}>
        <Icon name="trash" size={13} />
        Remove
      </button>
    </div>
  ) : (
    <button className="ghost small pic-choose" disabled={busy} onClick={picture.choose}>
      <Icon name="userPlus" size={13} />
      Choose picture
    </button>
  );
  if (layout === "row") {
    return (
      <div className="pic-editor row-layout">
        {frame}
        <div className="pic-side">
          {actions}
          {aside}
        </div>
      </div>
    );
  }
  return (
    <div className="pic-editor">
      {frame}
      {actions}
    </div>
  );
}

// Square crop window. Drag to move the picture, zoom with the slider or the mouse wheel. What is
// inside the square is exported as the profile picture.
export function PictureCropper({
  source,
  busy,
  onUse,
  onCancel,
}: {
  source: string;
  busy: boolean;
  onUse: (dataUrl: string) => void;
  onCancel: () => void;
}) {
  const [image, setImage] = useState<HTMLImageElement | null>(null);
  const [failed, setFailed] = useState(false);
  const [zoom, setZoom] = useState(1);
  // Top-left corner of the picture inside the crop window, in CSS pixels.
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const drag = useRef<{ x: number; y: number; ox: number; oy: number } | null>(null);

  useEffect(() => {
    let alive = true;
    const img = new Image();
    img.onload = () => alive && setImage(img);
    img.onerror = () => alive && setFailed(true);
    img.src = source;
    return () => {
      alive = false;
    };
  }, [source]);

  // At zoom 1 the shorter side exactly fills the window.
  const base = image ? VIEW_PX / Math.min(image.naturalWidth, image.naturalHeight) : 1;
  const scale = base * zoom;

  // Keeps the window covered by the picture.
  function clamp(x: number, y: number, s: number) {
    if (!image) return { x, y };
    const w = image.naturalWidth * s;
    const h = image.naturalHeight * s;
    return { x: Math.min(0, Math.max(VIEW_PX - w, x)), y: Math.min(0, Math.max(VIEW_PX - h, y)) };
  }

  // Centres the picture when it first loads.
  useEffect(() => {
    if (!image) return;
    const s = VIEW_PX / Math.min(image.naturalWidth, image.naturalHeight);
    setZoom(1);
    setOffset(clamp((VIEW_PX - image.naturalWidth * s) / 2, (VIEW_PX - image.naturalHeight * s) / 2, s));
    // clamp reads only image, which this effect already depends on.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [image]);

  // Zooms around the middle of the window, so the picture does not jump.
  function changeZoom(next: number) {
    if (!image) return;
    const value = Math.min(MAX_ZOOM, Math.max(1, next));
    const cx = (VIEW_PX / 2 - offset.x) / scale;
    const cy = (VIEW_PX / 2 - offset.y) / scale;
    const s = base * value;
    setZoom(value);
    setOffset(clamp(VIEW_PX / 2 - cx * s, VIEW_PX / 2 - cy * s, s));
  }

  function onPointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (!image || event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { x: event.clientX, y: event.clientY, ox: offset.x, oy: offset.y };
  }

  function onPointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    const start = drag.current;
    if (!start) return;
    setOffset(clamp(start.ox + event.clientX - start.x, start.oy + event.clientY - start.y, scale));
  }

  function endDrag() {
    drag.current = null;
  }

  function onWheel(event: ReactWheelEvent<HTMLDivElement>) {
    changeZoom(zoom - event.deltaY * 0.002);
  }

  // Exports the visible square at OUTPUT_PX. White fills any transparent area of a PNG.
  function useCrop() {
    if (!image) return;
    const canvas = document.createElement("canvas");
    canvas.width = OUTPUT_PX;
    canvas.height = OUTPUT_PX;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, OUTPUT_PX, OUTPUT_PX);
    ctx.imageSmoothingQuality = "high";
    const side = VIEW_PX / scale;
    ctx.drawImage(image, -offset.x / scale, -offset.y / scale, side, side, 0, 0, OUTPUT_PX, OUTPUT_PX);
    onUse(canvas.toDataURL("image/jpeg", 0.92));
  }

  return (
    <div className="pic-crop">
      {failed ? (
        <p className="warn-text small">The picture could not be opened.</p>
      ) : !image ? (
        <p className="muted small">Loading picture...</p>
      ) : (
        <div
          className="crop-view"
          style={{ width: VIEW_PX, height: VIEW_PX }}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          onWheel={onWheel}
        >
          <img
            src={source}
            alt=""
            draggable={false}
            style={{
              left: offset.x,
              top: offset.y,
              width: image.naturalWidth * scale,
              height: image.naturalHeight * scale,
            }}
          />
        </div>
      )}
      <div className="crop-zoom">
        <span>Zoom</span>
        <input
          type="range"
          min={1}
          max={MAX_ZOOM}
          step={0.01}
          value={zoom}
          disabled={!image || busy}
          aria-label="Zoom"
          onChange={(e) => changeZoom(Number(e.target.value))}
        />
      </div>
      <p className="muted small">Drag the picture to choose the part to keep. Zoom in to crop closer.</p>
      <div className="crop-actions">
        <button disabled={!image || busy} onClick={useCrop}>
          <Icon name="check" />
          Use this crop
        </button>
        <button className="ghost" disabled={busy} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  );
}
